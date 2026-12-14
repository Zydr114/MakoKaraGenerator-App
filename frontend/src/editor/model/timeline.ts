// 时间轴几何：视口（起点＋每像素微秒数＋宽度）与像素换算、缩放、标尺刻度、边界命中、吸附与 Minimap 坐标映射。
// 纯函数，Canvas 绘制与指针事件在 timeline/ 组件里。

import { snapToFrame, type FrameRate } from './time';

export interface Viewport {
  /** 视口左边缘的时间（微秒，可以为负以便留白）。 */
  startUs: number;
  /** 每像素的微秒数。越小越放大。 */
  usPerPx: number;
  widthPx: number;
}

/** 最大放大：每像素 100 微秒（一帧 33 ms 约 330 px）。 */
export const MIN_US_PER_PX = 100;
/** 最大缩小：每像素 1 秒。 */
export const MAX_US_PER_PX = 1_000_000;
/** 固定播放头默认锁定在视口左侧 32%，留出更多未来歌词预读区。 */
export const DEFAULT_PLAYHEAD_ANCHOR_RATIO = 0.32;

export type SnapMode = 'off' | 'frame' | 'onset';

export function xOf(viewport: Viewport, us: number): number {
  return (us - viewport.startUs) / viewport.usPerPx;
}

export function usAt(viewport: Viewport, x: number): number {
  return Math.round(viewport.startUs + x * viewport.usPerPx);
}

export function endUs(viewport: Viewport): number {
  return viewport.startUs + viewport.widthPx * viewport.usPerPx;
}

export function clampUsPerPx(usPerPx: number): number {
  return Math.min(MAX_US_PER_PX, Math.max(MIN_US_PER_PX, usPerPx));
}

/** 根据音频总时长与视口宽度计算允许缩小的最大倍率（最多完整铺满全曲，不把歌曲缩成空白中的一小块）。 */
export function maxUsPerPxForDuration(durationUs: number, widthPx: number): number {
  if (durationUs <= 0) return MAX_US_PER_PX;
  return clampUsPerPx(durationUs / Math.max(1, widthPx));
}

/** 以 anchorX 处的时间为不动点缩放。factor > 1 为缩小；传入 durationUs 时最多缩小到铺满全曲。 */
export function zoomAround(viewport: Viewport, factor: number, anchorX: number, durationUs?: number): Viewport {
  return zoomTo(viewport, viewport.usPerPx * factor, anchorX, durationUs);
}

/** 以 anchorX 处的时间为不动点缩放到指定每像素微秒数；传入 durationUs 时最多缩小到铺满全曲。 */
export function zoomTo(viewport: Viewport, targetUsPerPx: number, anchorX: number, durationUs?: number): Viewport {
  const anchorUs = viewport.startUs + anchorX * viewport.usPerPx;
  const max = durationUs && durationUs > 0 ? maxUsPerPxForDuration(durationUs, viewport.widthPx) : MAX_US_PER_PX;
  const usPerPx = Math.min(max, Math.max(MIN_US_PER_PX, targetUsPerPx));
  if (durationUs && durationUs > 0 && usPerPx >= max) {
    return { ...viewport, usPerPx, startUs: 0 };
  }
  return { ...viewport, usPerPx, startUs: anchorUs - anchorX * usPerPx };
}

/** 按屏幕像素增量平移视口；正值向右看更晚的时间。传入 durationUs 时同步夹紧边界。 */
export function panByPixels(viewport: Viewport, deltaPx: number, durationUs?: number): Viewport {
  const next: Viewport = { ...viewport, startUs: viewport.startUs + deltaPx * viewport.usPerPx };
  return durationUs !== undefined ? clampStart(next, durationUs) : next;
}

/** 固定播放头：把播放头锚定在视口左侧 anchorRatio 位置（默认 32%），首尾允许留白。 */
export function followFixedPlayhead(
  viewport: Viewport,
  us: number,
  anchorRatio = DEFAULT_PLAYHEAD_ANCHOR_RATIO,
): Viewport {
  const ratio = Math.min(0.9, Math.max(0.1, anchorRatio));
  const span = viewport.widthPx * viewport.usPerPx;
  return { ...viewport, startUs: us - span * ratio };
}

export interface MinimapWindow {
  /** 视口相对 [0, durationUs] 的未夹紧起止比例（可能 <0 或 >1）。 */
  startRatio: number;
  endRatio: number;
  /** 用于在 Minimap 上绘制滑块的 [0, 1] 夹紧比例。 */
  clampedStartRatio: number;
  clampedEndRatio: number;
}

/** 视口 → Minimap 归一化坐标（[0, 1] 对应 [0, durationUs]）。 */
export function viewportToMinimap(viewport: Viewport, durationUs: number): MinimapWindow {
  if (durationUs <= 0) {
    return { startRatio: 0, endRatio: 1, clampedStartRatio: 0, clampedEndRatio: 1 };
  }
  const startRatio = viewport.startUs / durationUs;
  const endRatio = endUs(viewport) / durationUs;
  const clampedStartRatio = Math.min(1, Math.max(0, startRatio));
  const clampedEndRatio = Math.min(1, Math.max(clampedStartRatio, endRatio));
  return { startRatio, endRatio, clampedStartRatio, clampedEndRatio };
}

/** Minimap 选区比例 → 视口；缩放比例受 MIN_US_PER_PX / MAX_US_PER_PX 约束。 */
export function minimapRangeToViewport(
  startRatio: number,
  endRatio: number,
  durationUs: number,
  widthPx: number,
): Viewport {
  const safeWidth = Math.max(1, widthPx);
  const safeDuration = Math.max(1, durationUs);
  const lo = Math.min(startRatio, endRatio);
  const hi = Math.max(startRatio, endRatio);
  const rawSpanUs = Math.max(1, (hi - lo) * safeDuration);
  const max = maxUsPerPxForDuration(safeDuration, safeWidth);
  const usPerPx = Math.min(max, clampUsPerPx(rawSpanUs / safeWidth));
  if (usPerPx >= max) {
    return { startUs: 0, usPerPx, widthPx: safeWidth };
  }
  const actualSpanUs = usPerPx * safeWidth;
  const centerUs = ((lo + hi) / 2) * safeDuration;
  return clampStart({ startUs: centerUs - actualSpanUs / 2, usPerPx, widthPx: safeWidth }, safeDuration);
}

/** 点击/拖动 Minimap 居中到指定归一化比例，保持当前缩放不变。 */
export function minimapPanToViewport(centerRatio: number, viewport: Viewport, durationUs: number): Viewport {
  const clampedCenter = Math.min(1, Math.max(0, centerRatio));
  const span = viewport.widthPx * viewport.usPerPx;
  const startUs = clampedCenter * Math.max(0, durationUs) - span / 2;
  return clampStart({ ...viewport, startUs }, Math.max(0, durationUs));
}

export interface SnapTargetOptions {
  mode: SnapMode;
  frameRate?: FrameRate | undefined;
  /** 升序排列的瞬态时间戳（微秒）。 */
  onsetsUs?: ArrayLike<number> | undefined;
  usPerPx: number;
  /** 瞬态吸附的屏幕像素容差（默认 10px）。 */
  onsetTolerancePx?: number | undefined;
  /** 按下 Alt 等修饰键时临时关闭吸附。 */
  disabled?: boolean | undefined;
}

export interface SnapTargetResult {
  us: number;
  snappedTo: 'none' | 'frame' | 'onset';
}

/** 二分查找有序数组中最接近 target 的值；空数组返回 undefined。 */
function nearestSorted(values: ArrayLike<number>, target: number): number | undefined {
  const len = values.length;
  if (len === 0) return undefined;
  let lo = 0;
  let hi = len - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  const cand = values[lo]!;
  if (lo > 0) {
    const prev = values[lo - 1]!;
    if (Math.abs(prev - target) <= Math.abs(cand - target)) return prev;
  }
  return cand;
}

/** 统一时间吸附：支持 off / frame / onset 三种模式，按 disabled 临时关闭。 */
export function snapTargetUs(us: number, options: SnapTargetOptions): SnapTargetResult {
  const rounded = Math.round(us);
  if (options.disabled || options.mode === 'off') return { us: rounded, snappedTo: 'none' };
  if (options.mode === 'frame') {
    if (!options.frameRate) return { us: rounded, snappedTo: 'none' };
    return { us: snapToFrame(rounded, options.frameRate), snappedTo: 'frame' };
  }
  const onsets = options.onsetsUs;
  if (!onsets || onsets.length === 0) return { us: rounded, snappedTo: 'none' };
  const tolerancePx = options.onsetTolerancePx ?? 10;
  const maxDeltaUs = Math.max(0, tolerancePx * options.usPerPx);
  const nearest = nearestSorted(onsets, rounded);
  if (nearest !== undefined && Math.abs(nearest - rounded) <= maxDeltaUs) {
    return { us: Math.round(nearest), snappedTo: 'onset' };
  }
  return { us: rounded, snappedTo: 'none' };
}

/** 视口能完整显示 [0, durationUs]，两侧不留白。 */
export function fitViewport(durationUs: number, widthPx: number): Viewport {
  const usPerPx = clampUsPerPx(durationUs / Math.max(1, widthPx));
  return { startUs: 0, usPerPx, widthPx };
}

/** 平移视口，使 [0, durationUs] 之外最多留出半屏。 */
export function clampStart(viewport: Viewport, durationUs: number): Viewport {
  const span = viewport.widthPx * viewport.usPerPx;
  const min = -span / 2;
  const max = Math.max(min, durationUs - span / 2);
  return { ...viewport, startUs: Math.min(max, Math.max(min, viewport.startUs)) };
}

/** 若 us 不在视口内（留 margin 比例的边距），返回把它放到左侧 margin 处的新视口；否则原样返回。 */
export function follow(viewport: Viewport, us: number, margin = 0.1): Viewport {
  const span = viewport.widthPx * viewport.usPerPx;
  const left = viewport.startUs + span * margin;
  const right = viewport.startUs + span * (1 - margin);
  if (us >= left && us <= right) return viewport;
  return { ...viewport, startUs: us - span * margin };
}

const TICK_STEPS_US = [
  1_000, 2_000, 5_000, 10_000, 20_000, 50_000, 100_000, 200_000, 500_000,
  1_000_000, 2_000_000, 5_000_000, 10_000_000, 15_000_000, 30_000_000, 60_000_000, 120_000_000, 300_000_000,
];

/** 选择标尺主刻度间隔：相邻主刻度至少 minSpacingPx 像素。 */
export function tickStepUs(usPerPx: number, minSpacingPx = 80): number {
  const wanted = usPerPx * minSpacingPx;
  return TICK_STEPS_US.find((step) => step >= wanted) ?? TICK_STEPS_US[TICK_STEPS_US.length - 1]!;
}

/** 视口内的主刻度时间（step 的整数倍）。 */
export function ticks(viewport: Viewport, stepUs: number): number[] {
  const first = Math.ceil(viewport.startUs / stepUs) * stepUs;
  const last = endUs(viewport);
  const result: number[] = [];
  for (let t = first; t <= last; t += stepUs) result.push(t);
  return result;
}

export interface TimedSpan {
  id: string;
  startUs: number;
  endUs: number;
}

export type EdgeHit = { id: string; edge: 'start' | 'end'; distancePx: number };

/**
 * 找 x 附近 tolerancePx 内最近的区间边界。两个相邻区间共用边界时都返回（按距离、再按 end 在前排序），
 * 由调用方决定是否联动。
 */
export function hitEdges(viewport: Viewport, spans: readonly TimedSpan[], x: number, tolerancePx = 5): EdgeHit[] {
  const hits: EdgeHit[] = [];
  for (const span of spans) {
    for (const edge of ['start', 'end'] as const) {
      const distancePx = Math.abs(xOf(viewport, edge === 'start' ? span.startUs : span.endUs) - x);
      if (distancePx <= tolerancePx) hits.push({ id: span.id, edge, distancePx });
    }
  }
  return hits.sort((a, b) => a.distancePx - b.distancePx || (a.edge === b.edge ? 0 : a.edge === 'end' ? -1 : 1));
}

/** x 处落在哪个区间内（不含边界容差）。 */
export function hitSpan(viewport: Viewport, spans: readonly TimedSpan[], x: number): TimedSpan | undefined {
  const us = usAt(viewport, x);
  return spans.find((span) => us >= span.startUs && us < span.endUs);
}

/**
 * x 附近要拖动的边界：最近的一个，加上与它共用同一时间点、方向相反的相邻区间边界（一起移动）。
 * 元素轨和注音轨都用它；注音轨的相邻片段可以属于不同文本单元。
 */
export function linkedEdges<T extends TimedSpan>(viewport: Viewport, spans: readonly T[], x: number, tolerancePx = 5): { span: T; edge: 'start' | 'end' }[] {
  const hits = hitEdges(viewport, spans, x, tolerancePx);
  const first = hits[0];
  if (!first) return [];
  const byId = new Map(spans.map((s) => [s.id, s]));
  const at = (id: string, edge: 'start' | 'end') => (edge === 'start' ? byId.get(id)!.startUs : byId.get(id)!.endUs);
  const boundary = at(first.id, first.edge);
  return [first, ...hits.slice(1).filter((hit) => hit.edge !== first.edge && at(hit.id, hit.edge) === boundary)].map((hit) => ({ span: byId.get(hit.id)!, edge: hit.edge }));
}

/**
 * 一起拖动的边界的提交顺序：先让开、再占用。后端按顺序逐条检查相邻元素是否重叠，所以共用边界向右拖时
 * 先改后一个的起点，向左拖时先改前一个的终点；顺序反了，第一条就和邻居重叠，整条命令被拒绝。
 */
export function shrinkingFirst<T extends { edge: 'start' | 'end' }>(targets: readonly T[], fromUs: number, toUs: number): T[] {
  const shrinks = (t: T) => (t.edge === 'start' ? toUs > fromUs : toUs < fromUs);
  return [...targets.filter(shrinks), ...targets.filter((t) => !shrinks(t))];
}
