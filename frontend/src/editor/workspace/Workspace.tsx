import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LyricBeatTarget, ProjectEditCommand, Revision, TokenTimeChange } from '../../protocol';
import type { AppearanceStore } from '../appearance/appearance-store';
import type { AudioController } from '../audio/audio-controller';
import { NoAudioBar } from '../audio/NoAudioBar';
import { Transport } from '../audio/Transport';
import { DictionaryManagerDialog } from '../lyrics/DictionaryManagerDialog';
import { FullTextQuickEdit } from '../lyrics/FullTextQuickEdit';
import { useLineActions } from '../lyrics/line-actions';
import type { TemplateLibraryStore } from '../library/template-library-store';
import { LinePane } from '../lyrics/LinePane';
import { assignPerformers, PerformerStrip, type PerformerEntry } from '../lyrics/PerformersPopover';
import { buildPerformerMarkers, EMPTY_PERFORMER_MARKERS, linePerformerScope, tokenPerformerScope, type PerformerScope } from '../model/performers';
import { allowsBulkKey, editRangeAnchor, indexLyrics, isBulkSelection, type EditTokenSelection } from '../lyrics/edit-selection';
import { isSessionTimingBusy, LyricsStageCanvas } from '../lyrics/LyricsStageCanvas';
import { LyricsToolbar } from '../lyrics/LyricsToolbar';
import { ResplitBranchDialog } from '../lyrics/ResplitDialogs';
import { RubyInlinePopover, type RubyPopoverAnchor } from '../lyrics/RubyInlinePopover';
import {
  firstBeatSelectionForLine,
  lineHasAnyTiming,
  lineHasChildTiming,
  resolveBeatStep,
  resolveTimingKeyAction,
  timingSelection,
  stepContentToken,
  type LyricsWorkMode,
} from '../lyrics/timing-keymap';
import '../lyrics/lyrics-stage.css';
import { buildBranchTracks } from '../model/branch-tracks';
import { followSpans } from '../model/line-tracks';
import { isTimed, type EditorLine, type EditorToken, type Selection } from '../model/lyrics';
import { nudgedRange, rubyOf, segmentTarget, selectedSegment } from '../model/ruby-segments';
import { fromLyricTime, toMicros } from '../model/time';
import { graphemes } from '../model/token-segments';
import { isContentToken } from '../model/token-semantics';
import type { OrchestrationStore } from '../orchestration/orchestration-store';
import { defaultJapaneseDictStore, type DictCacheStatus } from '../phonetics/dict-store';
import { defaultJapaneseFuriganaService } from '../phonetics/japanese-furigana';
import { annotateDetailed, type UnannotatedSpot } from '../phonetics/annotate';
import { getEnglish, splitPronunciation } from '../phonetics/english';
import { splitJapaneseMora } from '../phonetics/mora-splitter';
import {
  analyzeLineLanguage,
  neighborTextsForLine,
  type LineLanguageAnalysis,
} from '../phonetics/language';
import {
  detectLineDictionaryNeeds,
  planLinePhonetics,
  restoreMaskedAnalysis,
  type DictionaryKind,
  type LinePhoneticsPlan,
  type RubyConflict,
} from '../phonetics/planner';
import {
  applyTagOffsetUs,
  loadLanguageOverrides,
  loadTimingPreferences,
  pruneDeletedBranchOverrides,
  resolveLanguageProjectKey,
  saveLanguageOverrides,
  updateTimingPreferences,
  type TimingPreferences,
} from '../phonetics/timing-preferences';
import { loadUserDictionary } from '../phonetics/user-dictionary';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Timeline, type RubyTimeEdit, type TokenTimeEdit } from '../timeline/Timeline';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { isEditing } from '../ui/is-editing';
import { useObservableShallow } from '../ui/hooks';
import { StatusBar } from './StatusBar';
import { WorkLayout } from './WorkLayout';

import { BeatRecorder, type RecoveringState } from '../lyrics/beat-recorder';
import { TapFeedback } from '../audio/tap-feedback';
import { AnalysisRun, type Language, type MorphemeBoundaryInfo } from '../phonetics/singing';

const EMPTY_LYRIC_INDEX = indexLyrics([]);

function sameLineSummary(a: EditorLine, b: EditorLine): boolean {
  if (a === b) return true;
  return (
    a.id === b.id &&
    a.branchId === b.branchId &&
    a.text === b.text &&
    a.startUs === b.startUs &&
    a.status === b.status &&
    a.primaryLineId === b.primaryLineId &&
    a.performerIds === b.performerIds &&
    isTimed(a) === isTimed(b) &&
    lineHasAnyTiming(a) === lineHasAnyTiming(b) &&
    lineHasChildTiming(a) === lineHasChildTiming(b)
  );
}

function sameLineSummaryList(a: readonly EditorLine[], b: readonly EditorLine[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameLineSummary(a[i]!, b[i]!)) return false;
  }
  return true;
}

/**
 * 歌词页（Phase 3 重构）：
 * - 左侧常驻窄栏：LinePane（来源切换、导入/粘贴、行列表与状态统计、右键含外观/编排入口）；
 * - 右侧合并原中栏与原右栏全部宽度：LyricsToolbar + LyricsStageCanvas / FullTextQuickEdit + RubyInlinePopover；
 * - 底部多轨音频时间轴坞：0.25x~2.0x 调速 Transport + 波形/注音/词元/行轨，与画布连打即时联动。
 */
export function Workspace(props: {
  library: TemplateLibraryStore;
  session: EditorSession;
  audio: AudioController | null;
  appearance: AppearanceStore | null;
  orchestration: OrchestrationStore | null;
  onOpen: (page: 'appearance' | 'orchestration') => void;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
}) {
  const { session, audio } = props;
  const slice = useObservableShallow(session.state$, (s) => ({
    branchId: s.branchId,
    branches: s.branches,
    primaryBranchId: s.primaryBranchId,
    performers: s.performers,
    lines: s.lines,
    linesByBranch: s.linesByBranch,
    selection: s.selection,
    settings: s.settings,
    readModel: s.readModel,
    summaryName: s.summary.name,
    isReadOnly: s.summary.isReadOnly,
  }));
  const docState = useMemo<EditorState>(() => {
    const baseSummary = session.state.summary;
    return {
      summary: { ...baseSummary, name: slice.summaryName, isReadOnly: slice.isReadOnly },
      readModel: slice.readModel,
      branchId: slice.branchId,
      ...(slice.branches ? { branches: slice.branches } : {}),
      performers: slice.performers,
      ...(slice.primaryBranchId ? { primaryBranchId: slice.primaryBranchId } : {}),
      ...(slice.settings ? { settings: slice.settings } : {}),
      lines: slice.lines,
      linesByBranch: slice.linesByBranch,
      syncing: false,
      pendingCommands: 0,
    };
  }, [
    session,
    slice.summaryName,
    slice.isReadOnly,
    slice.readModel,
    slice.branchId,
    slice.branches,
    slice.performers,
    slice.primaryBranchId,
    slice.settings,
    slice.lines,
    slice.linesByBranch,
  ]);
  const state = useMemo<EditorState>(
    () => (slice.selection ? { ...docState, selection: slice.selection } : docState),
    [docState, slice.selection],
  );
  // 供 LinePane / LyricsToolbar 使用的行级稳定快照：同行内连打更新单字时间戳时，若各行摘要未变则复用旧引用，彻底避免左栏与工具栏重复渲染。
  const stableSummaryDocRef = useRef<EditorState | null>(null);
  const paneDocState = useMemo<EditorState>(() => {
    const prev = stableSummaryDocRef.current;
    if (
      prev &&
      prev.branchId === docState.branchId &&
      prev.branches === docState.branches &&
      prev.primaryBranchId === docState.primaryBranchId &&
      prev.performers === docState.performers &&
      prev.settings === docState.settings &&
      prev.readModel === docState.readModel &&
      prev.summary.name === docState.summary.name &&
      prev.summary.isReadOnly === docState.summary.isReadOnly &&
      sameLineSummaryList(prev.lines, docState.lines)
    ) {
      let otherBranchesSame = true;
      for (const b of docState.branches ?? []) {
        if (b.id !== docState.branchId && prev.linesByBranch[b.id] !== docState.linesByBranch[b.id]) {
          otherBranchesSame = false;
          break;
        }
      }
      if (otherBranchesSame) return prev;
    }
    stableSummaryDocRef.current = docState;
    return docState;
  }, [docState]);
  const { actions, dialogs } = useLineActions(session, props.onUndo);

  const [mode, setMode] = useState<LyricsWorkMode>('timing');
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [editTokens, setEditTokens] = useState<EditTokenSelection | null>(null);
  const [performerEntry, setPerformerEntry] = useState<PerformerEntry | null>(null);
  useEffect(() => {
    setMarked(new Set());
    setEditTokens(null);
    setPerformerEntry(null);
  }, [session, state.branchId]);
  useEffect(() => {
    setMarked(current => {
      if (!current.size) return current;
      const alive = new Set(state.lines.filter(line => current.has(line.id)).map(line => line.id));
      return alive.size === current.size ? current : alive;
    });
  }, [state.lines]);
  useEffect(() => {
    setEditTokens(current => current && mode === 'edit' && current.lineId === state.selection?.lineId
      && current.focusId === state.selection.tokenId ? current : null);
  }, [mode, state.selection?.lineId, state.selection?.tokenId]);
  const [prevNonQuickMode, setPrevNonQuickMode] = useState<Exclude<LyricsWorkMode, 'quickEdit'>>('timing');
  const [loopLine, setLoopLine] = useState(false);
  const [prefs, setPrefs] = useState<TimingPreferences>(() => loadTimingPreferences());
  const [dictStatus, setDictStatus] = useState<DictCacheStatus>({ installed: false, backend: 'none' });
  const [englishDictReady, setEnglishDictReady] = useState(false);
  const [dictRevision, setDictRevision] = useState(0);
  const [englishPrompt, setEnglishPrompt] = useState(false);
  const [dictDialogOpen, setDictDialogOpen] = useState(false);
  const [dictPromptReason, setDictPromptReason] = useState<string | undefined>(undefined);
  const [pendingAction, setPendingAction] = useState<{
    kind: 'prepare' | 'furigana' | 'split';
    scope: 'line' | 'branch';
    branchId: string;
    lineId?: string;
    lineText?: string;
    revision: Revision;
    requiredDicts: DictionaryKind[];
  } | null>(null);
  const [unannotatedSpots, setUnannotatedSpots] = useState<UnannotatedSpot[]>([]);
  const unannotatedIdxRef = useRef(0);
  const [furiganaBusy, setFuriganaBusy] = useState(false);
  const furiganaLock = useRef(false);
  const langIdentity = useMemo(
    () => resolveLanguageProjectKey(state.summary),
    [state.summary.projectSessionId, state.summary.hasPath, state.summary.displayPath],
  );
  const langSessionIdRef = useRef(session.projectSessionId);
  const langKeyRef = useRef(langIdentity.key);
  const [languages, setLanguages] = useState<Record<string, Language>>(() =>
    loadLanguageOverrides(langIdentity.key, { persistent: langIdentity.persistent }),
  );
  useEffect(() => {
    const sameSession = langSessionIdRef.current === session.projectSessionId;
    const keyChanged = langKeyRef.current !== langIdentity.key;
    if (!sameSession) {
      langSessionIdRef.current = session.projectSessionId;
      langKeyRef.current = langIdentity.key;
      setLanguages(loadLanguageOverrides(langIdentity.key, { persistent: langIdentity.persistent }));
      return;
    }
    if (keyChanged) {
      // 同一已打开工程会话保存或另存为路径变化时，沿用当前会话覆盖并写入新键；绝不按工程名跨会话迁移。
      langKeyRef.current = langIdentity.key;
      setLanguages((current) => {
        const stored = loadLanguageOverrides(langIdentity.key, { persistent: langIdentity.persistent });
        const next = Object.keys(current).length > 0 ? current : stored;
        if (Object.keys(current).length > 0) {
          saveLanguageOverrides(langIdentity.key, next, { persistent: langIdentity.persistent });
        }
        return next;
      });
    }
  }, [session.projectSessionId, langIdentity]);
  useEffect(() => {
    if (!state.branches?.length) return;
    const validIds = new Set(state.branches.map((b) => b.id));
    setLanguages((prev) => {
      const pruned = pruneDeletedBranchOverrides(prev, validIds);
      if (Object.keys(pruned).length === Object.keys(prev).length) return prev;
      saveLanguageOverrides(langIdentity.key, pruned, { persistent: langIdentity.persistent });
      return pruned;
    });
  }, [state.branches, langIdentity]);
  const handleLanguageChange = useCallback(
    (key: string, value: Language) => {
      setLanguages((prev) => {
        const next = { ...prev };
        if (value === 'auto') delete next[key];
        else next[key] = value;
        saveLanguageOverrides(langIdentity.key, next, { persistent: langIdentity.persistent });
        return next;
      });
    },
    [langIdentity],
  );
  const [rubyAnchor, setRubyAnchor] = useState<RubyPopoverAnchor | null>(null);
  const [inlineEditingLineId, setInlineEditingLineId] = useState<string | null>(null);
  const openStageMenuRef = useRef<(() => boolean) | null>(null);
  const [resplitBranchOpen, setResplitBranchOpen] = useState(false);

  const [openBeat, setOpenBeat] = useState<LyricBeatTarget | null>(null);
  const [recovering, setRecovering] = useState<RecoveringState | null>(null);
  const stageRootRef = useRef<HTMLDivElement | null>(null);
  const recorder = useMemo(() => new BeatRecorder(session, setOpenBeat, setRecovering), [session]);
  const clearOpenBeat = recorder.clear;
  const feedback = useMemo(() => new TapFeedback(), []);
  useEffect(() => {
    if (prefs.sound) feedback.prepare();
    return () => feedback.dispose();
  }, [feedback, prefs.sound]);
  useEffect(() => {
    const unsubscribe = session.state$.subscribe(recorder.observe);
    return () => { unsubscribe(); recorder.reset(); };
  }, [session, recorder]);

  const handleModeChange = useCallback(
    (next: LyricsWorkMode) => {
      if (next !== 'quickEdit') setPrevNonQuickMode(next);
      setMode(next);
      setMarked(new Set());
      setPerformerEntry(null);
      clearOpenBeat();
      setRubyAnchor(null);
      setInlineEditingLineId(null);
    },
    [clearOpenBeat],
  );

  const handleUpdatePrefs = useCallback((patch: Partial<TimingPreferences>) => {
    setPrefs(updateTimingPreferences(patch));
  }, []);

  // Load Japanese dictionary cache status once on mount.
  useEffect(() => {
    let active = true;
    void defaultJapaneseDictStore.getStatus().then((status) => {
      if (active) setDictStatus(status);
    });
    return () => {
      active = false;
    };
  }, []);

  // Clear live tapping & popovers on branch switch.
  useEffect(() => {
    clearOpenBeat();
    recorder.reset();
    setRubyAnchor(null);
    setInlineEditingLineId(null);
    setUnannotatedSpots([]);
    unannotatedIdxRef.current = 0;
  }, [state.branchId, clearOpenBeat]);

  const selectedLineIndex = state.selection ? state.lines.findIndex((l) => l.id === state.selection!.lineId) : -1;

  // Remove resolved spots automatically when the user manually adds ruby via F2.
  const activeUnannotatedSpots = useMemo(() => {
    if (unannotatedSpots.length === 0) return unannotatedSpots;
    const byLine = new Map(state.lines.map((l) => [l.id, l]));
    return unannotatedSpots.filter((spot) => {
      const line = byLine.get(spot.lineId);
      if (!line) return false;
      if (spot.tokenId) return !rubyOf(line, spot.tokenId)?.segments.length;
      return true;
    });
  }, [state.lines, unannotatedSpots]);

  const prevUnannotatedIdsRef = useRef<ReadonlySet<string> | undefined>(undefined);
  const unannotatedTokenIds = useMemo(() => {
    if (activeUnannotatedSpots.length === 0) {
      prevUnannotatedIdsRef.current = undefined;
      return undefined;
    }
    const ids = new Set<string>();
    for (const s of activeUnannotatedSpots) {
      if (s.tokenId) ids.add(s.tokenId);
    }
    if (ids.size === 0) {
      prevUnannotatedIdsRef.current = undefined;
      return undefined;
    }
    const prev = prevUnannotatedIdsRef.current;
    if (prev && prev.size === ids.size) {
      let same = true;
      for (const id of ids) {
        if (!prev.has(id)) {
          same = false;
          break;
        }
      }
      if (same) return prev;
    }
    prevUnannotatedIdsRef.current = ids;
    return ids;
  }, [activeUnannotatedSpots]);
  const selectedLine = selectedLineIndex >= 0 ? state.lines[selectedLineIndex] : undefined;
  const paneSelectedLine = selectedLineIndex >= 0 ? paneDocState.lines[selectedLineIndex] : undefined;

  const branch = state.branches?.find(b => b.id === state.branchId);
  const performerMarkersRef = useRef(EMPTY_PERFORMER_MARKERS);
  const performerMarkers = useMemo(() => {
    const next = buildPerformerMarkers(branch, state.lines, state.performers, performerMarkersRef.current);
    performerMarkersRef.current = next;
    return next;
  }, [branch, state.lines, state.performers]);
  const lyricIndex = useMemo(() => (mode === 'edit' ? indexLyrics(state.lines) : EMPTY_LYRIC_INDEX), [mode, state.lines]);
  useEffect(() => {
    if (mode !== 'edit') return;
    setEditTokens(current => current && [...current.ids].some(key => !lyricIndex.tokens.has(key)) ? null : current);
  }, [mode, lyricIndex]);
  const markLines = useCallback((ids: ReadonlySet<string>) => {
    setMarked(ids);
    setEditTokens(null);
    if (mode === 'edit' && ids.size) {
      const cursor = session.state.selection;
      if (!cursor || cursor.tokenId || !ids.has(cursor.lineId)) session.select(editRangeAnchor(ids, null, cursor));
    }
  }, [mode, session]);
  const editTokenSelectionId = mode === 'edit' ? state.selection?.tokenId : undefined;
  const performerScopes = useMemo(() => {
    const scopes: PerformerScope[] = [];
    if (marked.size) {
      scopes.push(linePerformerScope(state.branchId, [...marked], '已选 ' + marked.size + ' 行'));
    } else {
      if (mode === 'edit' && selectedLine && editTokenSelectionId) {
        const scope = editTokens?.lineId === selectedLine.id && editTokens.focusId === editTokenSelectionId
          ? lyricIndex.scope(editTokens.ids, state.branchId) : tokenPerformerScope(selectedLine, [editTokenSelectionId]);
        if (scope.targets.length) scopes.push(scope);
      }
      if (paneSelectedLine) scopes.push(linePerformerScope(state.branchId, [paneSelectedLine.id], '第 ' + (selectedLineIndex + 1) + ' 行'));
    }
    scopes.push({ value: 'branch', label: '整个来源', targets: [{ kind: 'branch', branchId: state.branchId }] });
    return scopes;
  }, [mode, mode === 'edit' ? selectedLine : paneSelectedLine, paneSelectedLine, selectedLineIndex, editTokenSelectionId, editTokens, marked, state.branchId, lyricIndex]);

  // Timeline reference tracks (all other branches in Focus + Context layout).
  const branches = state.branches;
  const branchTracksCacheRef = useRef<{
    branches: typeof branches;
    primaryBranchId: string | undefined;
    branchId: string;
    deps: readonly (readonly EditorLine[] | undefined)[];
    value: ReturnType<typeof buildBranchTracks>;
  } | null>(null);
  const branchTracks = useMemo(() => {
    const others = (branches ?? []).filter((b) => b.id !== state.branchId);
    const needsPrimary = others.some((b) => b.timingMode === 'followPrimary');
    const deps: (readonly EditorLine[] | undefined)[] = others.map((b) => state.linesByBranch[b.id]);
    if (needsPrimary && state.primaryBranchId) deps.push(state.linesByBranch[state.primaryBranchId]);
    const prev = branchTracksCacheRef.current;
    if (
      prev &&
      prev.branches === branches &&
      prev.primaryBranchId === state.primaryBranchId &&
      prev.branchId === state.branchId &&
      prev.deps.length === deps.length &&
      prev.deps.every((d, i) => d === deps[i])
    ) {
      return prev.value;
    }
    const value = buildBranchTracks({
      branches,
      primaryBranchId: state.primaryBranchId,
      activeBranchId: state.branchId,
      linesByBranch: state.linesByBranch,
    });
    branchTracksCacheRef.current = { branches, primaryBranchId: state.primaryBranchId, branchId: state.branchId, deps, value };
    return value;
  }, [branches, state.primaryBranchId, state.branchId, state.linesByBranch]);
  const follows = useMemo(
    () => followSpans(branches?.find((b) => b.id === state.branchId), state.lines, state.primaryBranchId ? (state.linesByBranch[state.primaryBranchId] ?? []) : []),
    [branches, state.branchId, state.lines, state.primaryBranchId, state.linesByBranch],
  );

  // Select first line & first content beat on initial load.
  useEffect(() => {
    if (!state.selection && state.lines[0]) {
      session.select(firstBeatSelectionForLine(state.lines[0]));
    } else if (mode === 'timing' && state.selection && selectedLine) {
      const beat = timingSelection(selectedLine, state.selection);
      if (beat.segmentId !== state.selection.segmentId) session.select(beat);
    }
  }, [session, state.selection, state.lines, selectedLine, mode]);

  // Loop current line when toggle is enabled.
  useEffect(() => {
    if (!audio) return;
    audio.setLoop(loopLine && selectedLine && isTimed(selectedLine) ? { startUs: selectedLine.startUs, endUs: selectedLine.endUs } : undefined);
  }, [audio, loopLine, selectedLine]);

  const findStageToken = useCallback((lineId: string, tokenId: string) =>
    stageRootRef.current?.querySelector<HTMLElement>(
      `[data-stage-line="${CSS.escape(lineId)}"] [data-token-id="${CSS.escape(tokenId)}"]`,
    ) ?? null, []);

  // Open F2 inline ruby popover anchored to a specific token element.
  const openRubyPopover = useCallback(
    (lineId: string, tokenId: string, element: HTMLElement | null) => {
      if (prefs.pauseOnRubyPopover && audio?.playing) {
        audio.pause();
      }
      const el = element ?? findStageToken(lineId, tokenId);
      setRubyAnchor({ lineId, tokenId, element: el });
    },
    [audio, prefs.pauseOnRubyPopover, findStageToken],
  );

  // Commit non-destructive ruby segments via Phase 1 lyrics.setRubySegments.
  const commitRubySegments = useCallback(
    async (line: EditorLine, token: EditorToken, segments: string[]) => {
      if (session.supportsCommand('lyrics.setRubySegments')) {
        await session.command({
          type: 'lyrics.setRubySegments',
          target: { branchId: line.branchId, lineId: line.id, tokenId: token.id },
          segments,
        });
      } else if (session.supportsCommand('lyrics.setRubyText')) {
        await session.command({
          type: 'lyrics.setRubyText',
          target: { branchId: line.branchId, lineId: line.id, tokenId: token.id },
          text: segments.join(''),
        });
      }
    },
    [session],
  );

  // Navigate to adjacent content token from inside RubyInlinePopover.
  const navigateRubyPopover = useCallback(
    (delta: -1 | 1) => {
      const currentSel = rubyAnchor ? { lineId: rubyAnchor.lineId, tokenId: rubyAnchor.tokenId } : session.state.selection;
      const next = stepContentToken(session.state.lines, currentSel, delta);
      if (!next?.tokenId) return;
      session.select(next);
      requestAnimationFrame(() => {
        const el = findStageToken(next.lineId, next.tokenId!);
        setRubyAnchor({ lineId: next.lineId, tokenId: next.tokenId!, element: el });
      });
    },
    [rubyAnchor, session, findStageToken],
  );

  const jumpToUnannotated = useCallback(
    (spots: readonly UnannotatedSpot[], explicitIndex?: number) => {
      if (spots.length === 0) return;
      const idx = explicitIndex !== undefined ? explicitIndex % spots.length : unannotatedIdxRef.current % spots.length;
      unannotatedIdxRef.current = (idx + 1) % spots.length;
      const spot = spots[idx]!;
      clearOpenBeat();
      const line = session.state.lines.find((l) => l.id === spot.lineId);
      const tokenId = spot.tokenId ?? line?.tokens.find((t) => t.text.includes(spot.surface))?.id;
      const sel: Selection = tokenId ? { lineId: spot.lineId, tokenId } : { lineId: spot.lineId };
      session.select(mode === 'timing' && line ? timingSelection(line, sel) : sel);
      const reasonText =
        spot.reason === 'simplified'
          ? '疑似简体汉字，建议改为日语汉字或按 F2 补注'
          : spot.reason === 'timed-mismatch'
            ? '该行已有计时且词元边界不同，按 F2 手动补注'
            : '词典未收录或有多种读法，按 F2 手动补注';
      toast(`第 ${spot.lineIndex + 1} 行「${spot.surface}」：${reasonText}`);
    },
    [clearOpenBeat, mode, session],
  );

  const overridesForLine = useCallback(
    (branchId: string, lineId: string): Language[] => [
      languages[`line:${branchId}:${lineId}`] ?? 'auto',
      languages[`branch:${branchId}`] ?? 'auto',
      languages.project ?? 'auto',
    ],
    [languages],
  );

  const analyzeLinesLanguageForRun = useCallback(
    (run: AnalysisRun, targetLines: readonly EditorLine[], dictionary: ReturnType<typeof loadUserDictionary>): LineLanguageAnalysis[] => {
      const branchLines = session.state.lines;
      const indexById = new Map(branchLines.map((l, idx) => [l.id, idx]));
      const context = session.state.branches?.find((b) => b.id === run.branch)?.language ?? '';
      return targetLines.map((line) => {
        const idx = indexById.get(line.id) ?? -1;
        return analyzeLineLanguage(line.text, {
          overrides: overridesForLine(run.branch, line.id),
          branchLanguage: context,
          neighborTexts: neighborTextsForLine(branchLines, idx),
          userDictionary: dictionary,
        });
      });
    },
    [overridesForLine, session],
  );

  const restoreAnalyzedLines = (
    targetLines: readonly EditorLine[],
    analyses: readonly LineLanguageAnalysis[],
    analyzed: Awaited<ReturnType<typeof defaultJapaneseFuriganaService.analyzeLinesDetailed>>,
  ) => {
    const restored = analyzed.map((entry, i) =>
      restoreMaskedAnalysis(targetLines[i]!.text, analyses[i]!.maskedText, entry, analyses[i]!.maskedRanges),
    );
    return {
      spans: restored.map((r) => r.spans),
      morphemeSurfaces: restored.map((r) => r.morphemeSurfaces),
      morphemes: restored.map((r) => r.morphemes),
    };
  };

  const formatMissingDictReason = (missing: readonly DictionaryKind[]) => {
    if (missing.includes('japanese') && missing.includes('english')) {
      return '当前混合歌词需要两项离线词典：NAIST-jdic（日语注音与词界分析，约 14~16 MB）与 CMUdict（英文音节切分，约 3.5 MB）。安装完成后即可继续处理。';
    }
    if (missing.includes('english')) {
      return '英文按音节切分需要 CMUdict（约 3.5 MB）。当前歌词未改动，安装完成后即可继续处理。';
    }
    return '日语注音与词界分析需要离线词典 NAIST-jdic（约 14~16 MB），下载或导入后即可继续处理。';
  };

  const promptConflictOverwrite = useCallback(
    (conflicts: readonly RubyConflict[], onConfirm: () => void) => {
      const previewLines = conflicts.slice(0, 6).map(
        (c) => `第 ${c.lineIndex + 1} 行「${c.surface}」：现有 ${c.existing.join('・')} → 建议 ${c.proposed.join('・')}`,
      );
      if (conflicts.length > 6) previewLines.push(`…其余 ${conflicts.length - 6} 处`);
      void confirmAction({
        headline: `发现 ${conflicts.length} 处已有不同读音`,
        description: `为保护已有读音，默认已保留原注音。确认后将按新方案替换以下冲突项（已计时注音仍会保留）：\n${previewLines.join('\n')}`,
        confirmText: '替换冲突读音',
      }).then((ok) => {
        if (ok) onConfirm();
      });
    },
    [],
  );

  const runSmartSplit = useCallback(
    async (scope: 'line' | 'branch') => {
      if (furiganaLock.current) return;
      furiganaLock.current = true;
      setFuriganaBusy(true);
      try {
        if (session.state.linesRevision !== session.latestRevision) await session.refresh();
        const run = new AnalysisRun(session, scope);
        if (run.allLines.length === 0) {
          toast('没有可处理的歌词行');
          return;
        }
        const dictionary = loadUserDictionary();
        const branchContext = session.state.branches?.find((b) => b.id === run.branch)?.language ?? '';
        const untimedAnalyses = analyzeLinesLanguageForRun(run, run.lines, dictionary);
        const untimedMasked = untimedAnalyses.map((a) => a.maskedText);
        const needEng = run.lines.some((line, i) =>
          detectLineDictionaryNeeds(line.text, false, 'split', prefs, untimedMasked[i]!, dictionary, untimedAnalyses[i]).needsEnglish,
        );
        const dict = needEng ? await getEnglish() : undefined;
        setEnglishDictReady(!!dict || (await getEnglish().then((d) => !!d).catch(() => false)));
        if (needEng && !dict) {
          const targetLine = scope === 'line' ? run.allLines[0] : undefined;
          setPendingAction({
            kind: 'split',
            scope,
            branchId: run.branch,
            ...(targetLine ? { lineId: targetLine.id, lineText: targetLine.text } : {}),
            revision: session.latestRevision,
            requiredDicts: ['english'],
          });
          setEnglishPrompt(true);
          setDictPromptReason(formatMissingDictReason(['english']));
          setDictDialogOpen(true);
          return;
        }
        const englishSplitter = dict
          ? (word: string, existingParts?: readonly string[]) =>
              splitPronunciation(word, dict, existingParts ? { existingParts } : undefined)
          : undefined;
        // When NAIST-jdic is installed, use morpheme boundaries so kana splitting never glues across words.
        let morphemesByLineId: Map<string, readonly string[]> | undefined;
        let morphemeInfosByLineId: Map<string, readonly MorphemeBoundaryInfo[]> | undefined;
        const wantsMorphemes = run.lines.some((line, i) =>
          detectLineDictionaryNeeds(line.text, false, 'split', prefs, untimedMasked[i]!, dictionary, untimedAnalyses[i]).wantsJapaneseMorphemes,
        );
        const status = await defaultJapaneseDictStore.getStatus();
        setDictStatus(status);
        if (wantsMorphemes && status.installed) {
          const analyzed = await defaultJapaneseFuriganaService.analyzeLinesDetailed(untimedMasked, {
            singing: prefs.singing,
            userDictionary: dictionary,
            maskedRangesPerLine: untimedAnalyses.map((a) => a.maskedRanges),
          });
          const restored = restoreAnalyzedLines(run.lines, untimedAnalyses, analyzed);
          morphemesByLineId = new Map();
          morphemeInfosByLineId = new Map();
          run.lines.forEach((line, i) => {
            const surfaces = restored.morphemeSurfaces[i];
            if (surfaces) morphemesByLineId!.set(line.id, surfaces);
            const infos = restored.morphemes[i];
            if (infos) morphemeInfosByLineId!.set(line.id, infos);
          });
        }
        const branchLines = session.state.lines;
        const lineIndexById = new Map(branchLines.map((l, idx) => [l.id, idx]));
        const edits: ProjectEditCommand[] = [];
        let engSplit = 0;
        let engPreserved = 0;
        let engPending = 0;
        for (const line of run.lines) {
          const lineIndex = lineIndexById.get(line.id) ?? 0;
          const morphemeSurfaces = morphemesByLineId?.get(line.id);
          const morphemes = morphemeInfosByLineId?.get(line.id);
          const plan = planLinePhonetics({
            line,
            lineIndex,
            action: 'split',
            prefs,
            overrides: overridesForLine(run.branch, line.id),
            branchLanguage: branchContext,
            neighborTexts: neighborTextsForLine(branchLines, lineIndex),
            userDictionary: dictionary,
            dictAvailability: { japanese: status.installed, english: !!dict },
            ...(morphemeSurfaces ? { morphemeSurfaces } : {}),
            ...(morphemes ? { morphemes } : {}),
            ...(dict ? { englishDict: dict } : englishSplitter ? { englishSplitter } : {}),
            revision: session.latestRevision,
          });
          engSplit += plan.stats.english.splitWords;
          engPreserved += plan.stats.english.preservedWords;
          engPending += plan.stats.english.pendingWords;
          if (plan.resplitSegments) {
            edits.push({
              type: 'lyrics.resplitLine',
              target: { branchId: run.branch, lineId: line.id },
              segments: plan.resplitSegments,
              estimateTimes: false,
            });
          }
        }
        const done = await run.write(edits);
        const engNote =
          prefs.englishSyllables && (engSplit || engPreserved || engPending)
            ? `（英文切分 ${engSplit}、保留 ${engPreserved}${engPending ? `、待确认 ${engPending}` : ''} 词）`
            : '';
        toast(
          done > 0
            ? `已切分 ${done} 行${run.skipped > 0 ? `，跳过已计时 ${run.skipped} 行` : ''}${done < edits.length ? '，未完成部分请核对' : ''}${engNote}`
            : run.skipped > 0
              ? `未改动，跳过已计时 ${run.skipped} 行${engNote}`
              : `切分已是最新，无需改动${engNote}`,
        );
      } catch (err) {
        session.notify({ level: 'warning', message: String(err) });
      } finally {
        furiganaLock.current = false;
        setFuriganaBusy(false);
      }
    },
    [analyzeLinesLanguageForRun, overridesForLine, prefs, session],
  );

  // Unified one-click「切分并注音」and「仅注音」pipeline (shares planner.ts with PhoneticsPopover preview).
  const runPhoneticsPipeline = useCallback(
    async (kind: 'prepare' | 'furigana', scope: 'line' | 'branch', overwriteConflicts = false) => {
      if (furiganaLock.current) return;
      furiganaLock.current = true;
      setFuriganaBusy(true);
      try {
        if (session.state.linesRevision !== session.latestRevision) await session.refresh();
        const run = new AnalysisRun(session, scope);
        if (run.allLines.length === 0) {
          toast('没有可处理的歌词行');
          return;
        }

        const dictionary = loadUserDictionary();
        const branchLines = session.state.lines;
        const branchContext = session.state.branches?.find((b) => b.id === run.branch)?.language ?? '';
        const untimedAnalyses = analyzeLinesLanguageForRun(run, run.lines, dictionary);
        const timedAnalyses = analyzeLinesLanguageForRun(run, run.timedLines, dictionary);
        const untimedTexts = untimedAnalyses.map((a) => a.maskedText);
        const timedTexts = timedAnalyses.map((a) => a.maskedText);
        const allTexts = [...untimedTexts, ...timedTexts];

        const needEng = run.lines.some((line, i) =>
          detectLineDictionaryNeeds(line.text, false, kind, prefs, untimedTexts[i]!, dictionary, untimedAnalyses[i]).needsEnglish,
        );
        const needJa =
          run.lines.some((line, i) =>
            detectLineDictionaryNeeds(line.text, false, kind, prefs, untimedTexts[i]!, dictionary, untimedAnalyses[i]).needsJapanese,
          ) ||
          run.timedLines.some((line, i) =>
            detectLineDictionaryNeeds(line.text, true, kind, prefs, timedTexts[i]!, dictionary, timedAnalyses[i]).needsJapanese,
          );

        const [englishDict, status] = await Promise.all([
          needEng ? getEnglish() : getEnglish().catch(() => undefined),
          defaultJapaneseDictStore.getStatus(),
        ]);
        setDictStatus(status);
        setEnglishDictReady(!!englishDict);

        const ambiguousOnlyCount =
          untimedAnalyses.filter((a) => a.hasAmbiguousHan).length +
          timedAnalyses.filter((a) => a.hasAmbiguousHan).length;

        if (kind === 'furigana' && !needJa) {
          toast(
            ambiguousOnlyCount > 0
              ? `存在 ${ambiguousOnlyCount} 行待确认语言汉字，请先在语言覆盖中确认后再注音`
              : `无可注音的日语汉字${run.skipped > 0 ? `（含已计时 ${run.skipped} 行）` : ''}`,
          );
          return;
        }

        const missingDicts: DictionaryKind[] = [];
        if (needJa && !status.installed) missingDicts.push('japanese');
        if (needEng && !englishDict) missingDicts.push('english');

        if (missingDicts.length > 0) {
          const targetLine = scope === 'line' ? run.allLines[0] : undefined;
          setPendingAction({
            kind,
            scope,
            branchId: run.branch,
            ...(targetLine ? { lineId: targetLine.id, lineText: targetLine.text } : {}),
            revision: session.latestRevision,
            requiredDicts: missingDicts,
          });
          setEnglishPrompt(missingDicts.length === 1 && missingDicts[0] === 'english');
          setDictPromptReason(formatMissingDictReason(missingDicts));
          setDictDialogOpen(true);
          return;
        }

        const englishSplitter =
          kind === 'prepare' && prefs.englishSyllables && englishDict
            ? (word: string, existingParts?: readonly string[]) =>
                splitPronunciation(word, englishDict, {
                  ...(existingParts ? { existingParts } : {}),
                  overwriteExisting: overwriteConflicts,
                })
            : undefined;

        const lineIndexById = new Map(branchLines.map((l, idx) => [l.id, idx]));

        // Pure kana / English song in prepare mode when NAIST-jdic is not installed: run shared planner directly.
        if (kind === 'prepare' && !status.installed) {
          const edits: ProjectEditCommand[] = [];
          for (const line of run.lines) {
            const lineIndex = lineIndexById.get(line.id) ?? 0;
            const plan = planLinePhonetics({
              line,
              lineIndex,
              action: 'prepare',
              prefs,
              overrides: overridesForLine(run.branch, line.id),
              branchLanguage: branchContext,
              neighborTexts: neighborTextsForLine(branchLines, lineIndex),
              userDictionary: dictionary,
              dictAvailability: { japanese: false, english: !!englishDict },
              ...(englishDict && kind === 'prepare' ? { englishDict } : englishSplitter ? { englishSplitter } : {}),
              overwriteConflicts,
              revision: session.latestRevision,
            });
            if (plan.resplitSegments) {
              edits.push({
                type: 'lyrics.resplitLine',
                target: { branchId: run.branch, lineId: line.id },
                segments: plan.resplitSegments,
                estimateTimes: false,
              });
            }
          }
          const done = await run.write(edits);
          setUnannotatedSpots([]);
          toast(
            done > 0
              ? `已切分 ${done} 行${run.skipped > 0 ? `，跳过已计时 ${run.skipped} 行` : ''}${ambiguousOnlyCount > 0 ? `（另有 ${ambiguousOnlyCount} 行待确认语言）` : ''}`
              : ambiguousOnlyCount > 0
                ? `未改动（${ambiguousOnlyCount} 行待确认语言，请先确认语言覆盖）`
                : '切分已是最新，无需改动',
          );
          return;
        }

        const analyzedAll = await defaultJapaneseFuriganaService.analyzeLinesDetailed(allTexts, {
          singing: prefs.singing,
          userDictionary: dictionary,
          maskedRangesPerLine: [...untimedAnalyses, ...timedAnalyses].map((a) => a.maskedRanges),
        });
        const untimedRestored = restoreAnalyzedLines(run.lines, untimedAnalyses, analyzedAll.slice(0, run.lines.length));
        const timedRestored = restoreAnalyzedLines(run.timedLines, timedAnalyses, analyzedAll.slice(run.lines.length));

        const linePlans = new Map<string, LinePhoneticsPlan>();
        run.lines.forEach((line, i) => {
          const lineIndex = lineIndexById.get(line.id) ?? i;
          linePlans.set(
            line.id,
            planLinePhonetics({
              line,
              lineIndex,
              action: kind,
              prefs,
              overrides: overridesForLine(run.branch, line.id),
              branchLanguage: branchContext,
              neighborTexts: neighborTextsForLine(branchLines, lineIndex),
              userDictionary: dictionary,
              dictAvailability: { japanese: status.installed, english: !!englishDict },
              furiganaSpans: untimedRestored.spans[i] ?? [],
              ...(untimedRestored.morphemeSurfaces[i] ? { morphemeSurfaces: untimedRestored.morphemeSurfaces[i] } : {}),
              ...(untimedRestored.morphemes[i] ? { morphemes: untimedRestored.morphemes[i] } : {}),
              ...(englishDict && kind === 'prepare' ? { englishDict } : englishSplitter ? { englishSplitter } : {}),
              overwriteConflicts,
              revision: session.latestRevision,
            }),
          );
        });
        run.timedLines.forEach((line, i) => {
          const lineIndex = lineIndexById.get(line.id) ?? i;
          linePlans.set(
            line.id,
            planLinePhonetics({
              line,
              lineIndex,
              action: kind,
              prefs,
              overrides: overridesForLine(run.branch, line.id),
              branchLanguage: branchContext,
              neighborTexts: neighborTextsForLine(branchLines, lineIndex),
              userDictionary: dictionary,
              dictAvailability: { japanese: status.installed, english: !!englishDict },
              furiganaSpans: timedRestored.spans[i] ?? [],
              overwriteConflicts,
              revision: session.latestRevision,
            }),
          );
        });

        const report = await annotateDetailed(run, untimedRestored.spans, {
          ...(kind === 'prepare'
            ? {
                prepare: {
                  prefs,
                  ...(englishSplitter ? { english: englishSplitter } : {}),
                  morphemeSurfaces: untimedRestored.morphemeSurfaces,
                },
              }
            : {}),
          ...(run.timedLines.length > 0 ? { timedSpans: timedRestored.spans } : {}),
          overwriteConflicts,
          linePlans,
        });

        setUnannotatedSpots(report.unannotatedSpots);
        unannotatedIdxRef.current = 0;

        const replaceableConflicts = report.conflicts.filter((c) => c.reason !== 'timed-ruby');
        if (replaceableConflicts.length > 0 && !overwriteConflicts) {
          toast(report.summary, {
            label: '查看冲突',
            run: () => promptConflictOverwrite(replaceableConflicts, () => void runPhoneticsPipeline(kind, scope, true)),
          });
        } else if (report.unannotatedSpots.length > 0) {
          toast(`${report.summary}（另有 ${report.unannotatedSpots.length} 处汉字未注音）`, {
            label: '定位未注音',
            run: () => jumpToUnannotated(report.unannotatedSpots, 0),
          });
        } else {
          toast(report.summary);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        session.notify({ level: 'error', message: `${kind === 'prepare' ? '切分并注音' : '日语自动注音'}失败：${message}` });
      } finally {
        furiganaLock.current = false;
        setFuriganaBusy(false);
      }
    },
    [analyzeLinesLanguageForRun, jumpToUnannotated, overridesForLine, prefs, promptConflictOverwrite, session],
  );

  const runPrepare = useCallback((scope: 'line' | 'branch') => runPhoneticsPipeline('prepare', scope), [runPhoneticsPipeline]);
  const runAutoFurigana = useCallback((scope: 'line' | 'branch') => runPhoneticsPipeline('furigana', scope), [runPhoneticsPipeline]);

  // Fill missing content token times on selected line evenly within untimed gaps.
  const handleFillMissingTimes = useCallback(async () => {
    if (!selectedLine || !isTimed(selectedLine) || !session.supportsCommand('lyrics.setTokenTimes')) return;
    const contentTokens = selectedLine.tokens.filter(isContentToken);
    if (contentTokens.length === 0) return;

    const changes: TokenTimeChange[] = [];
    let i = 0;
    while (i < contentTokens.length) {
      if (isTimed(contentTokens[i]!)) {
        i++;
        continue;
      }
      const runStart = i;
      while (i < contentTokens.length && !isTimed(contentTokens[i]!)) i++;
      const runEnd = i;
      const prevTok = runStart > 0 ? contentTokens[runStart - 1] : undefined;
      const nextTok = runEnd < contentTokens.length ? contentTokens[runEnd] : undefined;
      const gapStartUs: number = prevTok && isTimed(prevTok) ? prevTok.endUs : selectedLine.startUs;
      const gapEndUs: number = nextTok && isTimed(nextTok) ? nextTok.startUs : selectedLine.endUs;
      if (gapEndUs <= gapStartUs) continue;

      const weights = contentTokens.slice(runStart, runEnd).map((t) => Math.max(1, graphemes(t.text).length));
      const totalWeight = weights.reduce((a, b) => a + b, 0);
      let cursorUs = gapStartUs;
      let acc = 0;
      for (let k = 0; k < weights.length; k++) {
        const tok = contentTokens[runStart + k]!;
        acc += weights[k]!;
        const nextUs = k === weights.length - 1 ? gapEndUs : Math.round(gapStartUs + ((gapEndUs - gapStartUs) * acc) / totalWeight);
        if (nextUs > cursorUs) {
          changes.push({
            target: { branchId: selectedLine.branchId, lineId: selectedLine.id, tokenId: tok.id },
            startUs: toMicros(cursorUs),
            endUs: toMicros(nextUs),
          });
          cursorUs = nextUs;
        }
      }
    }

    if (changes.length === 0) {
      toast('本行词元都已有时间');
      return;
    }
    const res = await session.command({ type: 'lyrics.setTokenTimes', changes });
    if (res?.changed) toast(`已补全 ${changes.length} 个词元时间`, { label: '撤销', run: props.onUndo });
  }, [selectedLine, session, props.onUndo]);

  const handleClearLineTiming = useCallback(
    async (line: EditorLine, keepLineTime: boolean) => {
      const lineNum = session.state.lines.findIndex((l) => l.id === line.id) + 1;
      clearOpenBeat();
      recorder.reset();

      if (session.supportsCommand('lyrics.clearLineTiming')) {
        const res = await session.command({
          type: 'lyrics.clearLineTiming',
          target: { branchId: line.branchId, lineId: line.id },
          ...(keepLineTime ? { keepLineTime: true } : {}),
        });
        if (res?.changed) {
          session.select(firstBeatSelectionForLine(line));
          toast(
            keepLineTime
              ? `已清除第 ${lineNum || ''} 行逐字时间`
              : `已清除第 ${lineNum || ''} 行全部时间`,
            { label: '撤销', run: props.onUndo },
          );
        }
        return;
      }

      if (!session.supportsCommand('lyrics.clearTokenTime')) return;
      const edits: ProjectEditCommand[] = line.tokens
        .filter((t) => t.startUs !== undefined)
        .map((t) => ({ type: 'lyrics.clearTokenTime', target: { branchId: line.branchId, lineId: line.id, tokenId: t.id } }));
      if (edits.length === 0) return;
      const res = await session.applyEdits(edits);
      if (res.applied > 0) {
        session.select(firstBeatSelectionForLine(line));
        toast(`已清除本行 ${res.applied} 个词元时间`, { label: '撤销', run: props.onUndo });
      }
    },
    [session, clearOpenBeat, props.onUndo],
  );

  const handleClearBranchTiming = useCallback(async () => {
    if (!session.supportsCommand('lyrics.clearBranchTiming')) return;
    const lines = session.state.lines;
    const timedCount = lines.filter(lineHasAnyTiming).length;
    if (timedCount === 0) return;

    const branchId = session.state.branchId;
    const branchName = session.state.branches?.find((b) => b.id === branchId)?.name ?? '当前来源';
    const orchProgram = props.orchestration?.state$.get().model?.programs.find((p) => p.branchId === branchId);
    const clipCount = orchProgram?.clips?.length ?? 0;
    const leadInCount = orchProgram?.leadIns?.length ?? 0;
    const extraNotes: string[] = [];
    if (clipCount > 0) extraNotes.push(`${clipCount} 个编排片段`);
    if (leadInCount > 0) extraNotes.push(`${leadInCount} 个前奏提示`);
    const presentationNote =
      extraNotes.length > 0 ? `依赖行时间的${extraNotes.join('和')}也会解除绑定。` : '';

    const ok = await confirmAction({
      headline: `清除「${branchName}」全部时间戳？`,
      description: `清除 ${timedCount} 行的行时间、逐字时间和注音拍时间，文本、分段与注音保留。${presentationNote}可一次撤销。`,
      confirmText: '清除全部时间',
      danger: true,
    });
    if (!ok) return;

    clearOpenBeat();
    recorder.reset();
    const res = await session.command({ type: 'lyrics.clearBranchTiming', branchId });
    if (res?.changed) {
      if (lines[0]) session.select(firstBeatSelectionForLine(lines[0]));
      toast(`已清除「${branchName}」全部时间`, { label: '撤销', run: props.onUndo });
    }
  }, [session, props.orchestration, clearOpenBeat, props.onUndo]);

  // Mode M1 global keyboard state machine.
  useLyricsKeymap({
    clearRange: () => markLines(new Set()),
    marked,
    editTokens,
    performerScopes,
    feedback,
    session,
    audio,
    mode,
    prefs,
    recorder,
    clearOpenBeat,
    openRubyPopover,
    onInlineEditLine: setInlineEditingLineId,
    onOpenStageMenu: () => openStageMenuRef.current?.() ?? false,
    onClearLineTiming: handleClearLineTiming,
    onUndo: props.onUndo,
    onRedo: props.onRedo,
    onSave: props.onSave,
  });

  // Timeline callbacks.
  const commitTokens = useCallback(
    (edits: TokenTimeEdit[]) => {
      const branchOf = (lineId: string) => session.state.lines.find((l) => l.id === lineId)?.branchId ?? session.state.branchId;
      void session.command({
        type: 'lyrics.setTokenTimes',
        changes: edits.map((e) => ({
          target: { branchId: branchOf(e.lineId), lineId: e.lineId, tokenId: e.tokenId },
          startUs: toMicros(e.startUs),
          endUs: toMicros(e.endUs),
        })),
      });
    },
    [session],
  );

  const commitLine = useCallback(
    (lineId: string, startUs: number, endUs: number) => {
      const line = session.state.lines.find((l) => l.id === lineId);
      if (!line) return;
      void session.command({ type: 'lyrics.setTimeRange', target: { branchId: line.branchId, lineId }, startUs: toMicros(startUs), endUs: toMicros(endUs) });
    },
    [session],
  );

  const shiftLine = useCallback(
    (lineId: string, deltaUs: number) => {
      if (deltaUs === 0) return;
      const line = session.state.lines.find((l) => l.id === lineId);
      if (!line) return;
      void session.command({ type: 'lyrics.shiftLine', target: { branchId: line.branchId, lineId }, deltaUs: toMicros(deltaUs) });
    },
    [session],
  );

  const commitRuby = useCallback(
    (edits: RubyTimeEdit[]) => {
      const branchOf = (lineId: string) => session.state.lines.find((l) => l.id === lineId)?.branchId ?? session.state.branchId;
      void session.command({
        type: 'lyrics.setRubySegmentTimes',
        changes: edits.map((e) => ({
          target: { branchId: branchOf(e.lineId), lineId: e.lineId, tokenId: e.tokenId, rubyId: e.rubyId, segmentId: e.segmentId },
          startUs: toMicros(e.startUs),
          endUs: toMicros(e.endUs),
        })),
      });
    },
    [session],
  );

  const commitBranchLine = useCallback(
    (branchId: string, lineId: string, startUs: number, endUs: number) =>
      void session.command({ type: 'lyrics.setTimeRange', target: { branchId, lineId }, startUs: toMicros(startUs), endUs: toMicros(endUs) }),
    [session],
  );

  const commitBranchTokens = useCallback(
    (branchId: string, edits: TokenTimeEdit[]) => {
      void session.command({
        type: 'lyrics.setTokenTimes',
        changes: edits.map((e) => ({
          target: { branchId, lineId: e.lineId, tokenId: e.tokenId },
          startUs: toMicros(e.startUs),
          endUs: toMicros(e.endUs),
        })),
      });
    },
    [session],
  );

  const commitBranchRuby = useCallback(
    (branchId: string, edits: RubyTimeEdit[]) => {
      void session.command({
        type: 'lyrics.setRubySegmentTimes',
        changes: edits.map((e) => ({
          target: { branchId, lineId: e.lineId, tokenId: e.tokenId, rubyId: e.rubyId, segmentId: e.segmentId },
          startUs: toMicros(e.startUs),
          endUs: toMicros(e.endUs),
        })),
      });
    },
    [session],
  );

  const shiftBranchLine = useCallback(
    (branchId: string, lineId: string, deltaUs: number) => {
      if (deltaUs === 0) return;
      void session.command({ type: 'lyrics.shiftLine', target: { branchId, lineId }, deltaUs: toMicros(deltaUs) });
    },
    [session],
  );

  const openBranch = useCallback(
    (branchId: string) => {
      session.selectBranch(branchId);
    },
    [session],
  );

  const openBranchLine = useCallback(
    (branchId: string, lineId: string) => {
      session.selectBranch(branchId);
      session.select({ lineId });
    },
    [session],
  );

  const select = useCallback(
    (selection: Selection) => {
      clearOpenBeat();
      const line = session.state.lines.find(l => l.id === selection.lineId);
      session.select(mode === 'timing' && line ? timingSelection(line, selection) : selection);
    },
    [session, clearOpenBeat, mode],
  );

  // Stable callbacks to preserve child memo boundaries on high-frequency selection/beat updates.
  const selectedLineRef = useRef(selectedLine);
  selectedLineRef.current = selectedLine;
  const markedRef = useRef(marked);
  markedRef.current = marked;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const activeUnannotatedRef = useRef(activeUnannotatedSpots);
  activeUnannotatedRef.current = activeUnannotatedSpots;

  const handleOpenLineRuby = useCallback(
    (lineId: string, tokenId: string) => {
      const element = findStageToken(lineId, tokenId);
      element?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      openRubyPopover(lineId, tokenId, element);
    },
    [findStageToken, openRubyPopover],
  );
  const handleClearBranchTimingClick = useCallback(() => void handleClearBranchTiming(), [handleClearBranchTiming]);
  const handleClosePerformerEntry = useCallback(() => setPerformerEntry(null), []);
  const handlePrepare = useCallback((scope: 'line' | 'branch') => void runPrepare(scope), [runPrepare]);
  const handleSplit = useCallback((scope: 'line' | 'branch') => void runSmartSplit(scope), [runSmartSplit]);
  const handleAutoFurigana = useCallback((scope: 'line' | 'branch') => void runAutoFurigana(scope), [runAutoFurigana]);
  const handleJumpNextUnannotated = useCallback(() => jumpToUnannotated(activeUnannotatedRef.current), [jumpToUnannotated]);
  const handleDismissUnannotated = useCallback(() => setUnannotatedSpots([]), []);
  const handleOpenDictManager = useCallback(() => {
    setPendingAction(null);
    setDictPromptReason(undefined);
    setDictDialogOpen(true);
  }, []);
  const handleDictStatusChange = useCallback((next: DictCacheStatus) => {
    setDictStatus((prev) => {
      const changed =
        prev.installed !== next.installed ||
        prev.backend !== next.backend ||
        prev.version !== next.version ||
        prev.totalBytes !== next.totalBytes;
      if (changed) setDictRevision((v) => v + 1);
      return changed ? next : prev;
    });
  }, []);
  const handleEnglishStatusChange = useCallback((ready: boolean) => {
    setEnglishDictReady((prev) => {
      if (prev !== ready) setDictRevision((v) => v + 1);
      return ready;
    });
  }, []);
  const handleUserDictChange = useCallback(() => {
    setDictRevision((v) => v + 1);
  }, []);
  const handleResplitLine = useCallback(() => {
    const line = selectedLineRef.current;
    if (line) actions.run('resplit', line);
  }, [actions]);
  const handleResplitBranch = useCallback(() => setResplitBranchOpen(true), []);
  const handleFillMissingTimesClick = useCallback(() => void handleFillMissingTimes(), [handleFillMissingTimes]);
  const handleClearLineTokenTimesOnly = useCallback(() => {
    const line = selectedLineRef.current;
    if (line) void handleClearLineTiming(line, true);
  }, [handleClearLineTiming]);
  const handleClearSelectedLineTiming = useCallback(() => {
    const line = selectedLineRef.current;
    if (line) void handleClearLineTiming(line, false);
  }, [handleClearLineTiming]);
  const handleStageClearLineTiming = useCallback((line: EditorLine) => void handleClearLineTiming(line, false), [handleClearLineTiming]);
  const handleTimelineSelect = useCallback(
    (selection: Selection, { additive }: { additive: boolean }) => {
      if (additive) {
        const curMarked = markedRef.current;
        const curSel = session.state.selection;
        const next = new Set(curMarked.size ? curMarked : curSel ? [curSel.lineId] : []);
        if (next.has(selection.lineId)) next.delete(selection.lineId);
        else next.add(selection.lineId);
        markLines(next);
        if (modeRef.current !== 'edit' && next.size === 1) select({ lineId: [...next][0]! });
      } else {
        setMarked((prev) => (prev.size ? new Set() : prev));
        setEditTokens((prev) => (prev ? null : prev));
        select(selection);
      }
    },
    [session, markLines, select],
  );
  const loopAvailable = !!selectedLine && isTimed(selectedLine);
  const transportNode = useMemo(
    () =>
      audio ? (
        <Transport
          audio={audio}
          loopLine={loopLine}
          onLoopLine={setLoopLine}
          loopAvailable={loopAvailable}
          help="Space 播放/暂停 · Q/W 调速 · Z/X 快退/快进 · 滚轮缩放波形"
        />
      ) : null,
    [audio, loopLine, loopAvailable],
  );
  const supportsShiftLine = session.supportsCommand('lyrics.shiftLine');
  const supportsRubySegmentTimes = session.supportsCommand('lyrics.setRubySegmentTimes');

  // Resolve popover target line & token.
  const rubyLine = rubyAnchor ? state.lines.find((l) => l.id === rubyAnchor.lineId) : undefined;
  const rubyToken = rubyAnchor && rubyLine ? rubyLine.tokens.find((t) => t.id === rubyAnchor.tokenId) : undefined;

  return (
    <WorkLayout
      page="lyrics"
      className="workspace"
      stage="center"
      left={{
        label: '歌词行',
        content: (
          <LinePane
            marked={marked}
            setMarked={markLines}
            performerMarkers={performerMarkers}
            openPerformers={setPerformerEntry}
            library={props.library}
            session={session}
            state={paneDocState}
            selectedLineId={state.selection?.lineId}
            mode={mode}
            onUndo={props.onUndo}
            actions={actions}
            onOpenLineRuby={handleOpenLineRuby}
            appearance={props.appearance}
            orchestration={props.orchestration}
            onOpenPage={props.onOpen}
            onClearBranchTiming={handleClearBranchTimingClick}
          />
        ),
      }}
      center={
        <>
          <LyricsToolbar
            performerScopes={performerScopes}
            performerEntry={performerEntry}
            closePerformerEntry={handleClosePerformerEntry}
            onUndo={props.onUndo}
            session={session}
            state={paneDocState}
            mode={mode}
            onModeChange={handleModeChange}
            selectedLine={paneSelectedLine}
            dictStatus={dictStatus}
            englishDictReady={englishDictReady}
            dictRevision={dictRevision}
            furiganaBusy={furiganaBusy}
            feedback={feedback}
            languages={languages}
            onLanguage={handleLanguageChange}
            onPrepare={handlePrepare}
            onSplit={handleSplit}
            prefs={prefs}
            onUpdatePrefs={handleUpdatePrefs}
            onAutoFurigana={handleAutoFurigana}
            unannotatedSpots={activeUnannotatedSpots}
            onJumpNextUnannotated={handleJumpNextUnannotated}
            onDismissUnannotated={handleDismissUnannotated}
            onOpenDictManager={handleOpenDictManager}
            onResplitLine={handleResplitLine}
            onResplitBranch={handleResplitBranch}
            onFillMissingTimes={handleFillMissingTimesClick}
            onClearLineTokenTimesOnly={handleClearLineTokenTimesOnly}
            onClearLineTiming={handleClearSelectedLineTiming}
            onClearBranchTiming={handleClearBranchTimingClick}
            appearance={props.appearance}
            orchestration={props.orchestration}
            onOpenPage={props.onOpen}
          />

          {mode === 'edit' && session.supports('project-sessions.performers.read') &&
            <PerformerStrip session={session} state={docState} scopes={performerScopes} onUndo={props.onUndo} />}
          {mode === 'quickEdit' ? (
            <FullTextQuickEdit
              session={session}
              branchId={state.branchId}
              lines={state.lines}
              singing={prefs.singing}
              onDone={() => handleModeChange('timing')}
              onCancel={() => handleModeChange(prevNonQuickMode)}
            />
          ) : (
            <LyricsStageCanvas
              index={lyricIndex}
              mark={markLines}
              marked={marked}
              performerMarkers={performerMarkers}
              openPerformers={setPerformerEntry}
              editTokens={editTokens}
              setEditTokens={setEditTokens}
              session={session}
              state={state}
              audio={audio}
              mode={mode}
              scrollMode={prefs.scrollMode}
              stageFontSize={prefs.stageFontSize}
              showNextBeatHint={prefs.showNextBeatHint}
              holdToClose={prefs.holdToClose}
              openBeat={openBeat}
              recovering={recovering}
              unannotatedTokenIds={unannotatedTokenIds}
              onSelect={select}
              inlineEditingLineId={inlineEditingLineId}
              onInlineEditLine={setInlineEditingLineId}
              openStageMenuRef={openStageMenuRef}
              onOpenRubyPopover={openRubyPopover}
              lineActions={actions}
              onClearLineTiming={handleStageClearLineTiming}
              stageRootRef={stageRootRef}
            />
          )}

          <RubyInlinePopover
            anchor={rubyAnchor}
            line={rubyLine}
            token={rubyToken}
            singing={prefs.singing}
            onCommit={commitRubySegments}
            onNavigateToken={navigateRubyPopover}
            onClose={() => setRubyAnchor(null)}
          />

          <DictionaryManagerDialog
            open={dictDialogOpen}
            englishPrompt={englishPrompt}
            {...(pendingAction ? { requiredDicts: pendingAction.requiredDicts } : {})}
            onClose={() => {
              setEnglishPrompt(false);
              setDictDialogOpen(false);
              setPendingAction(null);
              setDictPromptReason(undefined);
            }}
            promptReason={dictPromptReason}
            onStatusChange={handleDictStatusChange}
            onEnglishStatusChange={handleEnglishStatusChange}
            onUserDictChange={handleUserDictChange}
            onReadyAction={
              pendingAction
                ? () => {
                    const action = pendingAction;
                    setPendingAction(null);
                    const curBranch = session.state.branchId;
                    const curRev = session.latestRevision;
                    const curLineId = session.state.selection?.lineId;
                    const curLine = action.lineId ? session.state.lines.find((l) => l.id === action.lineId) : undefined;
                    const targetChanged =
                      curBranch !== action.branchId ||
                      curRev !== action.revision ||
                      (action.scope === 'line' &&
                        (curLineId !== action.lineId || !curLine || curLine.text !== action.lineText));
                    if (targetChanged) {
                      toast('目标来源或歌词行在词典准备期间已变化，已停止自动执行，请确认后再运行');
                      return;
                    }
                    if (action.kind === 'prepare') void runPrepare(action.scope);
                    else if (action.kind === 'split') void runSmartSplit(action.scope);
                    else void runAutoFurigana(action.scope);
                  }
                : undefined
            }
            readyActionLabel={
              pendingAction?.kind === 'prepare'
                ? pendingAction.scope === 'branch'
                  ? '立即切分并注音（整个来源）'
                  : '立即切分并注音（当前行）'
                : pendingAction?.kind === 'split'
                  ? '立即切分'
                  : pendingAction?.scope === 'branch'
                    ? '立即为整个来源注音'
                    : '立即为当前行注音'
            }
          />

          <ResplitBranchDialog session={session} branchId={state.branchId} open={resplitBranchOpen} onClose={() => setResplitBranchOpen(false)} />
          {dialogs}
        </>
      }
      timeline={!!audio}
      dock={
        <>
          <NoAudioBar session={session} />
          {audio && (
            <Timeline
              marked={marked.size ? marked : undefined}
              performerMarkers={performerMarkers}
              audio={audio}
              lines={state.lines}
              selection={state.selection}
              frameRate={session.frameRate}
              onSelect={handleTimelineSelect}
              onCommitTokens={commitTokens}
              onCommitLine={commitLine}
              {...(supportsShiftLine ? { onShiftLine: shiftLine, onShiftBranchLine: shiftBranchLine } : {})}
              showRuby
              {...(supportsRubySegmentTimes
                ? { onCommitRuby: commitRuby, onCommitBranchRuby: commitBranchRuby }
                : {})}
              branchTracks={branchTracks}
              followSpans={follows}
              onCommitBranchLine={commitBranchLine}
              onCommitBranchTokens={commitBranchTokens}
              onOpenBranch={openBranch}
              onOpenBranchLine={openBranchLine}
              liveBeatTarget={openBeat}
              leading={transportNode}
            />
          )}
        </>
      }
      status={<StatusBar session={session} />}
    />
  );
}

/**
 * 模式 M1 工作区键盘状态机（Phase 1/3）：
 * - 焦点位于输入框、对话框、菜单、浮窗（含 RubyInlinePopover）时完全让出按键；
 * - Space 在捕获阶段接管全局播放/暂停；
 * - 打轴模式：J/K 双指轮指连打（lyrics.strikeBeat）、长按 J/K 超过阈值松手自动收尾（可开关）、L 显式收尾（lyrics.closeBeat）、Backspace/G 撤回并自动回跳复听；
 * - 编辑模式：L 翻转停顿 ○、Enter 断行、Shift+Enter 合行、Ctrl+Enter 行内改词、Alt+方向键微调帧；
 * - 通用：Q/W 调速、Z/X 快退/快进、F2 原地注音浮窗、[ / ] 拆合注音拍点。
 */
function strikeKeyId(event: Pick<KeyboardEvent, 'code' | 'key'>): string {
  return event.code ? event.code.toLowerCase() : event.key.toLowerCase();
}

export function useLyricsKeymap(options: {
  clearRange: () => void;
  marked: ReadonlySet<string>;
  editTokens: EditTokenSelection | null;
  performerScopes: readonly PerformerScope[];
  feedback: TapFeedback;
  session: EditorSession;
  audio: AudioController | null;
  mode: LyricsWorkMode;
  prefs: TimingPreferences;
  recorder: BeatRecorder;
  clearOpenBeat: () => void;
  openRubyPopover: (lineId: string, tokenId: string, element: HTMLElement | null) => void;
  onInlineEditLine: (lineId: string | null) => void;
  onOpenStageMenu: () => boolean;
  onClearLineTiming: (line: EditorLine, keepLineTime: boolean) => Promise<void>;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
}) {
  const latest = useRef(options);
  latest.current = options;
  const heldStrikesRef = useRef<Map<string, { target: LyricBeatTarget; downMs: number }>>(new Map());

  useEffect(() => {
    heldStrikesRef.current.clear();
  }, [options.mode, options.recorder]);

  useEffect(() => {
    const onSpace = (event: KeyboardEvent) => {
      if (event.target instanceof Element && event.target.closest('.performer-strip')) return;
      if (event.key !== ' ' || event.ctrlKey || event.metaKey || event.altKey || isEditing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) latest.current.audio?.toggle();
    };

    const onPerformerKey = (event: KeyboardEvent) => {
      if (!/^Digit[0-9]$/.test(event.code) && (event.code || !/^[0-9]$/.test(event.key))) return;
      if (event.defaultPrevented || event.isComposing || isEditing(event)
        || event.composedPath().some(node => node instanceof HTMLInputElement || node instanceof HTMLSelectElement || (node instanceof HTMLElement && node.getAttribute('role') === 'textbox'))
        || (document.activeElement === document.body && document.querySelector('[role="dialog"], [role="alertdialog"]'))) return;
      const { session, mode, prefs, performerScopes, onUndo } = latest.current;
      const intent = resolveTimingKeyAction(event, mode, prefs.keymapOverrides);
      if (intent?.kind !== 'assignPerformer' || session.state.summary.isReadOnly || !session.supportsCommand('lyrics.setPerformers')) return;
      const scope = performerScopes[0];
      if (!scope || scope.value === 'branch' || session.state.pendingCommands || session.state.syncing) return;
      const person = session.state.performers[intent.digit - 1];
      if (intent.digit && !person) return;
      event.preventDefault();
      event.stopPropagation();
      const common = { type: 'lyrics.setPerformers' as const, targets: scope.targets };
      if (person) void assignPerformers(session, { ...common, mode: intent.toggle ? 'toggle' : 'set', performerIds: [person.id] },
        `${scope.label} · ${intent.toggle ? '切换成员' : '分配给'}「${person.name}」`, onUndo);
      else void assignPerformers(session, { ...common, mode: 'inherit' }, `${scope.label}已恢复继承`, onUndo);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditing(event)) return;
      const {
        session,
        audio,
        mode,
        prefs,
        recorder,
        clearOpenBeat,
        openRubyPopover,
        onInlineEditLine,
        onOpenStageMenu,
        marked,
        editTokens,
        clearRange,
      } = latest.current;

      const range = mode === 'edit' ? editRangeAnchor(marked, editTokens, session.state.selection) : undefined;
      if (!event.defaultPrevented && range && event.key === 'Escape') {
        event.preventDefault();
        clearRange();
        session.select(range);
        return;
      }
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();

      // Always keep global Undo / Redo / Save intact.
      if (mod && key === 'z') {
        event.preventDefault();
        if (event.shiftKey) latest.current.onRedo();
        else latest.current.onUndo();
        return;
      }
      if (mod && key === 'y') {
        event.preventDefault();
        latest.current.onRedo();
        return;
      }
      if (mod && key === 's') {
        event.preventDefault();
        latest.current.onSave();
        return;
      }
      if (event.defaultPrevented) return;
      if (event.repeat && heldStrikesRef.current.has(strikeKeyId(event))) {
        event.preventDefault();
        return;
      }

      const intent = resolveTimingKeyAction(event, mode, prefs.keymapOverrides);
      if (!intent) return;

      const { lines, selection } = session.state;
      if (range && isBulkSelection(marked, editTokens) && !allowsBulkKey(intent)) {
        event.preventDefault();
        return;
      }

      switch (intent.kind) {
        case 'assignPerformer': return; // Handled before grid-list typeahead.
        case 'strikeBeat':
        case 'closeBeat': {
          event.preventDefault();
          if (event.repeat) return;
          if (!audio) {
            session.notify({ level: 'warning', message: '请先加载音频后再打轴。' });
            return;
          }
          const time = applyTagOffsetUs(audio.keyTimeUs(event.timeStamp), prefs.tagOffsetMs, audio.audibleRate || audio.state.rate);
          const kind = intent.kind === 'strikeBeat' ? 'strike' : 'close';
          if (kind === 'close') heldStrikesRef.current.clear();
          if (recorder.tap(kind, time)) {
            if (kind === 'strike' && prefs.holdToClose && recorder.currentOpen) {
              heldStrikesRef.current.set(strikeKeyId(event), {
                target: recorder.currentOpen.target,
                downMs: event.timeStamp,
              });
            }
            if (prefs.sound) latest.current.feedback.play(prefs[kind], prefs.volume);
          }
          return;
        }
        case 'undoBeat': {
          event.preventDefault();
          if (!event.repeat) {
            heldStrikesRef.current.clear();
            void recorder.undo(audio, prefs.replayLeadMs);
          }
          return;
        }

        case 'clearLineTiming': {
          event.preventDefault();
          heldStrikesRef.current.clear();
          const line = selection?.lineId ? lines.find((l) => l.id === selection.lineId) : undefined;
          if (!line || !lineHasAnyTiming(line)) return;
          void latest.current.onClearLineTiming(line, false);
          return;
        }

        case 'togglePhraseEndHint': {
          event.preventDefault();
          if (!selection?.tokenId || !session.supportsCommand('lyrics.togglePhraseEndHint')) return;
          const line = lines.find((l) => l.id === selection.lineId);
          const token = line?.tokens.find((t) => t.id === selection.tokenId);
          if (!line || !token || !isContentToken(token)) return;
          void session.command({
            type: 'lyrics.togglePhraseEndHint',
            target: { branchId: line.branchId, lineId: line.id, tokenId: token.id },
          });
          return;
        }

        case 'clearSelectedTiming': {
          event.preventDefault();
          if (!selection?.tokenId) return;
          const line = lines.find((l) => l.id === selection.lineId);
          if (!line) return;
          const seg = selection.segmentId ? selectedSegment(line, selection) : undefined;
          if (seg && (seg.ruby.segments.length > 1 || seg.segment.time.startUs !== undefined) && session.supportsCommand('lyrics.clearRubySegmentTime')) {
            void session.command({
              type: 'lyrics.clearRubySegmentTime',
              target: segmentTarget(line, seg.ruby, seg.segment.id),
            });
          } else if (session.supportsCommand('lyrics.clearTokenTime')) {
            void session.command({
              type: 'lyrics.clearTokenTime',
              target: { branchId: line.branchId, lineId: line.id, tokenId: selection.tokenId },
            });
          }
          return;
        }

        case 'speedDown':
        case 'speedUp': {
          event.preventDefault();
          if (!audio) return;
          const delta = (intent.kind === 'speedUp' ? 1 : -1) * (intent.fine ? 0.05 : 0.1);
          const next = audio.stepRate(delta);
          toast(`播放速度 ${next.toFixed(2).replace(/\.?0+$/, '')}×`);
          return;
        }

        case 'seekBack':
        case 'seekForward': {
          event.preventDefault();
          if (!audio) return;
          heldStrikesRef.current.clear();
          clearOpenBeat();
          const deltaUs = intent.kind === 'seekBack' ? -2_000_000 : 3_000_000;
          audio.seek(Math.max(0, audio.playheadUs() + deltaUs));
          return;
        }

        case 'openRubyPopover': {
          event.preventDefault();
          heldStrikesRef.current.clear();
          const line = lines.find((l) => l.id === selection?.lineId) ?? lines[0];
          if (!line) return;
          let token = selection?.tokenId ? line.tokens.find((t) => t.id === selection.tokenId) : undefined;
          if (!token || !isContentToken(token)) {
            token = line.tokens.find(isContentToken);
          }
          if (!token) return;
          session.select({ lineId: line.id, tokenId: token.id });
          openRubyPopover(line.id, token.id, null);
          return;
        }

        case 'prevLine':
        case 'nextLine':
        case 'prevToken':
        case 'nextToken': {
          event.preventDefault();
          heldStrikesRef.current.clear();
          clearOpenBeat();
          const anchor = range ?? selection;
          const delta = intent.kind === 'nextLine' || intent.kind === 'nextToken' ? 1 : -1;
          let next: Selection | undefined;
          if (intent.kind === 'prevLine' || intent.kind === 'nextLine') {
            const curIdx = anchor ? lines.findIndex(l => l.id === anchor.lineId) : -1;
            const line = lines[curIdx < 0 ? 0 : curIdx + delta];
            if (line) next = firstBeatSelectionForLine(line);
          } else {
            next = stepContentToken(lines, anchor, delta);
          }
          // 到达首尾也要退出多选，不能让隐藏的旧光标重新生效。
          if (range) clearRange();
          if (next || range) session.select(next ?? range);
          return;
        }

        case 'prevBeat':
        case 'nextBeat': {
          event.preventDefault();
          heldStrikesRef.current.clear();
          clearOpenBeat();
          const step = resolveBeatStep(lines, selection);
          const next = intent.kind === 'nextBeat' ? step.next : step.prev;
          if (next) session.select(next.selection);
          return;
        }

        case 'nudgeTime': {
          event.preventDefault();
          if (!selection?.tokenId) return;
          const line = lines.find((l) => l.id === selection.lineId);
          if (!line) return;
          const seg = selection.segmentId ? selectedSegment(line, selection) : undefined;
          if (seg && session.supportsCommand('lyrics.setRubySegmentTime')) {
            if (isSessionTimingBusy(session)) return;
            const range = fromLyricTime(seg.segment.time);
            if (!isTimed(range)) return;
            const moved = nudgedRange(range, intent.frameDelta, session.frameRate);
            if (moved) {
              void session.command({
                type: 'lyrics.setRubySegmentTime',
                target: segmentTarget(line, seg.ruby, seg.segment.id),
                startUs: toMicros(moved.startUs),
                endUs: toMicros(moved.endUs),
              });
            }
          } else if (session.supportsCommand('lyrics.nudgeTokenTime')) {
            void session.command({
              type: 'lyrics.nudgeTokenTime',
              target: { branchId: line.branchId, lineId: line.id, tokenId: selection.tokenId },
              frameDelta: intent.frameDelta,
            });
          }
          return;
        }

        case 'splitRubyBeat':
        case 'mergeRubyBeat': {
          event.preventDefault();
          if (!selection?.tokenId || !session.supportsCommand('lyrics.setRubySegments')) return;
          const line = lines.find((l) => l.id === selection.lineId);
          const token = line?.tokens.find((t) => t.id === selection.tokenId);
          if (!line || !token) return;
          const ruby = rubyOf(line, token.id);
          if (!ruby || ruby.segments.length === 0) return;

          const currentSegs = ruby.segments.map((s) => s.text);
          let nextSegs: string[] | null = null;
          if (intent.kind === 'splitRubyBeat') {
            // Split selected segment (or first multi-mora segment) into standard morae.
            const targetIdx = selection.segmentId
              ? ruby.segments.findIndex((s) => s.id === selection.segmentId)
              : currentSegs.findIndex((s) => splitJapaneseMora(s).length > 1);
            const idx = targetIdx >= 0 ? targetIdx : 0;
            const split = splitJapaneseMora(currentSegs[idx]!);
            if (split.length > 1) {
              nextSegs = [...currentSegs.slice(0, idx), ...split, ...currentSegs.slice(idx + 1)];
            } else {
              const gs = graphemes(currentSegs[idx]!);
              if (gs.length > 1) {
                nextSegs = [...currentSegs.slice(0, idx), ...gs, ...currentSegs.slice(idx + 1)];
              }
            }
          } else if (currentSegs.length >= 2) {
            // Merge selected segment with next (or last two segments).
            const selIdx = selection.segmentId ? ruby.segments.findIndex((s) => s.id === selection.segmentId) : currentSegs.length - 2;
            const mergeAt = Math.max(0, Math.min(currentSegs.length - 2, selIdx < 0 ? currentSegs.length - 2 : selIdx));
            nextSegs = [
              ...currentSegs.slice(0, mergeAt),
              currentSegs[mergeAt]! + currentSegs[mergeAt + 1]!,
              ...currentSegs.slice(mergeAt + 2),
            ];
          }

          if (nextSegs) {
            void session.command({
              type: 'lyrics.setRubySegments',
              target: { branchId: line.branchId, lineId: line.id, tokenId: token.id },
              segments: nextSegs,
            });
          }
          return;
        }

        case 'splitLine': {
          event.preventDefault();
          if (!selection?.tokenId || !session.supportsCommand('lyrics.splitLine')) return;
          const line = lines.find((l) => l.id === selection.lineId);
          if (!line) return;
          const tokenIndex = line.tokens.findIndex((t) => t.id === selection.tokenId);
          if (tokenIndex <= 0) return;
          void session.command({
            type: 'lyrics.splitLine',
            target: { branchId: line.branchId, lineId: line.id },
            tokenIndex,
          });
          return;
        }

        case 'mergeLines': {
          event.preventDefault();
          if (!selection?.lineId || !session.supportsCommand('lyrics.mergeLines')) return;
          const lineIdx = lines.findIndex((l) => l.id === selection.lineId);
          if (lineIdx <= 0) return;
          const line = lines[lineIdx]!;
          void session.command({
            type: 'lyrics.mergeLines',
            target: { branchId: line.branchId, lineId: line.id },
          });
          return;
        }

        case 'inlineEditLine': {
          event.preventDefault();
          if (selection?.lineId && session.supportsCommand('lyrics.setLineText')) {
            onInlineEditLine(selection.lineId);
          }
          return;
        }

        case 'openStageMenu': {
          if (onOpenStageMenu()) event.preventDefault();
          return;
        }
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      const keyId = strikeKeyId(event);
      const held = heldStrikesRef.current.get(keyId);
      if (!held) return;
      heldStrikesRef.current.delete(keyId);
      const { audio, mode, prefs, recorder } = latest.current;
      if (!prefs.holdToClose || mode !== 'timing' || !audio || isEditing(event)) return;
      if (event.timeStamp - held.downMs < prefs.holdThresholdMs) return;
      const time = applyTagOffsetUs(audio.keyTimeUs(event.timeStamp), prefs.tagOffsetMs, audio.audibleRate || audio.state.rate);
      if (recorder.closeOpen(held.target, time) && prefs.sound) {
        latest.current.feedback.play(prefs.close, prefs.volume);
      }
    };

    const onBlur = () => {
      heldStrikesRef.current.clear();
    };

    window.addEventListener('keydown', onPerformerKey, true);
    window.addEventListener('keydown', onSpace, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      heldStrikesRef.current.clear();
      window.removeEventListener('keydown', onPerformerKey, true);
      window.removeEventListener('keydown', onSpace, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
}
