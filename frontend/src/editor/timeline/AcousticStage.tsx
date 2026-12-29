// 核心覆盖式声学舞台（Overlay Acoustic Stage）：
// 分层 Canvas（底层声学与胶囊 + 顶层 60fps 播放头/抓手/读数气泡）+ @use-gesture/react 统一手势 + 固定播放头脱锁角标。

import type { PerformerMarkers } from '../model/performers';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useGesture } from '@use-gesture/react';
import type { LyricBeatTarget } from '../../protocol';
import type { AudioAnalysisEngine } from '../audio/audio-analysis-engine';
import { isTimed, type EditorLine, type Selection } from '../model/lyrics';
import type { PeakSource } from '../model/peaks';
import type { RubyBand } from '../model/ruby-segments';
import type { FrameRate } from '../model/time';
import {
  clampStart,
  endUs,
  follow,
  shrinkingFirst,
  snapTargetUs,
  usAt,
  zoomTo,
  type Viewport,
} from '../model/timeline';
import {
  hitTestOverlayStage,
  tokenEdgeDragBounds,
  visibleLyricRows,
  type OverlayHit,
  type OverlayStageGeometry,
} from '../model/timeline-overlay-layout';
import { Button } from '../ui/Button';
import {
  drawAcousticBaseLayer,
  drawAcousticOverlayLayer,
  type AcousticBackdropCache,
  type AcousticCapsulesCache,
  type DragVisualState,
  type HoverVisualState,
  type LiveBeatOverlayRange,
  type StageClipTrack,
} from './acoustic-stage-draw';
import { buildStageItems, pageForStageItem, stageItemLabel, type StageItem } from './stage-items';
import { xOf } from '../model/timeline';
import { observeCanvasDevicePixels, useDevicePixelRatio } from './canvas-dpr';
import type { TimelinePalette } from '../theme/timeline';
import type { TimelinePreferences } from './timeline-preferences';

export interface StageTokenTimeEdit {
  lineId: string;
  tokenId: string;
  startUs: number;
  endUs: number;
}

export interface StageRubyTimeEdit {
  lineId: string;
  tokenId: string;
  rubyId: string;
  segmentId: string;
  startUs: number;
  endUs: number;
}

type ActiveEdgeTarget =
  | { kind: 'line'; lineId: string; edge: 'start' | 'end'; startUs: number; endUs: number }
  | { kind: 'token'; lineId: string; tokenId: string; edge: 'start' | 'end'; startUs: number; endUs: number }
  | {
      kind: 'ruby';
      lineId: string;
      tokenId: string;
      rubyId: string;
      segmentId: string;
      bandId: string;
      edge: 'start' | 'end';
      startUs: number;
      endUs: number;
    };

// 旧页面把 Shift 也视为加选，画面页用 extend 单独处理连续选择。按下时冻结修饰键。
export interface TimelineModifiers {
  additive: boolean;
  extend?: boolean;
}

interface ActiveDrag {
  validateTimeDrag?: (() => boolean) | undefined;
  pointerId: number;
  mode: DragVisualState['mode'];
  targets: ActiveEdgeTarget[];
  shiftLineId?: string | undefined;
  shiftLineStartUs?: number | undefined;
  shiftLineEndUs?: number | undefined;
  clickHit?: OverlayHit | undefined;
  additive: boolean;
  extend?: boolean;
  startClientX: number;
  originStartUs: number;
  originUs: number;
  currentUs: number;
  deltaUs: number;
  snappedTo: 'none' | 'frame' | 'onset';
  moved: boolean;
  boxStartX?: number | undefined;
  boxCurrentX?: number | undefined;
  pointerX: number;
  pointerY: number;
}

export const AcousticStage = memo(function AcousticStage(props: {
  geometry: OverlayStageGeometry;
  lineRows?: readonly (readonly string[])[] | undefined;
  trackName?: string | undefined;
  onOpenItem?: ((id: string, startUs: number, selection?: Selection) => void) | undefined;
  onChangePage?: ((page: number) => void) | undefined;
  viewport: Viewport;
  durationUs: number;
  playheadUs: number;
  playing: boolean;
  readPlayheadUs: () => number;
  palette: TimelinePalette;
  prefs: TimelinePreferences;
  lines: readonly EditorLine[];
  rubyBands: readonly RubyBand[];
  selection?: Selection | undefined;
  marked?: ReadonlySet<string> | undefined;
  performerMarkers?: PerformerMarkers | undefined;
  followSpans?: ReadonlyMap<string, { startUs: number; endUs: number }> | undefined;
  frameRate?: FrameRate | undefined;
  tracks?: readonly StageClipTrack[] | undefined;
  loop?: { startUs: number; endUs: number } | undefined;
  peaks?: PeakSource | undefined;
  peaksFallback?: string | undefined;
  peaksError?: string | undefined;
  analysis?: AudioAnalysisEngine | undefined;
  analysisVersion: number;
  liveBeatTarget?: LyricBeatTarget | null | undefined;
  playheadDetached: boolean;
  fixedPlayheadLocked: boolean;
  onViewportChange: (next: Viewport, manualBrowse: boolean) => void;
  onWidthChange: (widthPx: number) => void;
  onSeek: (us: number) => void;
  onReattachPlayhead: () => void;
  onSelect: (selection: Selection, options: TimelineModifiers) => void;
  validateTimeDrag?: (() => boolean) | undefined;
  onCommitTokens?: ((edits: StageTokenTimeEdit[]) => void) | undefined;
  onCommitLine?: ((lineId: string, startUs: number, endUs: number) => void) | undefined;
  onShiftLine?: ((lineId: string, deltaUs: number) => void) | undefined;
  onCommitRuby?: ((edits: StageRubyTimeEdit[]) => void) | undefined;
  onSelectLines?: ((lineIds: string[], options: { additive: boolean }) => void) | undefined;
  onLineMenu?: ((lineId: string, at: { x: number; y: number }) => void) | undefined;
  onSelectBand?: ((trackId: string, bandId: string, options: TimelineModifiers) => void) | undefined;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const hoverRef = useRef<HoverVisualState | null>(null);
  const lastPaintedPlayheadRef = useRef<number>(NaN);
  const lastBasePlayheadPxRef = useRef<number>(NaN);
  const backdropCacheRef = useRef<AcousticBackdropCache | null>(null);
  const capsulesCacheRef = useRef<AcousticCapsulesCache | null>(null);
  const peaksVersionRef = useRef(0);
  const dirtyBaseRef = useRef(false);
  const dirtyOverlayRef = useRef(false);
  const flushRafRef = useRef<number>(0);
  const dpr = useDevicePixelRatio();
  const propsRef = useRef(props);
  propsRef.current = props;

  const items = useMemo(
    () => buildStageItems(props.lines, props.rubyBands, props.tracks, props.followSpans, props.lineRows),
    [props.lines, props.rubyBands, props.tracks, props.followSpans, props.lineRows],
  );
  const rowByLine = useMemo(
    () => visibleLyricRows(props.geometry, props.lineRows, props.lines, props.followSpans),
    [props.geometry, props.lineRows, props.lines, props.followSpans],
  );
  const hitData = useMemo(() => ({ ...items, rowByLine }), [items, rowByLine]);
  const hitDataRef = useRef(hitData);
  hitDataRef.current = hitData;
  const [announcement, setAnnouncement] = useState('');

  const buildDragVisual = (drag: ActiveDrag | null): DragVisualState | null => {
    if (!drag) return null;
    const overrides = new Map<string, { startUs: number; endUs: number }>();
    if (drag.mode === 'lineEdge' || drag.mode === 'tokenEdge' || drag.mode === 'rubyEdge') {
      for (const t of drag.targets) {
        const startUs = t.edge === 'start' ? Math.max(0, drag.currentUs) : t.startUs;
        const endUs = t.edge === 'end' ? Math.max(0, drag.currentUs) : t.endUs;
        if (endUs <= startUs) continue;
        if (t.kind === 'token') overrides.set(t.tokenId, { startUs, endUs });
        else if (t.kind === 'ruby') overrides.set(`ruby:${t.bandId}`, { startUs, endUs });
        else overrides.set(`line:${t.lineId}`, { startUs, endUs });
      }
    }
    return {
      mode: drag.mode,
      currentUs: drag.currentUs,
      originUs: drag.originUs,
      deltaUs: drag.deltaUs,
      snappedTo: drag.snappedTo,
      shiftLineId: drag.shiftLineId,
      overrides,
      boxStartX: drag.boxStartX,
      boxCurrentX: drag.boxCurrentX,
      pointerX: drag.pointerX,
      pointerY: drag.pointerY,
    };
  };

  const repaintBase = useCallback((overridePlayheadUs?: number) => {
    const canvas = baseCanvasRef.current;
    if (!canvas) return;
    const p = propsRef.current;
    const activePlayheadUs = overridePlayheadUs ?? (p.playing ? p.readPlayheadUs() : p.playheadUs);
    lastPaintedPlayheadRef.current = activePlayheadUs;
    lastBasePlayheadPxRef.current = xOf(p.viewport, activePlayheadUs);
    drawAcousticBaseLayer({
      canvas,
      geometry: p.geometry,
      viewport: p.viewport,
      palette: p.palette,
      prefs: p.prefs,
      lines: p.lines,
      rowByLine: hitDataRef.current.rowByLine,
      rubyBands: p.rubyBands,
      selection: p.selection,
      performerMarkers: p.performerMarkers,
      marked: p.marked,
      followSpans: p.followSpans,
      frameRate: p.frameRate,
      tracks: p.tracks,
      loop: p.loop,
      peaks: p.peaks,
      peaksVersion: peaksVersionRef.current,
      peaksFallback: p.peaksFallback,
      peaksError: p.peaksError,
      analysis: p.analysis,
      analysisVersion: p.analysisVersion,
      playheadUs: activePlayheadUs,
      playing: p.playing,
      liveBeatTarget: p.liveBeatTarget,
      drag: buildDragVisual(dragRef.current),
      backdropCache: backdropCacheRef,
      capsulesCache: capsulesCacheRef,
    });
  }, []);

  const liveBeatRange = useMemo<LiveBeatOverlayRange | null>(() => {
    const target = props.liveBeatTarget;
    if (!target) return null;
    const row = rowByLine?.get(target.lineId);
    if (rowByLine && !row) return null;
    if (target.segmentId) {
      const band = props.rubyBands.find(
        (b) => b.lineId === target.lineId && b.tokenId === target.tokenId && b.segmentId === target.segmentId,
      );
      return band ? { kind: 'ruby', row, startUs: band.startUs, endUs: band.endUs } : null;
    }
    const line = props.lines.find((l) => l.id === target.lineId);
    const tok = line?.tokens.find((t) => t.id === target.tokenId);
    return tok && isTimed(tok) ? { kind: 'token', row, startUs: tok.startUs, endUs: tok.endUs } : null;
  }, [props.liveBeatTarget, props.lines, props.rubyBands, rowByLine]);
  const liveBeatRangeRef = useRef(liveBeatRange);
  liveBeatRangeRef.current = liveBeatRange;

  const repaintOverlay = useCallback((overridePlayheadUs?: number) => {
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const p = propsRef.current;
    const activePlayheadUs = overridePlayheadUs ?? (p.playing ? p.readPlayheadUs() : p.playheadUs);
    drawAcousticOverlayLayer({
      canvas,
      geometry: p.geometry,
      viewport: p.viewport,
      palette: p.palette,
      playheadUs: activePlayheadUs,
      playing: p.playing,
      liveBeatRange: liveBeatRangeRef.current,
      hover: hoverRef.current,
      drag: buildDragVisual(dragRef.current),
    });
  }, []);

  // 同帧 rAF 合并重绘：同一帧内多次 prop / 选拍 / 峰值变化只触发一次 Base/Overlay 绘制。
  const scheduleRepaint = useCallback(
    (base: boolean, overlay: boolean) => {
      if (base) dirtyBaseRef.current = true;
      if (overlay) dirtyOverlayRef.current = true;
      if (flushRafRef.current) return;
      flushRafRef.current = requestAnimationFrame(() => {
        flushRafRef.current = 0;
        const doBase = dirtyBaseRef.current;
        const doOverlay = dirtyOverlayRef.current;
        dirtyBaseRef.current = false;
        dirtyOverlayRef.current = false;
        if (doBase) repaintBase();
        if (doOverlay) repaintOverlay();
      });
    },
    [repaintBase, repaintOverlay],
  );

  useEffect(
    () => () => {
      if (flushRafRef.current) {
        cancelAnimationFrame(flushRafRef.current);
        flushRafRef.current = 0;
      }
    },
    [],
  );

  // 监听底层/顶层 Canvas 的精确物理像素尺寸（支持 device-pixel-content-box，杜绝 Wayland/分数缩放模糊）
  useEffect(() => {
    const base = baseCanvasRef.current;
    const overlay = overlayCanvasRef.current;
    const cleanups: Array<() => void> = [];
    if (base) {
      const rect = base.getBoundingClientRect();
      if (rect.width > 0) propsRef.current.onWidthChange(Math.max(100, rect.width));
      cleanups.push(
        observeCanvasDevicePixels(base, (cssWidth) => {
          if (cssWidth > 0) propsRef.current.onWidthChange(Math.max(100, cssWidth));
          scheduleRepaint(true, false);
        }),
      );
    }
    if (overlay) {
      cleanups.push(observeCanvasDevicePixels(overlay, () => scheduleRepaint(false, true)));
    }
    return () => {
      for (const fn of cleanups) fn();
    };
  }, [scheduleRepaint]);

  // 底层声学/胶囊属性变化时合并调度重绘
  useEffect(() => {
    scheduleRepaint(true, false);
  }, [
    dpr,
    rowByLine,
    props.geometry,
    props.viewport,
    props.palette,
    props.prefs,
    props.lines,
    props.rubyBands,
    props.selection,
    props.marked,
    props.performerMarkers,
    props.followSpans,
    props.frameRate,
    props.tracks,
    props.loop,
    props.peaks,
    props.peaksFallback,
    props.peaksError,
    props.analysis,
    props.analysisVersion,
    props.playheadUs,
    props.liveBeatTarget,
    scheduleRepaint,
  ]);

  // 顶层交互/播放头画布仅依赖 geometry / viewport / palette / playheadUs / dpr，选拍或改歌词不触发无谓重绘
  useEffect(() => {
    scheduleRepaint(false, true);
  }, [dpr, props.geometry, props.viewport, props.palette, props.playheadUs, scheduleRepaint]);

  // 后端峰值分块到达时失效离屏底图缓存并同帧重绘底层
  useEffect(
    () =>
      props.peaks?.subscribe(() => {
        peaksVersionRef.current++;
        scheduleRepaint(true, false);
      }),
    [props.peaks, scheduleRepaint],
  );

  // 播放期间每帧仅重绘极轻量的 Overlay（播放头 + 正在录制的单拍伸长条）；
  // Base 借助离屏底图+胶囊双缓存，仅在播放头移动 >= 4px 时用 3 次纯 GPU drawImage 推进分色。
  useEffect(() => {
    if (!props.playing) return;
    let raf = 0;
    const tick = () => {
      const p = propsRef.current;
      const nowUs = p.readPlayheadUs();
      if (!p.fixedPlayheadLocked || lastPaintedPlayheadRef.current !== nowUs) {
        repaintOverlay(nowUs);
        const phPx = xOf(p.viewport, nowUs);
        if (!p.fixedPlayheadLocked && Math.abs(phPx - lastBasePlayheadPxRef.current) >= 4) {
          repaintBase(nowUs);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [props.playing, repaintBase, repaintOverlay]);

  // @use-gesture/react：专责触控屏双指捏合缩放（忽略 WheelEvent，滚轮缩放与平移由 Timeline.tsx 容器统一接管）
  useGesture(
    {
      onPinch: ({ first, da: [distance], origin: [ox], event, memo }) => {
        if (typeof WheelEvent !== 'undefined' && event instanceof WheelEvent) return memo;
        event.preventDefault();
        const wrap = wrapRef.current;
        if (!wrap || distance <= 0) return memo;
        const p = propsRef.current;
        if (first || !memo) {
          return { usPerPx: p.viewport.usPerPx, distance };
        }
        const rect = wrap.getBoundingClientRect();
        const anchorX = Math.max(0, Math.min(rect.width, ox - rect.left));
        const ratio = memo.distance / Math.max(1, distance);
        const next = clampStart(zoomTo(p.viewport, memo.usPerPx * ratio, anchorX, p.durationUs), p.durationUs);
        p.onViewportChange(next, false);
        return memo;
      },
    },
    {
      target: wrapRef,
      eventOptions: { passive: false },
    },
  );

  // Esc 取消正在进行的拖拽
  const finishDrag = useCallback(
    (commit: boolean) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      const p = propsRef.current;

      if (!commit || (drag.moved && drag.validateTimeDrag?.() === false)) {
        repaintBase();
        repaintOverlay();
        return;
      }

      if (drag.mode === 'box' && drag.moved && drag.boxStartX !== undefined && drag.boxCurrentX !== undefined) {
        const loUs = usAt(p.viewport, Math.min(drag.boxStartX, drag.boxCurrentX));
        const hiUs = usAt(p.viewport, Math.max(drag.boxStartX, drag.boxCurrentX));
        const ids = hitDataRef.current.lines
          .filter((line) => (!hitDataRef.current.rowByLine || hitDataRef.current.rowByLine.has(line.lineId))
            && line.endUs >= loUs && line.startUs <= hiUs)
          .map((line) => line.lineId);
        if (ids.length > 0) p.onSelectLines?.(ids, { additive: drag.additive });
      } else if (!drag.moved && drag.clickHit) {
        // 单击（未拖出位移）：执行选择或点击片段
        const modifiers = { additive: drag.additive, ...(drag.extend && { extend: true }) };
        const hit = drag.clickHit;
        if (hit.kind === 'lineBody') {
          p.onSelect({ lineId: hit.line.lineId }, modifiers);
        } else if (hit.kind === 'tokenBody') {
          p.onSelect({ lineId: hit.token.lineId, tokenId: hit.token.tokenId }, modifiers);
        } else if (hit.kind === 'rubyBody') {
          p.onSelect(
            { lineId: hit.ruby.lineId, tokenId: hit.ruby.tokenId, segmentId: hit.ruby.segmentId },
            modifiers,
          );
        } else if (hit.kind === 'clipTrack' && hit.bandId) {
          const track = p.tracks?.[hit.trackIndex];
          if (track) p.onSelectBand?.(track.id, hit.bandId, modifiers);
        } else if (hit.kind === 'acousticEmpty' && drag.mode === 'box') {
          p.onSeek(Math.max(0, usAt(p.viewport, drag.pointerX)));
        }
      } else if (drag.moved && drag.mode === 'lineShift' && drag.shiftLineId) {
        if (drag.deltaUs !== 0) {
          p.onShiftLine?.(drag.shiftLineId, drag.deltaUs);
        }
      } else if (
        drag.moved && drag.currentUs !== drag.originUs &&
        (drag.mode === 'lineEdge' || drag.mode === 'tokenEdge' || drag.mode === 'rubyEdge')
      ) {
        const ordered = shrinkingFirst(drag.targets, drag.originUs, drag.currentUs);
        const tokenEdits: StageTokenTimeEdit[] = [];
        const rubyEdits: StageRubyTimeEdit[] = [];
        const clampedUs = Math.max(0, drag.currentUs);
        for (const t of ordered) {
          const startUs = t.edge === 'start' ? clampedUs : t.startUs;
          const endUs = t.edge === 'end' ? clampedUs : t.endUs;
          if (endUs <= startUs) {
            // 拖过另一端则放弃整组联动提交
            repaintBase();
            repaintOverlay();
            return;
          }
          if (t.kind === 'token') tokenEdits.push({ lineId: t.lineId, tokenId: t.tokenId, startUs, endUs });
          else if (t.kind === 'ruby') {
            rubyEdits.push({
              lineId: t.lineId,
              tokenId: t.tokenId,
              rubyId: t.rubyId,
              segmentId: t.segmentId,
              startUs,
              endUs,
            });
          } else {
            p.onCommitLine?.(t.lineId, startUs, endUs);
          }
        }
        if (tokenEdits.length > 0) p.onCommitTokens?.(tokenEdits);
        if (rubyEdits.length > 0) p.onCommitRuby?.(rubyEdits);
      }

      repaintBase();
      repaintOverlay();
    },
    [repaintBase, repaintOverlay],
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dragRef.current) {
        event.preventDefault();
        finishDrag(false);
      }
    };
    const cancel = () => finishDrag(false);
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onKey);
    };
  }, [finishDrag]);

  const computeHit = (x: number, y: number, shiftKey: boolean): OverlayHit => {
    const p = propsRef.current;
    return hitTestOverlayStage(p.geometry, p.viewport, x, y, hitDataRef.current, {
      lineEdge: !!p.onCommitLine,
      lineShift: !!p.onShiftLine,
      tokenEdge: !!p.onCommitTokens,
      rubyEdge: !!p.onCommitRuby,
      selectedTokenId: p.selection?.tokenId,
      singleEdgeOnly: shiftKey,
      tolerancePx: 6,
    });
  };

  const updateCursorAndHover = (canvas: HTMLCanvasElement, x: number, y: number, shiftKey: boolean) => {
    const p = propsRef.current;
    const hit = computeHit(x, y, shiftKey);
    const item = items.itemAt(hit);
    const title = item ? stageItemLabel(item) : '';
    if (canvas.title !== title) canvas.title = title;
    const row = item?.selection ? rowByLine?.get(item.selection.lineId) ?? p.geometry : p.geometry;
    let cutEdge: HoverVisualState['cutEdge'];
    let cursor = 'default';

    if (hit.kind === 'tokenEdge') {
      const first = hit.targets[0]!;
      const edgeUs = first.edge === 'start' ? first.span.startUs : first.span.endUs;
      cutEdge = {
        us: edgeUs,
        bandTop: hit.inCore ? p.geometry.acousticCore.top : row.tokenBar.top,
        bandBottom: row.tokenBar.bottom,
        inCore: hit.inCore,
      };
      cursor = 'ew-resize';
    } else if (hit.kind === 'lineEdge') {
      const edgeUs = hit.edge === 'start' ? hit.line.startUs : hit.line.endUs;
      cutEdge = {
        us: edgeUs,
        bandTop: row.lineBar.top,
        bandBottom: row.lineBar.bottom,
        inCore: false,
      };
      cursor = 'ew-resize';
    } else if (hit.kind === 'rubyEdge') {
      const first = hit.targets[0]!;
      const edgeUs = first.edge === 'start' ? first.span.startUs : first.span.endUs;
      cutEdge = {
        us: edgeUs,
        bandTop: row.rubyBar.top,
        bandBottom: row.rubyBar.bottom,
        inCore: false,
      };
      cursor = 'ew-resize';
    } else if (hit.kind === 'lineBody') {
      cursor = hit.shiftable ? 'grab' : 'pointer';
    } else if (hit.kind === 'tokenBody' || hit.kind === 'rubyBody' || (hit.kind === 'clipTrack' && hit.bandId)) {
      cursor = 'pointer';
    } else if (hit.kind === 'ruler') {
      cursor = 'col-resize';
    } else if (hit.kind === 'acousticEmpty' && (!p.geometry.compactOverlay || hit.inLineBand) && !p.onCommitTokens && p.onSelectLines) {
      cursor = 'crosshair';
    }

    canvas.style.cursor = cursor;
    hoverRef.current = { x, y, cutEdge };
    repaintOverlay();
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const p = propsRef.current;

    // 中键按下：手型拖拽平移视口
    if (e.button === 1) {
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      canvas.style.cursor = 'grabbing';
      dragRef.current = {
        pointerId: e.pointerId,
        mode: 'pan',
        targets: [],
        additive: false,
        startClientX: e.clientX,
        originStartUs: p.viewport.startUs,
        originUs: usAt(p.viewport, x),
        currentUs: usAt(p.viewport, x),
        deltaUs: 0,
        snappedTo: 'none',
        moved: false,
        pointerX: x,
        pointerY: y,
      };
      return;
    }

    if (e.button !== 0) return;

    const additive = e.ctrlKey || e.metaKey || e.shiftKey;
    const hit = computeHit(x, y, e.shiftKey);
    const clickHit = hit.kind === 'lineEdge' || hit.kind === 'tokenEdge' || hit.kind === 'rubyEdge'
      ? hitTestOverlayStage(p.geometry, p.viewport, x, y, hitData, {
          lineEdge: false, lineShift: false, tokenEdge: false, rubyEdge: false,
        }) : undefined;
    canvas.setPointerCapture(e.pointerId);

    if (hit.kind === 'lineEdge') {
      const originUs = hit.edge === 'start' ? hit.line.startUs : hit.line.endUs;
      dragRef.current = {
        pointerId: e.pointerId,
        validateTimeDrag: p.validateTimeDrag,
        mode: 'lineEdge',
        clickHit, extend: e.shiftKey,
        targets: [
          {
            kind: 'line',
            lineId: hit.line.lineId,
            edge: hit.edge,
            startUs: hit.line.startUs,
            endUs: hit.line.endUs,
          },
        ],
        additive,
        startClientX: e.clientX,
        originStartUs: p.viewport.startUs,
        originUs,
        currentUs: originUs,
        deltaUs: 0,
        snappedTo: 'none',
        moved: false,
        pointerX: x,
        pointerY: y,
      };
      return;
    }

    if (hit.kind === 'tokenEdge') {
      const first = hit.targets[0]!;
      const originUs = first.edge === 'start' ? first.span.startUs : first.span.endUs;
      dragRef.current = {
        pointerId: e.pointerId,
        validateTimeDrag: p.validateTimeDrag,
        mode: 'tokenEdge',
        clickHit, extend: e.shiftKey,
        targets: hit.targets.map((t) => ({
          kind: 'token',
          lineId: t.span.lineId,
          tokenId: t.span.tokenId,
          edge: t.edge,
          startUs: t.span.startUs,
          endUs: t.span.endUs,
        })),
        additive,
        startClientX: e.clientX,
        originStartUs: p.viewport.startUs,
        originUs,
        currentUs: originUs,
        deltaUs: 0,
        snappedTo: 'none',
        moved: false,
        pointerX: x,
        pointerY: y,
      };
      return;
    }

    if (hit.kind === 'rubyEdge') {
      const first = hit.targets[0]!;
      const originUs = first.edge === 'start' ? first.span.startUs : first.span.endUs;
      dragRef.current = {
        pointerId: e.pointerId,
        validateTimeDrag: p.validateTimeDrag,
        mode: 'rubyEdge',
        clickHit, extend: e.shiftKey,
        targets: hit.targets.map((t) => ({
          kind: 'ruby',
          lineId: t.span.lineId,
          tokenId: t.span.tokenId,
          rubyId: t.span.rubyId,
          segmentId: t.span.segmentId,
          bandId: t.span.id,
          edge: t.edge,
          startUs: t.span.startUs,
          endUs: t.span.endUs,
        })),
        additive,
        startClientX: e.clientX,
        originStartUs: p.viewport.startUs,
        originUs,
        currentUs: originUs,
        deltaUs: 0,
        snappedTo: 'none',
        moved: false,
        pointerX: x,
        pointerY: y,
      };
      return;
    }

    if (hit.kind === 'lineBody') {
      const pointerUs = usAt(p.viewport, x);
      dragRef.current = {
        pointerId: e.pointerId,
        validateTimeDrag: p.validateTimeDrag,
        mode: hit.shiftable ? 'lineShift' : 'scrub',
        targets: [],
        shiftLineId: hit.shiftable ? hit.line.lineId : undefined,
        shiftLineStartUs: hit.line.startUs,
        shiftLineEndUs: hit.line.endUs,
        clickHit: hit,
        additive, extend: e.shiftKey,
        startClientX: e.clientX,
        originStartUs: p.viewport.startUs,
        originUs: pointerUs,
        currentUs: pointerUs,
        deltaUs: 0,
        snappedTo: 'none',
        moved: false,
        pointerX: x,
        pointerY: y,
      };
      if (hit.shiftable) canvas.style.cursor = 'grabbing';
      return;
    }

    if (hit.kind === 'tokenBody' || hit.kind === 'rubyBody' || hit.kind === 'clipTrack') {
      const pointerUs = usAt(p.viewport, x);
      dragRef.current = {
        pointerId: e.pointerId,
        mode: 'scrub',
        targets: [],
        clickHit: hit,
        additive, extend: e.shiftKey,
        startClientX: e.clientX,
        originStartUs: p.viewport.startUs,
        originUs: pointerUs,
        currentUs: pointerUs,
        deltaUs: 0,
        snappedTo: 'none',
        moved: false,
        pointerX: x,
        pointerY: y,
      };
      return;
    }

    // 标尺或空白声学区：只读且支持框选时启动框选，否则直接 Scrub/Seek
    const isReadOnlyBox = hit.kind === 'acousticEmpty' && (!p.geometry.compactOverlay || hit.inLineBand)
      && !p.onCommitTokens && !!p.onSelectLines;
    const pointerUs = Math.max(0, usAt(p.viewport, x));
    if (!isReadOnlyBox) {
      p.onSeek(pointerUs);
    }
    dragRef.current = {
      pointerId: e.pointerId,
      mode: isReadOnlyBox ? 'box' : 'scrub',
      targets: [],
      clickHit: hit,
      additive,
      startClientX: e.clientX,
      originStartUs: p.viewport.startUs,
      originUs: pointerUs,
      currentUs: pointerUs,
      deltaUs: 0,
      snappedTo: 'none',
      moved: false,
      boxStartX: x,
      boxCurrentX: x,
      pointerX: x,
      pointerY: y,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = e.currentTarget;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const drag = dragRef.current;

    if (!drag) {
      updateCursorAndHover(canvas, x, y, e.shiftKey);
      return;
    }
    if (drag.pointerId !== e.pointerId) return;

    const p = propsRef.current;
    drag.pointerX = x;
    drag.pointerY = y;
    const dx = e.clientX - drag.startClientX;
    if (Math.abs(dx) >= 3) drag.moved = true;

    if (drag.mode === 'pan') {
      const next = clampStart(
        { ...p.viewport, startUs: drag.originStartUs - dx * p.viewport.usPerPx },
        p.durationUs,
      );
      p.onViewportChange(next, true);
      return;
    }

    if (drag.mode === 'box') {
      drag.boxCurrentX = x;
      repaintOverlay();
      return;
    }

    if (drag.mode === 'scrub') {
      if (
        drag.moved &&
        (!drag.clickHit || drag.clickHit.kind === 'ruler' || drag.clickHit.kind === 'acousticEmpty')
      ) {
        p.onSeek(Math.max(0, usAt(p.viewport, x)));
      }
      return;
    }

    const onsetsUs = p.prefs.snapMode === 'onset' ? p.analysis?.getOnsetsUs() : undefined;

    if (drag.mode === 'lineShift' && drag.shiftLineStartUs !== undefined) {
      const rawDelta = Math.round(dx * p.viewport.usPerPx);
      const rawStart = Math.max(0, drag.shiftLineStartUs + rawDelta);
      const snapped = snapTargetUs(rawStart, {
        mode: p.prefs.snapMode,
        frameRate: p.frameRate,
        onsetsUs,
        usPerPx: p.viewport.usPerPx,
        disabled: e.altKey,
      });
      const clampedStart = Math.max(0, snapped.us);
      drag.deltaUs = clampedStart - drag.shiftLineStartUs;
      drag.currentUs = clampedStart;
      drag.snappedTo = snapped.snappedTo;
      repaintBase();
      repaintOverlay();
      return;
    }

    // 边界拖拽（lineEdge / tokenEdge / rubyEdge）
    const rawUs = Math.max(0, usAt(p.viewport, x));
    const snapped = snapTargetUs(rawUs, {
      mode: p.prefs.snapMode,
      frameRate: p.frameRate,
      onsetsUs,
      usPerPx: p.viewport.usPerPx,
      disabled: e.altKey,
    });
    let clampedUs = Math.max(0, snapped.us);
    if (drag.mode === 'tokenEdge' && drag.targets.length === 1 && drag.targets[0]!.kind === 'token') {
      const target = drag.targets[0]!;
      const sameLineTokens = hitDataRef.current.tokens.filter((t) => t.lineId === target.lineId);
      const bounds = tokenEdgeDragBounds(sameLineTokens, target.tokenId, target.edge);
      clampedUs = Math.min(bounds.maxUs, Math.max(bounds.minUs, clampedUs));
    }
    drag.currentUs = clampedUs;
    drag.deltaUs = drag.currentUs - drag.originUs;
    drag.snappedTo = snapped.snappedTo;
    repaintBase();
    repaintOverlay();
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId !== e.pointerId) return;
    finishDrag(true);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const rect = e.currentTarget.getBoundingClientRect();
    updateCursorAndHover(e.currentTarget, e.clientX - rect.left, e.clientY - rect.top, e.shiftKey);
  };

  const handlePointerLeave = () => {
    if (!dragRef.current) {
      hoverRef.current = null;
      repaintOverlay();
    }
  };

  const itemUnderPointer = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return items.itemAt(hitTestOverlayStage(props.geometry, props.viewport, e.clientX - rect.left, e.clientY - rect.top, hitData, {
      lineEdge: false, lineShift: false, tokenEdge: false, rubyEdge: false,
    }));
  };
  const openItem = (item: StageItem) => {
    props.onOpenItem?.(item.selection?.lineId ?? item.span.id, item.span.startUs, item.selection);
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLCanvasElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || dragRef.current) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return;
    const list = items.keyboardItems();
    if (!list.length) return;
    event.preventDefault();
    event.stopPropagation();
    const g = props.geometry;
    const selected = list.findIndex(item => {
      if (item.track) return item.selected;
      const sel = item.selection;
      return sel && sel.lineId === props.selection?.lineId &&
        sel.tokenId === props.selection.tokenId && sel.segmentId === props.selection.segmentId;
    });
    const first = list.findIndex(item => pageForStageItem(g, item) === g.page);
    const current = list[selected];
    const at = current && pageForStageItem(g, current) === g.page ? selected : -1;
    const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1
      : Math.max(0, Math.min(list.length - 1, at < 0 ? first : at + delta));
    const item = list[next]!;
    const page = pageForStageItem(g, item);
    if (page !== g.page) props.onChangePage?.(page);
    if (item.span.startUs >= endUs(props.viewport) || item.span.endUs <= props.viewport.startUs) {
      props.onViewportChange(clampStart(follow(props.viewport, item.span.startUs), props.durationUs), true);
    }
    if (event.key === 'Enter') openItem(item);
    else if (item.selection) props.onSelect(item.selection, { additive: false });
    else if (item.track) props.onSelectBand?.(item.track.id, item.span.id, { additive: false });
    setAnnouncement([props.trackName, stageItemLabel(item)].filter(Boolean).join(' · '));
  };

  const stageStyleHeight = props.geometry.totalHeight;

  return (
    <div
      ref={wrapRef}
      className="timeline-stage-wrap"
      style={{ height: stageStyleHeight }}
      onAuxClick={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
    >
      <canvas
        ref={baseCanvasRef}
        className="timeline-stage-base"
        aria-label="时间轴"
        aria-description={props.onOpenItem ? [props.trackName, '左右键选择，回车定位'].filter(Boolean).join(' · ') : undefined}
        tabIndex={props.onOpenItem ? 0 : undefined}
        onKeyDown={props.onOpenItem ? handleKeyDown : undefined}
        onMouseDown={(e) => e.preventDefault()}
        onContextMenu={props.onLineMenu && (e => {
          const line = itemUnderPointer(e)?.selection;
          if (!line) return;
          e.preventDefault();
          props.onLineMenu?.(line.lineId, { x: e.clientX, y: e.clientY });
        })}
        onDoubleClick={props.onOpenItem && ((e) => {
          const item = itemUnderPointer(e);
          if (item) openItem(item);
        })}
        data-waveform={props.peaks?.kind ?? (props.analysis?.state === 'ready' ? 'browser' : 'none')}
        style={{ height: stageStyleHeight, outlineOffset: -2 }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => finishDrag(false)}
        onLostPointerCapture={() => finishDrag(false)}
        onPointerLeave={handlePointerLeave}
      />
      {props.onOpenItem && (
        <span aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>
          {announcement}
        </span>
      )}
      <canvas
        ref={overlayCanvasRef}
        className="timeline-stage-overlay"
        aria-hidden
        style={{ height: stageStyleHeight }}
      />
      {props.playheadDetached && (
        <div className="timeline-reattach-badge">
          <Button
            variant="filled"
            size="sm"
            icon="my_location"
            onPress={props.onReattachPlayhead}
          >
            回到播放头
          </Button>
        </div>
      )}
    </div>
  );
});
