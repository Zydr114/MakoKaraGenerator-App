// 当前轨以外的所有参考轨共用一个滚动区。轨名列位于时间轴之外，0 秒落在画布左边缘。
import {
  memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject,
} from 'react';
import type { BranchTrackLine } from '../model/branch-tracks';
import { TIMING_MODE_TEXT } from '../model/branches';
import type { Selection } from '../model/lyrics';
import type { FrameRate } from '../model/time';
import { shrinkingFirst, snapTargetUs, usAt, xOf, type SnapMode, type Viewport } from '../model/timeline';
import { tokenEdgeDragBounds } from '../model/timeline-overlay-layout';
import type { ContentTrack, StageBand } from '../model/unified-tracks';
import type { TimelinePalette } from '../theme/timeline';
import { Icon } from '../ui/Icon';
import type { TimelineModifiers, StageTokenTimeEdit, StageRubyTimeEdit } from './AcousticStage';
import { observeCanvasDevicePixels, useDevicePixelRatio } from './canvas-dpr';
import { drawReferenceLane, isMarked, type ReferencePreview } from './reference-draw';
import type { PackedTrack } from './track-layout';
import {
  hitReference, itemLabel, itemSelection, referenceRows, visibleItems,
  type ReferenceItem, type ReferenceRow,
} from './reference-items';
import '../theme/reference-tracks.css';

export type BranchTokenEdit = StageTokenTimeEdit;
export type BranchRubyEdit = StageRubyTimeEdit;

interface TrackControls {
  viewport: Viewport;
  rowHeight: number;
  palette: TimelinePalette;
  snapMode: SnapMode;
  frameRate?: FrameRate | undefined;
  onsetsUs?: Float64Array | undefined;
  validateTimeDrag?: (() => boolean) | undefined;
  onCommitBranchLine?: ((branchId: string, lineId: string, startUs: number, endUs: number) => void) | undefined;
  onCommitBranchTokens?: ((branchId: string, edits: BranchTokenEdit[]) => void) | undefined;
  onCommitBranchRuby?: ((branchId: string, edits: BranchRubyEdit[]) => void) | undefined;
  onShiftBranchLine?: ((branchId: string, lineId: string, deltaUs: number) => void) | undefined;
  marked?: ReadonlySet<string> | undefined;
  onExpand?: ((trackId: string) => void) | undefined;
  onActivate?: ((trackId: string) => void) | undefined;
  onPick?: ((trackId: string, id: string, mods: TimelineModifiers, selection?: Selection) => void) | undefined;
  onLineMenu?: ((branchId: string, lineId: string, at: { x: number; y: number }) => void) | undefined;
  onOpenItem?: ((trackId: string, id: string, startUs: number, selection?: Selection) => void) | undefined;
  onBox?: ((branchId: string, lineIds: string[], options: { additive: boolean }) => void) | undefined;
  onPan?: ((deltaPx: number) => void) | undefined;
  onReveal?: ((startUs: number, endUs: number) => void) | undefined;
}

interface ReferenceProps extends TrackControls {
  content: readonly PackedTrack[];
  playheadUs: number;
  playing: boolean;
  readPlayheadUs: () => number;
  scrollRef?: RefObject<HTMLDivElement | null> | undefined;
  expanded?: ReadonlySet<string> | undefined;
  onRemainingRows?: ((count: number) => void) | undefined;
  markedTrackId?: string | undefined;
}

interface LaneProps extends TrackControls {
  track: ContentTrack;
  lines: readonly BranchTrackLine[];
  bands: readonly StageBand[];
  index: number;
  count: number;
  expanded: boolean;
}

interface Drag extends ReferencePreview {
  pointerId: number;
  startX: number;
  originUs: number;
  pan: boolean;
  moved: boolean;
  mods: TimelineModifiers;
  validate?: (() => boolean) | undefined;
  cleanup: () => void;
}

function modifiers(e: MouseEvent | KeyboardEvent): TimelineModifiers {
  return { additive: e.shiftKey || e.ctrlKey || e.metaKey, ...(e.shiftKey && { extend: true }) };
}

function commitDrag(p: LaneProps, drag: Drag) {
  const { branch } = p.track;
  if (!branch) return;
  if (drag.box) {
    const { startX, endX } = drag.box;
    const lo = usAt(p.viewport, Math.min(startX, endX));
    const hi = usAt(p.viewport, Math.max(startX, endX));
    const ids = branch.lines.filter(it => it.startUs < hi && it.endUs > lo).map(it => it.lineId);
    if (ids.length) p.onBox?.(branch.branchId, ids, { additive: drag.mods.additive });
    return;
  }
  if (!branch.editable || !drag.deltaUs || drag.validate?.() === false) return;
  if (drag.shift && drag.item) {
    p.onShiftBranchLine?.(branch.branchId, drag.item.id, drag.deltaUs);
  } else if (drag.edges) {
    const at = drag.originUs + drag.deltaUs;
    const tokens: BranchTokenEdit[] = [];
    const ruby: BranchRubyEdit[] = [];
    for (const { span, edge } of shrinkingFirst(drag.edges, drag.originUs, at)) {
      const startUs = edge === 'start' ? at : span.startUs;
      const endUs = edge === 'end' ? at : span.endUs;
      if (endUs <= startUs) return;
      if (span.kind === 'line') p.onCommitBranchLine?.(branch.branchId, span.id, startUs, endUs);
      if (span.kind === 'token') tokens.push({ lineId: span.lineId, tokenId: span.id, startUs, endUs });
      if (span.kind === 'ruby') {
        ruby.push({ lineId: span.lineId, tokenId: span.tokenId, rubyId: span.rubyId, segmentId: span.segmentId, startUs, endUs });
      }
    }
    if (tokens.length) p.onCommitBranchTokens?.(branch.branchId, tokens);
    if (ruby.length) p.onCommitBranchRuby?.(branch.branchId, ruby);
  }
}

function pick(p: LaneProps, item: ReferenceItem, mods: TimelineModifiers) {
  const selection = itemSelection(item);
  p.onPick?.(p.track.id, selection?.lineId ?? item.id, mods, selection);
}

function open(p: LaneProps, item: ReferenceItem) {
  const selection = itemSelection(item);
  p.onOpenItem?.(p.track.id, selection?.lineId ?? item.id, item.startUs, selection);
}

/** 每个可见子行一个 Tab 停靠点，借助方向键访问全曲对象，避免为每个字构造 DOM。 */
function KeyboardRow({ row, visible, lane, top }: {
  row: ReferenceRow; visible: ReferenceRow; lane: LaneProps; top: number;
}) {
  const [focusedId, setFocusedId] = useState<string>();
  const { items } = row;
  const item = (focusedId && items.find(it => it.id === focusedId))
    || visible.items.find(it => isMarked(it, lane.marked)) || visible.items[0] || items[0];
  if (!item) return null;
  const label = lane.track.name + ' · ' + itemLabel(item);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const index = items.indexOf(item);
    let next = index;
    switch (e.key) {
      case 'ArrowLeft': next--; break;
      case 'ArrowRight': next++; break;
      case 'Home': next = 0; break;
      case 'End': next = items.length - 1; break;
      case 'Enter': open(lane, item); break;
      case ' ': pick(lane, item, modifiers(e)); break;
      default: return;
    }
    e.preventDefault();
    e.stopPropagation();
    const target = items[next];
    if (target && next !== index) {
      setFocusedId(target.id);
      lane.onReveal?.(target.startUs, target.endUs);
    }
  };
  return (
    <button
      className="timeline-reference-key"
      type="button"
      aria-label={label}
      aria-pressed={!!isMarked(item, lane.marked)}
      title="方向键浏览，空格选择，回车切轨并定位"
      style={{ top, height: lane.rowHeight }}
      onFocus={() => {
        setFocusedId(item.id);
        if (!visible.items.length) lane.onReveal?.(item.startUs, item.endUs);
      }}
      onBlur={() => setFocusedId(undefined)}
      onKeyDown={onKeyDown}
      onClick={e => pick(lane, item, modifiers(e))}
    >
      {focusedId && <span aria-live="polite">{label}</span>}
    </button>
  );
}

function ReferenceLane(props: LaneProps) {
  const { track, lines, bands, index, count, rowHeight, viewport, palette, expanded } = props;
  const { branch } = track;
  const accent = branch ? palette.branchRoleAccent[branch.role]
    : palette.bands[(bands[0]?.color ?? 0) % palette.bands.length]!;
  const rows = useMemo(() => referenceRows(track, lines, bands, expanded), [track, lines, bands, expanded]);
  const visible = useMemo(() => rows.map(row => ({ kind: row.kind, items: visibleItems(row, viewport) })), [rows, viewport]);
  const height = rows.length * rowHeight;
  const hint = !rows[0]!.items.length ? track.status || track.empty : '';
  const dpr = useDevicePixelRatio();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<Drag | null>(null);
  const inView = useRef(true);
  const paint = useCallback(() => {
    if (!canvasRef.current || !inView.current) return;
    drawReferenceLane(canvasRef.current, visible, viewport, rowHeight, palette, accent, hint, props.marked, dragRef.current ?? undefined);
  }, [visible, viewport, rowHeight, palette, accent, hint, props.marked]);
  const paintRef = useRef(paint);
  paintRef.current = paint;

  useLayoutEffect(() => paint(), [paint, dpr]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const redraw = () => paintRef.current();
    const stop = observeCanvasDevicePixels(canvas, redraw);
    const observer = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver(entries => {
      inView.current = !!entries.at(-1)?.isIntersecting;
      if (inView.current) redraw();
    }) : undefined;
    observer?.observe(canvas);
    return () => {
      observer?.disconnect();
      stop();
      dragRef.current?.cleanup();
      dragRef.current = null;
    };
  }, []);

  const hit = (e: MouseEvent<HTMLCanvasElement>, x: number) => {
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const row = visible[Math.floor(y / rowHeight)];
    if (!row) return {};
    const canEdit = row.kind === 'token' ? props.onCommitBranchTokens
      : row.kind === 'ruby' ? props.onCommitBranchRuby : props.onCommitBranchLine;
    return hitReference(
      row.items, viewport, x, e.shiftKey, !!branch?.editable && !!canEdit,
      !!branch?.editable && !!props.onShiftBranchLine, props.marked,
    );
  };

  const finish = (commit: boolean) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    drag.cleanup();
    if (commit && !drag.pan) {
      if (drag.moved) commitDrag(props, drag);
      else if (drag.item) pick(props, drag.item, drag.mods);
    }
    paintRef.current();
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    const pan = e.button === 1 && !!props.onPan;
    if (dragRef.current || (!pan && e.button !== 0)) return;
    const canvas = e.currentTarget;
    const x = e.clientX - canvas.getBoundingClientRect().left;
    const target = pan ? {} : hit(e, x);
    const edge = target.edges?.[0];
    const box = !!branch && !!props.onBox && !pan && !target.item;
    if (!target.item && !box && !pan) return;
    const pointerId = e.pointerId;
    e.preventDefault();
    const active = document.activeElement;
    if (active instanceof HTMLButtonElement && active.classList.contains('timeline-reference-key')) active.blur();
    canvas.setPointerCapture(pointerId);
    if (pan || target.shift) canvas.style.cursor = 'grabbing';
    const cancel = () => finish(false);
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', escape, true);
    dragRef.current = {
      ...target, pointerId, pan, moved: false, startX: x, deltaUs: 0, mods: modifiers(e),
      validate: props.validateTimeDrag,
      box: box ? { startX: x, endX: x } : undefined,
      originUs: edge ? (edge.edge === 'start' ? edge.span.startUs : edge.span.endUs) : target.item?.startUs ?? 0,
      cleanup: () => {
        window.removeEventListener('blur', cancel);
        window.removeEventListener('keydown', escape, true);
        if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
        canvas.style.cursor = '';
      },
    };
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const drag = dragRef.current;
    if (!drag) {
      const target = hit(e, x);
      e.currentTarget.style.cursor = target.edges ? 'ew-resize' : target.shift ? 'grab'
        : target.item ? 'pointer' : branch && props.onBox ? 'crosshair' : 'default';
      e.currentTarget.title = target.item ? itemLabel(target.item) : hint;
      return;
    }
    if (drag.pointerId !== e.pointerId) return;
    const dx = x - drag.startX;
    if (Math.abs(dx) >= 3) drag.moved = true;
    if (drag.pan) {
      props.onPan?.(-dx);
      drag.startX = x;
      return;
    }
    if (!drag.moved) return;
    if (drag.box) {
      drag.box.endX = x;
    } else if (drag.edges || drag.shift) {
      const raw = drag.shift ? drag.originUs + Math.round(dx * viewport.usPerPx) : usAt(viewport, x);
      const snapped = snapTargetUs(Math.max(0, raw), {
        mode: props.snapMode, frameRate: props.frameRate, onsetsUs: props.onsetsUs,
        usPerPx: viewport.usPerPx, disabled: e.altKey,
      });
      let at = Math.max(0, snapped.us);
      const edge = drag.edges?.[0];
      if (edge?.span.kind === 'token') {
        const token = edge.span;
        const siblings = lines.find(line => line.lineId === token.lineId)?.tokens ?? [];
        const bounds = tokenEdgeDragBounds(siblings, token.id, edge.edge);
        at = Math.min(bounds.maxUs, Math.max(bounds.minUs, at));
      }
      drag.deltaUs = at - drag.originUs;
    }
    paint();
  };

  const timing = branch?.timingMode;
  const canExpand = branch?.hasTimedTokens || branch?.hasTimedRuby;
  const name = track.name + (count > 1 ? ' · 第 ' + (index + 1) + ' 行' : '');
  return (
    <div className="timeline-branch-row" style={{ height }} data-track-id={track.id} data-lane-index={index}>
      <div className="timeline-branch-header">
        <div className="timeline-reference-name" style={{ height: rowHeight }}>
          <span className="timeline-branch-dot" style={{ background: accent }} aria-hidden />
          {canExpand && (
            <button type="button" className="timeline-branch-toggle" aria-expanded={expanded}
              aria-label={(expanded ? '收起' : '展开') + track.name + '逐字与注音'}
              onClick={() => props.onExpand?.(track.id)}>
              <Icon name={expanded ? 'keyboard_arrow_down' : 'chevron_right'} />
            </button>
          )}
          <button type="button" className="timeline-branch-name" aria-label={'切换到' + name}
            title={['切换到「' + name + '」', track.status].filter(Boolean).join(' · ')}
            onClick={() => props.onActivate?.(track.id)}>
            {track.name}
          </button>
          {timing && timing !== 'independent' && (
            <span className="timeline-branch-badge" title={TIMING_MODE_TEXT[timing]}>
              {timing === 'followPrimary' ? '跟随' : '无'}
            </span>
          )}
          {count > 1 && <small>{index + 1}/{count}</small>}
        </div>
        {rows.slice(1).map(row => (
          <div key={row.kind} className="timeline-reference-caption" style={{ height: rowHeight }}>
            {row.kind === 'ruby' ? '注音' : '逐字'}
          </div>
        ))}
      </div>
      <div className="timeline-reference-content">
        <canvas ref={canvasRef} className="timeline-branch-canvas" style={{ height }}
          aria-label={hint || name}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={e => { if (dragRef.current?.pointerId === e.pointerId) finish(true); }}
          onPointerCancel={e => { if (dragRef.current?.pointerId === e.pointerId) finish(false); }}
          onLostPointerCapture={e => { if (dragRef.current?.pointerId === e.pointerId) finish(false); }}
          onAuxClick={e => { if (e.button === 1) e.preventDefault(); }}
          onContextMenu={branch && props.onLineMenu && (e => {
            const { item } = hit(e, e.clientX - e.currentTarget.getBoundingClientRect().left);
            const line = item && itemSelection(item);
            if (!line) return;
            e.preventDefault();
            props.onLineMenu?.(branch.branchId, line.lineId, { x: e.clientX, y: e.clientY });
          })}
          onDoubleClick={e => {
            const { item } = hit(e, e.clientX - e.currentTarget.getBoundingClientRect().left);
            if (item) open(props, item);
          }}
        />
        {rows.map((row, i) => (
          <KeyboardRow key={row.kind} row={row} visible={visible[i]!} lane={props} top={i * rowHeight} />
        ))}
      </div>
    </div>
  );
}

const EMPTY_LINES: readonly BranchTrackLine[] = [];
const EMPTY_BANDS: readonly StageBand[] = [];

function ReferencePlayhead(props: Pick<ReferenceProps, 'viewport' | 'playheadUs' | 'playing' | 'readPlayheadUs' | 'palette'>) {
  const { viewport, playing, playheadUs, readPlayheadUs } = props;
  const ref = useRef<HTMLDivElement>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  useLayoutEffect(() => {
    const cursor = ref.current;
    if (!cursor) return;
    let raf = 0;
    const tick = () => {
      const vp = viewportRef.current;
      const x = xOf(vp, playing ? readPlayheadUs() : playheadUs);
      cursor.hidden = x < 0 || x > vp.widthPx;
      cursor.style.transform = 'translateX(' + x + 'px)';
      if (playing) raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [playing, playheadUs, readPlayheadUs, playing ? undefined : viewport]);
  return <div ref={ref} aria-hidden className="timeline-reference-playhead" style={{ background: props.palette.playhead }} />;
}

export const BranchContextTracks = memo(function BranchContextTracks({
  content, expanded, scrollRef, playheadUs, playing, readPlayheadUs, onRemainingRows, markedTrackId, ...controls
}: ReferenceProps) {
  const localRef = useRef<HTMLDivElement>(null);
  const ref = scrollRef ?? localRef;
  useLayoutEffect(() => {
    if (!onRemainingRows) return;
    const el = ref.current;
    if (!el) {
      onRemainingRows(0);
      return;
    }
    const count = () => {
      const below = el.scrollHeight - el.scrollTop - el.clientHeight;
      onRemainingRows(below < 1 ? 0 : Math.ceil(below / controls.rowHeight));
    };
    count();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(count) : undefined;
    observer?.observe(el);
    el.addEventListener('scroll', count);
    return () => {
      observer?.disconnect();
      el.removeEventListener('scroll', count);
    };
  }, [onRemainingRows, ref, controls.rowHeight, content, expanded]);

  if (!content.length) return null;
  return (
    <div className="timeline-reference-body">
      <div className="timeline-branches-scroll" ref={ref} aria-label="其他参考轨道">
        {content.map(({ track, rows, bandRows }) => {
          const count = Math.max(1, rows.length, bandRows.length);
          return Array.from({ length: count }, (_, index) => (
            <ReferenceLane
              key={track.id + ':' + index}
              {...controls}
              marked={markedTrackId === undefined || markedTrackId === track.id ? controls.marked : undefined}
              track={track}
              lines={rows[index] ?? EMPTY_LINES}
              bands={bandRows[index] ?? EMPTY_BANDS}
              index={index}
              count={count}
              expanded={!!expanded?.has(track.id)}
            />
          ));
        })}
      </div>
      <ReferencePlayhead viewport={controls.viewport} palette={controls.palette} playheadUs={playheadUs}
        playing={playing} readPlayheadUs={readPlayheadUs} />
    </div>
  );
});
