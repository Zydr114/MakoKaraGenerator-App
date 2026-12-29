import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
  type RefObject,
} from 'react';
import { ObservableValue } from '../../client/observable';
import type { LyricBeatTarget, LyricTimingTarget, PerformerDto, ProjectEditCommand, RubyAnnotation, RubyTextSegment, TimingStatus } from '../../protocol';
import type { AudioController, AudioState } from '../audio/audio-controller';
import { isTimed, timeEditProblem, type EditorLine, type EditorToken, type Selection } from '../model/lyrics';
import { nudgedRange, rubyOf, segmentTarget, selectedSegment, stampedEnd, stampedStart, type TimeRange } from '../model/ruby-segments';
import { formatEditableTime, formatTime, fromLyricTime, parseTime, toMicros } from '../model/time';
import { graphemes } from '../model/token-segments';
import { isContentToken, type TokenKind } from '../model/token-semantics';
import type { ScrollMode, TimingPreferences, TimingActionId } from '../phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../session/editor-session';
import { applyWithUndo } from '../session/undo-action';
import { clearTiming } from './clear-timing';
import { Button, IconButton } from '../ui/Button';
import { InlineLineEditor } from './InlineLineEditor';
import { cls } from '../ui/cls';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { TextField } from '../ui/fields';
import { useObservableSelector } from '../ui/hooks';
import { Icon } from '../ui/Icon';
import { ContextMenu, MenuItem, MenuSection, MenuSeparator } from '../ui/Menu';
import { Tooltip } from '../ui/Tooltip';
import { isBulkSelection, tokenKey, type EditTokenSelection, type indexLyrics } from './edit-selection';
import { lineActionItems, type LineAction, type LineActions } from './line-actions';
import { splitSource } from '../model/line-split';
import { CutActions, CutCount, CutHeading, CutText, splitKey, type CutRow } from './LineCuts';
import { splitUnavailable, type LineSplit } from './useLineSplit';
import { useLyricDrag } from './useLyricDrag';
import { linePerformerScope, type PerformerMarkers } from '../model/performers';
import { PerformerDots, type OpenPerformerEntry } from './PerformersPopover';
import { StatusIcon } from './LineList';
import { lineTimingStatus, type LineTimingContext, type LineTimingStatus } from './timing-guide';
import { TimingCue } from './TimingCue';
import type { RecoveringState } from './beat-recorder';
import {
  buildTimedLineEntries,
  computeLinePhase,
  evalRubySegWipe,
  evalTokenWipe,
  findSingingLineId,
  getLineTimingPlan,
  getLineTokenMeta,
  type LinePaintPhase,
  type TimedLineEntry,
} from './stage-wipe-engine';
import {
  timingKeyLabels,
  beatKeyOf,
  beatDisplayTime,
  firstBeatSelectionForLine,
  lineHasAnyTiming,
  type LyricsWorkMode,
} from './timing-keymap';

import {
  computeGhostMap,
  computeGhostMapIncremental,
  type GhostCompanion,
  type GhostMapCache,
} from './ghost-companions';

export { computeGhostMap, type GhostCompanion };

type StageMenu =
  | { kind: 'tokens'; anchor: HTMLElement }
  | { kind: 'ruby'; anchor: HTMLElement; lineId: string; tokenId: string }
  | { kind: 'line'; anchor: HTMLElement; lineId: string; point?: { x: number; y: number } };

interface WipeTokenEntry {
  el: HTMLElement;
  tokenIndex: number;
  lastWipe: string;
  lastActive: boolean;
}

interface WipeRubyEntry {
  el: HTMLElement;
  tokenId: string;
  segmentId: string;
  lastWipe: string;
}

interface LineDomEntry {
  rowEl: HTMLElement | null;
  tokenEls: Map<string, HTMLElement>;
  wipeTokens: Map<string, WipeTokenEntry>;
  wipeRubies: Map<string, WipeRubyEntry>;
}

interface StageDomRegistry {
  setRow(lineId: string, el: HTMLElement | null): void;
  setTokenEl(lineId: string, tokenId: string, el: HTMLElement | null): void;
  setWipeToken(lineId: string, tokenId: string, tokenIndex: number, el: HTMLElement | null): void;
  setWipeRuby(lineId: string, tokenId: string, segmentId: string, el: HTMLElement | null): void;
  getLine(lineId: string): LineDomEntry | undefined;
  entries(): IterableIterator<[string, LineDomEntry]>;
}

const NOOP_SOURCE = { subscribe: () => () => undefined, get: () => undefined };

/**
 * 动态滚动卡拉 OK 打轴画布（Phase 3 §5.2）：
 * - 60fps 独立 rAF 循环直接操作 CSS 自定义属性 `--wipe`，绝不每帧触发 React 重渲染；
 * - 严格对齐 Phase 0 A1/B1（多拍注音按字素权重分段同步、无时间空白/标点跟亮桥接）；
 * - 三层字块（上层分拍注音、中层扫字正文、下层 ▸ / ▸▸ / ○ / ● / 虚线 Estimated 节奏点）；
 * - 同时间段/关联其他分支低对比度 Ghost 衬底层（严格只读，双击确认后切换分支）；
 * - 编辑模式支持双击行号/Ctrl+Enter 原地改词，以及拖选/Shift 范围/Ctrl 或 ⌘ 点击多选词元；
 * - 底部集成精确起止时间微调条与实时模式键位速查。
 */
export const LyricsStageCanvas = memo(function LyricsStageCanvas(props: {
  marked: ReadonlySet<string>;
  mark: (ids: ReadonlySet<string>) => void;
  index: ReturnType<typeof indexLyrics>;
  performerMarkers: PerformerMarkers;
  openPerformers: OpenPerformerEntry;
  editTokens: EditTokenSelection | null;
  setEditTokens: (selection: EditTokenSelection | null) => void;
  session: EditorSession;
  state: EditorState;
  audio: AudioController | null;
  mode: Exclude<LyricsWorkMode, 'quickEdit'>;
  scrollMode: ScrollMode;
  stageFontSize: number;
  showNextBeatHint?: boolean;
  pausedCue?: React.ReactNode;
  finishedId?: string | null;
  repairing?: boolean;
  selectedEstimate?: boolean;
  onAddLyrics?: (mode: 'paste' | 'import') => void;
  holdToClose?: boolean;
  keymapOverrides?: TimingPreferences['keymapOverrides'];
  tagOffsetMs?: number;
  openBeat: LyricBeatTarget | null;
  timing?: LineTimingContext;
  recovering?: RecoveringState | null;
  unannotatedTokenIds?: ReadonlySet<string> | undefined;
  onSelect: (selection: Selection) => void;
  inlineEditingLineId: string | null;
  onInlineEditLine: (lineId: string | null) => void;
  openStageMenuRef: RefObject<(() => boolean) | null>;
  onOpenRubyPopover: (lineId: string, tokenId: string, element: HTMLElement | null) => void;
  lineActions: LineActions;
  split?: LineSplit;
  onClearLineTiming: (line: EditorLine) => void;
  stageRootRef: RefObject<HTMLDivElement | null>;
}) {
  const {
    session,
    state,
    audio,
    mode,
    scrollMode,
    stageFontSize,
    showNextBeatHint = true,
    holdToClose = true,
    openBeat,
    recovering,
    unannotatedTokenIds,
    onSelect,
    inlineEditingLineId,
    onInlineEditLine,
    onOpenRubyPopover,
    lineActions,
    onClearLineTiming,
    stageRootRef,
  } = props;

  const keyText = (action: TimingActionId) => timingKeyLabels(action, props.keymapOverrides).join('/');
  const [hideCue, setHideCue] = useState(() => {
    try { return localStorage.getItem('mako.lyrics.hideTimingCue') === '1'; } catch { return false; }
  });
  const changeCue = (hidden: boolean) => {
    setHideCue(hidden);
    try { localStorage.setItem('mako.lyrics.hideTimingCue', hidden ? '1' : '0'); } catch { /* 仅保存在当前工作区。 */ }
  };
  const scrollRef = useRef<HTMLDivElement>(null);
  const { editTokens, setEditTokens } = props;
  const [menu, setMenu] = useState<StageMenu | null>(null);
  const menuAnchor = menu?.kind === 'tokens' ? menu.anchor : null;
  const { split } = props;
  const requestSwitch = split?.requestSwitch;
  const draft = split?.draft;
  // 沿歌词移动指针时只更新提示栏，避免逐字重绘整条轨道。
  const [preview] = useState(() => new ObservableValue<number | undefined>(undefined));
  const [frozen, freeze] = useState<EditorLine | null>();
  const expandingToken = useRef<HTMLElement | null>(null);
  const drag = useLyricDrag(state.lines, mode === 'edit' && !draft, active => freeze(active ? cutLine ?? null : undefined));
  const { index, mark, marked } = props;

  // Clear multi-token range when switching modes or branches.
  useEffect(() => {
    setEditTokens(null);
    setMenu(null);
  }, [mode, state.branchId]);

  const ghostCacheRef = useRef<GhostMapCache | undefined>(undefined);
  const ghostMap = useMemo(() => {
    const next = computeGhostMapIncremental(state, ghostCacheRef.current);
    ghostCacheRef.current = next;
    return next.map;
  }, [state.branchId, state.branches, state.linesByBranch, state.lines, state.primaryBranchId]);

  const selectedLineId = state.selection?.lineId;
  // 仅响应已激活的歌词页签。延迟挂载期间已转到输入框、弹窗等控件时不抢焦点。
  useLayoutEffect(() => {
    if (document.activeElement?.matches('[data-page="lyrics"][aria-current="page"]')) {
      stageRootRef.current?.focus({ preventScroll: true });
    }
  }, [stageRootRef]);
  const selectedTokenId = state.selection?.tokenId;
  const selectedSegmentId = state.selection?.segmentId;
  const selectedLineIndex = selectedLineId ? state.lines.findIndex((l) => l.id === selectedLineId) : -1;
  const selectedLine = selectedLineIndex >= 0 ? state.lines[selectedLineIndex] : undefined;
  const openBeatKey = openBeat ? beatKeyOf(openBeat) : null;
  // 开拍时写入光标已前进。跨句的末拍尚未收尾，视线应留在这一拍，下一拍仍可直接按键。
  const endingLine = mode === 'timing' && !recovering && openBeat && openBeat.lineId !== selectedLineId ? openBeat : null;
  // 左栏整句选择的下一拍是本句首个有效字。长句折行时让它进入视野，精调和清除仍针对整句。
  const firstBeatId = mode === 'timing' && selectedLine && !selectedTokenId && !openBeat && !marked.size &&
    props.timing?.needsWordTimes !== false ? firstBeatSelectionForLine(selectedLine).tokenId : undefined;
  const displayLineId = endingLine?.lineId ?? selectedLineId;
  const displayTokenId = endingLine?.tokenId ?? selectedTokenId ?? firstBeatId;
  // 回听时上一拍仍是后续落笔的起点，但舞台必须突出用户要补打的那一拍。
  const liveBeat = recovering ? null : openBeat;

  const audioPlaying = useObservableSelector<AudioState | undefined, boolean>(
    audio?.state$ ?? NOOP_SOURCE,
    (s) => !!s?.playing,
  );

  const playingRange = useObservableSelector<AudioState | undefined, boolean>(
    audio?.state$ ?? NOOP_SOURCE, s => !!s?.playing && s.rangeEndUs !== undefined,
  );
  const audition = playingRange && !openBeat && !recovering;
  const footerTarget = recovering ? '待补打' : endingLine ? '下一句' : !liveBeat ? undefined
    : liveBeat.tokenId !== selectedTokenId || liveBeat.segmentId !== selectedSegmentId ? '下一拍'
    : audioPlaying ? '正在记录' : '待收尾';
  // Keep refs for zero-React-render rAF wipe loop.
  const linesRef = useRef(state.lines);
  linesRef.current = state.lines;
  const linesByIdRef = useRef<Map<string, EditorLine>>(new Map());
  const timedLinesRef = useRef<TimedLineEntry[]>([]);
  const linePaintPhaseRef = useRef<Map<string, LinePaintPhase>>(new Map());
  const dirtyLineIdsRef = useRef<Set<string>>(new Set());

  const audioRef = useRef(audio);
  audioRef.current = audio;
  const scrollModeRef = useRef(scrollMode);
  scrollModeRef.current = scrollMode;
  const openBeatRef = useRef(openBeat);
  openBeatRef.current = openBeat;

  const activeSingingLineIdRef = useRef<string | null>(null);
  const lastScrollTargetRef = useRef<{ top: number; at: number } | null>(null);
  const pendingScrollRafRef = useRef<number>(0);
  const needsPaintRef = useRef(true);
  const scheduleWipeTickRef = useRef<() => void>(() => {});

  // 零 querySelectorAll 的增量 DOM 注册表（支持挂载/卸载/结构变化 O(1) 维护）
  const domMapRef = useRef<Map<string, LineDomEntry>>(new Map());
  const registry = useMemo<StageDomRegistry>(() => {
    const map = domMapRef.current;
    const ensure = (lineId: string): LineDomEntry => {
      let entry = map.get(lineId);
      if (!entry) {
        entry = { rowEl: null, tokenEls: new Map(), wipeTokens: new Map(), wipeRubies: new Map() };
        map.set(lineId, entry);
      }
      return entry;
    };
    const cleanupIfEmpty = (lineId: string, entry: LineDomEntry) => {
      if (!entry.rowEl && entry.tokenEls.size === 0 && entry.wipeTokens.size === 0 && entry.wipeRubies.size === 0) {
        map.delete(lineId);
      }
    };
    return {
      setRow(lineId, el) {
        if (el) {
          ensure(lineId).rowEl = el;
          dirtyLineIdsRef.current.add(lineId);
          scheduleWipeTickRef.current();
        } else {
          const entry = map.get(lineId);
          if (entry) {
            entry.rowEl = null;
            cleanupIfEmpty(lineId, entry);
          }
        }
      },
      setTokenEl(lineId, tokenId, el) {
        if (el) {
          ensure(lineId).tokenEls.set(tokenId, el);
        } else {
          const entry = map.get(lineId);
          if (entry) {
            entry.tokenEls.delete(tokenId);
            cleanupIfEmpty(lineId, entry);
          }
        }
      },
      setWipeToken(lineId, tokenId, tokenIndex, el) {
        if (el) {
          const entry = ensure(lineId);
          const prev = entry.wipeTokens.get(tokenId);
          if (prev && prev.el === el) {
            prev.tokenIndex = tokenIndex;
            return;
          }
          entry.wipeTokens.set(tokenId, { el, tokenIndex, lastWipe: '', lastActive: false });
          dirtyLineIdsRef.current.add(lineId);
          scheduleWipeTickRef.current();
        } else {
          const entry = map.get(lineId);
          if (entry) {
            entry.wipeTokens.delete(tokenId);
            cleanupIfEmpty(lineId, entry);
          }
        }
      },
      setWipeRuby(lineId, tokenId, segmentId, el) {
        const key = `${tokenId}:${segmentId}`;
        if (el) {
          const entry = ensure(lineId);
          const prev = entry.wipeRubies.get(key);
          if (prev && prev.el === el) return;
          entry.wipeRubies.set(key, { el, tokenId, segmentId, lastWipe: '' });
          dirtyLineIdsRef.current.add(lineId);
          scheduleWipeTickRef.current();
        } else {
          const entry = map.get(lineId);
          if (entry) {
            entry.wipeRubies.delete(key);
            cleanupIfEmpty(lineId, entry);
          }
        }
      },
      getLine(lineId) {
        return map.get(lineId);
      },
      entries() {
        return map.entries();
      },
    };
  }, []);

  // 仅在行引用发生变化时增量标脏该行并更新已计时行索引，绝不全量扫描 DOM。
  useMemo(() => {
    const prevById = linesByIdRef.current;
    const nextById = new Map<string, EditorLine>();
    for (let i = 0; i < state.lines.length; i++) {
      const line = state.lines[i]!;
      nextById.set(line.id, line);
      if (prevById.get(line.id) !== line) {
        dirtyLineIdsRef.current.add(line.id);
      }
    }
    for (const oldId of prevById.keys()) {
      if (!nextById.has(oldId)) {
        linePaintPhaseRef.current.delete(oldId);
        dirtyLineIdsRef.current.delete(oldId);
      }
    }
    linesByIdRef.current = nextById;
    timedLinesRef.current = buildTimedLineEntries(state.lines);
  }, [state.lines]);

  useEffect(() => {
    if (dirtyLineIdsRef.current.size > 0) {
      scheduleWipeTickRef.current();
    }
  }, [state.lines]);

  function findTokenElement(lineId: string, tokenId: string) {
    return registry.getLine(lineId)?.tokenEls.get(tokenId);
  }

  const scrollTargetToCenter = useCallback((lineId: string, smooth: boolean, tokenId?: string) => {
    const container = scrollRef.current;
    const lineEntry = registry.getLine(lineId);
    const lineEl = lineEntry?.rowEl;
    if (!container || !lineEl) return;
    const targetEl = (tokenId && lineEntry.tokenEls.get(tokenId)) || lineEl;
    const containerRect = container.getBoundingClientRect();
    const targetRect = targetEl.getBoundingClientRect();
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    const rawTop =
      container.scrollTop +
      (targetRect.top - containerRect.top) -
      container.clientHeight / 2 +
      targetRect.height / 2;
    const clamped = Math.max(0, Math.min(maxScroll, rawTop));
    if (Math.abs(container.scrollTop - clamped) < 6) return;
    const now = performance.now();
    const prev = lastScrollTargetRef.current;
    if (smooth && prev && Math.abs(prev.top - clamped) < 6 && now - prev.at < 450) return;
    lastScrollTargetRef.current = { top: clamped, at: now };
    container.scrollTo({ top: clamped, behavior: smooth ? 'smooth' : 'auto' });
  }, [registry]);

  // 缩放或分隔栏变化时，padding 和可视高度都会改变。只校正当前可见目标，不移动播放头和选区。
  const realignStage = useEffectEvent(() => {
    if (drag.active.current || mode !== 'timing' || scrollMode === 'free') return;
    const singing = scrollMode === 'follow' && audioPlaying && !openBeat && !recovering
      ? activeSingingLineIdRef.current : null;
    if (singing) scrollTargetToCenter(singing, false);
    else if (displayLineId) scrollTargetToCenter(displayLineId, false, displayTokenId);
  });
  useEffect(() => {
    const container = scrollRef.current;
    if (mode !== 'timing' || scrollMode === 'free' || !container || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => realignStage());
    observer.observe(container);
    return () => observer.disconnect();
  }, [mode, scrollMode]);

  // 合并同帧滚动计算到 rAF 中，避免 React commit 后立刻同步 getBoundingClientRect 触发强制回流。
  useEffect(() => {
    if (!selectedLineId || !displayLineId || drag.active.current) return;
    if (mode === 'edit') {
      const row = registry.getLine(selectedLineId)?.rowEl;
      const target = selectedTokenId ? findTokenElement(selectedLineId, selectedTokenId) : undefined;
      (target ?? row)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    if (scrollMode === 'free') return;
    if (pendingScrollRafRef.current) cancelAnimationFrame(pendingScrollRafRef.current);
    pendingScrollRafRef.current = requestAnimationFrame(() => {
      pendingScrollRafRef.current = 0;
      if (drag.active.current) return;
      scrollTargetToCenter(displayLineId, true, displayTokenId);
    });
    return () => {
      if (pendingScrollRafRef.current) {
        cancelAnimationFrame(pendingScrollRafRef.current);
        pendingScrollRafRef.current = 0;
      }
    };
  }, [mode, selectedLineId, selectedTokenId, displayLineId, displayTokenId, openBeatKey, scrollMode, scrollTargetToCenter, registry]);

  // 增量 O(activeLines) 扫字引擎：只访问活跃区间/跨界/脏行，暂停且无变化时自动停转零空转。
  useEffect(() => {
    if (mode === 'edit') {
      for (const [, entry] of registry.entries()) {
        if (entry.rowEl) delete entry.rowEl.dataset.singing;
      }
      activeSingingLineIdRef.current = null;
      needsPaintRef.current = true;
      scheduleWipeTickRef.current = () => {};
      return;
    }

    let frame = 0;
    let lastUs = Number.NaN;
    const baseProgressScratch = new Map<string, number>();

    const paintLine = (line: EditorLine, us: number) => {
      const dom = registry.getLine(line.id);
      if (!dom) return;
      const plan = getLineTimingPlan(line);
      baseProgressScratch.clear();

      for (const [tokenId, item] of dom.wipeTokens) {
        const progress = plan.hasTiming ? evalTokenWipe(line, plan, item.tokenIndex, us) : 0;
        if (dom.wipeRubies.size > 0) baseProgressScratch.set(tokenId, progress);
        const pct = progress <= 0 ? '0%' : progress >= 1 ? '100%' : `${(progress * 100).toFixed(2)}%`;
        if (pct !== item.lastWipe) {
          item.el.style.setProperty('--wipe', pct);
          item.lastWipe = pct;
        }
        const active = progress > 0.001 && progress < 0.999;
        if (active !== item.lastActive) {
          if (active) item.el.dataset.active = '1';
          else delete item.el.dataset.active;
          item.lastActive = active;
        }
      }

      if (dom.wipeRubies.size > 0) {
        for (const item of dom.wipeRubies.values()) {
          const fallback = baseProgressScratch.get(item.tokenId) ?? 0;
          const progress = plan.hasTiming ? evalRubySegWipe(plan, item.tokenId, item.segmentId, fallback, us) : 0;
          const pct = progress <= 0 ? '0%' : progress >= 1 ? '100%' : `${(progress * 100).toFixed(2)}%`;
          if (pct !== item.lastWipe) {
            item.el.style.setProperty('--wipe', pct);
            item.lastWipe = pct;
          }
        }
      }

      if (plan.hasTiming) {
        linePaintPhaseRef.current.set(line.id, computeLinePhase(plan, us));
      } else {
        linePaintPhaseRef.current.delete(line.id);
      }
    };

    const tick = () => {
      frame = 0;
      const a = audioRef.current;
      const playing = !!a?.playing;
      const us = a ? a.playheadUs() : 0;
      const dirty = dirtyLineIdsRef.current;
      const timeChanged = us !== lastUs;
      const forceAll = needsPaintRef.current;

      if (timeChanged || forceAll || dirty.size > 0) {
        lastUs = us;
        needsPaintRef.current = false;

        // 1) 先处理脏行（刚修改时间、清除时间或新挂载的行）
        const paintedInDirty = dirty.size > 0 ? new Set<string>() : null;
        if (dirty.size > 0) {
          const byId = linesByIdRef.current;
          for (const lineId of dirty) {
            const line = byId.get(lineId);
            if (line) {
              paintLine(line, us);
              paintedInDirty!.add(lineId);
            }
          }
          dirty.clear();
        }

        // 2) 增量遍历已计时行：跳过已处于稳态 before/after 的行（每帧通常只更新 0~1 行）
        const timedEntries = timedLinesRef.current;
        if (timeChanged || forceAll) {
          const phases = linePaintPhaseRef.current;
          for (let i = 0; i < timedEntries.length; i++) {
            const { line, plan } = timedEntries[i]!;
            if (paintedInDirty?.has(line.id)) continue;
            const targetPhase = computeLinePhase(plan, us);
            const prevPhase = phases.get(line.id);
            if (!forceAll && prevPhase === targetPhase && targetPhase !== 'active') continue;
            paintLine(line, us);
          }
        }

        // 3) 高亮当前正在唱的行（仅查已计时行，语义与 lineAt 1:1 一致）
        const singingId = findSingingLineId(timedEntries, us);
        if (singingId !== activeSingingLineIdRef.current) {
          if (activeSingingLineIdRef.current) {
            const prevEl = registry.getLine(activeSingingLineIdRef.current)?.rowEl;
            if (prevEl) delete prevEl.dataset.singing;
          }
          activeSingingLineIdRef.current = singingId;
          if (singingId) {
            const nextEl = registry.getLine(singingId)?.rowEl;
            if (nextEl) nextEl.dataset.singing = '1';
            if (scrollModeRef.current === 'follow' && playing && !openBeatRef.current) {
              scrollTargetToCenter(singingId, true);
            }
          }
        }
      }

      if (playing || dirty.size > 0 || needsPaintRef.current) {
        frame = requestAnimationFrame(tick);
      }
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(tick);
    };
    scheduleWipeTickRef.current = schedule;
    needsPaintRef.current = true;
    schedule();

    const unsubReset = audio?.timelineReset$.subscribe(() => {
      needsPaintRef.current = true;
      schedule();
    });

    return () => {
      scheduleWipeTickRef.current = () => {};
      unsubReset?.();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [mode, audio, audioPlaying, scrollTargetToCenter, registry]);

  const handleGhostDoubleClick = useCallback(
    async (ghost: GhostCompanion) => {
      const ok = await confirmAction({
        headline: `切换到「${ghost.branchName}」进行编辑？`,
        description: `这一行属于「${ghost.branchName}」，这里只能查看。切换后会选中这一行。`,
        confirmText: '切换分支',
      });
      if (!ok) return;
      const open = () => {
        session.selectBranch(ghost.branchId);
        session.select({ lineId: ghost.lineId });
      };
      if (requestSwitch) requestSwitch(open);
      else open();
    },
    [session, requestSwitch],
  );

  const hasTokenSelection = mode === 'edit' && !marked.size && !!selectedLine && !!selectedTokenId;
  const menuLineIndex = menu && menu.kind !== 'tokens' ? state.lines.findIndex(l => l.id === menu.lineId) : -1;
  const menuLine = state.lines[menuLineIndex];
  const rubyTarget = menu?.kind === 'ruby' ? menuLine?.tokens.find(t => t.id === menu.tokenId) : menuLine?.tokens.find(isContentToken);
  const rubyLabel = menu?.kind === 'ruby' && rubyTarget ? graphemes(rubyTarget.text) : [];
  const multiLine = mode === 'edit' && menuLine && marked.has(menuLine.id) && marked.size > 1;

  function openSelectionMenu() {
    if (draft || drag.active.current || inlineEditingLineId) return false;
    const lineId = mode === 'edit' && marked.size ? marked.values().next().value : selectedLineId;
    if (!lineId) return false;
    const tokenId = mode === 'edit' && marked.size ? undefined : selectedTokenId;
    const token = tokenId && findTokenElement(lineId, tokenId);
    if (token && (mode === 'edit' || token.classList.contains('kind-content'))) {
      token.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      setMenu(mode === 'edit' ? { kind: 'tokens', anchor: token } : { kind: 'ruby', anchor: token, lineId, tokenId });
    } else {
      const anchor = registry.getLine(lineId)?.rowEl?.querySelector<HTMLElement>('.slg-num');
      if (!anchor) return false;
      anchor.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      setMenu({ kind: 'line', anchor, lineId });
    }
    return true;
  }
  useImperativeHandle(props.openStageMenuRef, () => openSelectionMenu);

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    if (draft) { event.preventDefault(); return; }
    if (!(event.target instanceof Element) || event.target.closest('button, input, textarea, .stage-ghost-group, .stage-inline-editor')) return;
    const row = event.target.closest<HTMLElement>('[data-stage-line]');
    const lineId = row?.dataset.stageLine;
    if (!row || !lineId) return;
    event.preventDefault();
    if (drag.active.current) return;
    const anchor = event.target.closest<HTMLElement>('.stage-tok[data-token-id]');
    const tokenId = anchor?.dataset.tokenId;
    // 打轴时菜单单独记录目标，浏览菜单不会移动打轴光标或清掉正在录制的拍。
    if (mode === 'timing' && anchor?.classList.contains('kind-content') && tokenId) {
      setMenu({ kind: 'ruby', anchor, lineId, tokenId });
    } else if (mode === 'edit' && anchor && tokenId) {
      if (!editTokens?.ids.has(tokenKey(lineId, tokenId))) {
        if (marked.size) mark(new Set());
        setEditTokens(null);
        onSelect({ lineId, tokenId });
      }
      setMenu({ kind: 'tokens', anchor });
    } else {
      if (mode === 'edit' && !marked.has(lineId)) {
        if (marked.size) mark(new Set());
        setEditTokens(null);
        onSelect({ lineId });
      }
      const gutter = event.target.closest<HTMLElement>('.stage-line-gutter');
      setMenu(gutter ? { kind: 'line', lineId, anchor: gutter }
        : { kind: 'line', lineId, anchor: row, point: { x: event.clientX, y: event.clientY } });
    }
  }

  // 只有选区完整落在同一行内，才能使用行内编辑命令。
  const selection = useMemo(() => {
    if (!menuAnchor || !hasTokenSelection) return null;
    const tokens = selectedLine.tokens.filter(t => editTokens
      ? editTokens.ids.has(tokenKey(selectedLine.id, t.id)) : t.id === selectedTokenId);
    if (!tokens.length || (editTokens && tokens.length !== editTokens.ids.size)) return null;
    return { line: selectedLine, lineIndex: selectedLineIndex, tokens,
      from: selectedLine.tokens.indexOf(tokens[0]!), to: selectedLine.tokens.indexOf(tokens[tokens.length - 1]!) };
  }, [menuAnchor, hasTokenSelection, editTokens, selectedLine, selectedLineIndex, selectedTokenId]);

  function beginSelection(event: PointerEvent<HTMLDivElement>) {
    if (draft || mode !== 'edit' || event.button !== 0 || !(event.target instanceof Element)
      || event.target.closest('button, input, textarea, .stage-ghost-group, [data-split-controls]')) return;
    const row = event.target.closest<HTMLElement>('[data-stage-line]')?.dataset.stageLine;
    const viewport = scrollRef.current;
    if (!row || !viewport) return;
    const additive = event.ctrlKey || event.metaKey;
    const token = event.target.closest<HTMLElement>('[data-token-id]')?.dataset.tokenId;
    const extend = event.shiftKey && selectedLineId;
    if (!token) {
      const anchor = extend || row;
      const base = additive ? marked.size ? marked : selectedLineId ? [selectedLineId] : [] : [];
      const apply = (ids: Set<string>) => {
        mark(ids);
        setEditTokens(null);
      };
      if (extend || additive) {
        const ids = new Set(base);
        if (extend) for (const id of index.lineRange(anchor, row)) ids.add(id);
        else if (!ids.delete(row)) ids.add(row);
        apply(ids);
        drag.consumed.current = true;
      }
      let previous = row;
      let anchorSelected = selectedLineId === anchor && !selectedTokenId;
      drag.start(event, viewport, hit => {
        const id = hit.closest<HTMLElement>('[data-stage-line]')?.dataset.stageLine;
        if (!id || previous === id) return;
        previous = id;
        if (!extend && !additive && !anchorSelected) {
          onSelect({ lineId: anchor });
          anchorSelected = true;
        }
        apply(new Set([...base, ...index.lineRange(anchor, id)]));
      });
      return;
    }
    const start = tokenKey(row, token);
    const cursor = selectedLineId && selectedTokenId && !marked.size ? tokenKey(selectedLineId, selectedTokenId) : undefined;
    const anchor = extend && cursor ? cursor : start;
    const base = additive ? editTokens?.ids ?? new Set(cursor ? [cursor] : []) : extend ? editTokens?.baseIds ?? new Set<string>() : new Set<string>();
    let applied = cursor;
    const apply = (key: string, ids: Set<string>, baseIds: ReadonlySet<string>) => {
      const focus = index.tokens.get(key);
      if (marked.size) mark(new Set());
      if (focus && key !== applied) {
        onSelect(focus);
        applied = key;
      }
      if (!focus) onSelect({ lineId: row });
      setEditTokens(focus ? { lineId: focus.lineId, focusId: focus.tokenId, ids, baseIds } : null);
    };
    if (extend || additive) {
      drag.consumed.current = true;
      if (extend) apply(anchor, index.tokenRange(anchor, start, base), base);
      else {
        const ids = new Set(base);
        if (!ids.delete(start)) ids.add(start);
        apply(ids.has(start) ? start : [...ids].at(-1) ?? '', ids, ids);
      }
    }
    let previous = start;
    drag.start(event, viewport, (hit, x, y) => {
      const line = hit.closest<HTMLElement>('[data-stage-line]');
      if (!line || hit.closest('.stage-ghost-group')) return;
      let cell = hit.closest<HTMLElement>('[data-token-id]');
      if (!cell) {
        // In whitespace, choose the nearest token on this visual line, including wrapped lyrics.
        let best = Infinity;
        for (const candidate of line.querySelectorAll<HTMLElement>('[data-token-id]')) {
          const r = candidate.getBoundingClientRect();
          const distance = Math.max(0, r.left - x, x - r.right) + 1000 * Math.max(0, r.top - y, y - r.bottom);
          if (distance < best) { cell = candidate; best = distance; }
        }
      }
      if (!cell) return;
      const end = tokenKey(line.dataset.stageLine!, cell.dataset.tokenId!);
      if (end === previous) return;
      previous = end;
      apply(anchor, index.tokenRange(anchor, end, base), base);
    });
  }

  const contiguous = !!selection && selection.tokens.length === selection.to - selection.from + 1;

  // 词元菜单操作
  const runMergeSelectedTokens = async () => {
    if (!contiguous || !selection || selection.tokens.length < 2) return;
    const { line, from, to } = selection;
    const firstToken = line.tokens[from]!;
    const count = to - from;
    const edits: ProjectEditCommand[] = Array.from({ length: count }, () => ({
      type: 'lyrics.mergeToken',
      target: { branchId: line.branchId, lineId: line.id, tokenId: firstToken.id },
    }));
    const res = await session.applyEdits(edits);
    if (res.applied > 0) {
      setEditTokens(null);
      toast(`已合并 ${count + 1} 个词元`);
    }
  };

  const runSplitSingleToken = async () => {
    if (!selection || selection.tokens.length !== 1) return;
    const { line, from, tokens } = selection;
    const token = tokens[0]!;
    const chars = graphemes(token.text);
    if (chars.length < 2) return;
    if (isTimed(token) && session.supportsCommand('lyrics.splitToken')) {
      await session.command({
        type: 'lyrics.splitToken',
        target: { branchId: line.branchId, lineId: line.id, tokenId: token.id },
      });
      return;
    }
    if (session.supportsCommand('lyrics.resplitLine')) {
      const segments = [
        ...line.tokens.slice(0, from).map((t) => t.text),
        ...chars,
        ...line.tokens.slice(from + 1).map((t) => t.text),
      ];
      if (segments.join('') === line.text) {
        await session.command({
          type: 'lyrics.resplitLine',
          target: { branchId: line.branchId, lineId: line.id },
          segments,
          estimateTimes: false,
        });
      }
    }
  };

  const runClearSelectedTimes = async () => {
    if (!selection) return;
    const { line, tokens } = selection;
    const edits: ProjectEditCommand[] = tokens
      .filter((t) => t.startUs !== undefined)
      .map((t) => ({ type: 'lyrics.clearTokenTime', target: { branchId: line.branchId, lineId: line.id, tokenId: t.id } }));
    if (edits.length === 0) return;
    const res = await applyWithUndo(session, edits);
    if (res.applied > 0) {
      setEditTokens(null);
      toast(`已清除 ${res.applied} 处时间${res.batches > 1 ? `（${res.batches} 条历史）` : ''}`, res.undo);
    }
  };

  const runClearSelectedRuby = async () => {
    if (!selection) return;
    const { line, tokens } = selection;
    const edits: ProjectEditCommand[] = tokens
      .filter((t) => !!rubyOf(line, t.id))
      .map((t) => ({
        type: 'lyrics.setRubySegments',
        target: { branchId: line.branchId, lineId: line.id, tokenId: t.id },
        segments: [],
      }));
    if (edits.length === 0) return;
    const res = await applyWithUndo(session, edits);
    if (res.applied > 0) {
      setEditTokens(null);
      toast(`已清除 ${res.applied} 处注音${res.batches > 1 ? `（${res.batches} 条历史）` : ''}`, res.undo);
    }
  };

  const runToggleSelectedPhraseEnd = async () => {
    if (!selection) return;
    const { line, tokens } = selection;
    const edits: ProjectEditCommand[] = tokens
      .filter((t) => isContentToken(t))
      .map((t) => ({
        type: 'lyrics.togglePhraseEndHint',
        target: { branchId: line.branchId, lineId: line.id, tokenId: t.id },
      }));
    if (edits.length === 0) return;
    await session.applyEdits(edits);
  };

  const runSplitLineAtSelection = async () => {
    if (!selection || selection.from <= 0) return;
    const { line, from } = selection;
    const res = await session.command({
      type: 'lyrics.splitLine',
      target: { branchId: line.branchId, lineId: line.id },
      tokenIndex: from,
    });
    if (res?.changed) {
      setEditTokens(null);
      toast('已在该词元前断行');
    }
  };

  const runMergeWithPrevLine = async () => {
    if (!selection || selection.lineIndex <= 0) return;
    const { line } = selection;
    const res = await session.command({
      type: 'lyrics.mergeLines',
      target: { branchId: line.branchId, lineId: line.id },
    });
    if (res?.changed) {
      setEditTokens(null);
      toast('已与上一行合并');
    }
  };

  const multiple = mode === 'edit' && isBulkSelection(marked, editTokens);
  const detached = !!draft && (draft.source.line.branchId !== state.branchId || draft.source.line.id !== selectedLineId ||
    draft.source.line.text !== selectedLine?.text || state.lines[draft.index]?.id !== selectedLineId ||
    draft.source.line.tokens.some((t, i) => t.id !== selectedLine?.tokens[i]?.id || t.text !== selectedLine.tokens[i]?.text));
  const showCuts = !!split && mode === 'edit' && !inlineEditingLineId && (frozen !== undefined || !multiple) && !detached;
  const cutLine = showCuts ? (frozen !== undefined ? frozen : selectedLine) : undefined;
  const source = useMemo(() => cutLine ? draft?.source ?? splitUnavailable(session) ?? splitSource(cutLine) : undefined,
    [cutLine, session, draft?.source, state.summary?.isReadOnly]);
  useEffect(() => preview.set(undefined), [cutLine?.id, state.branchId, preview]);
  const cutRow: CutRow | undefined = split && source && typeof source !== 'string' ? { source, controller: split, preview } : undefined;
  const openCuts = useCallback((line: EditorLine) => lineActions.run('resplit', line), [lineActions]);
  const single = selection?.tokens.length === 1 ? selection.tokens[0] : undefined;
  const canClearTimes = selection?.tokens.some(t => t.startUs !== undefined) && session.supportsCommand('lyrics.clearTokenTime');
  const canClearRuby = selection?.tokens.some(t => !!rubyOf(selection.line, t.id)) && session.supportsCommand('lyrics.setRubySegments');
  const menuButton = mode === 'edit' && (selectedLine || marked.size > 0) && (
    <Button size="sm" variant="tonal" icon="more_horiz" aria-haspopup="menu" aria-expanded={!!menu}
      aria-keyshortcuts="J Shift+F10" onPress={openSelectionMenu}>
      {hasTokenSelection ? '词元操作' : '行操作'} · 右键 / J
    </Button>
  );
  const focusLineIndex = Math.max(0, endingLine ? state.lines.findIndex(l => l.id === endingLine.lineId) : selectedLineIndex);

  // 将编辑模式多选词元按行拆分，避免单行改动波及全部行；打轴模式恒为 undefined。
  const editTokensByLine = useMemo(() => {
    if (!editTokens || editTokens.ids.size === 0) return undefined;
    const map = new Map<string, Set<string>>();
    for (const key of editTokens.ids) {
      let ref = index.tokens.get(key);
      if (!ref) {
        try {
          const parsed = JSON.parse(key) as [string, string];
          if (Array.isArray(parsed) && parsed.length === 2) ref = { lineId: parsed[0], tokenId: parsed[1] };
        } catch {
          continue;
        }
      }
      if (!ref) continue;
      let set = map.get(ref.lineId);
      if (!set) {
        set = new Set();
        map.set(ref.lineId, set);
      }
      set.add(ref.tokenId);
    }
    return map;
  }, [editTokens, index]);

  // 稳定行/词元回调引用，彻底保护 memo(StageLineRow) 与 memo(StageTokenBlock)。
  const markedRef = useRef(marked);
  markedRef.current = marked;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const openPerformersRef = useRef(props.openPerformers);
  openPerformersRef.current = props.openPerformers;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const markRef = useRef(mark);
  markRef.current = mark;
  const setEditTokensRef = useRef(setEditTokens);
  setEditTokensRef.current = setEditTokens;
  const onOpenRubyRef = useRef(onOpenRubyPopover);
  onOpenRubyRef.current = onOpenRubyPopover;
  const onInlineEditLineRef = useRef(onInlineEditLine);
  onInlineEditLineRef.current = onInlineEditLine;

  const handleRowClickSelect = useCallback((line: EditorLine) => {
    if (markedRef.current.size) markRef.current(new Set());
    setEditTokensRef.current(null);
    onSelectRef.current(modeRef.current === 'edit' ? { lineId: line.id } : firstBeatSelectionForLine(line));
  }, []);

  const handleTokenSelect = useCallback((sel: Selection) => {
    if (markedRef.current.size) markRef.current(new Set());
    setEditTokensRef.current(null);
    onSelectRef.current(sel);
  }, []);

  const handleTokenOpenRuby = useCallback((lineId: string, tokenId: string, el: HTMLElement | null) => {
    onOpenRubyRef.current(lineId, tokenId, el);
  }, []);

  const handleOpenLinePerformers = useCallback((line: EditorLine, lineIndex: number, anchor: Element) => {
    const curMarked = markedRef.current;
    openPerformersRef.current({
      anchor,
      scope: curMarked.has(line.id) && curMarked.size > 1
        ? linePerformerScope(line.branchId, [...curMarked])
        : linePerformerScope(line.branchId, [line.id], `第 ${lineIndex + 1} 行`),
    });
  }, []);

  const handleStartInlineEdit = useCallback((lineId: string) => {
    onInlineEditLineRef.current(lineId);
  }, []);

  const handleCancelInlineEdit = useCallback(() => {
    onInlineEditLineRef.current(null);
  }, []);

  const handleCommitInlineEdit = useCallback(
    async (line: EditorLine, nextText: string) => {
      const { projectRevision } = session.state.summary;
      const result = await session.command({
        type: 'lyrics.setLineText',
        target: { branchId: line.branchId, lineId: line.id },
        text: nextText,
      }, {
        retryKey: JSON.stringify(['lyrics.setLineText', line.branchId, line.id]),
        guard: rev => rev === projectRevision && session.state.branchId === line.branchId &&
          session.state.lines.find(l => l.id === line.id)?.text === line.text && !session.state.summary.isReadOnly,
      });
      return !!result;
    },
    [session],
  );

  const canSetPerformers = session.supportsCommand('lyrics.setPerformers');
  const canSetLineText = session.supportsCommand('lyrics.setLineText');
  // 连打时同一行的按下、抬起和异步回执都可能刷新画布。复用未参与操作的行，
  // 免去逐拍创建全曲的 JSX 和比较每行的所有回调。行对象不可变，按引用弱缓存。
  const idleRows = useMemo(() => new WeakMap<EditorLine, ReactElement<ComponentProps<typeof StageLineRow>>>(), [
    canSetPerformers, canSetLineText, unannotatedTokenIds, registry, handleRowClickSelect, handleTokenSelect,
    handleTokenOpenRuby, handleOpenLinePerformers, handleStartInlineEdit, handleCancelInlineEdit,
    handleCommitInlineEdit, handleGhostDoubleClick,
  ]);
  const hideSingleTokenSelection = mode === 'edit' && (marked.size > 0 || !!editTokens || !!draft);
  const emptyTrack = !state.lines.length && state.branches && state.branches.length > 1
    ? state.branches.find(b => b.id === state.branchId)?.name : undefined;

  return (
    <div
      className={cls('lyrics-stage-shell', `mode-${mode}`, liveBeat && 'has-open-beat', audition && 'is-auditioning', !showNextBeatHint && 'hide-next-beat-hint')}
      style={{ '--stage-fs': `${stageFontSize}px` } as CSSProperties}
      ref={stageRootRef}
      id="lyrics-stage"
      role="region"
      aria-label={mode === 'timing' ? '歌词打轴舞台' : '歌词编辑舞台'}
      tabIndex={-1}
    >
      {mode === 'timing' && (!props.repairing || audioPlaying || recovering || openBeat) && !hideCue && state.lines.length > 0 && (!state.summary?.isReadOnly || !audioPlaying) && (
        <TimingCue lines={state.lines} selection={state.selection} playing={audioPlaying}
          finishedId={props.repairing ? null : props.finishedId}
          audition={audition && props.repairing ? 'range' : audition} audio={audio}
          staticLine={props.timing?.needsWordTimes === false}
          open={openBeat} recovering={recovering ?? null} hold={holdToClose} keys={props.keymapOverrides}
          offset={props.tagOffsetMs ?? 0} idle={props.pausedCue} onHide={() => changeCue(true)} />
      )}
      {showCuts && <CutHeading row={cutRow} preview={preview} reason={typeof source === 'string' ? source : undefined} />}
      <div
        className="lyrics-stage-scroll"
        ref={scrollRef}
        aria-label={mode === 'edit' ? '歌词编辑列表' : '动态歌词打轴画布'}
        onPointerDownCapture={drag.onPointerDownCapture}
        onPointerDown={beginSelection}
        onContextMenu={handleContextMenu}
        onClickCapture={event => {
          drag.onClickCapture(event);
          if (event.defaultPrevented || !(event.target instanceof Element)) return;
          // 非当前行第一次点击后展开字距，原指针可能落到另一个词甚至切点上。
          // 双击沿用第一次点中的词元。detail 由浏览器按系统双击设置提供。
          const first = expandingToken.current;
          expandingToken.current = null;
          if (showCuts && !draft && event.detail === 1 && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
            expandingToken.current = event.target.closest<HTMLElement>('.stage-line:not(.has-cuts) .stage-tok.kind-content');
          } else if (showCuts && !draft && event.detail === 2 && first && event.currentTarget.contains(first) &&
              first.closest<HTMLElement>('[data-stage-line]')?.dataset.stageLine === selectedLineId && selectedLineId && first.dataset.tokenId) {
            event.stopPropagation();
            expandingToken.current = first;
            handleTokenSelect({ lineId: selectedLineId, tokenId: first.dataset.tokenId });
            handleTokenOpenRuby(selectedLineId, first.dataset.tokenId, first);
            return;
          }
          if (!draft || event.target.closest('[data-split-controls], [data-cut], .stage-ghost-group')) return;
          const id = event.target.closest<HTMLElement>('[data-stage-line]')?.dataset.stageLine;
          if (!id) return;
          event.stopPropagation();
          if (id !== draft.source.line.id) onSelect({ lineId: id });
        }}
        onDoubleClickCapture={event => {
          if (expandingToken.current || (draft && !(event.target as Element).closest('.stage-ghost-group'))) event.stopPropagation();
          expandingToken.current = null;
        }}
        onWheel={() => {
          lastScrollTargetRef.current = null;
        }}
      >
        {state.lines.length === 0 ? (
          <div className="stage-empty">
            <Icon name="lyrics" className="stage-empty-ic" />
            <h3>{emptyTrack ? `「${emptyTrack}」还没有歌词` : audio ? '已有音频，还缺歌词' : '当前来源还没有歌词'}</h3>
            {state.summary?.isReadOnly ? <p>当前工程只读，请从左上角的工程菜单关闭并打开可编辑的工程。</p> : <>
              <p>{emptyTrack ? '可以添加文字，或在左上角切换歌词轨。' :
                audio ? '可以先试听，再添加要跟唱的文字。' : '可以先整理文字，稍后选择音频。'}</p>
              {props.onAddLyrics && state.branches && <div className="stage-empty-actions">
                {session.supportsCommand('lyrics.appendText') &&
                  <Button variant="filled" icon="content_paste" onPress={() => props.onAddLyrics?.('paste')}>粘贴歌词</Button>}
                {session.supportsCommand('lyrics.importAsset') &&
                  <Button variant="tonal" icon="upload_file" onPress={() => props.onAddLyrics?.('import')}>导入文件</Button>}
              </div>}
            </>}
          </div>
        ) : (
          <div className="stage-track">
            {state.lines.map((line, lineIndex) => {
              const isSelectedLine = line.id === selectedLineId;
              const hasOpenBeatLine = liveBeat?.lineId === line.id;
              const isMarked = marked.has(line.id);
              const relPos = mode === 'timing'
                ? (lineIndex < focusLineIndex ? 'past' : lineIndex > focusLineIndex ? 'future' : 'current')
                : undefined;
              const timeStatus = lineTimingStatus(line, props.timing);
              const ghosts = ghostMap.get(line.id);
              const linePerformers = props.performerMarkers.lines.get(line.id);
              const tokenPerformerColors = props.performerMarkers.tokenColorsByLine.get(line.id);
              const idle = mode === 'timing' && !isSelectedLine && !hasOpenBeatLine && !isMarked &&
                !editTokensByLine && inlineEditingLineId !== line.id && !(menu?.kind === 'ruby' && menu.lineId === line.id);
              const cached = idle && idleRows.get(line);
              if (cached && cached.props.lineIndex === lineIndex && cached.props.relPos === relPos &&
                cached.props.timeStatus === timeStatus && cached.props.ghosts === ghosts &&
                cached.props.linePerformers === linePerformers && cached.props.tokenPerformerColors === tokenPerformerColors) {
                return cached;
              }
              const row = (
                <StageLineRow
                  key={line.id}
                  line={line}
                  lineIndex={lineIndex}
                  mode={mode}
                  cutRow={line === cutLine ? cutRow : undefined}
                  onSplit={showCuts && line !== cutLine ? openCuts : undefined}
                  isSelectedLine={isSelectedLine}
                  hasOpenBeatLine={hasOpenBeatLine}
                  timeStatus={timeStatus}
                  relPos={relPos}
                  isMarked={isMarked}
                  bulkMarkCount={isMarked && marked.size > 1 ? marked.size : 0}
                  isLineOnlySelected={mode === 'edit' && !marked.size && isSelectedLine && !selectedTokenId}
                  firstBeatId={isSelectedLine && audio && !state.summary?.isReadOnly ? firstBeatId : undefined}
                  selectedTokenId={isSelectedLine && !hideSingleTokenSelection ? selectedTokenId : undefined}
                  selectedSegmentId={isSelectedLine && !hideSingleTokenSelection ? selectedSegmentId : undefined}
                  openBeatTokenId={hasOpenBeatLine ? liveBeat.tokenId : undefined}
                  openBeatSegmentId={hasOpenBeatLine ? liveBeat.segmentId : undefined}
                  rubyMenuTokenId={menu?.kind === 'ruby' && menu.lineId === line.id ? menu.tokenId : undefined}
                  isInlineEditing={inlineEditingLineId === line.id}
                  ghosts={ghosts}
                  linePerformers={linePerformers}
                  tokenPerformerColors={tokenPerformerColors}
                  editLineTokenIds={editTokensByLine?.get(line.id)}
                  unannotatedTokenIds={unannotatedTokenIds}
                  canSetPerformers={canSetPerformers}
                  canSetLineText={canSetLineText}
                  registry={registry}
                  onRowClickSelect={handleRowClickSelect}
                  onTokenSelect={handleTokenSelect}
                  onTokenOpenRuby={handleTokenOpenRuby}
                  onOpenLinePerformers={handleOpenLinePerformers}
                  onStartInlineEdit={handleStartInlineEdit}
                  onCancelInlineEdit={handleCancelInlineEdit}
                  onCommitInlineEdit={handleCommitInlineEdit}
                  onGhostDoubleClick={handleGhostDoubleClick}
                />
              );
              if (idle) idleRows.set(line, row);
              return row;
            })}
          </div>
        )}
      </div>

      {menu?.kind === 'ruby' && menuLine && rubyTarget && (
        <ContextMenu at={menu.anchor} label="注音操作" onClose={() => setMenu(null)}
          onAction={() => onOpenRubyPopover(menuLine.id, rubyTarget.id, menu.anchor)}>
          <MenuSection title={`第 ${menuLineIndex + 1} 行 · 「${rubyLabel.slice(0, 12).join('')}${rubyLabel.length > 12 ? '…' : ''}」`}>
            <MenuItem id="ruby" icon="translate" shortcut={keyText('openRubyPopover')}>编辑注音…</MenuItem>
          </MenuSection>
        </ContextMenu>
      )}

      {menu?.kind === 'line' && menuLine && (
        <ContextMenu at={menu.point ?? menu.anchor} label="行操作" onClose={() => setMenu(null)} onAction={id => {
          switch (id) {
            case 'ruby': {
              if (!rubyTarget) return;
              const el = findTokenElement(menuLine.id, rubyTarget.id);
              el?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
              return onOpenRubyPopover(menuLine.id, rubyTarget.id, el ?? null);
            }
            case 'edit': return onInlineEditLine(menuLine.id);
            case 'clearLine': return onClearLineTiming(menuLine);
            case 'performers': return props.openPerformers({
              anchor: menu.anchor, scope: linePerformerScope(menuLine.branchId, multiLine ? [...marked] : [menuLine.id]),
            });
            case 'deselect': return mark(new Set());
            default: return lineActions.run(id as LineAction, menuLine);
          }
        }}>
          <MenuSection title={multiLine ? `已选 ${marked.size} 行` : `第 ${menuLineIndex + 1} 行`}>
            {!multiLine && mode === 'edit' && session.supportsCommand('lyrics.setLineText') && (
              <MenuItem id="edit" icon="edit" shortcut={multiple ? '' : 'Ctrl+Enter'}>编辑本行歌词</MenuItem>
            )}
            {!multiLine && <MenuItem id="ruby" icon="translate" disabled={!rubyTarget}>从行首编辑注音…</MenuItem>}
            {mode === 'edit' && <MenuItem id="performers" icon="mic" disabled={!session.supportsCommand('lyrics.setPerformers')}>分配演唱者…</MenuItem>}
            {!multiLine && lineActions.leadInItem?.(menuLine)}
            {multiLine && <MenuItem id="deselect" icon="close">取消多选</MenuItem>}
            {!multiLine && mode === 'timing' && lineHasAnyTiming(menuLine) && (
              <MenuItem id="clearLine" icon="schedule" danger disabled={session.state.pendingCommands > 0 ||
                !(session.supportsCommand('lyrics.clearLineTiming') || session.supportsCommand('lyrics.clearTokenTime'))}>清除本行时间</MenuItem>
            )}
          </MenuSection>
          {!multiLine && mode === 'edit' && <>
            <MenuSeparator />
            {lineActionItems(session, !state.primaryBranchId || state.branchId === state.primaryBranchId)}
          </>}
        </ContextMenu>
      )}

      {menuAnchor && hasTokenSelection && (
        <ContextMenu at={menuAnchor} label="词元操作" onClose={() => setMenu(null)} onAction={id => {
          switch (id) {
            case 'merge': return void runMergeSelectedTokens();
            case 'split': return void runSplitSingleToken();
            case 'ruby': return onOpenRubyPopover(selectedLine.id, selectedTokenId, menuAnchor);
            case 'pause': return void runToggleSelectedPhraseEnd();
            case 'performers': {
              const ids = editTokens?.ids ?? new Set([tokenKey(selectedLine.id, selectedTokenId)]);
              return props.openPerformers({ anchor: menuAnchor, scope: index.scope(ids, state.branchId) });
            }
            case 'resplit': return lineActions.run('resplit', selectedLine);
            case 'break': return void runSplitLineAtSelection();
            case 'join': return void runMergeWithPrevLine();
            case 'clearTimes': return void runClearSelectedTimes();
            case 'clearRuby': return void runClearSelectedRuby();
            case 'deselect': return setEditTokens(null);
          }
        }}>
          <MenuSection title={selection ? `第 ${selectedLineIndex + 1} 行 · 已选 ${selection.tokens.length} 个词元` : `跨行 · 已选 ${editTokens?.ids.size} 个词元`}>
            {contiguous && !single && (
              <MenuItem id="merge" icon="merge" disabled={!session.supportsCommand('lyrics.mergeToken')}>合并词元</MenuItem>
            )}
            {single && graphemes(single.text).length >= 2 && (
              <MenuItem id="split" icon="call_split" disabled={!session.supportsCommand('lyrics.resplitLine') &&
                !(isTimed(single) && session.supportsCommand('lyrics.splitToken'))}>拆开词元</MenuItem>
            )}
            {single && isContentToken(single) && <MenuItem id="ruby" icon="translate" shortcut={keyText('openRubyPopover')}>编辑注音…</MenuItem>}
            {selection?.tokens.some(isContentToken) && session.supportsCommand('lyrics.togglePhraseEndHint') && (
              <MenuItem id="pause" icon="radio_button_unchecked" shortcut={single ? keyText('closeBeat') : ''}>切换停顿</MenuItem>
            )}
            <MenuItem id="performers" icon="mic" disabled={!session.supportsCommand('lyrics.setPerformers')}>分配演唱者…</MenuItem>
            {!selection && <MenuItem id="deselect" icon="close">取消多选</MenuItem>}
          </MenuSection>
          {selection && <>
            <MenuSeparator />
            <MenuItem id="resplit" icon="content_cut" disabled={!session.supportsCommand('lyrics.resplitLine')}>切分本行</MenuItem>
            {selection.from > 0 && session.supportsCommand('lyrics.splitLine') && (
              <MenuItem id="break" icon="call_split" shortcut={single ? 'Enter' : ''}>在选区前断行</MenuItem>
            )}
            {selectedLineIndex > 0 && session.supportsCommand('lyrics.mergeLines') && (
              <MenuItem id="join" icon="merge" shortcut={multiple ? '' : 'Shift+Enter'}>与上行合并</MenuItem>
            )}
          </>}
          {(canClearTimes || canClearRuby) && <MenuSeparator />}
          {canClearTimes && <MenuItem id="clearTimes" icon="schedule" danger>清除词元时间</MenuItem>}
          {canClearRuby && <MenuItem id="clearRuby" icon="delete" danger>删除注音</MenuItem>}
        </ContextMenu>
      )}

      {/* Canvas footer: quick clear line timing + precision editor + live state & concise hints */}
      {draft && split ? (detached ? <CutActions controller={split} detached /> :
        <footer className="stage-footer" aria-label="切分快捷键">
          <div className="sf-hints"><span>Ctrl / ⌘ + Z 撤回切点</span><span>Ctrl / ⌘ + Enter 应用</span><span>Esc 取消</span></div>
        </footer>) : state.summary?.isReadOnly ? (
        <footer className="stage-footer">只读工程 · 可选句查看时间{audio && '、试听或预览'}</footer>
      ) : multiple ? (
        <footer className="stage-footer" aria-label="选区快捷键">
          {menuButton}
          <div className="sf-hints">
            <span><kbd>1–9</kbd> 替换分配</span>
            <span><kbd>Shift</kbd> + <kbd>1–9</kbd> 切换成员</span>
            <span><kbd>0</kbd> 恢复继承</span>
            <span><kbd>方向键</kbd> 退出多选并移动</span>
            <span><kbd>Esc</kbd> 取消多选</span>
            <span>多选时 Backspace 不清除时间</span>
          </div>
        </footer>
      ) : <StageFooterBar
        menuButton={menuButton}
        session={session}
        audio={audio}
        line={selectedLine}
        lineNumber={selectedLineIndex + 1}
        context={footerTarget ?? (props.selectedEstimate ? '按字数估算' : undefined)}
        tokenId={state.selection?.tokenId}
        segmentId={state.selection?.segmentId}
        holdToClose={holdToClose}
        keymapOverrides={props.keymapOverrides}
        onShowCue={hideCue ? () => changeCue(false) : undefined}
        mode={mode}
        onClearLineTiming={() => selectedLine && onClearLineTiming(selectedLine)}
      />}
    </div>
  );
});

/** 单行记忆化组件：未变更的行在选拍、连打和局部回读时 100% 跳过渲染。 */
const StageLineRow = memo(function StageLineRow(props: {
  cutRow: CutRow | undefined;
  onSplit: ((line: EditorLine) => void) | undefined;
  line: EditorLine;
  lineIndex: number;
  mode: Exclude<LyricsWorkMode, 'quickEdit'>;
  isSelectedLine: boolean;
  hasOpenBeatLine: boolean;
  timeStatus: LineTimingStatus | undefined;
  relPos: 'past' | 'current' | 'future' | undefined;
  isMarked: boolean;
  bulkMarkCount: number;
  isLineOnlySelected: boolean;
  firstBeatId: string | undefined;
  selectedTokenId: string | undefined;
  selectedSegmentId: string | undefined;
  openBeatTokenId: string | undefined;
  openBeatSegmentId: string | undefined;
  rubyMenuTokenId: string | undefined;
  isInlineEditing: boolean;
  ghosts: readonly GhostCompanion[] | undefined;
  linePerformers: readonly PerformerDto[] | undefined;
  tokenPerformerColors: ReadonlyMap<string, readonly string[]> | undefined;
  editLineTokenIds: ReadonlySet<string> | undefined;
  unannotatedTokenIds: ReadonlySet<string> | undefined;
  canSetPerformers: boolean;
  canSetLineText: boolean;
  registry: StageDomRegistry;
  onRowClickSelect: (line: EditorLine) => void;
  onTokenSelect: (selection: Selection) => void;
  onTokenOpenRuby: (lineId: string, tokenId: string, el: HTMLElement | null) => void;
  onOpenLinePerformers: (line: EditorLine, lineIndex: number, anchor: Element) => void;
  onStartInlineEdit: (lineId: string) => void;
  onCancelInlineEdit: () => void;
  onCommitInlineEdit: (line: EditorLine, nextText: string) => Promise<boolean>;
  onGhostDoubleClick: (ghost: GhostCompanion) => Promise<void>;
}) {
  const {
    line,
    lineIndex,
    mode,
    isSelectedLine,
    hasOpenBeatLine,
    relPos,
    isMarked,
    bulkMarkCount,
    isLineOnlySelected,
    selectedTokenId,
    selectedSegmentId,
    openBeatTokenId,
    openBeatSegmentId,
    rubyMenuTokenId,
    isInlineEditing,
    ghosts,
    linePerformers,
    tokenPerformerColors,
    editLineTokenIds,
    unannotatedTokenIds,
    canSetPerformers,
    canSetLineText,
    registry,
  } = props;

  const tokenMeta = getLineTokenMeta(line);
  const lineHasRuby = line.ruby.length > 0;
  const setRowRef = useCallback(
    (el: HTMLDivElement | null) => registry.setRow(line.id, el),
    [registry, line.id],
  );

  return (
    <div
      ref={setRowRef}
      className={cls(
        'stage-line',
        props.cutRow && 'has-cuts',
        mode === 'timing' && isSelectedLine && 'is-selected',
        mode === 'edit' && (isMarked || isLineOnlySelected) && 'is-marked',
        hasOpenBeatLine && 'has-open-beat-line',
        isInlineEditing && 'is-inline-editing',
        !isTimed(line) && 'is-untimed',
      )}
      data-stage-line={line.id}
      data-rel={relPos}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('button, input, textarea, .stage-ghost-group, [data-split-controls]')) return;
        props.onRowClickSelect(line);
      }}
    >
      <div
        className="stage-line-gutter"
        title={mode === 'edit' ? '双击修改本行歌词 · 右键打开行菜单' : '点击选中本行 · 右键打开行菜单'}
        onDoubleClick={(e) => {
          e.stopPropagation();
          if (!(e.target as Element).closest('button') && mode === 'edit' && canSetLineText) {
            props.onStartInlineEdit(line.id);
          }
        }}
      >
        <span className="slg-heading">
          {isMarked && <Icon name="check" className="slg-mark" label="已多选" />}
          <button
            type="button"
            className="btn ghost sm slg-performer"
            aria-haspopup="dialog"
            aria-label={bulkMarkCount > 1 ? `分配所选 ${bulkMarkCount} 行演唱者` : `分配第 ${lineIndex + 1} 行演唱者`}
            disabled={!canSetPerformers}
            onClick={(e) => {
              e.stopPropagation();
              props.onOpenLinePerformers(line, lineIndex, e.currentTarget);
            }}
          >
            {linePerformers ? (
              <PerformerDots people={linePerformers} inherited={line.performerIds === undefined} />
            ) : (
              <span className="slg-unassigned" aria-hidden>+</span>
            )}
          </button>
          <span className="slg-num">{String(lineIndex + 1).padStart(2, '0')}</span>
        </span>
        {props.timeStatus && <StatusIcon status={props.timeStatus} />}
        <span className="slg-time tnum">{line.startUs !== undefined ? formatTime(line.startUs) : '未打轴'}</span>
        {mode === 'edit' && canSetLineText && (
          <button
            type="button"
            className="slg-edit-btn"
            aria-label={`编辑第 ${lineIndex + 1} 行文本`}
            title="原地修改本行正文 (Ctrl+Enter)"
            onClick={(e) => {
              e.stopPropagation();
              props.onStartInlineEdit(line.id);
            }}
          >
            <Icon name="edit" />
          </button>
        )}
      </div>

      <div className="stage-line-main">
        <div className={props.cutRow || props.onSplit ? 'cut-body' : 'stage-body'}
          onKeyDown={e => { if (props.cutRow && (e.target as Element).closest('[data-cut]')) splitKey(e, props.cutRow.controller); }}>
          {isInlineEditing ? (
            <InlineLineEditor
              key={line.branchId}
              current={line.text}
              onCommit={(nextText) => props.onCommitInlineEdit(line, nextText)}
              onClose={props.onCancelInlineEdit}
            />
          ) : line.tokens.length === 0 && props.cutRow ? (
            <div className="stage-tokens"><span className="st-base"><CutText row={props.cutRow} index={0} /></span></div>
          ) : line.tokens.length === 0 ? (
            <div className="stage-empty-line faint" lang="ja">
              {line.text || '（空行）'}
            </div>
          ) : (
            <div className={cls('stage-tokens', lineHasRuby && 'has-ruby')} lang="ja">
              {line.tokens.map((token, tokenIndex) => {
                const meta = tokenMeta[tokenIndex]!;
                const isSelectedTok = selectedTokenId === token.id;
                const isOpenTok = openBeatTokenId === token.id;
                return (
                  <StageTokenBlock
                    key={token.id}
                    lineId={line.id}
                    lineIndex={lineIndex}
                    token={token}
                    tokenIndex={tokenIndex}
                    cutRow={props.cutRow}
                    kind={meta.kind}
                    isPhraseEnd={meta.isPhraseEnd}
                    isLatin={meta.isLatin}
                    hasNextLatin={meta.hasNextLatin}
                    ruby={meta.ruby}
                    mode={mode}
                    isSelectedToken={isSelectedTok}
                    firstBeatHint={props.firstBeatId === token.id}
                    selectedSegmentId={isSelectedTok ? selectedSegmentId : undefined}
                    isTokenOpenBeat={isOpenTok && !openBeatSegmentId}
                    openBeatSegmentId={isOpenTok ? openBeatSegmentId : undefined}
                    rubyMenuTarget={rubyMenuTokenId === token.id}
                    inMultiSelect={!!editLineTokenIds?.has(token.id)}
                    performerColors={tokenPerformerColors?.get(token.id)}
                    unannotatedFlag={!!unannotatedTokenIds?.has(token.id)}
                    registry={registry}
                    onSelect={props.onTokenSelect}
                    onOpenRuby={props.onTokenOpenRuby}
                  />
                );
              })}
            </div>
          )}

          {props.onSplit && <button type="button" className="btn ghost sm cut-entry" data-split-controls=""
            aria-label={'切分第 ' + (lineIndex + 1) + ' 行'} onClick={e => { e.stopPropagation(); props.onSplit?.(line); }}>
            <Icon name="content_cut" />切分
          </button>}
          {props.cutRow && <CutCount row={props.cutRow} />}
        </div>
        {props.cutRow?.controller.draft && <CutActions controller={props.cutRow.controller} />}

        {/* Ghost companion layer for other branches (strictly read-only; double-click prompts branch switch) */}
        {ghosts && ghosts.length > 0 && (
          <div className="stage-ghost-group" aria-label="其他分支伴随预览">
            {ghosts.map((g) => (
              <div
                key={`${g.branchId}:${g.lineId}`}
                className="stage-ghost"
                title={`${g.branchName}（只读）· 双击切换过去编辑`}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  void props.onGhostDoubleClick(g);
                }}
              >
                <span className="sg-tag">{g.branchName}</span>
                <span className="sg-text" lang="ja">
                  {g.text}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

/** 三层字块：上层分拍注音、中层扫字正文、下层节奏指示器（▸ / ▸▸ / ○ / ● / 虚线 Estimated）。 */
const StageTokenBlock = memo(function StageTokenBlock(props: {
  cutRow: CutRow | undefined;
  lineId: string;
  lineIndex: number;
  token: EditorToken;
  tokenIndex: number;
  kind: TokenKind;
  isPhraseEnd: boolean;
  isLatin: boolean;
  hasNextLatin: boolean;
  ruby: RubyAnnotation | undefined;
  mode: Exclude<LyricsWorkMode, 'quickEdit'>;
  isSelectedToken: boolean;
  firstBeatHint: boolean;
  selectedSegmentId: string | undefined;
  isTokenOpenBeat: boolean;
  openBeatSegmentId: string | undefined;
  rubyMenuTarget: boolean;
  inMultiSelect: boolean;
  performerColors: readonly string[] | undefined;
  unannotatedFlag: boolean;
  registry: StageDomRegistry;
  onSelect: (selection: Selection) => void;
  onOpenRuby: (lineId: string, tokenId: string, el: HTMLElement | null) => void;
}) {
  const {
    lineId,
    lineIndex,
    token,
    tokenIndex,
    kind,
    isPhraseEnd,
    isLatin,
    hasNextLatin,
    ruby,
    mode,
    isSelectedToken,
    selectedSegmentId,
    isTokenOpenBeat,
    openBeatSegmentId,
    inMultiSelect,
    unannotatedFlag,
    registry,
  } = props;

  const setNonContentRef = useCallback(
    (el: HTMLSpanElement | null) => {
      registry.setTokenEl(lineId, token.id, el);
      registry.setWipeToken(lineId, token.id, tokenIndex, el);
    },
    [registry, lineId, token.id, tokenIndex],
  );
  const setContentTokenRef = useCallback(
    (el: HTMLSpanElement | null) => {
      registry.setTokenEl(lineId, token.id, el);
    },
    [registry, lineId, token.id],
  );
  const setContentBaseRef = useCallback(
    (el: HTMLSpanElement | null) => {
      registry.setWipeToken(lineId, token.id, tokenIndex, el);
    },
    [registry, lineId, token.id, tokenIndex],
  );

  const base = props.cutRow ? <CutText row={props.cutRow} index={tokenIndex} /> : token.text;
  const colors = props.performerColors;
  const stripe = colors && <i aria-hidden className="stage-performer-stripe" data-empty={!colors.length}
    style={colors.length ? { background: colors.length === 1 ? colors[0] : `linear-gradient(to right, ${colors.map((c, i) =>
      `${c} ${100 * i / colors.length}% ${100 * (i + 1) / colors.length}%`).join(', ')})` } : undefined} />;
  if (kind === 'whitespace') {
    const isPause = token.text.length > 1 || token.text !== ' ';
    return (
      <span
        ref={setNonContentRef}
        className={cls('stage-tok kind-ws', isPause && 'is-pause-ws', isSelectedToken && 'is-sel', inMultiSelect && 'in-multi')}
        data-token-id={token.id}
        data-wipe-tok="1"
        data-li={lineIndex}
        data-ti={tokenIndex}
        data-kind="whitespace"
        title={isPause ? '停顿，前一字唱完要收尾' : '切分空格'}
        onClick={(e) => {
          if (mode === 'edit') {
            e.stopPropagation();
            props.onSelect({ lineId, tokenId: token.id });
          }
        }}
      >
        {stripe}
        {props.cutRow ? <span className="st-base">{base}</span> : <span className="st-ws-visual" aria-hidden>
          {token.text === '\u3000' ? '␣' : mode === 'edit' ? '·' : '\u00A0'}
        </span>}
      </span>
    );
  }

  if (kind === 'punctuation') {
    return (
      <span
        ref={setNonContentRef}
        className={cls('stage-tok kind-punct', isSelectedToken && 'is-sel', inMultiSelect && 'in-multi')}
        data-token-id={token.id}
        data-wipe-tok="1"
        data-li={lineIndex}
        data-ti={tokenIndex}
        data-kind="punctuation"
        onClick={(e) => {
          if (mode === 'edit') {
            e.stopPropagation();
            props.onSelect({ lineId, tokenId: token.id });
          }
        }}
      >
        {stripe}
        <span className="st-base st-punct-text">{base}</span>
      </span>
    );
  }

  // Content token: 3-layer block
  const beatRuby = ruby?.segments.length ? ruby : undefined;
  const columns = mode === 'timing' && beatRuby && beatRuby.segments.length > 1 ? beatRuby.segments.length : 0;
  const hasOpenRubySeg = !!beatRuby && !!openBeatSegmentId && beatRuby.segments.some((s) => s.id === openBeatSegmentId);
  const hasSegSel = isSelectedToken && !!beatRuby && !!selectedSegmentId;

  return (
    <span
      ref={setContentTokenRef}
      className={cls(
        'stage-tok kind-content',
        columns > 0 && 'has-beat-columns',
        props.rubyMenuTarget && 'is-ruby-target',
        isLatin && 'is-latin',
        hasNextLatin && 'has-next-latin',
        isSelectedToken && 'is-sel',
        hasSegSel && 'has-seg-sel',
        inMultiSelect && 'in-multi',
        !isTimed(token) && 'is-untimed',
        isTokenOpenBeat && 'is-open-beat',
        hasOpenRubySeg && 'has-open-rseg',
        isPhraseEnd && 'has-phrase-end',
        unannotatedFlag && !ruby && 'is-unannotated-flag',
      )}
      style={columns ? { gridTemplateColumns: `repeat(${columns}, max-content)` } : undefined}
      data-token-id={token.id}
      onClick={(e) => {
        e.stopPropagation();
        props.onSelect({ lineId, tokenId: token.id });
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        props.onSelect({ lineId, tokenId: token.id });
        props.onOpenRuby(lineId, token.id, e.currentTarget);
      }}
    >
      {stripe}
      {/* Layer 1: Ruby (single or multi-beat segments) */}
      <span className="st-ruby" aria-label={ruby ? `注音 ${ruby.text}` : undefined}>
        {ruby ? (
          ruby.segments.map((seg, segIdx) => {
            const isSegSel = isSelectedToken && selectedSegmentId === seg.id;
            const isSegOpen = openBeatSegmentId === seg.id;
            const isSegTimed = isTimed(beatDisplayTime(token, ruby, segIdx));
            return (
              <span
                key={seg.id}
                ref={(el) => registry.setWipeRuby(lineId, token.id, seg.id, el)}
                className={cls('st-rseg', !isSegTimed && 'is-untimed-seg', isSegSel && 'is-sel', isSegOpen && 'is-open-beat')}
                data-wipe-rseg="1"
                data-li={lineIndex}
                data-ti={tokenIndex}
                data-si={segIdx}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onSelect({ lineId, tokenId: token.id, segmentId: seg.id });
                }}
              >
                {seg.text}
              </span>
            );
          })
        ) : (
          <span className="st-ruby-placeholder" aria-hidden>
            {'\u200B'}
          </span>
        )}
      </span>

      {/* Layer 2: Base lyric text with 60fps wipe gradient */}
      <span
        ref={setContentBaseRef}
        className="st-base"
        data-wipe-tok="1"
        data-li={lineIndex}
        data-ti={tokenIndex}
        data-kind="content"
      >
        {base}
      </span>

      {/* Layer 3: Rhythm / beat & phrase-end indicators */}
      <span className="st-dots" aria-hidden onClick={columns && beatRuby ? e => {
        // 拍点与注音同序。点击间隙也不能冒泡给正文，把选择意外重置为首拍。
        e.stopPropagation();
        const segment = beatRuby.segments[[...e.currentTarget.children].findIndex(dot => dot === e.target)];
        if (segment) props.onSelect({ lineId, tokenId: token.id, segmentId: segment.id });
      } : undefined}>
        {beatRuby ? (
          beatRuby.segments.map((seg, segIdx) => {
            const segTime = beatDisplayTime(token, beatRuby, segIdx);
            const segTimed = isTimed(segTime);
            const isSegOpen = openBeatSegmentId === seg.id;
            const isLastSeg = segIdx === beatRuby.segments.length - 1;
            return (
              <BeatIndicatorDot
                key={seg.id}
                timed={segTimed}
                status={segTime.status ?? seg.timingStatus}
                selected={(isSelectedToken || props.firstBeatHint) && (selectedSegmentId ? selectedSegmentId === seg.id : segIdx === 0)}
                isOpen={isSegOpen}
                isPhraseEnd={isPhraseEnd && isLastSeg}
              />
            );
          })
        ) : (
          <BeatIndicatorDot
            timed={isTimed(token)}
            status={token.status}
            selected={isSelectedToken || props.firstBeatHint}
            isOpen={isTokenOpenBeat}
            isPhraseEnd={isPhraseEnd}
          />
        )}
      </span>
    </span>
  );
});

function BeatIndicatorDot(props: {
  selected: boolean;
  timed: boolean;
  status: TimingStatus | undefined;
  isOpen: boolean;
  isPhraseEnd: boolean;
}) {
  const { timed, status, isOpen, isPhraseEnd } = props;
  if (isOpen) {
    return <span className="st-dot dot-live" title="正在记录这一拍">●</span>;
  }
  if (props.selected && !timed && status !== 'invalid') {
    return <span className="st-dot dot-next" title={isPhraseEnd ? '下一拍，唱完收尾' : '下一拍'}>{isPhraseEnd ? '◎' : '▲'}</span>;
  }
  if (status === 'invalid') {
    return <span className="st-dot dot-invalid" title="时间无效">!</span>;
  }
  if (status === 'estimated') {
    return (
      <span className="st-dot dot-estimated" title="估算的时间，可在波形上微调">
        ◌
      </span>
    );
  }
  if (isPhraseEnd) {
    if (timed && status !== 'missing') {
      return <span className="st-dot dot-closed" title={status === 'imported' ? '已导入收尾时间' : '已收尾'}>✓</span>;
    }
    return <span className="st-dot dot-phrase-hint" title="此处唱完要收尾">○</span>;
  }
  if (!timed) {
    return <span className="st-dot dot-untimed" title="待打拍">▸</span>;
  }
  return <span className="st-dot dot-timed" title="已打轴">•</span>;
}

/** 同步检查当前工程会话是否正有命令执行或读模型同步中，避免基于过期时间数据提交重复绝对时间。 */
export function isSessionTimingBusy(session: EditorSession): boolean {
  const s = session.state;
  return s.pendingCommands > 0 || s.syncing;
}

/** 仅在命令或同步持续超过 150ms 时显示忙碌禁用，避免 1~3ms 本地连打命令在底栏反复重渲染 React Aria 控件。 */
function useDelayedBusy(session: EditorSession): boolean {
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const source = session.state$;
    if (!source) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      const pending = isSessionTimingBusy(session);
      if (pending) {
        if (!timer) {
          timer = setTimeout(() => {
            timer = undefined;
            if (isSessionTimingBusy(session)) setBusy(true);
          }, 150);
        }
      } else {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        setBusy(false);
      }
    };
    sync();
    const unsub = source.subscribe(sync);
    return () => {
      unsub();
      if (timer) clearTimeout(timer);
    };
  }, [session]);
  return busy;
}

/** 画布底栏：左侧一键清除本行时间 + 精确微调，右侧实时录制态胶囊与精简键位提示。 */
const StageFooterBar = memo(function StageFooterBar(props: {
  menuButton: React.ReactNode;
  session: EditorSession;
  audio: AudioController | null;
  line: EditorLine | undefined;
  lineNumber: number;
  context: string | undefined;
  tokenId?: string | undefined;
  segmentId?: string | undefined;
  holdToClose: boolean;
  keymapOverrides: TimingPreferences['keymapOverrides'] | undefined;
  onShowCue: (() => void) | undefined;
  mode: Exclude<LyricsWorkMode, 'quickEdit'>;
  onClearLineTiming: () => void;
}) {
  const { session, audio, line, holdToClose, mode, onClearLineTiming } = props;
  const keyText = (action: TimingActionId) => timingKeyLabels(action, props.keymapOverrides).join('/');
  const clearTarget = mode === 'timing' && line ? `第 ${props.lineNumber} 句` : '本行';
  const busy = useDelayedBusy(session);
  const token = line && props.tokenId ? line.tokens.find((t) => t.id === props.tokenId) : undefined;
  const selectedSeg = line && token && props.segmentId ? selectedSegment(line, { lineId: line.id, tokenId: token.id, segmentId: props.segmentId }) : undefined;
  const canClearLine =
    !!line &&
    lineHasAnyTiming(line) &&
    !busy &&
    (session.supportsCommand('lyrics.clearLineTiming') || session.supportsCommand('lyrics.clearTokenTime'));

  const setTimeRange = (target: LyricTimingTarget) => (startUs: number, endUs: number) => {
    if (isSessionTimingBusy(session)) return Promise.resolve(undefined);
    return session.command({ type: 'lyrics.setTimeRange', target, startUs: toMicros(startUs), endUs: toMicros(endUs) });
  };
  const guardedClearLine = () => {
    if (isSessionTimingBusy(session)) return;
    resumeFromTimeEditor();
    onClearLineTiming();
  };

  const auditionUs = selectedSeg
    ? beatDisplayTime(token!, selectedSeg.ruby, selectedSeg.index).startUs
    : token?.startUs ?? line?.startUs;

  const clearsSegment = selectedSeg && (selectedSeg.ruby.segments.length > 1 || selectedSeg.segment.time.startUs !== undefined)
    && session.supportsCommand('lyrics.clearRubySegmentTime');

  return (
    <footer className="stage-footer" role="group" aria-label="时间微调与打轴状态">
      {props.menuButton}
      <div className="sf-timing">
        <Tooltip label={`清除${clearTarget}所有时间，回到行首重打 · 打轴模式下按 ${keyText('clearLineTiming')}`}>
          <Button
            variant="tonal"
            size="sm"
            icon="delete"
            isDisabled={!canClearLine}
            onPress={guardedClearLine}
          >
            清除{clearTarget}时间{mode === 'timing' ? ` (${keyText('clearLineTiming')})` : ''}
          </Button>
        </Tooltip>

        <span className="sf-divider" aria-hidden />

        {!line ? (
          <span className="faint small">选中一行或词元后在此微调时间</span>
        ) : selectedSeg ? (
          <FooterSegmentTime context={props.context} session={session} audio={audio} line={line} ruby={selectedSeg.ruby} segment={selectedSeg.segment} busy={busy} />
        ) : token ? (
          <FooterTokenTime
            context={props.context}
            session={session}
            line={line}
            token={token}
            busy={busy}
            onApply={setTimeRange({ branchId: line.branchId, lineId: line.id, tokenId: token.id })}
          />
        ) : (
          <CompactTimeEditor
            itemKey={line.id}
            title="本行"
            ariaPrefix="行"
            item={line}
            line={line}
            onApply={setTimeRange({ branchId: line.branchId, lineId: line.id })}
          />
        )}
        {audio && auditionUs !== undefined && (
          <IconButton
            icon="play_arrow"
            label="从此处试听"
            size="sm"
            onPress={() => {
              resumeFromTimeEditor();
              audio.seek(Math.max(0, auditionUs - 300_000));
              audio.play();
            }}
          />
        )}
      </div>

      <span className="spacer" />

      <div className="sf-hints" aria-label="打轴状态与快捷键">
        {mode === 'timing' ? (
          <>
            {props.onShowCue && <Button variant="text" size="sm" icon="info" onPress={props.onShowCue}>显示打轴提示</Button>}
            <span><kbd>{keyText('strikeBeat')}</kbd> {holdToClose ? '连打 / 长按收尾' : '连打'}</span>
            <span><kbd>{keyText('closeBeat')}</kbd> 收尾</span>
            <span><kbd>{keyText('undoBeat')}</kbd> 撤回一拍</span>
            <span><kbd>{keyText('prevBeat')}</kbd><kbd>{keyText('nextBeat')}</kbd> 选拍</span>
            <span><kbd>{keyText('openRubyPopover')}</kbd> 注音</span>
          </>
        ) : (
          <>
            {token && <span><kbd>Backspace</kbd> 清除{clearsSegment ? '这拍' : '选中字'}时间</span>}
            <span><kbd>{keyText('openRubyPopover')}</kbd> 注音</span>
            <span><kbd>{keyText('closeBeat')}</kbd> 停顿 ○</span>
            <span><kbd>↵</kbd> 断行</span>
            <span><kbd>⇧↵</kbd> 合行</span>
            <span><kbd>Alt</kbd>+<kbd>←→</kbd> 微调帧</span>
            {!token && <span>拖行号选行 · 拖歌词选词元 · Shift 连选 · Ctrl/⌘ 加选</span>}
          </>
        )}
        <span><kbd>Ctrl+Z</kbd> 工程撤销</span>
      </div>
    </footer>
  );
});

/** 点击或按键执行一次后，空格应当试听，不能再次执行修改。Tab 进入按钮时仍按标准键盘语义激活。 */
function resumeFromTimeEditor(source = document.activeElement): void {
  if (!source || source !== document.activeElement || !source.closest('.sf-timing')) return;
  source.closest<HTMLElement>('.lyrics-stage-shell')?.focus({ preventScroll: true });
}

function FooterTokenTime(props: {
  context: string | undefined;
  session: EditorSession;
  line: EditorLine;
  token: EditorToken;
  busy: boolean;
  onApply: (startUs: number, endUs: number) => Promise<unknown>;
}) {
  const { session, line, token, busy } = props;
  const target = { branchId: line.branchId, lineId: line.id, tokenId: token.id };
  const nudgeOff = !isTimed(token) || busy || !session.supportsCommand('lyrics.nudgeTokenTime');
  const runCommand = (cmd: Parameters<EditorSession['command']>[0]) => {
    if (isSessionTimingBusy(session)) return;
    resumeFromTimeEditor();
    void session.command(cmd);
  };
  return (
    <>
      <CompactTimeEditor itemKey={token.id} title={props.context ?? '词元'} name={token.text} ariaPrefix={`「${token.text}」`} item={token} line={line} tokenId={token.id} onApply={props.onApply} />
      <IconButton icon="chevron_left" label="早一帧" size="sm" isDisabled={nudgeOff} onPress={() => runCommand({ type: 'lyrics.nudgeTokenTime', target, frameDelta: -1 })} />
      <IconButton icon="chevron_right" label="晚一帧" size="sm" isDisabled={nudgeOff} onPress={() => runCommand({ type: 'lyrics.nudgeTokenTime', target, frameDelta: 1 })} />
      <IconButton
        icon="delete"
        label="清除词元时间"
        size="sm"
        isDisabled={token.startUs === undefined || busy || !session.supportsCommand('lyrics.clearTokenTime')}
        onPress={() => {
          if (isSessionTimingBusy(session)) return;
          resumeFromTimeEditor();
          void clearTiming(session, { type: 'lyrics.clearTokenTime', target }, token.text);
        }}
      />
    </>
  );
}

function FooterSegmentTime(props: {
  context: string | undefined;
  session: EditorSession;
  audio: AudioController | null;
  line: EditorLine;
  ruby: RubyAnnotation;
  segment: RubyTextSegment;
  busy: boolean;
}) {
  const { session, audio, line, ruby, segment, busy } = props;
  const target = segmentTarget(line, ruby, segment.id);
  const item = { ...fromLyricTime(segment.time), status: segment.timingStatus };
  const rate = session.frameRate;
  const available = session.supportsCommand('lyrics.setRubySegmentTime');
  const set = (range: TimeRange) => {
    if (isSessionTimingBusy(session)) return Promise.resolve(undefined);
    return session.command({ type: 'lyrics.setRubySegmentTime', target, startUs: toMicros(range.startUs), endUs: toMicros(range.endUs) });
  };
  const nudge = (frames: number) => (isTimed(item) ? nudgedRange(item, frames, rate) : undefined);

  return (
    <>
      <CompactTimeEditor itemKey={segment.id} title={props.context ?? '注音拍'} name={segment.text} ariaPrefix={`注音「${segment.text}」`} item={item} onApply={(startUs, endUs) => set({ startUs, endUs })} />
      {[-1, 1].map((frames) => (
        <IconButton
          key={frames}
          icon={frames < 0 ? 'chevron_left' : 'chevron_right'}
          label={frames < 0 ? '早一帧' : '晚一帧'}
          size="sm"
          isDisabled={!nudge(frames) || busy || !available}
          onPress={() => {
            if (isSessionTimingBusy(session)) return;
            const next = nudge(frames);
            if (next) {
              resumeFromTimeEditor();
              void set(next);
            }
          }}
        />
      ))}
      {audio && (
        <>
          <Button
            variant="ghost"
            size="sm"
            isDisabled={busy || !available}
            onPress={() => {
              if (isSessionTimingBusy(session)) return;
              resumeFromTimeEditor();
              void set(stampedStart(item, audio.playheadUs(), rate));
            }}
          >
            起=播放头
          </Button>
          <Button
            variant="ghost"
            size="sm"
            isDisabled={busy || !available || item.startUs === undefined}
            onPress={() => {
              if (isSessionTimingBusy(session)) return;
              const range = stampedEnd(item, audio.playheadUs(), rate);
              resumeFromTimeEditor();
              if (typeof range !== 'string') void set(range);
              else session.notify({ level: 'warning', message: `终点取播放头：${range}。` });
            }}
          >
            止=播放头
          </Button>
        </>
      )}
      <IconButton
        icon="delete"
        label="清除注音拍时间"
        size="sm"
        isDisabled={item.startUs === undefined || busy || !session.supportsCommand('lyrics.clearRubySegmentTime')}
        onPress={() => {
          if (isSessionTimingBusy(session)) return;
          resumeFromTimeEditor();
          void clearTiming(session, { type: 'lyrics.clearRubySegmentTime', target }, segment.text);
        }}
      />
    </>
  );
}

function CompactTimeEditor(props: {
  itemKey: string;
  title: string;
  name?: string;
  ariaPrefix: string;
  item: { startUs?: number; endUs?: number; status?: TimingStatus };
  line?: EditorLine;
  tokenId?: string;
  onApply: (startUs: number, endUs: number) => Promise<unknown>;
}) {
  const { item } = props;
  const [start, setStart] = useState(() => formatEditableTime(item.startUs));
  const [end, setEnd] = useState(() => formatEditableTime(item.endUs));
  const [busy, setBusy] = useState(false);

  // 切换目标与读回修订时，在下一次绘制前同时刷新标题和端点，避免闪过上个字的时间。
  useLayoutEffect(() => {
    setStart(formatEditableTime(item.startUs));
    setEnd(formatEditableTime(item.endUs));
  }, [props.itemKey, item.startUs, item.endUs]);

  const startUs = parseTime(start);
  const endUs = parseTime(end);
  const unchanged = startUs === (item.startUs ?? null) && endUs === (item.endUs ?? null);
  const error = start.trim() && startUs === null ? '起点格式示例 0:01.250'
    : end.trim() && endUs === null ? '终点格式示例 0:02.500'
    : startUs !== null && startUs < 0 ? '起点不能早于 0'
    : startUs === null || endUs === null || unchanged ? undefined
    : endUs <= startUs ? '终点要晚于起点'
    : props.line ? timeEditProblem(props.line, props.tokenId, startUs, endUs) : undefined;
  const canApply = startUs !== null && endUs !== null && !error && !unchanged && !busy;

  const apply = async () => {
    if (unchanged && !error) return resumeFromTimeEditor();
    if (!canApply) return;
    const source = document.activeElement;
    setBusy(true);
    try {
      const response = await props.onApply(startUs!, endUs!);
      if (response) resumeFromTimeEditor(source);
    } finally {
      setBusy(false);
    }
  };
  const reset = () => {
    setStart(formatEditableTime(item.startUs));
    setEnd(formatEditableTime(item.endUs));
    resumeFromTimeEditor();
  };

  return (
    <>
      <span className="sf-lbl">{props.title}</span>
      {props.name && (
        <b className="sf-name" lang="ja">
          {props.name}
        </b>
      )}
      {item.status && <StatusIcon status={item.status} />}
      {item.status === 'estimated' && <span className="sf-lbl">估算</span>}
      <TextField label="起" ariaLabel={`${props.ariaPrefix}起点`} labelPlacement="none" size="sm" value={start} onChange={setStart} onEnter={() => void apply()} onEscape={reset} className="tb-time" />
      <span className="sf-sep">–</span>
      <TextField label="止" ariaLabel={`${props.ariaPrefix}终点`} labelPlacement="none" size="sm" value={end} onChange={setEnd} onEnter={() => void apply()} onEscape={reset} className="tb-time" />
      {error && <span className="tb-err" role="status">{error}</span>}
      {!unchanged && (
        <Button variant="tonal" size="sm" isDisabled={!canApply} onPress={() => void apply()}>
          应用
        </Button>
      )}
    </>
  );
}
