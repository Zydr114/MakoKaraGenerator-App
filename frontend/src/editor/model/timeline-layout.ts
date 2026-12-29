import { clampUsPerPx, maxUsPerPxForDuration, type Viewport } from './timeline';

/** 固定画布内分配完整的参考行。按最大参考行数分配，切换当前轨不改变波形高度。 */
export function timelineLayout(height: number, largestReferenceCount: number) {
  const compact = height < 280;
  const rowHeight = compact ? 20 : 24;
  const minimapHeight = compact ? 20 : 24;
  // 紧凑模式至少保留 20px 标尺和 70px 波形。常规模式在 320px 时留出 130px 波形。
  const capacity = compact
    ? Math.min(5, Math.floor((height - 110) / rowHeight))
    : Math.max(5, Math.floor((height - 176) / rowHeight));
  const referenceHeight = Math.max(0, Math.min(largestReferenceCount, capacity)) * rowHeight;
  return { rowHeight, minimapHeight, referenceHeight, stageHeight: height - minimapHeight - referenceHeight };
}

/** 换页、折叠侧栏或调整窗口时保留可见时间范围，包括固定播放头的首尾留白。 */
export function resizeTimeline(viewport: Viewport, widthPx: number, durationUs: number): Viewport {
  if (widthPx === viewport.widthPx || widthPx <= 0) return viewport;
  const span = viewport.widthPx * viewport.usPerPx;
  const max = maxUsPerPxForDuration(durationUs, widthPx);
  const usPerPx = Math.min(max, clampUsPerPx(span / widthPx));
  const startUs = durationUs > 0 && span > durationUs + 0.5 && viewport.startUs >= 0 ? 0 : viewport.startUs;
  return { widthPx, startUs, usPerPx };
}
