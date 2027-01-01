import type { PictureEntry } from '../picture/picture-selection';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LyricBeatTarget, ProjectEditCommand, Revision } from '../../protocol';
import type { AppearanceStore } from '../appearance/appearance-store';
import type { AudioController } from '../audio/audio-controller';
import { isPlaybackSpace, watchPlaybackShortcut } from '../audio/playback-shortcut';
import { t as tr, useI18n } from '../i18n';
import { NoAudioBar } from '../audio/NoAudioBar';
import { Transport } from '../audio/Transport';
import { clearTiming } from '../lyrics/clear-timing';
import { DictionaryManagerDialog } from '../lyrics/DictionaryManagerDialog';
import { Button } from '../ui/Button';
import { AddLyricsDialogs } from '../lyrics/AddLyricsDialogs';
import { BranchDialog } from '../lyrics/BranchDialog';
import { QuickPlayer } from '../lyrics/QuickPlayer';
import { timingEntry } from '../lyrics/quick-edit-drafts';
import { quickSession } from '../lyrics/quick-edit-session';
import { FullTextQuickEdit, type LyricsDraftGuard, type QuickEditActions } from '../lyrics/FullTextQuickEdit';
import { useLineSplit, type LineSplit } from '../lyrics/useLineSplit';
import { useLineActions } from '../lyrics/line-actions';
import { firstIncompleteTarget, RepairBar, type RepairTask } from '../export/RepairBar';
import type { TimingSpot } from '../model/export-readiness';
import { PausedCue } from '../lyrics/PausedCue';
import { LinePane, type AddLyricsMode } from '../lyrics/LinePane';
import { assignPerformers, PerformerStrip, type PerformerEntry } from '../lyrics/PerformersPopover';
import { buildPerformerMarkers, EMPTY_PERFORMER_MARKERS, linePerformerScope, tokenPerformerScope, type PerformerScope } from '../model/performers';
import { allowsBulkKey, editRangeAnchor, indexLyrics, isBulkSelection, restoredLineMarks, type EditTokenSelection } from '../lyrics/edit-selection';
import { isSessionTimingBusy, LyricsStageCanvas } from '../lyrics/LyricsStageCanvas';
import { LyricsModeControls, LyricsToolbar } from '../lyrics/LyricsToolbar';
import { ResplitBranchDialog } from '../lyrics/ResplitDialogs';
import { RubyInlinePopover, type RubyPopoverAnchor } from '../lyrics/RubyInlinePopover';
import {
  firstBeatSelectionForLine,
  isTimingPlayKey,
  lineHasAnyTiming,
  lineHasChildTiming,
  resolveBeatStep,
  resolveTimingKeyAction,
  timingKeyLabels,
  timingSelection,
  stepContentToken,
  type LyricsWorkMode,
} from '../lyrics/timing-keymap';
import '../theme/lyrics.css';
import { estimateLineTimes, estimateResultText } from '../model/estimate-timing';
import { applyWithUndo, undoAction } from '../session/undo-action';
import { isTimed, type EditorLine, type EditorToken, type Selection } from '../model/lyrics';
import { branchScopeName } from '../model/branches';
import { nudgedRange, rubyOf, segmentTarget, selectedSegment } from '../model/ruby-segments';
import { fromLyricTime, toMicros } from '../model/time';
import { graphemes } from '../model/token-segments';
import { isContentToken } from '../model/token-semantics';
import { extendLineSelection } from '../model/orchestration';
import { effectivePolicy } from '../model/orchestration-properties';
import { lineTimingStatus, type LineTimingContext } from '../lyrics/timing-guide';
import type { OrchestrationState, OrchestrationStore } from '../orchestration/orchestration-store';
import { defaultJapaneseDictStore, type DictCacheStatus } from '../phonetics/dict-store';
import { defaultJapaneseFuriganaService } from '../phonetics/japanese-furigana';
import { type UnannotatedSpot } from '../phonetics/annotate';
import { getEnglish } from '../phonetics/english';
import { splitJapaneseMora } from '../phonetics/mora-splitter';
import {
  executeConfirmedConflictOverwrite,
  executePhoneticsPipeline,
  type PhoneticsPreview,
  validateLiveConflictContext,
} from '../phonetics/pipeline';
import type { ConflictOverwriteContext, DictionaryKind, RubyConflict } from '../phonetics/planner';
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
import type { TimelineModifiers } from '../timeline/AcousticStage';
import { Timeline, type RubyTimeEdit, type TokenTimeEdit } from '../timeline/Timeline';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { isEditing } from '../ui/is-editing';
import { useObservableSelector, useObservableShallow } from '../ui/hooks';
import { StatusBar } from './StatusBar';
import { WorkLayout } from './WorkLayout';

import { BeatRecorder, type RecoveringState } from '../lyrics/beat-recorder';
import { TapFeedback } from '../audio/tap-feedback';
import type { Language } from '../phonetics/singing';

const NO_ORCHESTRATION = { subscribe: () => () => undefined, get: () => undefined };
const WORD_TIMING = { needsWordTimes: true };
const lyricModes = new WeakMap<EditorSession, LyricsWorkMode>();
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
    lineHasChildTiming(a) === lineHasChildTiming(b) &&
    lineTimingStatus(a, WORD_TIMING) === lineTimingStatus(b, WORD_TIMING)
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
  repair?: RepairTask | undefined;
  onStartRepair?: ((initial: TimingSpot) => void) | undefined;
  estimateReview?: ReactNode;
  session: EditorSession;
  audio: AudioController | null;
  appearance: AppearanceStore | null;
  orchestration: OrchestrationStore | null;
  lyricsGuard: React.RefObject<LyricsDraftGuard | null>;
  onOpenPicture: (entry: PictureEntry) => void;
  onOpenLegacy?: ((page: 'appearance' | 'orchestration', leadIn?: { branchId: string; lineId: string }) => void) | undefined;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
}) {
  const { t } = useI18n();
  const { session, audio } = props;
  const slice = useObservableShallow(session.state$, (s) => ({
    branchId: s.branchId,
    branches: s.branches,
    primaryBranchId: s.primaryBranchId,
    performers: s.performers,
    lines: s.lines,
    linesByBranch: s.linesByBranch,
    selection: s.selection,
    lineRange: s.lineRange?.branchId === s.branchId ? s.lineRange : undefined,
    settings: s.settings,
    readModel: s.readModel,
    summaryName: s.summary.name,
    isReadOnly: s.summary.isReadOnly,
    estimates: s.estimates?.revision === s.summary.projectRevision ? s.estimates : undefined,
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
  const split = useLineSplit(session);
  const { requestSwitch } = split;
  const splitting = !!split.draft;
  useLayoutEffect(() => {
    const guard = props.lyricsGuard;
    if (!splitting) return;
    guard.current = { requestSwitch };
    return () => { guard.current = null; };
  }, [props.lyricsGuard, requestSwitch, splitting]);

  const [adding, setAdding] = useState<AddLyricsMode>(null);
  const [mode, setMode] = useState<LyricsWorkMode>(() => props.repair ? 'timing' : lyricModes.get(session) ?? 'quickEdit');
  const [branchMode, setBranchMode] = useState<'create' | 'manage' | null>(null);
  const quickActions = useRef<QuickEditActions | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState(() => quickSession(session).expanded);
  const compact = mode === 'quickEdit' && !expanded;
  const expandTimeline = () => {
    quickSession(session).expanded = !expanded;
    setExpanded(!expanded);
  };
  const openBranches = useCallback((dialog: 'create' | 'manage') => {
    requestSwitch(() => setBranchMode(dialog));
  }, [requestSwitch]);
  useLayoutEffect(() => { lyricModes.set(session, mode); }, [session, mode]);
  // 单行勾选只属于当前列表。多选直接来自会话，跨页返回时左栏、舞台、时间轴和快捷入口共用同一集合。
  const [localMarks, setLocalMarks] = useState<ReadonlySet<string>>(new Set());
  const sharedMarks = useMemo(() => slice.lineRange && restoredLineMarks(state.lines, slice.lineRange.lineIds),
    [slice.lineRange, state.lines]);
  const marked = sharedMarks ?? localMarks;
  useEffect(() => {
    if (slice.lineRange && !sharedMarks) toast(tr('workspace.lyrics.selectionStale'));
  }, [slice.lineRange, sharedMarks]);
  const [editTokens, setEditTokens] = useState<EditTokenSelection | null>(null);
  const [performerEntry, setPerformerEntry] = useState<PerformerEntry | null>(null);
  useEffect(() => {
    setLocalMarks(new Set());
    setEditTokens(null);
    setPerformerEntry(null);
  }, [session, state.branchId]);
  useEffect(() => {
    setLocalMarks(current => {
      if (!current.size) return current;
      const alive = new Set(state.lines.filter(line => current.has(line.id)).map(line => line.id));
      return alive.size === current.size ? current : alive;
    });
  }, [state.lines]);
  useEffect(() => {
    setEditTokens(current => current && mode === 'edit' && current.lineId === state.selection?.lineId
      && current.focusId === state.selection.tokenId ? current : null);
  }, [mode, state.selection?.lineId, state.selection?.tokenId]);
  const [loopLine, setLoopLine] = useState(false);
  const [prefs, setPrefs] = useState<TimingPreferences>(() => loadTimingPreferences());
  const [dictStatus, setDictStatus] = useState<DictCacheStatus>({ installed: false, backend: 'none' });
  const [englishDictReady, setEnglishDictReady] = useState(false);
  const [dictRevision, setDictRevision] = useState(0);
  const [englishPrompt, setEnglishPrompt] = useState(false);
  const [dictDialogOpen, setDictDialogOpen] = useState(false);
  const [openPhoneticsRequest, setOpenPhoneticsRequest] = useState(0);
  const prepareAfterMount = useRef(false);
  useEffect(() => {
    if (!prepareAfterMount.current || mode !== 'edit') return;
    prepareAfterMount.current = false;
    setOpenPhoneticsRequest(n => n + 1);
  }, [mode]);
  const activePhoneticsSession = useRef<EditorSession | null>(session);
  useEffect(() => {
    activePhoneticsSession.current = session;
    return () => { activePhoneticsSession.current = null; };
  }, [session]);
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
  // 实时镜像引用，确保异步冲突确认回调读取最新偏好、语言覆盖与词典状态而非陈旧闭包
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const languagesRef = useRef(languages);
  languagesRef.current = languages;
  const dictStatusRef = useRef(dictStatus);
  dictStatusRef.current = dictStatus;
  const englishDictReadyRef = useRef(englishDictReady);
  englishDictReadyRef.current = englishDictReady;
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
  const [finishedId, setFinishedId] = useState<string | null>(null);
  const [recovering, setRecovering] = useState<RecoveringState | null>(null);
  const stageRootRef = useRef<HTMLDivElement | null>(null);
  const policy = useObservableSelector<OrchestrationState | undefined, string | undefined>(
    props.orchestration?.state$ ?? NO_ORCHESTRATION, orch => orch?.model?.programByBranch.get(state.branchId)?.animationPolicy ?? undefined,
  );
  const needsWordTimes = effectivePolicy(policy, !state.primaryBranchId || state.branchId === state.primaryBranchId) !== 'Static';
  const followsPrimary = state.branches?.find(b => b.id === state.branchId)?.timingMode === 'followPrimary';
  const openId = openBeat?.lineId;
  // 自动推进到下一句或在全曲最后一拍停住时，仍提示为上一句收尾。
  const atLineEnd = !!openBeat && (state.selection?.lineId !== openId ||
    (state.selection?.tokenId === openBeat.tokenId && state.selection?.segmentId === openBeat.segmentId));
  const recoveringId = recovering?.target.lineId;
  const lineTiming = useMemo<LineTimingContext>(() => ({ needsWordTimes, followsPrimary, openId, atLineEnd, recoveringId }),
    [needsWordTimes, followsPrimary, openId, atLineEnd, recoveringId]);
  const recorder = useMemo(() => new BeatRecorder(session, setOpenBeat, setRecovering, setFinishedId), [session]);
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

  // 明确交接时，切到目标歌词轨并等待舞台实际挂载。快编可收起整个时间轴。
  const [timingEntryId, setTimingEntryId] = useState(() => props.repair ? session.state.branchId : undefined);
  useLayoutEffect(() => {
    if (mode !== 'timing' || !timingEntryId) return;
    stageRootRef.current?.focus({ preventScroll: true });
    setTimingEntryId(undefined);
  }, [mode, timingEntryId]);
  const changeMode = useCallback(
    (next: LyricsWorkMode) => {
      if (next === 'timing' && lyricModes.get(session) === 'quickEdit') setTimingEntryId(session.state.branchId);
      setMode(next);
      const range = session.navigationRange;
      const restored = next === 'edit' && range ? restoredLineMarks(session.state.lines, range.lineIds) : undefined;
      if (next === 'edit' && range) {
        if (restored) session.select({ lineId: range.anchorId }, { automatic: true });
        else toast(tr('workspace.lyrics.selectionStale'));
      } else if (next === 'timing' && range) session.shareLineRange([]);
      setLocalMarks(new Set());
      setPerformerEntry(null);
      clearOpenBeat();
      setRubyAnchor(null);
      setInlineEditingLineId(null);
    },
    [clearOpenBeat, session],
  );

  const startTiming = useCallback((id: string, selectedLine?: number) => {
    const branch = session.state.branches?.find(item => item.id === id);
    if (session.isDisposed || session.state.refreshFailed || !session.state.linesByBranch[id] ||
        (branch && branch.timingMode !== 'independent')) return;
    session.selectBranch(id);
    const program = props.orchestration?.state.model?.programByBranch.get(id);
    const wordTimes = effectivePolicy(program?.animationPolicy, !session.state.primaryBranchId || session.state.primaryBranchId === id) !== 'Static';
    const entry = timingEntry(session.state.lines, wordTimes, selectedLine);
    changeMode('timing');
    if (entry) session.select(entry);
  }, [changeMode, props.orchestration, session]);
  const { lyricsGuard } = props;
  const handleModeChange = useCallback((next: LyricsWorkMode) => {
    if (mode === next) return;
    if (lyricsGuard.current) lyricsGuard.current.requestSwitch(() => changeMode(next));
    else changeMode(next);
  }, [changeMode, lyricsGuard, mode]);
  const openCuts = useCallback((line: EditorLine) => {
    if (openBeat || recovering) return toast(tr('workspace.lyrics.finishBeatFirst'));
    if (lyricsGuard.current?.saveDraft || inlineEditingLineId) return toast(tr('workspace.lyrics.finishDraftFirst'));
    requestSwitch(() => {
      if (session.state.branchId !== line.branchId || !session.state.lines.some(l => l.id === line.id)) return;
      session.select({ lineId: line.id });
      changeMode('edit');
      setEditTokens(null);
      requestAnimationFrame(() => {
        const row = stageRootRef.current?.querySelector<HTMLElement>('.stage-line.has-cuts');
        if (row?.dataset.stageLine === line.id) row.querySelector<HTMLButtonElement>('[data-cut]')?.focus();
      });
    });
  }, [session, openBeat, recovering, inlineEditingLineId, requestSwitch, changeMode, lyricsGuard]);
  const openLeadIn = useCallback((target: { branchId: string; lineId: string }) => {
    if (props.onOpenLegacy) props.onOpenLegacy('orchestration', target);
    else props.onOpenPicture({ kind: 'lineLeadIn', ...target });
  }, [props.onOpenLegacy, props.onOpenPicture]);
  const { actions, dialogs } = useLineActions(session, openCuts, props.orchestration, openLeadIn);

  const handleModePointerPress = useCallback((next: LyricsWorkMode, target: Element) => {
    if (next === 'quickEdit') return;
    // 鼠标切模式后可直接打拍或逐帧微调。退出全文快编时要等舞台重新挂载。
    const returnToStage = () => {
      if (target.parentElement?.contains(document.activeElement)) stageRootRef.current?.focus({ preventScroll: true });
    };
    if (stageRootRef.current) returnToStage();
    else requestAnimationFrame(returnToStage);
  }, []);

  const handleUpdatePrefs = useCallback((patch: Partial<TimingPreferences>) => {
    setPrefs(updateTimingPreferences(patch));
    if ('keymapOverrides' in patch) {
      // 等快捷键对话框卸载、React Aria 还原触发按钮后再交还舞台。不能打断已转向的输入。
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active === document.body || active?.closest('.lt-offset-btn')) {
          stageRootRef.current?.focus({ preventScroll: true });
        }
      });
    }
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
    setLocalMarks(ids.size > 1 ? new Set() : ids);
    setEditTokens(null);
    if (mode === 'edit' && ids.size) {
      const cursor = session.state.selection;
      if (!cursor || cursor.tokenId || !ids.has(cursor.lineId)) session.select(editRangeAnchor(ids, null, cursor));
    }
    if (ids.size > 1) session.shareLineRange([...ids], session.state.selection?.lineId);
    else if (session.navigationRange) session.shareLineRange([]);
  }, [mode, session]);
  const requestMarks = useCallback((ids: ReadonlySet<string>) => requestSwitch(() => markLines(ids)), [markLines, requestSwitch]);
  const editTokenSelectionId = mode === 'edit' ? state.selection?.tokenId : undefined;
  const performerScopes = useMemo(() => {
    const scopes: PerformerScope[] = [];
    if (marked.size) {
      scopes.push(linePerformerScope(state.branchId, [...marked], t('workspace.lyrics.selectedLines', { count: marked.size })));
    } else {
      if (mode === 'edit' && selectedLine && editTokenSelectionId) {
        const scope = editTokens?.lineId === selectedLine.id && editTokens.focusId === editTokenSelectionId
          ? lyricIndex.scope(editTokens.ids, state.branchId) : tokenPerformerScope(selectedLine, [editTokenSelectionId]);
        if (scope.targets.length) scopes.push(scope);
      }
      if (paneSelectedLine) scopes.push(linePerformerScope(state.branchId, [paneSelectedLine.id], t('workspace.lyrics.lineNumber', { index: selectedLineIndex + 1 })));
    }
    scopes.push({ value: 'branch', label: t('workspace.lyrics.branchAllLines', { branch: branchScopeName(state), count: state.lines.length }), targets: [{ kind: 'branch', branchId: state.branchId }] });
    return scopes;
  }, [mode, mode === 'edit' ? selectedLine : paneSelectedLine, paneSelectedLine, selectedLineIndex, editTokenSelectionId, editTokens, marked, state.branchId, state.branches, state.lines.length, lyricIndex, t]);

  // Select first line & first content beat on initial load.
  useEffect(() => {
    if (!state.selection && state.lines[0]) {
      session.select(firstBeatSelectionForLine(state.lines[0]), { automatic: true });
    } else if (mode === 'timing' && state.selection && selectedLine) {
      const beat = timingSelection(selectedLine, state.selection);
      if (beat.segmentId !== state.selection.segmentId) session.select(beat, { automatic: !!session.navigationRange || !session.navigationCursor });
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
          ? tr('workspace.lyrics.unannotated.simplified')
          : spot.reason === 'timed-mismatch'
            ? tr('workspace.lyrics.unannotated.timedMismatch')
            : tr('workspace.lyrics.unannotated.ambiguous');
      toast(tr('workspace.lyrics.unannotated.toast', { line: spot.lineIndex + 1, surface: spot.surface, reason: reasonText }));
    },
    [clearOpenBeat, mode, session],
  );

  const formatMissingDictReason = (missing: readonly DictionaryKind[]) => {
    if (missing.includes('japanese') && missing.includes('english')) {
      return tr('workspace.lyrics.missingDict.both');
    }
    if (missing.includes('english')) {
      return tr('workspace.lyrics.missingDict.english');
    }
    return tr('workspace.lyrics.missingDict.japanese');
  };

  const promptConflictOverwrite = useCallback(
    (conflicts: readonly RubyConflict[], onConfirm: () => void) => {
      const previewLines = conflicts.slice(0, 6).map(
        (c) => tr('workspace.lyrics.conflict.previewLine', { line: c.lineIndex + 1, surface: c.surface, existing: c.existing.join('・'), proposed: c.proposed.join('・') }),
      );
      if (conflicts.length > 6) previewLines.push(tr('workspace.lyrics.conflict.more', { count: conflicts.length - 6 }));
      void confirmAction({
        headline: tr('workspace.lyrics.conflict.headline', { count: conflicts.length }),
        description: tr('workspace.lyrics.conflict.desc', { lines: previewLines.join('\n') }),
        confirmText: tr('workspace.lyrics.conflict.confirm'),
      }).then((ok) => {
        if (ok) onConfirm();
      });
    },
    [],
  );

  const runConfirmedConflictOverwrite = useCallback(
    async (ctx: ConflictOverwriteContext) => {
      if (furiganaLock.current) return;
      furiganaLock.current = true;
      setFuriganaBusy(true);
      try {
        const result = await executeConfirmedConflictOverwrite(ctx, {
          session,
          isActive: () => activePhoneticsSession.current === session,
          getPrefs: () => prefsRef.current,
          getLanguages: () => languagesRef.current,
          loadUserDictionary,
          getJapaneseDictStatus: () => defaultJapaneseDictStore.getStatus(),
          getEnglishDict: () => getEnglish(),
          furiganaService: defaultJapaneseFuriganaService,
          onDictStatus: setDictStatus,
          onEnglishDictReady: setEnglishDictReady,
        });
        if (activePhoneticsSession.current !== session) return;
        if (result.status === 'stale') {
          toast(result.reason);
          return;
        }
        setUnannotatedSpots(result.report.unannotatedSpots);
        unannotatedIdxRef.current = 0;
        if (result.report.unannotatedSpots.length > 0) {
          toast(tr('workspace.lyrics.conflict.unannotatedSuffix', { summary: result.report.summary, count: result.report.unannotatedSpots.length }), {
            label: tr('workspace.lyrics.conflict.locateUnannotated'),
            run: () => jumpToUnannotated(result.report.unannotatedSpots, 0),
          });
        } else {
          toast(result.report.summary);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        session.notify({ level: 'error', message: tr('workspace.lyrics.conflict.overwriteFailed', { error: message }) });
      } finally {
        furiganaLock.current = false;
        setFuriganaBusy(false);
      }
    },
    [jumpToUnannotated, session],
  );

  // 三种操作使用同一份规划和写入规则。
  const runPhoneticsPipeline = useCallback(
    async (preview: PhoneticsPreview) => {
      const { action: kind } = preview.plan;
      if (furiganaLock.current) return;
      furiganaLock.current = true;
      setFuriganaBusy(true);
      try {
        const outcome = await executePhoneticsPipeline(kind, preview.scope, {
          session,
          isActive: () => activePhoneticsSession.current === session,
          getPrefs: () => prefsRef.current,
          getLanguages: () => languagesRef.current,
          loadUserDictionary,
          getJapaneseDictStatus: () => defaultJapaneseDictStore.getStatus(),
          getEnglishDict: () => getEnglish(),
          furiganaService: defaultJapaneseFuriganaService,
          onDictStatus: setDictStatus,
          onEnglishDictReady: setEnglishDictReady,
        }, preview);
        if (activePhoneticsSession.current !== session) return;
        if (outcome.status === 'empty') {
          toast(tr('workspace.lyrics.phonetics.empty'));
          return;
        }
        if (outcome.status === 'no-japanese') {
          toast(
            outcome.ambiguousOnlyCount > 0
              ? tr('workspace.lyrics.phonetics.ambiguousOnly', { count: outcome.ambiguousOnlyCount })
              : outcome.skippedTimed > 0
                ? tr('workspace.lyrics.phonetics.noJapaneseWithSkipped', { count: outcome.skippedTimed })
                : tr('workspace.lyrics.phonetics.noJapanese'),
          );
          return;
        }
        if (outcome.status === 'missing-dicts') {
          setPendingAction(outcome.pendingAction);
          setEnglishPrompt(outcome.missingDicts.length === 1 && outcome.missingDicts[0] === 'english');
          setDictPromptReason(formatMissingDictReason(outcome.missingDicts));
          setDictDialogOpen(true);
          return;
        }
        if (outcome.status !== 'completed') {
          setUnannotatedSpots([]);
          const { splitWords, preservedWords, pendingWords } = outcome.englishStats;
          const engNote =
            prefsRef.current.englishSyllables && (splitWords || preservedWords || pendingWords)
              ? pendingWords
                ? tr('workspace.lyrics.phonetics.engStatsWithPending', { split: splitWords, preserved: preservedWords, pending: pendingWords })
                : tr('workspace.lyrics.phonetics.engStats', { split: splitWords, preserved: preservedWords })
              : '';
          if (outcome.done < outcome.planned) {
            toast(tr('workspace.lyrics.phonetics.partialSplit', { done: outcome.done, remaining: outcome.planned - outcome.done }));
            return;
          }
          toast(
            outcome.done > 0
              ? tr('workspace.lyrics.phonetics.splitDone', {
                done: outcome.done,
                skipped: outcome.skippedTimed > 0 ? tr('workspace.lyrics.phonetics.skippedSuffix', { count: outcome.skippedTimed }) : '',
                ambiguous: outcome.ambiguousOnlyCount > 0 ? tr('workspace.lyrics.phonetics.ambiguousSuffix', { count: outcome.ambiguousOnlyCount }) : '',
                eng: engNote,
              })
              : outcome.skippedTimed > 0
                ? tr('workspace.lyrics.phonetics.unchangedSkipped', { count: outcome.skippedTimed, eng: engNote })
                : outcome.ambiguousOnlyCount > 0
                  ? tr('workspace.lyrics.phonetics.unchangedAmbiguous', { count: outcome.ambiguousOnlyCount, eng: engNote })
                  : tr('workspace.lyrics.phonetics.alreadyUpToDate', { eng: engNote }),
          );
          return;
        }

        const { report, conflictContext } = outcome;
        setUnannotatedSpots(report.unannotatedSpots);
        unannotatedIdxRef.current = 0;

        if (conflictContext) {
          toast(report.summary, {
            label: tr('workspace.lyrics.phonetics.viewConflicts'),
            run: () => {
              if (activePhoneticsSession.current !== session) {
                toast(tr('workspace.lyrics.phonetics.leftProject'));
                return;
              }
              const liveCheck = validateLiveConflictContext(conflictContext, {
                session,
                prefs: prefsRef.current,
                languages: languagesRef.current,
                userDictionary: loadUserDictionary(),
                dictAvailability: {
                  japanese: dictStatusRef.current.installed,
                  english: englishDictReadyRef.current,
                },
              });
              if (!liveCheck.ok) {
                toast(liveCheck.reason ?? tr('workspace.lyrics.phonetics.targetChanged'));
                return;
              }
              promptConflictOverwrite(conflictContext.confirmedConflicts, () => {
                void runConfirmedConflictOverwrite(conflictContext);
              });
            },
          });
        } else if (report.unannotatedSpots.length > 0) {
          toast(tr('workspace.lyrics.conflict.unannotatedSuffix', { summary: report.summary, count: report.unannotatedSpots.length }), {
            label: tr('workspace.lyrics.conflict.locateUnannotated'),
            run: () => jumpToUnannotated(report.unannotatedSpots, 0),
          });
        } else {
          toast(report.summary);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const op = kind === 'prepare'
          ? tr('workspace.lyrics.phonetics.op.prepare')
          : kind === 'split'
            ? tr('workspace.lyrics.phonetics.op.split')
            : tr('workspace.lyrics.phonetics.op.furigana');
        session.notify({ level: 'error', message: tr('workspace.lyrics.phonetics.failed', { op, error: message }) });
      } finally {
        furiganaLock.current = false;
        setFuriganaBusy(false);
      }
    },
    [jumpToUnannotated, promptConflictOverwrite, runConfirmedConflictOverwrite, session],
  );

  const handleFillMissingTimes = useCallback(async () => {
    if (!selectedLine || !isTimed(selectedLine) || !session.supportsCommand('lyrics.setTokenTimes')) return;
    const { branchId, lines, summary } = session.state;
    if (summary.isReadOnly || isSessionTimingBusy(session) || !lines.includes(selectedLine)) {
      toast(tr('workspace.lyrics.estimate.busy'));
      return;
    }
    const plan = estimateLineTimes(selectedLine);
    const { changes, skipped } = plan;
    const first = skipped[0];
    if (changes.length > 1000) {
      toast(tr('workspace.lyrics.estimate.tooMany'));
      return;
    }
    const response = changes.length ? await session.command({ type: 'lyrics.setTokenTimes', changes }, {
      estimatedByLength: true,
      guard: rev => rev === summary.projectRevision && session.state.branchId === branchId && session.state.selection?.lineId === selectedLine.id,
    }) : undefined;
    if (changes.length && !response?.changed) return;
    const revision = response?.projectRevision ?? summary.projectRevision;
    toast(estimateResultText(plan), first ? {
      label: tr('workspace.lyrics.estimate.locateGap'),
      run: () => {
        if (session.latestRevision !== revision || session.state.branchId !== branchId) {
          session.notify({ level: 'info', message: tr('workspace.lyrics.estimate.stale') });
          return;
        }
        session.select({ lineId: selectedLine.id, tokenId: first.token.id });
      },
    } : response ? undoAction(session, revision) : undefined);
  }, [selectedLine, session]);

  const handleClearLineTiming = useCallback(
    async (line: EditorLine, keepLineTime: boolean) => {
      const { lines, summary } = session.state;
      const lineNum = lines.findIndex((l) => l.id === line.id) + 1;
      if (!lineNum || summary.isReadOnly || line.branchId !== session.state.branchId) return;
      clearOpenBeat();
      recorder.reset();

      if (session.supportsCommand('lyrics.clearLineTiming')) {
        const res = await session.command({
          type: 'lyrics.clearLineTiming',
          target: { branchId: line.branchId, lineId: line.id },
          ...(keepLineTime ? { keepLineTime: true } : {}),
        }, { guard: rev => rev === summary.projectRevision && line.branchId === session.state.branchId });
        if (res?.changed) {
          session.select(firstBeatSelectionForLine(line));
          toast(
            tr(keepLineTime ? 'workspace.lyrics.clear.tokenTimes' : 'workspace.lyrics.clear.allTimes', { line: lineNum || '' }),
            undoAction(session, res.projectRevision, tr('workspace.lyrics.clear.restoreAction')),
          );
        }
        return;
      }

      if (!session.supportsCommand('lyrics.clearTokenTime')) return;
      const edits: ProjectEditCommand[] = line.tokens
        .filter((t) => t.startUs !== undefined)
        .map((t) => ({ type: 'lyrics.clearTokenTime', target: { branchId: line.branchId, lineId: line.id, tokenId: t.id } }));
      if (edits.length === 0) return;
      const res = await applyWithUndo(session, edits);
      if (res.applied > 0) {
        session.select(firstBeatSelectionForLine(line));
        toast(
          res.batches > 1
            ? tr('workspace.lyrics.clear.appliedCountBatches', { count: res.applied, batches: res.batches })
            : tr('workspace.lyrics.clear.appliedCount', { count: res.applied }),
          res.undo,
        );
      }
    },
    [session, clearOpenBeat, recorder],
  );

  const handleClearBranchTiming = useCallback(async () => {
    if (session.state.summary.isReadOnly || !session.supportsCommand('lyrics.clearBranchTiming')) return;
    const revision = session.state.summary.projectRevision;
    const lines = session.state.lines;
    const timedCount = lines.filter(lineHasAnyTiming).length;
    if (timedCount === 0) return;

    const branchId = session.state.branchId;
    const branchName = branchScopeName(session.state);
    const orchProgram = props.orchestration?.state$.get().model?.programs.find((p) => p.branchId === branchId);
    const clipCount = orchProgram?.clips?.length ?? 0;
    const leadInCount = orchProgram?.leadIns?.length ?? 0;
    const extraNotes: string[] = [];
    if (clipCount > 0) extraNotes.push(tr('workspace.lyrics.clear.clips', { count: clipCount }));
    if (leadInCount > 0) extraNotes.push(tr('workspace.lyrics.clear.leadIns', { count: leadInCount }));
    const presentationNote =
      extraNotes.length > 0 ? tr('workspace.lyrics.clear.unbindNote', { items: extraNotes.join(tr('workspace.lyrics.clear.and')) }) : '';

    const ok = await confirmAction({
      headline: tr('workspace.lyrics.clear.branchHeadline', { branch: branchName }),
      description: tr('workspace.lyrics.clear.branchDesc', { count: timedCount, note: presentationNote }),
      confirmText: tr('workspace.lyrics.clear.branchConfirm'),
      danger: true,
    });
    if (!ok) return;

    clearOpenBeat();
    recorder.reset();
    const res = await session.command({ type: 'lyrics.clearBranchTiming', branchId }, {
      guard: rev => rev === revision && session.state.branchId === branchId,
    });
    if (res?.changed) {
      if (lines[0]) session.select(firstBeatSelectionForLine(lines[0]));
      toast(tr('workspace.lyrics.clear.branchDone', { branch: branchName, count: timedCount }), undoAction(session, res.projectRevision, tr('workspace.lyrics.clear.restoreAction')));
    }
  }, [session, props.orchestration, clearOpenBeat, recorder]);

  // Mode M1 global keyboard state machine.
  useLyricsKeymap({
    split,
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

  // 在按下指针时保留画布对应的歌词快照。新时间到达后，共用边界可能已属于另一个字。
  const validateTimeDrag = useCallback(() => {
    if (splitting) return false;
    const current = session.state;
    if (session.isDisposed || current.summary.isReadOnly) return false;
    if (current.refreshFailed || current.syncing || current.pendingCommands ||
        current.branchId !== state.branchId || current.linesByBranch !== state.linesByBranch) {
      toast(current.refreshFailed ? tr('workspace.lyrics.drag.refreshFailed') : tr('workspace.lyrics.drag.stale'));
      return false;
    }
    return true;
  }, [session, state.branchId, state.linesByBranch, splitting]);

  // Timeline callbacks.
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

  const select = useCallback(
    (selection: Selection) => requestSwitch(() => {
      clearOpenBeat();
      setFinishedId(null);
      const line = session.state.lines.find(l => l.id === selection.lineId);
      session.select(mode === 'timing' && line ? timingSelection(line, selection) : selection);
    }),
    [requestSwitch, session, clearOpenBeat, mode],
  );

  const startRepair = useCallback(() => {
    const live = session.state;
    if (live.refreshFailed) {
      toast(tr('workspace.lyrics.repair.refreshFailed'), { label: tr('workspace.lyrics.repair.reload'), run: () => void session.refresh() });
      return;
    }
    if (audio?.playing || live.branchId !== state.branchId || isSessionTimingBusy(session)) {
      toast(tr('workspace.lyrics.repair.waitSync'));
      return;
    }
    const target = firstIncompleteTarget(live, lineTiming);
    if (!target) return;
    select(target.selection);
    if (target.initial) props.onStartRepair?.(target.initial);
    else toast(tr('workspace.lyrics.repair.located'));
  }, [session, audio, select, lineTiming, state.branchId, props.onStartRepair]);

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
    (selection: Selection, { additive, extend }: TimelineModifiers, source: string) => requestSwitch(() => {
      const changed = source !== session.state.branchId;
      if (changed) session.selectBranch(source);
      if (extend && !changed) {
        const anchor = session.navigationRange?.anchorId ?? session.state.selection?.lineId;
        markLines(new Set(extendLineSelection(session.state.lines, anchor, selection.lineId)));
      } else if (additive && !changed) {
        const curMarked = markedRef.current;
        const curSel = session.state.selection;
        const next = new Set(curMarked.size ? curMarked : curSel ? [curSel.lineId] : []);
        if (next.has(selection.lineId)) next.delete(selection.lineId);
        else next.add(selection.lineId);
        markLines(next);
        if (modeRef.current !== 'edit' && next.size === 1) select({ lineId: [...next][0]! });
      } else {
        setLocalMarks((prev) => (prev.size ? new Set() : prev));
        setEditTokens((prev) => (prev ? null : prev));
        select(selection);
      }
    }),
    [session, markLines, select, requestSwitch],
  );
  const handleTimelineBox = useCallback((ids: string[], options: { additive: boolean }, source: string) => {
    requestSwitch(() => {
      const same = source === session.state.branchId;
      if (!same) session.selectBranch(source);
      const next = new Set(same && options.additive ? markedRef.current : []);
      for (const id of ids) next.add(id);
      if (ids[0]) session.select({ lineId: ids[0] });
      markLines(next);
    });
  }, [session, requestSwitch, markLines]);
  const loopAvailable = !!selectedLine && isTimed(selectedLine);
  const transportNode = useMemo(
    () =>
      audio ? (
        <Transport
          audio={audio}
          lines={state.lines}
          loopLine={loopLine}
          onLoopLine={setLoopLine}
          loopAvailable={loopAvailable}
          lyricsMode={mode}
          keymapOverrides={prefs.keymapOverrides}
        />
      ) : null,
    [audio, state.lines, loopLine, loopAvailable, mode, prefs.keymapOverrides],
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
      top={props.repair && mode !== 'quickEdit' && (
        <RepairBar task={props.repair} session={session} audio={audio} recording={!!openBeat}
          play={timingKeyLabels('togglePlay', prefs.keymapOverrides).join(t('workspace.lyrics.or'))}
          strike={timingKeyLabels('strikeBeat', prefs.keymapOverrides).join(t('workspace.lyrics.or'))}
          onSelect={selection => { setLocalMarks(new Set()); setEditTokens(null); select(selection); }}
          onEstimate={handleFillMissingTimesClick}
          onEditRange={lineId => {
            // 撤销删行时可能恢复到该句的某个字。按用户请求选回整句，再聚焦起点。
            const source = document.activeElement;
            const branchId = session.state.branchId;
            setLocalMarks(new Set());
            setEditTokens(null);
            select({ lineId });
            requestAnimationFrame(() => {
              const live = session.state;
              if (live.branchId !== branchId || live.selection?.lineId !== lineId || live.selection.tokenId ||
                  audio?.playing || document.activeElement !== source) return;
              stageRootRef.current?.querySelector<HTMLInputElement>('.sf-timing .tb-time input')?.focus();
            });
          }}
          onEditText={lineId => requestSwitch(() => { changeMode('edit'); setInlineEditingLineId(lineId); })} />
      )}
      stage="center"
      left={{
        label: t('workspace.lyrics.linesLabel'),
        ...(mode === 'quickEdit' && { collapsed, onCollapsedChange: setCollapsed }),
        content: (
          <LinePane
            timing={lineTiming}
            audio={audio}
            onStartRepair={props.onStartRepair && !props.repair && mode === 'timing' && !marked.size ? startRepair : undefined}
            estimateReview={slice.estimates && !props.repair && mode === 'timing' && !marked.size &&
              !lineTiming.openId && !lineTiming.recoveringId ? props.estimateReview : undefined}
            adding={adding} setAdding={setAdding}
            onManageBranches={() => openBranches('manage')}
            marked={marked}
            setMarked={requestMarks}
            requestSwitch={requestSwitch}
            performerMarkers={performerMarkers}
            openPerformers={setPerformerEntry}
            session={session}
            state={paneDocState}
            selectedLineId={recoveringId ?? openId ?? state.selection?.lineId}
            mode={mode}
            actions={actions}
            onOpenLineRuby={handleOpenLineRuby}
            appearance={props.appearance}
            orchestration={props.orchestration}
            onOpenPage={props.onOpenLegacy}
            onOpenPicture={props.onOpenPicture}
            onClearBranchTiming={handleClearBranchTimingClick}
          />
        ),
      }}
      center={
        <>
          <AddLyricsDialogs session={session} adding={adding} setAdding={setAdding}
            dirtyIds={quickActions.current?.dirtyIds} onLink={actions.openLink} />
          {branchMode && <BranchDialog session={session} orchestration={props.orchestration} mode={branchMode}
            splitOnCreate={mode === 'quickEdit'} dirtyIds={quickActions.current?.dirtyIds}
            onClose={() => setBranchMode(null)}
            onCreated={(id, splitView) => {
              if (quickActions.current) quickActions.current.created(id, splitView);
              else session.selectBranch(id);
            }}
            onLink={actions.openLink} />}
          {mode !== 'quickEdit' && <LyricsToolbar
            onBranches={openBranches}
            lineRange={slice.lineRange}
            performerScopes={performerScopes}
            performerEntry={performerEntry}
            closePerformerEntry={handleClosePerformerEntry}
            session={session}
            state={paneDocState}
            mode={mode}
            onModeChange={handleModeChange}
            onModePointerPress={handleModePointerPress}
            selectedLine={paneSelectedLine}
            dictStatus={dictStatus}
            englishDictReady={englishDictReady}
            dictRevision={dictRevision}
            furiganaBusy={furiganaBusy}
            feedback={feedback}
            languages={languages}
            onLanguage={handleLanguageChange}
            openPhoneticsRequest={openPhoneticsRequest}
            onApplyPhonetics={runPhoneticsPipeline}
            prefs={prefs}
            onUpdatePrefs={handleUpdatePrefs}
            unannotatedSpots={activeUnannotatedSpots}
            onJumpNextUnannotated={splitting ? () => requestSwitch(handleJumpNextUnannotated) : handleJumpNextUnannotated}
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
            onOpenPage={props.onOpenLegacy}
            onOpenPicture={props.onOpenPicture}
          />}

          {mode === 'edit' && session.supports('project-sessions.performers.read') &&
            <PerformerStrip session={session} state={docState} scopes={performerScopes} disabled={splitting} />}
          {mode === 'quickEdit' ? (
            <FullTextQuickEdit
              session={session}
              audio={audio}
              singing={prefs.singing}
              guard={lyricsGuard}
              onSaveProject={props.onSave}
              header={<LyricsModeControls mode={mode} session={session} state={paneDocState}
                onModeChange={handleModeChange} onModePointerPress={handleModePointerPress} onBranches={openBranches} />}
              actions={quickActions}
              languages={languages}
              orchestration={props.orchestration}
              onTiming={startTiming}
              onDictionary={handleOpenDictManager}
              onPrepare={() => {
                prepareAfterMount.current = true;
                changeMode('edit');
              }}
              onAdd={setAdding}
              onLink={actions.openLink}
              onLineList={() => setCollapsed(value => !value)}
              collapsed={collapsed}
              expanded={expanded}
              onTimeline={audio ? expandTimeline : undefined}
            />
          ) : (
            <LyricsStageCanvas
              {...(mode === 'edit' ? { split } : {})}
              timing={lineTiming}
              finishedId={finishedId}
              onAddLyrics={setAdding}
              repairing={!!props.repair}
              selectedEstimate={!!slice.estimates?.targets.some(t => t.branchId === slice.branchId &&
                t.lineId === slice.selection?.lineId && t.tokenId === slice.selection.tokenId && !slice.selection.segmentId)}
              pausedCue={!props.repair && audio && (
                <PausedCue state={state} session={session} audio={audio} keys={prefs.keymapOverrides} languages={languages}
                  finishedId={finishedId} needsWordTimes={needsWordTimes} onPhonetics={() => setOpenPhoneticsRequest(n => n + 1)} onSelect={select}
                  onPreview={(line, timeUs) => {
                    if (audio.playing || !session.state.lines.includes(line)) return;
                    audio.seek(timeUs);
                    if (props.onOpenLegacy) {
                      props.appearance?.focusLyricLine(line);
                      props.onOpenLegacy('appearance');
                    } else props.onOpenPicture({ kind: 'lines', branchId: line.branchId, lineId: line.id });
                  }} />
              )}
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
              keymapOverrides={prefs.keymapOverrides}
              tagOffsetMs={prefs.tagOffsetMs}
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
            onReturnToPreview={() => {
              if (pendingAction) {
                const { branchId, selection, lines } = session.state;
                const targetChanged = branchId !== pendingAction.branchId || session.latestRevision !== pendingAction.revision ||
                  (pendingAction.scope === 'line' && (
                    selection?.lineId !== pendingAction.lineId ||
                    !lines.some((l) => l.id === pendingAction.lineId && l.text === pendingAction.lineText)
                  ));
                if (targetChanged) {
                  toast(tr('workspace.lyrics.dictTargetChanged'));
                  return;
                }
              }
              setOpenPhoneticsRequest((n) => n + 1);
            }}
          />

          <ResplitBranchDialog session={session} branchId={state.branchId} open={resplitBranchOpen} onClose={() => setResplitBranchOpen(false)} />
          {dialogs}
        </>
      }
      timeline={!!audio && !compact && (mode === 'quickEdit' ? 'quickEdit' : true)}
      dock={
        <>
          <NoAudioBar session={session} />
          {audio && compact && <QuickPlayer audio={audio}>
            {transportNode}
            <span className="spacer" />
            <Button size="sm" variant="ghost" icon="waves" onPress={expandTimeline}>{t('workspace.lyrics.expandTimeline')}</Button>
          </QuickPlayer>}
          {audio && !compact && (
            <Timeline
              key={state.summary.audioAssetId}
              marked={marked.size ? marked : undefined}
              page="lyrics"
              session={session}
              orchestration={props.orchestration}
              guardSwitch={requestSwitch}
              selectionBranchId={state.branchId}
              focusBranch={timingEntryId}
              onOpenOrchestration={props.onOpenLegacy ? () => props.onOpenLegacy?.('orchestration') : undefined}
              onOpenPictureBand={target => props.onOpenPicture({ kind: 'band', target })}
              onSelectLines={handleTimelineBox}
              audio={audio}
              selection={state.selection}
              frameRate={session.frameRate}
              onSelect={handleTimelineSelect}
              validateTimeDrag={validateTimeDrag}
              {...(supportsShiftLine ? { onShiftBranchLine: shiftBranchLine } : {})}
              {...(supportsRubySegmentTimes ? { onCommitBranchRuby: commitBranchRuby } : {})}
              {...(session.supportsCommand('lyrics.setTimeRange') ? { onCommitBranchLine: commitBranchLine } : {})}
              {...(session.supportsCommand('lyrics.setTokenTimes') ? { onCommitBranchTokens: commitBranchTokens } : {})}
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
  split?: LineSplit;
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
    const isControl = (event: KeyboardEvent) => event.composedPath().some(node => node instanceof HTMLElement &&
      (node.matches('[data-cut], [data-split-controls]') || node instanceof HTMLInputElement ||
        ['slider', 'switch', 'checkbox', 'radio'].includes(node.getAttribute('role') ?? '')));
    const playback = watchPlaybackShortcut(() => latest.current.audio?.toggle(), event => {
      if (!isTimingPlayKey(event, latest.current.prefs.keymapOverrides)) return false;
      const target = event.target instanceof Element ? event.target : undefined;
      // 仅字间切点用空格切换。自定义播放键仍让出控件和演唱者栏的本地按键。
      if (isPlaybackSpace(event)) return !target?.closest('[data-cut]');
      return !target?.closest('.performer-strip') && !isControl(event);
    });
    const controlOwnsKey = (event: KeyboardEvent) => isEditing(event) || playback.overlayActive() || isControl(event);

    const onPerformerKey = (event: KeyboardEvent) => {
      if (!/^Digit[0-9]$/.test(event.code) && (event.code || !/^[0-9]$/.test(event.key))) return;
      if (event.defaultPrevented || controlOwnsKey(event)) return;
      const { session, mode, prefs, performerScopes } = latest.current;
      const intent = resolveTimingKeyAction(event, mode, prefs.keymapOverrides);
      if (latest.current.split?.draft || intent?.kind !== 'assignPerformer' || session.state.summary.isReadOnly || !session.supportsCommand('lyrics.setPerformers')) return;
      const scope = performerScopes[0];
      if (!scope || scope.value === 'branch' || session.state.pendingCommands || session.state.syncing) return;
      const person = session.state.performers[intent.digit - 1];
      if (intent.digit && !person) return;
      event.preventDefault();
      event.stopPropagation();
      const common = { type: 'lyrics.setPerformers' as const, targets: scope.targets };
      if (person) void assignPerformers(session, { ...common, mode: intent.toggle ? 'toggle' : 'set', performerIds: [person.id] },
        tr(intent.toggle ? 'workspace.lyrics.performer.toggle' : 'workspace.lyrics.performer.assign', { scope: scope.label, name: person.name }));
      else void assignPerformers(session, { ...common, mode: 'inherit' }, tr('workspace.lyrics.performer.inherit', { scope: scope.label }));
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (controlOwnsKey(event)) return;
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

      const split = latest.current.split;
      if (split?.draft && (key === 'escape' || (mod && (key === 'z' || key === 'y' || key === 'enter')))) {
        event.preventDefault();
        if (key === 'escape') split.draft.switchTo ? split.resume() : split.cancel();
        else if (key === 'z' && !event.shiftKey) split.undo();
        else if (key === 'enter') void split.apply();
        return;
      }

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
      if (split?.draft && intent.kind !== 'prevLine' && intent.kind !== 'nextLine') return;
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
          if (session.state.summary.isReadOnly) {
            session.notify({ level: 'info', message: tr('workspace.lyrics.readOnlyHint') });
            return;
          }
          if (!audio) {
            session.notify({ level: 'warning', message: tr('workspace.lyrics.loadAudioFirst') });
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
            void clearTiming(session, {
              type: 'lyrics.clearRubySegmentTime',
              target: segmentTarget(line, seg.ruby, seg.segment.id),
            }, seg.segment.text);
          } else if (session.supportsCommand('lyrics.clearTokenTime')) {
            const token = line.tokens.find(t => t.id === selection.tokenId);
            if (token) void clearTiming(session, {
              type: 'lyrics.clearTokenTime',
              target: { branchId: line.branchId, lineId: line.id, tokenId: token.id },
            }, token.text);
          }
          return;
        }

        case 'speedDown':
        case 'speedUp': {
          event.preventDefault();
          if (!audio) return;
          const delta = (intent.kind === 'speedUp' ? 1 : -1) * (intent.fine ? 0.05 : 0.1);
          const next = audio.stepRate(delta);
          toast(tr('workspace.lyrics.playbackRate', { rate: next.toFixed(2).replace(/\.?0+$/, '') }));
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
          if (next && split?.draft) split.requestSwitch(() => session.select(next));
          else if (next || range) session.select(next ?? range);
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
      if (!prefs.holdToClose || mode !== 'timing' || !audio || controlOwnsKey(event)) return;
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
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      playback.dispose();
      heldStrikesRef.current.clear();
      window.removeEventListener('keydown', onPerformerKey, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);
}
