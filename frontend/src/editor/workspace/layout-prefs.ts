// 工作区布局（界面改版 §2.6）：分栏宽度、时间轴高度的范围与本机记忆，窗口宽度断点。纯函数，不碰 DOM。

import type { LayoutPage, SkinLayout, WorkspaceLayout } from '../theme/layout';
import type { SkinId } from '../theme/skin';

export type { LayoutPage };
export type Side = 'left' | 'right';

/** 分栏宽度（像素）；双击分隔条回到 initial。 */
export const SIDE_LIMITS: Record<Side, { min: number; max: number; initial: number }> = {
  left: { min: 240, max: 400, initial: 300 },
  right: { min: 300, max: 440, initial: 340 },
};

const PAGE_INITIAL: Partial<Record<LayoutPage, Partial<Record<Side, number>>>> = {
  library: { right: 400 },
  picture: { left: 280, right: 360 },
};

export function initialSide(page: LayoutPage, side: Side, layout: WorkspaceLayout = {}): number {
  const width = side === 'left' ? layout.leftWidth : layout.rightWidth;
  if (width !== undefined && Number.isFinite(width)) return clampSide(side, width);
  return PAGE_INITIAL[page]?.[side] ?? SIDE_LIMITS[side].initial;
}

/** 时间轴画布总高度（像素），不含工具栏。 */
export const TIMELINE_LIMITS = { min: 150, max: 480 } as const;
export const TIMELINE_HEIGHT_KEY = 'mako.layout.timelineHeight';

/** 收起或改成覆盖面板后，栏剩下的窄条宽度。 */
export const RAIL_WIDTH = 40;

export type PinPlacement = 'docked' | 'overlay' | 'rail';

export interface LayoutSizes {
  left: number;
  right: number;
  inspector?: InspectorPrefs;
  /** 宽屏右栏的固定、临时展开或收起状态，窄屏覆盖栏不改动它。 */
  pin?: PinPlacement;
  /** 快捷面板与完整右栏二选一。 */
  showQuickPanel?: boolean;
  /** 常驻快捷栏独立控制的宽屏右栏。临时覆盖、可用高度和旧版快捷选择不改变它。 */
  showInspector?: boolean;
}

/** 相对画布右上角的偏移和展开尺寸。临时缩窗时只约束显示，不覆盖首选尺寸。 */
export interface InspectorPrefs {
  floating: boolean;
  folded: boolean;
  right: number;
  top: number;
  width: number;
  height: number;
}

export const INSPECTOR_HEIGHT = { min: 220, max: 900, initial: 440 };
export const INSPECTOR_INSET = 12;

export function defaultInspector(floating: boolean, width: number): InspectorPrefs {
  return { floating, folded: false, right: INSPECTOR_INSET, top: 54, width, height: INSPECTOR_HEIGHT.initial };
}

export const layoutKey = (page: LayoutPage, skin: SkinId) => `mako.layout.${skin}.${page}`;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value)));

export function clampSide(side: Side, px: number): number {
  return clamp(px, SIDE_LIMITS[side].min, SIDE_LIMITS[side].max);
}

export function clampTimeline(px: number): number {
  return clamp(px, TIMELINE_LIMITS.min, TIMELINE_LIMITS.max);
}

/** 给顶栏、预览和播控留出空间。临时缩窗只改变显示范围，不改手调偏好。 */
export function timelineSize(windowHeight: number, preference?: number, quickEdit = false,
  preset: SkinLayout['timelineHeight'] = 'standard') {
  const responsive = windowHeight <= 720
    ? 235 + (windowHeight - 640) * (278 - 235) / (720 - 640)
    : 278 + (Math.min(windowHeight, 900) - 720) * (384 - 278) / (900 - 720);
  // 快编需要容纳两组工具栏、分支标签和分屏正文，仍保留完整的可拖动波形。
  const standard = quickEdit
    ? clampTimeline(Math.min(windowHeight / 4, windowHeight - 560, 280))
    : clampTimeline(Math.min(responsive, windowHeight - 405));
  // 紧凑工作台默认给波形约四分之一窗口。切换风格时手调范围不变，快编仍优先留出正文。
  const defaultHeight = preset === 'compact' ? Math.min(standard, clampTimeline(Math.min(windowHeight / 4, 280))) : standard;
  const max = Math.max(standard, clampTimeline(windowHeight - (quickEdit ? 510 : 444)));
  return { value: preference === undefined ? defaultHeight : Math.min(clampTimeline(preference), max), max };
}

/** 首次使用只迁移当前风格歌词页的有效值。新键写 null 表示已复位，旧值不再生效。 */
export function parseTimelineHeight(saved: string | null, legacyLyrics: string | null): number | undefined {
  try {
    const value: unknown = saved === null ? JSON.parse(legacyLyrics ?? 'null')?.timeline : JSON.parse(saved);
    if (typeof value === 'number' && value >= TIMELINE_LIMITS.min && value <= TIMELINE_LIMITS.max) {
      return Math.round(value);
    }
  } catch {
    // 不可读的偏好使用响应式高度。
  }
  return undefined;
}

/** 读本机记的尺寸；缺项、坏值、越界都回到默认或夹到范围里。 */
export function parseLayout(text: string | null, page: LayoutPage = 'lyrics', layout: WorkspaceLayout = {}): LayoutSizes {
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
  } catch {
    // 坏值当没有
  }
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
  const left = num(raw.left);
  const right = num(raw.right);
  const sizes: LayoutSizes = {
    left: left === undefined ? initialSide(page, 'left', layout) : clampSide('left', left),
    right: right === undefined ? initialSide(page, 'right', layout) : clampSide('right', right),
  };
  if (layout.floatingInspector) {
    const saved = raw.inspector && typeof raw.inspector === 'object' ? raw.inspector as Record<string, unknown> : {};
    const base = defaultInspector(layout.floatingInspector === 'floating', sizes.right);
    sizes.inspector = {
      floating: typeof saved.floating === 'boolean' ? saved.floating : base.floating,
      folded: saved.folded === true,
      right: Math.max(0, Math.round(num(saved.right) ?? base.right)),
      top: Math.max(0, Math.round(num(saved.top) ?? base.top)),
      width: clampSide('right', num(saved.width) ?? base.width),
      height: clamp(num(saved.height) ?? base.height, INSPECTOR_HEIGHT.min, INSPECTOR_HEIGHT.max),
    };
  } else if (layout.pinnableInspector) {
    sizes.pin = raw.pin === 'overlay' || raw.pin === 'rail' ? raw.pin : 'docked';
  } else if (layout.quickPanel === 'bottom') {
    sizes.showQuickPanel = raw.showQuickPanel !== false;
  } else if (layout.quickPanel === 'persistent') {
    sizes.showInspector = raw.showInspector !== false;
  }
  return sizes;
}

/**
 * 窗口宽度断点（界面改版 §2.6、§7.1）：
 * ≥ 1440 两栏常驻。编排、外观、画面在宽屏 150% 缩放下也要让出成片区域，1280 起并排。
 * 画面页 960～1279 只收起左栏，低于 960 两侧互斥覆盖。
 * 其他工作区 1200～1439 右栏为覆盖面板。< 1200 左右栏都是覆盖面板，同一时间只开一个。
 * 联动布局在并排断点以下仅左栏覆盖，右栏始终可见。< 960 另外提示换更宽的窗口。
 */
export type WidthMode = 'docked' | 'leftOverlay' | 'rightOverlay' | 'bothOverlay';

export const NARROW_WIDTH = 960;

export function widthMode(width: number, page?: LayoutPage, keepRight = false): WidthMode {
  const preview = page === 'appearance' || page === 'orchestration' || page === 'picture';
  if (width >= (preview ? 1280 : 1440)) return 'docked';
  if (page === 'picture') return width >= NARROW_WIDTH ? 'leftOverlay' : 'bothOverlay';
  if (keepRight) return 'leftOverlay';
  return width >= 1200 ? 'rightOverlay' : 'bothOverlay';
}

export function isOverlaySide(mode: WidthMode, side: Side): boolean {
  return mode === 'bothOverlay' || mode === `${side}Overlay`;
}
