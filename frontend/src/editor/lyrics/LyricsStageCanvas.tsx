import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import type { LyricBeatTarget, LyricTimingTarget, ProjectEditCommand, RubyAnnotation, RubyTextSegment, TimingStatus } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import { isTimed, lineAt, type EditorLine, type EditorToken, type Selection } from '../model/lyrics';
import { nudgedRange, rubyOf, segmentTarget, selectedSegment, stampedEnd, stampedStart, type TimeRange } from '../model/ruby-segments';
import { formatTime, fromLyricTime, parseTime, toMicros } from '../model/time';
import { graphemes } from '../model/token-segments';
import { classifyToken, hasPhraseEndHint, isContentToken, isLastContentToken } from '../model/token-semantics';
import type { ScrollMode } from '../phonetics/timing-preferences';
import type { EditorSession, EditorState } from '../session/editor-session';
import { Button, IconButton } from '../ui/Button';
import { cls } from '../ui/cls';
import { confirmAction } from '../ui/dialogs';
import { toast } from '../ui/feedback';
import { TextField } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { ContextMenu, MenuItem, MenuSection, MenuSeparator } from '../ui/Menu';
import { Tooltip } from '../ui/Tooltip';
import { isBulkSelection, tokenKey, type EditTokenSelection, type indexLyrics } from './edit-selection';
import { lineActionItems, type LineAction, type LineActions } from './line-actions';
import { useLyricDrag } from './useLyricDrag';
import { linePerformerScope, type PerformerMarkers } from '../model/performers';
import { PerformerDots, type OpenPerformerEntry } from './PerformersPopover';
import { StatusIcon } from './LineList';
import type { RecoveringState } from './beat-recorder';
import {
  beatKeyOf,
  beatDisplayTime,
  computeRubySegmentWipeProgress,
  computeTokenWipeProgress,
  computeUntimedBridgeFill,
  firstBeatSelectionForLine,
  lineHasAnyTiming,
  type LyricsWorkMode,
} from './timing-keymap';

export interface GhostCompanion {
  branchId: string;
  branchName: string;
  lineId: string;
  text: string;
}

/** 计算当前分支每一行对应的其他分支伴随 Ghost 行（直接关联 primaryLineId 或时间重叠）。 */
export function computeGhostMap(state: Pick<EditorState, 'branches' | 'branchId' | 'lines' | 'linesByBranch' | 'primaryBranchId'>): Map<string, GhostCompanion[]> {
  const result = new Map<string, GhostCompanion[]>();
  const branches = state.branches ?? [];
  if (branches.length < 2) return result;

  const otherBranches = branches.filter((b) => b.id !== state.branchId);
  if (otherBranches.length === 0) return result;
  const primaryBranch = otherBranches.find((branch) => branch.id === state.primaryBranchId);
  const primaryLines = new Map<string, EditorLine>();

  // Build quick lookup for primaryLineId links.
  const linkedToActive = new Map<string, GhostCompanion[]>();
  const timedCompanions: Array<GhostCompanion & { startUs: number; endUs: number }> = [];

  for (const b of otherBranches) {
    const bLines = state.linesByBranch[b.id] ?? [];
    for (const ol of bLines) {
      if (!ol.text) continue;
      if (b === primaryBranch) primaryLines.set(ol.id, ol);
      const item: GhostCompanion = { branchId: b.id, branchName: b.name, lineId: ol.id, text: ol.text };
      if (b.role !== 'custom' && isTimed(ol)) timedCompanions.push({ ...item, startUs: ol.startUs, endUs: ol.endUs });
      if (!ol.primaryLineId) continue;
      const list = linkedToActive.get(ol.primaryLineId);
      if (list) list.push(item);
      else linkedToActive.set(ol.primaryLineId, [item]);
    }
  }

  for (const line of state.lines) {
    const seen = new Set<string>();
    const companions: GhostCompanion[] = [];
    const pushUnique = (item: GhostCompanion) => {
      const k = `${item.branchId}:${item.lineId}`;
      if (seen.has(k)) return;
      seen.add(k);
      companions.push(item);
    };

    // 1) Other branch lines explicitly linked to this line.
    const linked = linkedToActive.get(line.id);
    if (linked) {
      for (const item of linked) pushUnique(item);
    }

    // 2) If active branch is non-primary and this line links to a primary line, show that primary line.
    if (line.primaryLineId && primaryBranch) {
      const primaryLine = primaryLines.get(line.primaryLineId);
      if (primaryLine) {
        pushUnique({ branchId: primaryBranch.id, branchName: primaryBranch.name, lineId: primaryLine.id, text: primaryLine.text });
      }
    }

    // 3) Timed companions; Custom overlays appear only through explicit links.
    if (isTimed(line)) {
      for (const { startUs, endUs, ...item } of timedCompanions) {
        if (startUs < line.endUs && endUs > line.startUs) pushUnique(item);
      }
    }

    if (companions.length > 0) {
      result.set(line.id, companions);
    }
  }

  return result;
}

type StageMenu =
  | { kind: 'tokens'; anchor: HTMLElement }
  | { kind: 'ruby'; anchor: HTMLElement; lineId: string; tokenId: string }
  | { kind: 'line'; anchor: HTMLElement; lineId: string; point?: { x: number; y: number } };

interface WipeTokenNode {
  el: HTMLElement;
  lineIndex: number;
  tokenIndex: number;
  kind: 'content' | 'whitespace' | 'punctuation';
  lastWipe: string;
  lastActive: boolean;
}

interface WipeRubyNode {
  el: HTMLElement;
  lineIndex: number;
  tokenIndex: number;
  segmentIndex: number;
  lastWipe: string;
}

/**
 * 动态滚动卡拉 OK 打轴画布（Phase 3 §5.2）：
 * - 60fps 独立 rAF 循环直接操作 CSS 自定义属性 `--wipe`，绝不每帧触发 React 重渲染；
 * - 严格对齐 Phase 0 A1/B1（多拍注音按字素权重分段同步、无时间空白/标点跟亮桥接）；
 * - 三层字块（上层分拍注音、中层扫字正文、下层 ▸ / ▸▸ / ○ / ● / 虚线 Estimated 节奏点）；
 * - 同时间段/关联其他分支低对比度 Ghost 衬底层（严格只读，双击确认后切换分支）；
 * - 编辑模式支持双击行号/Ctrl+Enter 原地改词，以及拖选/Shift 范围/Ctrl 或 ⌘ 点击多选词元；
 * - 底部集成精确起止时间微调条与实时模式键位速查。
 */
export function LyricsStageCanvas(props: {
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
  openBeat: LyricBeatTarget | null;
  recovering?: RecoveringState | null;
  unannotatedTokenIds?: ReadonlySet<string> | undefined;
  onSelect: (selection: Selection) => void;
  inlineEditingLineId: string | null;
  onInlineEditLine: (lineId: string | null) => void;
  openStageMenuRef: RefObject<(() => boolean) | null>;
  onOpenRubyPopover: (lineId: string, tokenId: string, element: HTMLElement | null) => void;
  lineActions: LineActions;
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

  const scrollRef = useRef<HTMLDivElement>(null);
  const { editTokens, setEditTokens } = props;
  const [menu, setMenu] = useState<StageMenu | null>(null);
  const menuAnchor = menu?.kind === 'tokens' ? menu.anchor : null;
  const drag = useLyricDrag(state.lines, mode === 'edit');
  const { index, mark, marked } = props;

  // Clear multi-token range when switching modes or branches.
  useEffect(() => {
    setEditTokens(null);
    setMenu(null);
  }, [mode, state.branchId]);

  const ghostMap = useMemo(() => computeGhostMap(state), [state.branchId, state.branches, state.linesByBranch, state.lines, state.primaryBranchId]);

  const selectedLineId = state.selection?.lineId;
  const selectedTokenId = state.selection?.tokenId;
  const selectedLineIndex = selectedLineId ? state.lines.findIndex((l) => l.id === selectedLineId) : -1;
  const selectedLine = selectedLineIndex >= 0 ? state.lines[selectedLineIndex] : undefined;
  const openBeatKey = openBeat ? beatKeyOf(openBeat) : null;

  // Keep refs for zero-React-render 60fps wipe loop.
  const linesRef = useRef(state.lines);
  linesRef.current = state.lines;
  const audioRef = useRef(audio);
  audioRef.current = audio;
  const scrollModeRef = useRef(scrollMode);
  scrollModeRef.current = scrollMode;
  const openBeatRef = useRef(openBeat);
  openBeatRef.current = openBeat;
  const recoveringRef = useRef(recovering ?? null);
  recoveringRef.current = recovering ?? null;
  const recoverBannerRef = useRef<HTMLSpanElement | null>(null);

  const lineElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const wipeTokensRef = useRef<WipeTokenNode[]>([]);
  const wipeRubiesRef = useRef<WipeRubyNode[]>([]);
  const needsPaintRef = useRef(true);
  const activeSingingLineIdRef = useRef<string | null>(null);
  const lastScrollTargetRef = useRef<{ top: number; at: number } | null>(null);

  // Rebuild DOM index ONLY when lines structure changes (not per frame).
  useLayoutEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const lineMap = new Map<string, HTMLElement>();
    for (const el of root.querySelectorAll<HTMLElement>('[data-stage-line]')) {
      const id = el.dataset.stageLine;
      if (id) lineMap.set(id, el);
    }
    lineElsRef.current = lineMap;

    const tokenNodes: WipeTokenNode[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('[data-wipe-tok]')) {
      const li = Number(el.dataset.li);
      const ti = Number(el.dataset.ti);
      const kind = (el.dataset.kind as 'content' | 'whitespace' | 'punctuation') || 'content';
      tokenNodes.push({ el, lineIndex: li, tokenIndex: ti, kind, lastWipe: '', lastActive: false });
    }
    wipeTokensRef.current = tokenNodes;

    const rubyNodes: WipeRubyNode[] = [];
    for (const el of root.querySelectorAll<HTMLElement>('[data-wipe-rseg]')) {
      rubyNodes.push({
        el,
        lineIndex: Number(el.dataset.li),
        tokenIndex: Number(el.dataset.ti),
        segmentIndex: Number(el.dataset.si),
        lastWipe: '',
      });
    }
    wipeRubiesRef.current = rubyNodes;
    needsPaintRef.current = true;
  }, [state.lines]);

  function findTokenElement(lineId: string, tokenId: string) {
    const row = lineElsRef.current.get(lineId);
    return [...(row?.querySelectorAll<HTMLElement>('[data-token-id]') ?? [])].find(el => el.dataset.tokenId === tokenId);
  }

  const scrollTargetToCenter = useCallback((lineId: string, smooth: boolean, tokenId?: string) => {
    const container = scrollRef.current;
    const lineEl = lineElsRef.current.get(lineId);
    if (!container || !lineEl) return;
    const targetEl = (tokenId && findTokenElement(lineId, tokenId)) || lineEl;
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
  }, []);

  // Scroll active token / line into center whenever selection or openBeat changes (both follow and lock modes, even during playback on untimed lyrics).
  useEffect(() => {
    if (!selectedLineId || drag.active.current) return;
    if (mode === 'edit') {
      const row = lineElsRef.current.get(selectedLineId);
      const target = selectedTokenId ? findTokenElement(selectedLineId, selectedTokenId) : undefined;
      (target ?? row)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return;
    }
    if (scrollMode === 'free') return;
    scrollTargetToCenter(selectedLineId, true, selectedTokenId);
  }, [mode, selectedLineId, selectedTokenId, openBeatKey, scrollMode, scrollTargetToCenter]);

  // 60fps requestAnimationFrame karaoke wipe & playback scroll engine.
  useEffect(() => {
    if (mode === 'edit') {
      for (const el of lineElsRef.current.values()) delete el.dataset.singing;
      activeSingingLineIdRef.current = null;
      needsPaintRef.current = true;
      return;
    }
    let frame = 0;
    let lastUs = Number.NaN;

    const tick = () => {
      frame = requestAnimationFrame(tick);
      const a = audioRef.current;
      const us = a ? a.playheadUs() : 0;
      const lines = linesRef.current;

      // Update 60fps recovery badge even while paused so play/pause transitions stay immediate.
      const rec = recoveringRef.current;
      const recEl = recoverBannerRef.current;
      if (rec && recEl) {
        const playing = !!a?.playing;
        const ready = !rec.hasPrior || us > rec.readyAtUs;
        const nextState = !playing ? 'paused' : ready ? 'ready' : 'waiting';
        if (recEl.dataset.recState !== nextState) {
          recEl.dataset.recState = nextState;
          recEl.textContent =
            nextState === 'paused'
              ? '已撤回 · 按 Space 回听后补打'
              : nextState === 'ready'
                ? '回听就位 · 可按 J/K 补打'
                : '回听中 · 等上一拍起后补打';
        }
      }

      if (us === lastUs && !needsPaintRef.current) return;
      lastUs = us;
      needsPaintRef.current = false;

      // 1) Update token wipe percentages.
      const baseProgressByKey = new Map<string, number>();
      for (const item of wipeTokensRef.current) {
        const line = lines[item.lineIndex];
        const token = line?.tokens[item.tokenIndex];
        if (!line || !token) continue;
        let progress = 0;
        if (item.kind === 'content') {
          const ruby = rubyOf(line, token.id);
          progress = computeTokenWipeProgress(token, ruby, us);
          baseProgressByKey.set(`${item.lineIndex}:${item.tokenIndex}`, progress);
        } else {
          progress = computeUntimedBridgeFill(line.tokens, item.tokenIndex, us);
        }
        const pct = `${(progress * 100).toFixed(2)}%`;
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

      // 2) Update individual ruby segment wipe percentages.
      for (const item of wipeRubiesRef.current) {
        const line = lines[item.lineIndex];
        const token = line?.tokens[item.tokenIndex];
        const ruby = line && token ? rubyOf(line, token.id) : undefined;
        const seg = ruby?.segments[item.segmentIndex];
        if (!seg) continue;
        const baseFallback = baseProgressByKey.get(`${item.lineIndex}:${item.tokenIndex}`) ?? 0;
        const progress = computeRubySegmentWipeProgress(fromLyricTime(seg.time), baseFallback, us);
        const pct = `${(progress * 100).toFixed(2)}%`;
        if (pct !== item.lastWipe) {
          item.el.style.setProperty('--wipe', pct);
          item.lastWipe = pct;
        }
      }

      // 3) Highlight currently singing line and follow scroll during playback.
      const singing = lineAt(lines, us);
      const singingId = singing?.id ?? null;
      if (singingId !== activeSingingLineIdRef.current) {
        if (activeSingingLineIdRef.current) {
          const prevEl = lineElsRef.current.get(activeSingingLineIdRef.current);
          if (prevEl) delete prevEl.dataset.singing;
        }
        activeSingingLineIdRef.current = singingId;
        if (singingId) {
          const nextEl = lineElsRef.current.get(singingId);
          if (nextEl) nextEl.dataset.singing = '1';
          if (scrollModeRef.current === 'follow' && a?.playing && !openBeatRef.current) {
            scrollTargetToCenter(singingId, true);
          }
        }
      }
    };

    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [mode, scrollTargetToCenter]);

  const handleGhostDoubleClick = useCallback(
    async (ghost: GhostCompanion) => {
      const ok = await confirmAction({
        headline: `切换到「${ghost.branchName}」进行编辑？`,
        description: `这一行属于「${ghost.branchName}」，这里只能查看。切换后会选中这一行。`,
        confirmText: '切换分支',
      });
      if (!ok) return;
      session.selectBranch(ghost.branchId);
      session.select({ lineId: ghost.lineId });
    },
    [session],
  );

  const hasTokenSelection = mode === 'edit' && !marked.size && !!selectedLine && !!selectedTokenId;
  const menuLineIndex = menu && menu.kind !== 'tokens' ? state.lines.findIndex(l => l.id === menu.lineId) : -1;
  const menuLine = state.lines[menuLineIndex];
  const rubyTarget = menu?.kind === 'ruby' ? menuLine?.tokens.find(t => t.id === menu.tokenId) : menuLine?.tokens.find(isContentToken);
  const rubyLabel = menu?.kind === 'ruby' && rubyTarget ? graphemes(rubyTarget.text) : [];
  const multiLine = mode === 'edit' && menuLine && marked.has(menuLine.id) && marked.size > 1;

  function openSelectionMenu() {
    if (drag.active.current || inlineEditingLineId) return false;
    const lineId = mode === 'edit' && marked.size ? marked.values().next().value : selectedLineId;
    if (!lineId) return false;
    const tokenId = mode === 'edit' && marked.size ? undefined : selectedTokenId;
    const token = tokenId && findTokenElement(lineId, tokenId);
    if (token && (mode === 'edit' || token.classList.contains('kind-content'))) {
      token.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      setMenu(mode === 'edit' ? { kind: 'tokens', anchor: token } : { kind: 'ruby', anchor: token, lineId, tokenId });
    } else {
      const anchor = lineElsRef.current.get(lineId)?.querySelector<HTMLElement>('.slg-num');
      if (!anchor) return false;
      anchor.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      setMenu({ kind: 'line', anchor, lineId });
    }
    return true;
  }
  useImperativeHandle(props.openStageMenuRef, () => openSelectionMenu);

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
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
    if (mode !== 'edit' || event.button !== 0 || !(event.target instanceof Element)
      || event.target.closest('button, input, textarea, .stage-ghost-group')) return;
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
    const res = await session.applyEdits(edits);
    if (res.applied > 0) {
      setEditTokens(null);
      toast(`已清除 ${res.applied} 个词元的时间`);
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
    const res = await session.applyEdits(edits);
    if (res.applied > 0) {
      setEditTokens(null);
      toast(`已清除 ${res.applied} 处注音`);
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
  const single = selection?.tokens.length === 1 ? selection.tokens[0] : undefined;
  const canClearTimes = selection?.tokens.some(t => t.startUs !== undefined) && session.supportsCommand('lyrics.clearTokenTime');
  const canClearRuby = selection?.tokens.some(t => !!rubyOf(selection.line, t.id)) && session.supportsCommand('lyrics.setRubySegments');
  const menuButton = mode === 'edit' && (selectedLine || marked.size > 0) && (
    <Button size="sm" variant="tonal" icon="more_horiz" aria-haspopup="menu" aria-expanded={!!menu}
      aria-keyshortcuts="J Shift+F10" onPress={openSelectionMenu}>
      {hasTokenSelection ? '词元操作' : '行操作'} · 右键 / J
    </Button>
  );
  const focusLineIndex = selectedLineIndex >= 0 ? selectedLineIndex : 0;

  return (
    <div
      className={cls('lyrics-stage-shell', `mode-${mode}`, openBeat && 'has-open-beat')}
      style={{ '--stage-fs': `${stageFontSize}px` } as CSSProperties}
      ref={stageRootRef}
    >
      <div
        className="lyrics-stage-scroll"
        ref={scrollRef}
        aria-label={mode === 'edit' ? '歌词编辑列表' : '动态歌词打轴画布'}
        onPointerDownCapture={drag.onPointerDownCapture}
        onPointerDown={beginSelection}
        onContextMenu={handleContextMenu}
        onClickCapture={drag.onClickCapture}
        onWheel={() => {
          lastScrollTargetRef.current = null;
        }}
      >
        {state.lines.length === 0 ? (
          <div className="stage-empty">
            <Icon name="lyrics" className="stage-empty-ic" />
            <h3>当前来源还没有歌词</h3>
            <p className="faint">从左栏导入或粘贴歌词，也可以在「全文快编」里直接输入。</p>
          </div>
        ) : (
          <div className="stage-track">
            {state.lines.map((line, lineIndex) => {
              const isSelectedLine = line.id === selectedLineId;
              const hasOpenBeatLine = openBeat?.lineId === line.id;
              const relPos = lineIndex < focusLineIndex ? 'past' : lineIndex > focusLineIndex ? 'future' : 'current';
              const isInlineEditing = inlineEditingLineId === line.id;
              const ghosts = ghostMap.get(line.id);

              return (
                <div
                  key={line.id}
                  className={cls('stage-line', mode === 'timing' && isSelectedLine && 'is-selected',
                    mode === 'edit' && (marked.size ? marked.has(line.id) : isSelectedLine && !selectedTokenId) && 'is-marked', hasOpenBeatLine && 'has-open-beat-line', !isTimed(line) && 'is-untimed')}
                  data-stage-line={line.id}
                  data-rel={mode === 'timing' ? relPos : undefined}
                  onClick={e => {
                    if ((e.target as HTMLElement).closest('button, input, textarea, .stage-ghost-group')) return;
                    if (marked.size) mark(new Set());
                    setEditTokens(null);
                    onSelect(mode === 'edit' ? { lineId: line.id } : firstBeatSelectionForLine(line));
                  }}
                >
                  <div
                    className="stage-line-gutter"
                    title={mode === 'edit' ? '双击修改本行歌词 · 右键打开行菜单' : '点击选中本行 · 右键打开行菜单'}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      if (!(e.target as Element).closest('button') && mode === 'edit' && session.supportsCommand('lyrics.setLineText')) {
                        onInlineEditLine(line.id);
                      }
                    }}
                  >
                    <span className="slg-heading">
                      {marked.has(line.id) && <Icon name="check" className="slg-mark" label="已多选" />}
                      <Button className="slg-performer" size="sm" variant="ghost" aria-haspopup="dialog"
                        aria-label={marked.has(line.id) && marked.size > 1 ? `分配所选 ${marked.size} 行演唱者` : `分配第 ${lineIndex + 1} 行演唱者`}
                        isDisabled={!session.supportsCommand('lyrics.setPerformers')}
                        onPress={e => props.openPerformers({ anchor: e.target, scope: marked.has(line.id) && marked.size > 1 ? linePerformerScope(line.branchId, [...marked]) : linePerformerScope(line.branchId, [line.id], `第 ${lineIndex + 1} 行`) })}>
                        {props.performerMarkers.lines.has(line.id)
                          ? <PerformerDots people={props.performerMarkers.lines.get(line.id)} inherited={line.performerIds === undefined} />
                          : <span className="slg-unassigned" aria-hidden>+</span>}
                      </Button>
                      <span className="slg-num">{String(lineIndex + 1).padStart(2, '0')}</span>
                    </span>
                    {line.status && <StatusIcon status={line.status} />}
                    <span className="slg-time tnum">{line.startUs !== undefined ? formatTime(line.startUs) : '未打轴'}</span>
                    {mode === 'edit' && session.supportsCommand('lyrics.setLineText') && (
                      <button
                        type="button"
                        className="slg-edit-btn"
                        aria-label={`编辑第 ${lineIndex + 1} 行文本`}
                        title="原地修改本行正文 (Ctrl+Enter)"
                        onClick={(e) => {
                          e.stopPropagation();
                          onInlineEditLine(line.id);
                        }}
                      >
                        <Icon name="edit" />
                      </button>
                    )}
                  </div>

                  <div className="stage-line-main">
                    {isInlineEditing ? (
                      <InlineLineEditor
                        line={line}
                        onCommit={async (nextText) => {
                          if (nextText !== line.text) {
                            await session.command({
                              type: 'lyrics.setLineText',
                              target: { branchId: line.branchId, lineId: line.id },
                              text: nextText,
                            });
                          }
                          onInlineEditLine(null);
                        }}
                        onCancel={() => onInlineEditLine(null)}
                      />
                    ) : line.tokens.length === 0 ? (
                      <div className="stage-empty-line faint" lang="ja">
                        {line.text || '（空行）'}
                      </div>
                    ) : (
                      <div className="stage-tokens" lang="ja">
                        {line.tokens.map((token, tokenIndex) => (
                          <StageTokenBlock
                            key={token.id}
                            line={line}
                            lineIndex={lineIndex}
                            token={token}
                            tokenIndex={tokenIndex}
                            ruby={rubyOf(line, token.id)}
                            selection={mode === 'edit' && (marked.size || editTokens) ? undefined : state.selection}
                            mode={mode}
                            openBeatKey={openBeatKey}
                            rubyMenuTarget={menu?.kind === 'ruby' && menu.lineId === line.id && menu.tokenId === token.id}
                            inMultiSelect={!!editTokens?.ids.has(tokenKey(line.id, token.id))}
                            performerColors={props.performerMarkers.tokenColors.get(token.id)}
                            unannotatedFlag={!!unannotatedTokenIds?.has(token.id)}
                            onSelect={(sel) => {
                              if (marked.size) mark(new Set());
                              setEditTokens(null);
                              onSelect(sel);
                            }}
                            onOpenRuby={(el) => onOpenRubyPopover(line.id, token.id, el)}
                          />
                        ))}
                      </div>
                    )}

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
                              void handleGhostDoubleClick(g);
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
            })}
          </div>
        )}
      </div>

      {menu?.kind === 'ruby' && menuLine && rubyTarget && (
        <ContextMenu at={menu.anchor} label="注音操作" onClose={() => setMenu(null)}
          onAction={() => onOpenRubyPopover(menuLine.id, rubyTarget.id, menu.anchor)}>
          <MenuSection title={`第 ${menuLineIndex + 1} 行 · 「${rubyLabel.slice(0, 12).join('')}${rubyLabel.length > 12 ? '…' : ''}」`}>
            <MenuItem id="ruby" icon="translate" shortcut="F2">编辑注音…</MenuItem>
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
            {multiLine && <MenuItem id="deselect" icon="close">取消多选</MenuItem>}
            {!multiLine && mode === 'timing' && lineHasAnyTiming(menuLine) && (
              <MenuItem id="clearLine" icon="schedule" danger disabled={state.pendingCommands > 0 ||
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
            {single && isContentToken(single) && <MenuItem id="ruby" icon="translate" shortcut="F2">编辑注音…</MenuItem>}
            {selection?.tokens.some(isContentToken) && session.supportsCommand('lyrics.togglePhraseEndHint') && (
              <MenuItem id="pause" icon="radio_button_unchecked" shortcut={single ? 'L' : ''}>切换停顿</MenuItem>
            )}
            <MenuItem id="performers" icon="mic" disabled={!session.supportsCommand('lyrics.setPerformers')}>分配演唱者…</MenuItem>
            {!selection && <MenuItem id="deselect" icon="close">取消多选</MenuItem>}
          </MenuSection>
          {selection && <>
            <MenuSeparator />
            <MenuItem id="resplit" icon="wand_stars" disabled={!session.supportsCommand('lyrics.resplitLine')}>重切本行…</MenuItem>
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
      {multiple ? (
        <footer className="stage-footer" aria-label="选区快捷键">
          {menuButton}
          <div className="sf-hints">
            <span><kbd>1–9</kbd> 替换分配</span>
            <span><kbd>Shift</kbd> + <kbd>1–9</kbd> 切换成员</span>
            <span><kbd>0</kbd> 恢复继承</span>
            <span><kbd>方向键</kbd> 退出多选并移动</span>
            <span><kbd>Esc</kbd> 取消多选</span>
          </div>
        </footer>
      ) : <StageFooterBar
        menuButton={menuButton}
        session={session}
        audio={audio}
        lines={state.lines}
        line={selectedLine}
        tokenId={state.selection?.tokenId}
        segmentId={state.selection?.segmentId}
        openBeat={openBeat}
        recovering={recovering ?? null}
        recoverBannerRef={recoverBannerRef}
        mode={mode}
        onClearLineTiming={() => selectedLine && onClearLineTiming(selectedLine)}
      />}
    </div>
  );
}

/** 三层字块：上层分拍注音、中层扫字正文、下层节奏指示器（▸ / ▸▸ / ○ / ● / 虚线 Estimated）。 */
const StageTokenBlock = memo(function StageTokenBlock(props: {
  line: EditorLine;
  lineIndex: number;
  token: EditorToken;
  tokenIndex: number;
  ruby: RubyAnnotation | undefined;
  selection: Selection | undefined;
  mode: Exclude<LyricsWorkMode, 'quickEdit'>;
  openBeatKey: string | null;
  rubyMenuTarget: boolean;
  inMultiSelect: boolean;
  performerColors: readonly string[] | undefined;
  unannotatedFlag: boolean;
  onSelect: (selection: Selection) => void;
  onOpenRuby: (el: HTMLElement | null) => void;
}) {
  const { line, lineIndex, token, tokenIndex, ruby, selection, mode, openBeatKey, inMultiSelect, unannotatedFlag } = props;
  const kind = classifyToken(token.text);
  const isSelectedToken = selection?.lineId === line.id && selection.tokenId === token.id;

  const colors = props.performerColors;
  const stripe = colors && <i aria-hidden className="stage-performer-stripe" data-empty={!colors.length}
    style={colors.length ? { background: colors.length === 1 ? colors[0] : `linear-gradient(to right, ${colors.map((c, i) =>
      `${c} ${100 * i / colors.length}% ${100 * (i + 1) / colors.length}%`).join(', ')})` } : undefined} />;
  if (kind === 'whitespace') {
    const isPause = token.text.length > 1 || token.text !== ' ';
    return (
      <span
        className={cls('stage-tok kind-ws', isPause && 'is-pause-ws', isSelectedToken && 'is-sel', inMultiSelect && 'in-multi')}
        data-token-id={token.id}
        data-wipe-tok="1"
        data-li={lineIndex}
        data-ti={tokenIndex}
        data-kind="whitespace"
        title={isPause ? '停顿：前一字需按 L 收尾' : '切分空格'}
        onClick={(e) => {
          if (mode === 'edit') {
            e.stopPropagation();
            props.onSelect({ lineId: line.id, tokenId: token.id });
          }
        }}
      >
        {stripe}
        <span className="st-ws-visual" aria-hidden>
          {token.text === '\u3000' ? '␣' : mode === 'edit' ? '·' : '\u00A0'}
        </span>
      </span>
    );
  }

  if (kind === 'punctuation') {
    return (
      <span
        className={cls('stage-tok kind-punct', isSelectedToken && 'is-sel', inMultiSelect && 'in-multi')}
        data-token-id={token.id}
        data-wipe-tok="1"
        data-li={lineIndex}
        data-ti={tokenIndex}
        data-kind="punctuation"
        onClick={(e) => {
          if (mode === 'edit') {
            e.stopPropagation();
            props.onSelect({ lineId: line.id, tokenId: token.id });
          }
        }}
      >
        {stripe}
        <span className="st-base st-punct-text">{token.text}</span>
      </span>
    );
  }

  // Content token: 3-layer block
  const phraseHint = hasPhraseEndHint(line.tokens, tokenIndex);
  const lastContent = isLastContentToken(line.tokens, tokenIndex);
  const isPhraseEnd = phraseHint || lastContent;
  const beatRuby = ruby?.segments.length ? ruby : undefined;
  const tokenBeatKey = `${line.id}:${token.id}`;
  const isTokenOpenBeat = openBeatKey === tokenBeatKey;
  const hasOpenRubySeg = beatRuby?.segments.some((s) => openBeatKey === `${line.id}:${token.id}:${s.id}`);
  const hasSegSel = isSelectedToken && !!beatRuby && !!selection?.segmentId;

  return (
    <span
      className={cls(
        'stage-tok kind-content',
        props.rubyMenuTarget && 'is-ruby-target',
        !ruby && /^\p{Script=Latin}[\p{Script=Latin}\p{M}'’＇]*$/u.test(token.text) && 'is-latin',
        isSelectedToken && 'is-sel',
        hasSegSel && 'has-seg-sel',
        inMultiSelect && 'in-multi',
        !isTimed(token) && 'is-untimed',
        isTokenOpenBeat && 'is-open-beat',
        hasOpenRubySeg && 'has-open-rseg',
        isPhraseEnd && 'has-phrase-end',
        unannotatedFlag && !ruby && 'is-unannotated-flag',
      )}
      data-token-id={token.id}
      onClick={(e) => {
        e.stopPropagation();
        props.onSelect({ lineId: line.id, tokenId: token.id });
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        props.onSelect({ lineId: line.id, tokenId: token.id });
        props.onOpenRuby(e.currentTarget);
      }}
    >
      {stripe}
      {/* Layer 1: Ruby (single or multi-beat segments) */}
      <span className="st-ruby" aria-label={ruby ? `注音 ${ruby.text}` : undefined}>
        {ruby ? (
          ruby.segments.map((seg, segIdx) => {
            const segKey = `${line.id}:${token.id}:${seg.id}`;
            const isSegSel = isSelectedToken && selection?.segmentId === seg.id;
            const isSegOpen = openBeatKey === segKey;
            const isSegTimed = isTimed(beatDisplayTime(token, ruby, segIdx));
            return (
              <span
                key={seg.id}
                className={cls('st-rseg', !isSegTimed && 'is-untimed-seg', isSegSel && 'is-sel', isSegOpen && 'is-open-beat')}
                data-wipe-rseg="1"
                data-li={lineIndex}
                data-ti={tokenIndex}
                data-si={segIdx}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onSelect({ lineId: line.id, tokenId: token.id, segmentId: seg.id });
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
        className="st-base"
        data-wipe-tok="1"
        data-li={lineIndex}
        data-ti={tokenIndex}
        data-kind="content"
      >
        {token.text}
      </span>

      {/* Layer 3: Rhythm / beat & phrase-end indicators */}
      <span className="st-dots" aria-hidden>
        {beatRuby ? (
          beatRuby.segments.map((seg, segIdx) => {
            const segTime = beatDisplayTime(token, beatRuby, segIdx);
            const segTimed = isTimed(segTime);
            const segKey = `${line.id}:${token.id}:${seg.id}`;
            const isSegOpen = openBeatKey === segKey;
            const isLastSeg = segIdx === beatRuby.segments.length - 1;
            return (
              <BeatIndicatorDot
                key={seg.id}
                timed={segTimed}
                status={segTime.status ?? seg.timingStatus}
                isOpen={isSegOpen}
                isPhraseEnd={isPhraseEnd && isLastSeg}
              />
            );
          })
        ) : (
          <BeatIndicatorDot
            timed={isTimed(token)}
            status={token.status}
            isOpen={isTokenOpenBeat}
            isPhraseEnd={isPhraseEnd}
          />
        )}
      </span>
    </span>
  );
});

function BeatIndicatorDot(props: {
  timed: boolean;
  status: TimingStatus | undefined;
  isOpen: boolean;
  isPhraseEnd: boolean;
}) {
  const { timed, status, isOpen, isPhraseEnd } = props;
  if (isOpen) {
    return <span className="st-dot dot-live" title="正在打的拍：J/K 打下一拍，L 收尾">●</span>;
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
    if (timed && (status === 'edited' || status === 'confirmed')) {
      return <span className="st-dot dot-closed" title="已收尾">✓</span>;
    }
    return <span className="st-dot dot-phrase-hint" title="此处按 L 收尾">○</span>;
  }
  if (!timed) {
    return <span className="st-dot dot-untimed" title="待打拍">▸</span>;
  }
  return <span className="st-dot dot-timed" title="已打轴">•</span>;
}

/** 行内原地正文输入框（编辑模式双击行号 / Ctrl+Enter）。 */
function InlineLineEditor(props: {
  line: EditorLine;
  onCommit: (text: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(props.line.text);
  const [busy, setBusy] = useState(false);

  const commit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await props.onCommit(text);
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      props.onCancel();
    }
  };

  return (
    <div className="stage-inline-editor">
      <input
        type="text"
        className="sie-input"
        value={text}
        disabled={busy}
        autoFocus
        aria-label="修改本行歌词正文"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button variant="filled" size="sm" isDisabled={busy} onPress={() => void commit()}>
        保存
      </Button>
      <Button variant="text" size="sm" isDisabled={busy} onPress={props.onCancel}>
        取消
      </Button>
    </div>
  );
}

/** 解析拍点目标的人类可读短标签（如单字“消”或注音拍“ふ”）。 */
function resolveBeatLabel(lines: readonly EditorLine[], target: LyricBeatTarget | null): string | undefined {
  if (!target) return undefined;
  const line = lines.find((l) => l.id === target.lineId);
  const tok = line?.tokens.find((t) => t.id === target.tokenId);
  if (!line || !tok) return undefined;
  if (target.segmentId) {
    const ruby = rubyOf(line, tok.id);
    const seg = ruby?.segments.find((s) => s.id === target.segmentId);
    if (seg) return `${tok.text}[${seg.text}]`;
  }
  return tok.text;
}

/** 画布底栏：左侧一键清除本行时间 + 精确微调，右侧实时录制态胶囊与精简键位提示。 */
function StageFooterBar(props: {
  menuButton: React.ReactNode;
  session: EditorSession;
  audio: AudioController | null;
  lines: readonly EditorLine[];
  line: EditorLine | undefined;
  tokenId?: string | undefined;
  segmentId?: string | undefined;
  openBeat: LyricBeatTarget | null;
  recovering: RecoveringState | null;
  recoverBannerRef: RefObject<HTMLSpanElement | null>;
  mode: Exclude<LyricsWorkMode, 'quickEdit'>;
  onClearLineTiming: () => void;
}) {
  const { session, audio, lines, line, openBeat, recovering, recoverBannerRef, mode, onClearLineTiming } = props;
  const token = line && props.tokenId ? line.tokens.find((t) => t.id === props.tokenId) : undefined;
  const selectedSeg = line && token && props.segmentId ? selectedSegment(line, { lineId: line.id, tokenId: token.id, segmentId: props.segmentId }) : undefined;
  const busy = session.state.pendingCommands > 0;
  const canClearLine =
    !!line &&
    lineHasAnyTiming(line) &&
    !busy &&
    (session.supportsCommand('lyrics.clearLineTiming') || session.supportsCommand('lyrics.clearTokenTime'));

  const setTimeRange = (target: LyricTimingTarget) => (startUs: number, endUs: number) =>
    session.command({ type: 'lyrics.setTimeRange', target, startUs: toMicros(startUs), endUs: toMicros(endUs) });

  const auditionUs = selectedSeg
    ? beatDisplayTime(token!, selectedSeg.ruby, selectedSeg.index).startUs
    : token?.startUs ?? line?.startUs;

  const openBeatLabel = resolveBeatLabel(lines, openBeat);
  const openBeatKey = openBeat ? beatKeyOf(openBeat) : null;
  const selectedBeatKey =
    line && token
      ? selectedSeg
        ? `${line.id}:${token.id}:${selectedSeg.segment.id}`
        : `${line.id}:${token.id}`
      : null;
  const isSameAsOpenBeat = openBeatKey !== null && openBeatKey === selectedBeatKey;
  const nextBeatLabel = selectedSeg
    ? `${token?.text ?? ''}[${selectedSeg.segment.text}]`
    : token && isContentToken(token)
      ? token.text
      : undefined;

  return (
    <footer className="stage-footer" role="group" aria-label="时间微调与打轴状态">
      {props.menuButton}
      <div className="sf-timing">
        <Tooltip label="清除本行所有时间，回到行首重打 · 打轴模式下按 Shift+Backspace">
          <Button
            variant="tonal"
            size="sm"
            icon="delete"
            isDisabled={!canClearLine}
            onPress={onClearLineTiming}
          >
            清除本行时间{mode === 'timing' ? ' (⇧⌫)' : ''}
          </Button>
        </Tooltip>

        <span className="sf-divider" aria-hidden />

        {!line ? (
          <span className="faint small">选中一行或词元后在此微调时间</span>
        ) : selectedSeg ? (
          <FooterSegmentTime session={session} audio={audio} line={line} ruby={selectedSeg.ruby} segment={selectedSeg.segment} />
        ) : token ? (
          <FooterTokenTime
            session={session}
            line={line}
            token={token}
            onApply={setTimeRange({ branchId: line.branchId, lineId: line.id, tokenId: token.id })}
          />
        ) : (
          <CompactTimeEditor
            key={line.id}
            title="本行"
            ariaPrefix="行"
            item={line}
            onApply={setTimeRange({ branchId: line.branchId, lineId: line.id })}
          />
        )}
        {audio && auditionUs !== undefined && (
          <IconButton
            icon="play_arrow"
            label="从此处试听"
            size="sm"
            onPress={() => {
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
            {recovering && (
              <span className="sf-live-pill is-recovering" role="status">
                <span className="sf-recover-dot" aria-hidden />
                <span ref={recoverBannerRef}>
                  {audio?.playing ? (recovering.hasPrior ? '回听中 · 等上一拍起后补打' : '回听就位 · 可按 J/K 补打') : '已撤回 · 按 Space 回听后补打'}
                </span>
              </span>
            )}
            {openBeatLabel ? (
              <span className="sf-live-pill is-live">
                <span className="sf-live-dot" aria-hidden />
                <span>
                  录制中 <b>{openBeatLabel}</b>
                  {isSameAsOpenBeat ? (
                    <>（末拍 · 按 L 收尾）</>
                  ) : nextBeatLabel ? (
                    <>
                      {' '}
                      → 下一拍 <b>{nextBeatLabel}</b>
                    </>
                  ) : null}
                </span>
              </span>
            ) : nextBeatLabel ? (
              <span className="sf-live-pill">
                <span>
                  待打 <b>{nextBeatLabel}</b>
                </span>
              </span>
            ) : null}
            <span><kbd>J</kbd>/<kbd>K</kbd> 连打</span>
            <span><kbd>L</kbd> 收尾</span>
            <span><kbd>⌫</kbd>/<kbd>G</kbd> 撤回</span>
            <span><kbd>←</kbd><kbd>→</kbd> 选拍</span>
            <span>右键 / <kbd>F2</kbd> 编辑注音</span>
          </>
        ) : (
          <>
            <span><kbd>F2</kbd> 注音</span>
            <span><kbd>L</kbd> 停顿 ○</span>
            <span><kbd>↵</kbd> 断行</span>
            <span><kbd>⇧↵</kbd> 合行</span>
            <span><kbd>Alt</kbd>+<kbd>←→</kbd> 微调帧</span>
            {!token && <span>拖行号选行 · 拖歌词选词元 · Shift 连选 · Ctrl/⌘ 加选</span>}
          </>
        )}
      </div>
    </footer>
  );
}

function FooterTokenTime(props: {
  session: EditorSession;
  line: EditorLine;
  token: EditorToken;
  onApply: (startUs: number, endUs: number) => Promise<unknown>;
}) {
  const { session, line, token } = props;
  const target = { branchId: line.branchId, lineId: line.id, tokenId: token.id };
  const busy = session.state.pendingCommands > 0;
  const nudgeOff = !isTimed(token) || busy || !session.supportsCommand('lyrics.nudgeTokenTime');
  return (
    <>
      <CompactTimeEditor key={token.id} title="词元" name={token.text} ariaPrefix={`「${token.text}」`} item={token} onApply={props.onApply} />
      <IconButton icon="chevron_left" label="早一帧" size="sm" isDisabled={nudgeOff} onPress={() => void session.command({ type: 'lyrics.nudgeTokenTime', target, frameDelta: -1 })} />
      <IconButton icon="chevron_right" label="晚一帧" size="sm" isDisabled={nudgeOff} onPress={() => void session.command({ type: 'lyrics.nudgeTokenTime', target, frameDelta: 1 })} />
      <IconButton
        icon="delete"
        label="清除词元时间"
        size="sm"
        isDisabled={token.startUs === undefined || busy || !session.supportsCommand('lyrics.clearTokenTime')}
        onPress={() => void session.command({ type: 'lyrics.clearTokenTime', target })}
      />
    </>
  );
}

function FooterSegmentTime(props: {
  session: EditorSession;
  audio: AudioController | null;
  line: EditorLine;
  ruby: RubyAnnotation;
  segment: RubyTextSegment;
}) {
  const { session, audio, line, ruby, segment } = props;
  const target = segmentTarget(line, ruby, segment.id);
  const item = { ...fromLyricTime(segment.time), status: segment.timingStatus };
  const rate = session.frameRate;
  const busy = session.state.pendingCommands > 0;
  const available = session.supportsCommand('lyrics.setRubySegmentTime');
  const set = (range: TimeRange) => session.command({ type: 'lyrics.setRubySegmentTime', target, startUs: toMicros(range.startUs), endUs: toMicros(range.endUs) });
  const nudge = (frames: number) => (isTimed(item) ? nudgedRange(item, frames, rate) : undefined);

  return (
    <>
      <CompactTimeEditor key={segment.id} title="注音拍" name={segment.text} ariaPrefix={`注音「${segment.text}」`} item={item} onApply={(startUs, endUs) => set({ startUs, endUs })} />
      {[-1, 1].map((frames) => (
        <IconButton
          key={frames}
          icon={frames < 0 ? 'chevron_left' : 'chevron_right'}
          label={frames < 0 ? '早一帧' : '晚一帧'}
          size="sm"
          isDisabled={!nudge(frames) || busy || !available}
          onPress={() => nudge(frames) && void set(nudge(frames)!)}
        />
      ))}
      {audio && (
        <>
          <Button variant="ghost" size="sm" isDisabled={busy || !available} onPress={() => void set(stampedStart(item, audio.playheadUs(), rate))}>
            起=播放头
          </Button>
          <Button
            variant="ghost"
            size="sm"
            isDisabled={busy || !available || item.startUs === undefined}
            onPress={() => {
              const range = stampedEnd(item, audio.playheadUs(), rate);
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
        onPress={() => void session.command({ type: 'lyrics.clearRubySegmentTime', target })}
      />
    </>
  );
}

function CompactTimeEditor(props: {
  title: string;
  name?: string;
  ariaPrefix: string;
  item: { startUs?: number; endUs?: number; status?: TimingStatus };
  onApply: (startUs: number, endUs: number) => Promise<unknown>;
}) {
  const { item } = props;
  const [start, setStart] = useState(() => (item.startUs !== undefined ? formatTime(item.startUs) : ''));
  const [end, setEnd] = useState(() => (item.endUs !== undefined ? formatTime(item.endUs) : ''));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setStart(item.startUs !== undefined ? formatTime(item.startUs) : '');
    setEnd(item.endUs !== undefined ? formatTime(item.endUs) : '');
  }, [item.startUs, item.endUs]);

  const startUs = parseTime(start);
  const endUs = parseTime(end);
  const startError = start && startUs === null ? '起点格式：分:秒.毫秒' : undefined;
  const endError = end && endUs === null ? '终点格式：分:秒.毫秒' : startUs !== null && endUs !== null && endUs <= startUs ? '终点要晚于起点' : undefined;
  const unchanged = startUs === (item.startUs ?? null) && endUs === (item.endUs ?? null);
  const canApply = startUs !== null && endUs !== null && !startError && !endError && !unchanged && !busy;

  const apply = async () => {
    if (!canApply) return;
    setBusy(true);
    try {
      await props.onApply(startUs!, endUs!);
    } finally {
      setBusy(false);
    }
  };
  const reset = () => {
    setStart(item.startUs !== undefined ? formatTime(item.startUs) : '');
    setEnd(item.endUs !== undefined ? formatTime(item.endUs) : '');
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
      <TextField label="起" ariaLabel={`${props.ariaPrefix}起点`} labelPlacement="none" size="sm" value={start} onChange={setStart} onEnter={() => void apply()} onEscape={reset} className="tb-time" />
      <span className="sf-sep">–</span>
      <TextField label="止" ariaLabel={`${props.ariaPrefix}终点`} labelPlacement="none" size="sm" value={end} onChange={setEnd} onEnter={() => void apply()} onEscape={reset} className="tb-time" />
      {(startError || endError) && (
        <span className="tb-err" role="alert">
          {startError ?? endError}
        </span>
      )}
      {!unchanged && (
        <Button variant="tonal" size="sm" isDisabled={!canApply} onPress={() => void apply()}>
          应用
        </Button>
      )}
    </>
  );
}
