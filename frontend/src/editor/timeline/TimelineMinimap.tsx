// 顶部迷你总览条（Minimap，24px）：展示全曲缩略波形、当前视口滑块与播放头细线；
// 支持拖中间滑块平移、拖左右手柄缩放、点击空白处瞬跳。

import { Fragment, memo, useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { Button as AriaButton } from 'react-aria-components';
import type { AudioAnalysisEngine } from '../audio/audio-analysis-engine';
import type { PeakSource } from '../model/peaks';
import {
  minimapPanToViewport,
  minimapRangeToViewport,
  viewportToMinimap,
  type Viewport,
} from '../model/timeline';
import { observeCanvasDevicePixels, syncCanvasResolution, useDevicePixelRatio } from './canvas-dpr';
import type { TimelinePalette } from '../theme/timeline';

export const MINIMAP_HEIGHT = 24;

export interface AnnotationMarker {
  id: string;
  label: string;
  timeUs: number;
  endTimeUs?: number;
  selected: boolean;
  onSelect: () => void;
}

/** 放在波形旁边，点击标记只定位批注，不触发总览平移和缩放。 */
export function AnnotationMarkers({ markers, durationUs }: { markers: readonly AnnotationMarker[]; durationUs: number }) {
  if (!(durationUs > 0)) return null;
  const percent = (us: number) => Math.min(100, 100 * us / durationUs);
  return markers.map(mark => {
    const left = percent(mark.timeUs);
    return <Fragment key={mark.id}>
      {mark.endTimeUs !== undefined && <span className="annotation-range" aria-hidden data-selected={mark.selected || undefined}
        style={{ left: left + '%', width: (percent(mark.endTimeUs) - left) + '%' }} />}
      <AriaButton className="annotation-marker" aria-label={mark.label} data-selected={mark.selected || undefined}
        style={{ left: left + '%' }} onPress={mark.onSelect} />
    </Fragment>;
  });
}
const HANDLE_HIT_PX = 12;
const MIN_WINDOW_PX = 36;

type MinimapDragMode = 'pan' | 'resizeLeft' | 'resizeRight';

interface MinimapDrag {
  pointerId: number;
  mode: MinimapDragMode;
  startX: number;
  originStartRatio: number;
  originEndRatio: number;
}

export const TimelineMinimap = memo(function TimelineMinimap(props: {
  annotationMarkers?: readonly AnnotationMarker[] | undefined;
  height?: number;
  passive?: boolean;
  durationUs: number;
  viewport: Viewport;
  playheadUs: number;
  playing: boolean;
  readPlayheadUs: () => number;
  peaks?: PeakSource | undefined;
  analysis?: AudioAnalysisEngine | undefined;
  analysisVersion: number;
  palette: TimelinePalette;
  onViewportChange: (next: Viewport) => void;
}) {
  const {
    durationUs,
    viewport,
    playheadUs,
    playing,
    readPlayheadUs,
    peaks,
    analysis,
    analysisVersion,
    palette,
    onViewportChange,
  } = props;

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<MinimapDrag | null>(null);
  const dpr = useDevicePixelRatio();
  const propsRef = useRef(props);
  propsRef.current = props;

  // 静态全曲缩略波形离屏缓存：避免播放期间 60/144fps 每帧重复查询音频并绘制 1,000 条竖线。
  const waveCacheRef = useRef<{
    canvas: HTMLCanvasElement;
    backingWidth: number;
    backingHeight: number;
    cssWidth: number;
    durationUs: number;
    peaks: PeakSource | undefined;
    peaksVersion: number;
    analysis: AudioAnalysisEngine | undefined;
    analysisVersion: number;
    bg: string;
    wave: string;
    outline: string;
  } | null>(null);
  const peaksVersionRef = useRef(0);
  const lastDrawStateRef = useRef<{ phHalfPx: number; x0: number; x1: number; width: number; cache: unknown } | null>(null);

  const draw = useCallback((overridePlayheadUs?: number, force = false) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const p = propsRef.current;
    const height = p.height ?? MINIMAP_HEIGHT;
    const { cssWidth: width, backingWidth, backingHeight, scaleX, scaleY } = syncCanvasResolution(
      canvas,
      ctx,
      Math.max(1, p.viewport.widthPx),
      height,
    );

    // 1. 维护或命中全曲静态缩略波形离屏缓存
    let cache = waveCacheRef.current;
    const peaksVersion = peaksVersionRef.current;
    const cacheMiss =
      !cache ||
      cache.backingWidth !== backingWidth ||
      cache.backingHeight !== backingHeight ||
      cache.cssWidth !== width ||
      cache.durationUs !== p.durationUs ||
      cache.peaks !== p.peaks ||
      cache.peaksVersion !== peaksVersion ||
      cache.analysis !== p.analysis ||
      cache.analysisVersion !== p.analysisVersion ||
      cache.bg !== p.palette.minimapBg ||
      cache.wave !== p.palette.minimapWave ||
      cache.outline !== p.palette.outline;

    if (cacheMiss) {
      const offscreen = cache?.canvas ?? document.createElement('canvas');
      offscreen.width = backingWidth;
      offscreen.height = backingHeight;
      const octx = offscreen.getContext('2d');
      if (octx) {
        octx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
        octx.fillStyle = p.palette.minimapBg;
        octx.fillRect(0, 0, width, height);

        if (p.durationUs > 0) {
          const colCount = Math.max(1, Math.ceil(width));
          const usPerPx = p.durationUs / colCount;
          const midY = height / 2;
          const maxAmp = height * 0.42;

          const analyzed = p.analysis?.queryWaveformColumns('mix', 'mono', 0, usPerPx, colCount);
          const fallback = !analyzed ? p.peaks?.columns(0, usPerPx, colCount) : undefined;
          const mins = analyzed?.mono.min ?? fallback?.min;
          const maxs = analyzed?.mono.max ?? fallback?.max;

          if (mins && maxs) {
            octx.fillStyle = p.palette.minimapWave;
            for (let x = 0; x < mins.length; x++) {
              const lo = mins[x]!;
              const hi = maxs[x]!;
              if (Number.isNaN(lo) || Number.isNaN(hi)) continue;
              const top = midY - Math.min(1, Math.max(0, hi)) * maxAmp;
              const bottom = midY - Math.max(-1, Math.min(0, lo)) * maxAmp;
              octx.fillRect(x, top, 1, Math.max(1, bottom - top));
            }
          }
        }

        octx.fillStyle = p.palette.outline;
        octx.fillRect(0, height - 1, width, 1);

        cache = {
          canvas: offscreen,
          backingWidth,
          backingHeight,
          cssWidth: width,
          durationUs: p.durationUs,
          peaks: p.peaks,
          peaksVersion,
          analysis: p.analysis,
          analysisVersion: p.analysisVersion,
          bg: p.palette.minimapBg,
          wave: p.palette.minimapWave,
          outline: p.palette.outline,
        };
        waveCacheRef.current = cache;
        force = true;
      }
    }

    // 2. 视口窗口与播放头位置（若像素变化 < 0.5px 且未强制重绘，则直接跳过本帧）
    let x0 = 0;
    let x1 = 0;
    let phX = -1;
    if (p.durationUs > 0) {
      const win = viewportToMinimap(p.viewport, p.durationUs);
      x0 = win.clampedStartRatio * width;
      x1 = win.clampedEndRatio * width;
      if (x1 - x0 < MIN_WINDOW_PX) {
        const center = (x0 + x1) / 2;
        x0 = Math.max(0, Math.min(width - MIN_WINDOW_PX, center - MIN_WINDOW_PX / 2));
        x1 = Math.min(width, x0 + MIN_WINDOW_PX);
      }
      const nowUs = overridePlayheadUs ?? (p.playing ? p.readPlayheadUs() : p.playheadUs);
      phX = (nowUs / p.durationUs) * width;
    }

    const phHalfPx = Math.round(phX * 2);
    const rx0 = Math.round(x0 * 2);
    const rx1 = Math.round(x1 * 2);
    const prev = lastDrawStateRef.current;
    if (!force && prev && prev.cache === cache && prev.width === width && prev.phHalfPx === phHalfPx && prev.x0 === rx0 && prev.x1 === rx1) {
      return;
    }
    lastDrawStateRef.current = { phHalfPx, x0: rx0, x1: rx1, width, cache };

    ctx.save();
    if (cache) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(cache.canvas, 0, 0);
      ctx.restore();
    } else {
      ctx.fillStyle = p.palette.minimapBg;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = p.palette.outline;
      ctx.fillRect(0, height - 1, width, 1);
    }

    if (p.durationUs > 0 && !p.passive) {
      // 视口外轻度压暗
      ctx.fillStyle = p.palette.minimapDim;
      if (x0 > 0) ctx.fillRect(0, 0, x0, height);
      if (x1 < width) ctx.fillRect(x1, 0, width - x1, height);

      // 视口滑块填充与边框
      ctx.fillStyle = p.palette.minimapViewportFill;
      ctx.fillRect(x0, 1, Math.max(1, x1 - x0), height - 2);
      ctx.strokeStyle = p.palette.minimapViewportBorder;
      ctx.lineWidth = 1;
      ctx.strokeRect(x0 + 0.5, 1.5, Math.max(1, x1 - x0 - 1), height - 3);

      // 左右缩放手柄小竖条
      ctx.fillStyle = p.palette.minimapHandle;
      ctx.fillRect(x0 + 1, 3, 2, height - 6);
      ctx.fillRect(Math.max(x0 + 1, x1 - 3), 3, 2, height - 6);

    }
    // 快编只显示全曲波形与播放头，外层滑杆负责跳转。
    if (p.durationUs > 0 && phX >= 0 && phX <= width) {
      ctx.fillStyle = p.palette.playhead;
      ctx.fillRect(Math.round(phX) - 0.5, 0, 1.5, height);
    }

    ctx.restore();
  }, []);

  useEffect(() => {
    draw(undefined, true);
  }, [dpr, props.height, props.passive, durationUs, viewport, playheadUs, peaks, analysis, analysisVersion, palette, draw]);

  // 后端峰值分块到达时失效缓存并刷新缩略波形
  useEffect(
    () =>
      peaks?.subscribe(() => {
        peaksVersionRef.current++;
        draw(undefined, true);
      }),
    [peaks, draw],
  );

  // 播放时轻量刷新播放头细线（按 0.5px 变化节流）
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      draw(propsRef.current.readPlayheadUs(), false);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, draw]);

  // 监听精确物理像素尺寸变化
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return observeCanvasDevicePixels(canvas, () => draw(undefined, true));
  }, [draw]);

  const getLocalX = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(rect.width, e.clientX - rect.left));
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || durationUs <= 0) return;
    const width = Math.max(1, e.currentTarget.clientWidth);
    const x = getLocalX(e);
    const win = viewportToMinimap(viewport, durationUs);
    let x0 = win.clampedStartRatio * width;
    let x1 = win.clampedEndRatio * width;
    if (x1 - x0 < MIN_WINDOW_PX) {
      const center = (x0 + x1) / 2;
      x0 = Math.max(0, Math.min(width - MIN_WINDOW_PX, center - MIN_WINDOW_PX / 2));
      x1 = Math.min(width, x0 + MIN_WINDOW_PX);
    }

    let mode: MinimapDragMode;
    if (Math.abs(x - x0) <= HANDLE_HIT_PX && x1 - x0 >= HANDLE_HIT_PX * 2) {
      mode = 'resizeLeft';
    } else if (Math.abs(x - x1) <= HANDLE_HIT_PX && x1 - x0 >= HANDLE_HIT_PX * 2) {
      mode = 'resizeRight';
    } else if (x >= x0 && x <= x1) {
      mode = 'pan';
    } else {
      // 点击空白处立即瞬跳并进入平移拖动
      const centerRatio = x / width;
      const jumped = minimapPanToViewport(centerRatio, viewport, durationUs);
      onViewportChange(jumped);
      const jumpedWin = viewportToMinimap(jumped, durationUs);
      mode = 'pan';
      dragRef.current = {
        pointerId: e.pointerId,
        mode,
        startX: x,
        originStartRatio: jumpedWin.startRatio,
        originEndRatio: jumpedWin.endRatio,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    dragRef.current = {
      pointerId: e.pointerId,
      mode,
      startX: x,
      originStartRatio: win.startRatio,
      originEndRatio: win.endRatio,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const width = Math.max(1, e.currentTarget.clientWidth);
    const x = getLocalX(e);
    const drag = dragRef.current;

    if (!drag) {
      if (durationUs <= 0) {
        e.currentTarget.style.cursor = 'default';
        return;
      }
      const win = viewportToMinimap(viewport, durationUs);
      let x0 = win.clampedStartRatio * width;
      let x1 = win.clampedEndRatio * width;
      if (x1 - x0 < MIN_WINDOW_PX) {
        const center = (x0 + x1) / 2;
        x0 = Math.max(0, Math.min(width - MIN_WINDOW_PX, center - MIN_WINDOW_PX / 2));
        x1 = Math.min(width, x0 + MIN_WINDOW_PX);
      }
      if ((Math.abs(x - x0) <= HANDLE_HIT_PX || Math.abs(x - x1) <= HANDLE_HIT_PX) && x1 - x0 >= HANDLE_HIT_PX * 2) {
        e.currentTarget.style.cursor = 'ew-resize';
      } else if (x >= x0 && x <= x1) {
        e.currentTarget.style.cursor = 'grab';
      } else {
        e.currentTarget.style.cursor = 'pointer';
      }
      return;
    }

    if (drag.pointerId !== e.pointerId || durationUs <= 0) return;
    const deltaRatio = (x - drag.startX) / width;

    if (drag.mode === 'pan') {
      const spanRatio = drag.originEndRatio - drag.originStartRatio;
      const centerRatio = drag.originStartRatio + spanRatio / 2 + deltaRatio;
      onViewportChange(minimapPanToViewport(centerRatio, viewport, durationUs));
    } else if (drag.mode === 'resizeLeft') {
      const minRatio = Math.max(0.002, (viewport.widthPx * 100) / Math.max(1, durationUs));
      const nextStart = Math.max(0, Math.min(drag.originEndRatio - minRatio, drag.originStartRatio + deltaRatio));
      onViewportChange(minimapRangeToViewport(nextStart, drag.originEndRatio, durationUs, viewport.widthPx));
    } else {
      const minRatio = Math.max(0.002, (viewport.widthPx * 100) / Math.max(1, durationUs));
      const nextEnd = Math.min(1, Math.max(drag.originStartRatio + minRatio, drag.originEndRatio + deltaRatio));
      onViewportChange(minimapRangeToViewport(drag.originStartRatio, nextEnd, durationUs, viewport.widthPx));
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  return (
    <div className="timeline-minimap">
      <canvas
        ref={canvasRef}
        className="timeline-minimap-canvas"
        aria-label={props.passive ? undefined : "全曲总览导览条"}
        aria-hidden={props.passive}
        style={{ height: props.height ?? MINIMAP_HEIGHT }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      />
      {props.annotationMarkers && <AnnotationMarkers markers={props.annotationMarkers} durationUs={durationUs} />}
    </div>
  );
});
