import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LyricBeatTarget, ProjectEditCommand, TokenTimeChange } from '../../protocol';
import type { AppearanceStore } from '../appearance/appearance-store';
import type { AudioController } from '../audio/audio-controller';
import { NoAudioBar } from '../audio/NoAudioBar';
import { Transport } from '../audio/Transport';
import { DictionaryManagerDialog } from '../lyrics/DictionaryManagerDialog';
import { FullTextQuickEdit } from '../lyrics/FullTextQuickEdit';
import { useLineActions } from '../lyrics/line-actions';
import type { TemplateLibraryStore } from '../library/template-library-store';
import { LinePane } from '../lyrics/LinePane';
import { LyricsStageCanvas } from '../lyrics/LyricsStageCanvas';
import { LyricsToolbar } from '../lyrics/LyricsToolbar';
import { ResplitBranchDialog } from '../lyrics/ResplitDialogs';
import { RubyInlinePopover, type RubyPopoverAnchor } from '../lyrics/RubyInlinePopover';
import {
  collectBranchBeats,
  firstBeatSelectionForLine,
  lineHasAnyTiming,
  resolveTimingKeyAction,
  stepBranchBeat,
  timingSelection,
  stepContentToken,
  type LyricsWorkMode,
} from '../lyrics/timing-keymap';
import '../lyrics/lyrics-stage.css';
import { followSpans, lineTracks } from '../model/line-tracks';
import { isTimed, type EditorLine, type EditorToken, type Selection } from '../model/lyrics';
import { nudgedRange, rubyOf, segmentTarget, selectedSegment } from '../model/ruby-segments';
import { fromLyricTime, toMicros } from '../model/time';
import { graphemes } from '../model/token-segments';
import { isContentToken } from '../model/token-semantics';
import type { OrchestrationStore } from '../orchestration/orchestration-store';
import { defaultJapaneseDictStore, type DictCacheStatus } from '../phonetics/dict-store';
import { defaultJapaneseFuriganaService, partitionByUserDictionary } from '../phonetics/japanese-furigana';
import { annotate } from '../phonetics/annotate';
import { getEnglish, splitPronunciation } from '../phonetics/english';
import { splitJapaneseMora } from '../phonetics/mora-splitter';
import {
  applyTagOffsetUs,
  loadLanguageOverrides,
  loadTimingPreferences,
  saveLanguageOverrides,
  updateTimingPreferences,
  type TimingPreferences,
} from '../phonetics/timing-preferences';
import { loadUserDictionary } from '../phonetics/user-dictionary';
import type { EditorSession } from '../session/editor-session';
import { Timeline, type RubyTimeEdit, type TokenTimeEdit } from '../timeline/Timeline';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { useObservable } from '../ui/hooks';
import { StatusBar } from './StatusBar';
import { WorkLayout } from './WorkLayout';

import { BeatRecorder } from '../lyrics/beat-recorder';
import { TapFeedback } from '../audio/tap-feedback';
import { AnalysisRun, readingText, type Language } from '../phonetics/singing';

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
  const state = useObservable(session.state$);
  const { actions, dialogs } = useLineActions(session, props.onUndo);

  const [mode, setMode] = useState<LyricsWorkMode>('timing');
  const [prevNonQuickMode, setPrevNonQuickMode] = useState<Exclude<LyricsWorkMode, 'quickEdit'>>('timing');
  const [loopLine, setLoopLine] = useState(false);
  const [prefs, setPrefs] = useState<TimingPreferences>(() => loadTimingPreferences());
  const [dictStatus, setDictStatus] = useState<DictCacheStatus>({ installed: false, backend: 'none' });
  const [englishPrompt, setEnglishPrompt] = useState(false);
  const [dictDialogOpen, setDictDialogOpen] = useState(false);
  const [dictPromptReason, setDictPromptReason] = useState<string | undefined>(undefined);
  const [pendingFuriganaScope, setPendingFuriganaScope] = useState<'line' | 'branch' | null>(null);
  const [furiganaBusy, setFuriganaBusy] = useState(false);
  const furiganaLock = useRef(false);
  const langProjectKey = state.summary.name || session.projectSessionId;
  const [languages, setLanguages] = useState<Record<string, Language>>(() => loadLanguageOverrides(langProjectKey));
  useEffect(() => {
    setLanguages(loadLanguageOverrides(langProjectKey));
  }, [langProjectKey]);
  const handleLanguageChange = useCallback(
    (key: string, value: Language) => {
      setLanguages((prev) => {
        const next = { ...prev };
        if (value === 'auto') delete next[key];
        else next[key] = value;
        saveLanguageOverrides(langProjectKey, next);
        return next;
      });
    },
    [langProjectKey],
  );
  const [rubyAnchor, setRubyAnchor] = useState<RubyPopoverAnchor | null>(null);
  const [inlineEditingLineId, setInlineEditingLineId] = useState<string | null>(null);
  const [tokenMenuOpen, setTokenMenuOpen] = useState(false);
  const [resplitBranchOpen, setResplitBranchOpen] = useState(false);

  const [openBeat, setOpenBeat] = useState<LyricBeatTarget | null>(null);
  const stageRootRef = useRef<HTMLDivElement | null>(null);
  const recorder = useMemo(() => new BeatRecorder(session, setOpenBeat), [session]);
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
      clearOpenBeat();
      setRubyAnchor(null);
      setInlineEditingLineId(null);
      setTokenMenuOpen(false);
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
    setTokenMenuOpen(false);
  }, [state.branchId, clearOpenBeat]);

  const selectedLineIndex = state.selection ? state.lines.findIndex((l) => l.id === state.selection!.lineId) : -1;
  const selectedLine = selectedLineIndex >= 0 ? state.lines[selectedLineIndex] : undefined;

  // Timeline reference tracks (translations or primary reference).
  const branches = state.branches;
  const tracks = useMemo(
    () => lineTracks({ branches, primaryBranchId: state.primaryBranchId, branchId: state.branchId, linesByBranch: state.linesByBranch }),
    [branches, state.primaryBranchId, state.branchId, state.linesByBranch],
  );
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

  // Open F2 inline ruby popover anchored to a specific token element.
  const openRubyPopover = useCallback(
    (lineId: string, tokenId: string, element: HTMLElement | null) => {
      if (prefs.pauseOnRubyPopover && audio?.playing) {
        audio.pause();
      }
      const el = element ?? stageRootRef.current?.querySelector<HTMLElement>(`[data-token-id="${tokenId}"]`) ?? null;
      setRubyAnchor({ lineId, tokenId, element: el });
    },
    [audio, prefs.pauseOnRubyPopover],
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
        const el = stageRootRef.current?.querySelector<HTMLElement>(`[data-token-id="${next.tokenId}"]`) ?? null;
        setRubyAnchor({ lineId: next.lineId, tokenId: next.tokenId!, element: el });
      });
    },
    [rubyAnchor, session],
  );

  async function smartSplit(scope: 'line' | 'branch') {
    if (furiganaLock.current) return;
    furiganaLock.current = true;
    setFuriganaBusy(true);
    try {
      if (session.state.linesRevision !== session.latestRevision) await session.refresh();
      const run = new AnalysisRun(session, scope);
      const needDict = prefs.englishSyllables && run.lines.some(l => /\p{Script=Latin}/u.test(l.text));
      const dict = needDict ? await getEnglish() : undefined;
      if (needDict && !dict) {
        setEnglishPrompt(true);
        setDictPromptReason('按音节切分需要 CMUdict。当前歌词未改动，安装后请重新切分。');
        setDictDialogOpen(true);
        return;
      }
      const edits = run.split(prefs, dict && (word => splitPronunciation(word, dict)));
      const done = await run.write(edits);
      toast(`智能切分 ${done} 行，跳过已计时 ${run.skipped} 行${done < edits.length ? '，未完成部分请核对' : ''}`);
    } catch (err) {
      session.notify({ level: 'warning', message: String(err) });
    } finally {
      furiganaLock.current = false;
      setFuriganaBusy(false);
    }
  }

  // Japanese Auto-Furigana pipeline (checks NAIST-jdic OPFS cache first; prompts download if absent).
  const runAutoFurigana = useCallback(
    async (scope: 'line' | 'branch') => {
      if (furiganaLock.current) return;
      furiganaLock.current = true;
      setFuriganaBusy(true);
      try {
        if (session.state.linesRevision !== session.latestRevision) await session.refresh();
        const run = new AnalysisRun(session, scope);
        const context = session.state.branches?.find(b => b.id === run.branch)?.language;
        const dictionary = loadUserDictionary();
        const texts = run.lines.map(line => {
          const masked = readingText(line.text, [languages[`line:${run.branch}:${line.id}`] ?? 'auto',
            languages[`branch:${run.branch}`] ?? 'auto', languages.project ?? 'auto'], context);
          let pos = 0;
          return partitionByUserDictionary(line.text, dictionary).map(part => {
            const start = pos;
            pos += part.text.length;
            return part.userEntry ? part.text : masked.slice(start, pos);
          }).join('');
        });
        if (!texts.some(t => /\p{Script=Han}/u.test(t) || dictionary.some(entry => t.includes(entry.surface)))) {
          toast(`无可注音的日语歌词，跳过已计时 ${run.skipped} 行`);
          return;
        }
        const status = await defaultJapaneseDictStore.getStatus();
        setDictStatus(status);
        if (!status.installed) {
          setPendingFuriganaScope(scope);
          setDictPromptReason('日语自动注音需要离线词典 NAIST-jdic（约 14~16 MB），下载或从本地导入后即可使用。');
          setDictDialogOpen(true);
          return;
        }
        const spans = await defaultJapaneseFuriganaService.analyzeLines(texts, { singing: prefs.singing, userDictionary: dictionary });
        spans.forEach((row,i) => {
          const original = run.lines[i]!.text;
          if (row.map(s => s.surface).join('') !== texts[i]) { spans[i] = []; return; }
          let pos = 0;
          for (const span of row) {
            span.surface = original.slice(pos, pos + span.surface.length);
            pos += span.surface.length;
          }
        });
        toast(await annotate(run, spans));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        session.notify({ level: 'error', message: `日语自动注音失败：${message}` });
      } finally {
        furiganaLock.current = false;
        setFuriganaBusy(false);
      }
    },
    [session, languages, prefs.singing],
  );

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
    feedback,
    session,
    audio,
    mode,
    prefs,
    recorder,
    clearOpenBeat,
    openRubyPopover,
    onInlineEditLine: setInlineEditingLineId,
    onToggleTokenMenu: () => setTokenMenuOpen((v) => !v),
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

  const commitTrackLine = useCallback(
    (branchId: string, lineId: string, startUs: number, endUs: number) =>
      void session.command({ type: 'lyrics.setTimeRange', target: { branchId, lineId }, startUs: toMicros(startUs), endUs: toMicros(endUs) }),
    [session],
  );

  const openTrackLine = useCallback(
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
            library={props.library}
            session={session}
            state={state}
            onUndo={props.onUndo}
            actions={actions}
            appearance={props.appearance}
            orchestration={props.orchestration}
            onOpenPage={props.onOpen}
            onClearBranchTiming={() => void handleClearBranchTiming()}
          />
        ),
      }}
      center={
        <>
          <LyricsToolbar
            session={session}
            state={state}
            mode={mode}
            onModeChange={handleModeChange}
            selectedLine={selectedLine}
            dictStatus={dictStatus}
            furiganaBusy={furiganaBusy}
            feedback={feedback}
            languages={languages}
            onLanguage={handleLanguageChange}
            onSplit={smartSplit}
            prefs={prefs}
            onUpdatePrefs={handleUpdatePrefs}
            onAutoFurigana={(scope) => void runAutoFurigana(scope)}
            onOpenDictManager={() => {
              setPendingFuriganaScope(null);
              setDictPromptReason(undefined);
              setDictDialogOpen(true);
            }}
            onResplitLine={() => selectedLine && actions.run('resplit', selectedLine)}
            onResplitBranch={() => setResplitBranchOpen(true)}
            onFillMissingTimes={() => void handleFillMissingTimes()}
            onClearLineTokenTimesOnly={() => selectedLine && void handleClearLineTiming(selectedLine, true)}
            onClearLineTiming={() => selectedLine && void handleClearLineTiming(selectedLine, false)}
            onClearBranchTiming={() => void handleClearBranchTiming()}
            appearance={props.appearance}
            orchestration={props.orchestration}
            onOpenPage={props.onOpen}
          />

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
              session={session}
              state={state}
              audio={audio}
              mode={mode}
              scrollMode={prefs.scrollMode}
              stageFontSize={prefs.stageFontSize}
              openBeat={openBeat}
              inlineEditingLineId={inlineEditingLineId}
              onInlineEditLine={setInlineEditingLineId}
              tokenMenuOpen={tokenMenuOpen}
              onTokenMenuOpenChange={setTokenMenuOpen}
              onOpenRubyPopover={openRubyPopover}
              onResplitLine={(line) => actions.run('resplit', line)}
              onClearLineTiming={() => selectedLine && void handleClearLineTiming(selectedLine, false)}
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
            onClose={() => {
              setEnglishPrompt(false);
              setDictDialogOpen(false);
              setPendingFuriganaScope(null);
              setDictPromptReason(undefined);
            }}
            promptReason={dictPromptReason}
            onStatusChange={setDictStatus}
            onReadyAction={
              pendingFuriganaScope
                ? () => {
                    const scope = pendingFuriganaScope;
                    setPendingFuriganaScope(null);
                    void runAutoFurigana(scope);
                  }
                : undefined
            }
            readyActionLabel={pendingFuriganaScope === 'branch' ? '立即为整个来源注音' : '立即为当前行注音'}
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
              audio={audio}
              lines={state.lines}
              selection={state.selection}
              frameRate={session.frameRate}
              onSelect={select}
              onCommitTokens={commitTokens}
              onCommitLine={commitLine}
              showRuby
              {...(session.supportsCommand('lyrics.setRubySegmentTimes') ? { onCommitRuby: commitRuby } : {})}
              lineTracks={tracks}
              followSpans={follows}
              onCommitTrackLine={commitTrackLine}
              onOpenTrackLine={openTrackLine}
              liveBeatTarget={openBeat}
              leading={
                <Transport
                  audio={audio}
                  loopLine={loopLine}
                  onLoopLine={setLoopLine}
                  loopAvailable={!!selectedLine && isTimed(selectedLine)}
                  help="Space 播放/暂停 · Q/W 调速 · Z/X 快退/快进 · 滚轮缩放波形"
                />
              }
            />
          )}
        </>
      }
      status={<StatusBar state={state} />}
    />
  );
}

/**
 * 模式 M1 工作区键盘状态机（Phase 1/3）：
 * - 焦点位于输入框、对话框、菜单、浮窗（含 RubyInlinePopover）时完全让出按键；
 * - Space 在捕获阶段接管全局播放/暂停；
 * - 打轴模式：J/K 双指轮指连打（lyrics.strikeBeat）、L 显式收尾（lyrics.closeBeat）、Backspace/G 撤回并自动回跳复听；
 * - 编辑模式：L 翻转停顿 ○、Enter 断行、Shift+Enter 合行、Ctrl+Enter 行内改词、Alt+方向键微调帧；
 * - 通用：Q/W 调速、Z/X 快退/快进、F2 原地注音浮窗、[ / ] 拆合注音拍点。
 */
function useLyricsKeymap(options: {
  feedback: TapFeedback;
  session: EditorSession;
  audio: AudioController | null;
  mode: LyricsWorkMode;
  prefs: TimingPreferences;
  recorder: BeatRecorder;
  clearOpenBeat: () => void;
  openRubyPopover: (lineId: string, tokenId: string, element: HTMLElement | null) => void;
  onInlineEditLine: (lineId: string | null) => void;
  onToggleTokenMenu: () => void;
  onClearLineTiming: (line: EditorLine, keepLineTime: boolean) => Promise<void>;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
}) {
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    const onSpace = (event: KeyboardEvent) => {
      if (event.key !== ' ' || event.ctrlKey || event.metaKey || event.altKey || isEditing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) latest.current.audio?.toggle();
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
        onToggleTokenMenu,
      } = latest.current;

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

      const intent = resolveTimingKeyAction(event, mode, prefs.keymapOverrides);
      if (!intent) return;

      const { lines, selection } = session.state;

      switch (intent.kind) {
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
          if (recorder.tap(kind, time) && prefs.sound) latest.current.feedback.play(prefs[kind], prefs.volume);
          return;
        }
        case 'undoBeat': {
          event.preventDefault();
          if (!event.repeat) void recorder.undo(audio, prefs.replayLeadMs);
          return;
        }

        case 'clearLineTiming': {
          event.preventDefault();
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
          clearOpenBeat();
          const deltaUs = intent.kind === 'seekBack' ? -2_000_000 : 3_000_000;
          audio.seek(Math.max(0, audio.playheadUs() + deltaUs));
          return;
        }

        case 'openRubyPopover': {
          event.preventDefault();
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
        case 'nextLine': {
          event.preventDefault();
          clearOpenBeat();
          const delta = intent.kind === 'nextLine' ? 1 : -1;
          const curIdx = selection ? lines.findIndex((l) => l.id === selection.lineId) : -1;
          const nextLine = lines[curIdx < 0 ? 0 : curIdx + delta];
          if (!nextLine) return;
          session.select(firstBeatSelectionForLine(nextLine));
          return;
        }

        case 'prevToken':
        case 'nextToken': {
          event.preventDefault();
          clearOpenBeat();
          const delta = intent.kind === 'nextToken' ? 1 : -1;
          const next = stepContentToken(lines, selection, delta);
          if (next) session.select(next);
          return;
        }

        case 'prevBeat':
        case 'nextBeat': {
          event.preventDefault();
          clearOpenBeat();
          const delta = intent.kind === 'nextBeat' ? 1 : -1;
          const beats = collectBranchBeats(lines);
          const next = stepBranchBeat(beats, selection, delta);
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

        case 'openTokenMenu': {
          event.preventDefault();
          if (selection?.tokenId) {
            onToggleTokenMenu();
          }
          return;
        }
      }
    };

    window.addEventListener('keydown', onSpace, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onSpace, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);
}

const NON_TEXT_INPUTS = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color']);

/** 这些角色的元素里按键归它们：对话框、侧面板（React Aria 的 Modal 都是 dialog）、菜单、原地注音浮窗。 */
const OVERLAY_ROLES = new Set(['dialog', 'alertdialog', 'menu']);

/**
 * 事件是否来自文字输入控件（包括 shadow DOM 里的 input）；复选框、开关等不算。
 * 来自对话框、菜单和下拉列表里的也算：它们是模态的，空格、方向键留给里面的控件。
 */
export function isEditing(event: Event): boolean {
  return event.composedPath().some(
    (node) =>
      node instanceof HTMLElement &&
      ((node instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(node.type)) ||
        node.tagName === 'TEXTAREA' ||
        node.isContentEditable ||
        OVERLAY_ROLES.has(node.getAttribute('role') ?? '') ||
        node.hasAttribute('data-trigger') ||
        (node.tagName === 'MDUI-DIALOG' && (node as HTMLElement & { open?: boolean }).open === true)),
  );
}
