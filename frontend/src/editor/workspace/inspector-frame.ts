import { INSPECTOR_HEIGHT, INSPECTOR_INSET, SIDE_LIMITS, type InspectorPrefs } from './layout-prefs';

export interface FrameSize {
  width: number;
  height: number;
}

export type InspectorAction = 'move' | 'resize';

function within(value: number, min: number, max: number) {
  return Math.min(Math.max(0, max), Math.max(min, Math.round(value)));
}

// 收起后只需留出标题栏的高度，允许把它拖到画布底部。
const foldedSpace = 40;

/** 画布缩小优先保留标题栏，空间不足时临时突破最小尺寸。 */
export function fitInspector(prefs: InspectorPrefs, area: FrameSize): InspectorPrefs {
  const gap = INSPECTOR_INSET;
  const width = within(prefs.width, SIDE_LIMITS.right.min, Math.min(SIDE_LIMITS.right.max, area.width - 2 * gap));
  const right = within(prefs.right, gap, area.width - gap - width);
  const top = within(prefs.top, gap, Math.max(gap, area.height - gap - (prefs.folded ? foldedSpace : INSPECTOR_HEIGHT.min)));
  const height = within(prefs.height, INSPECTOR_HEIGHT.min, Math.min(INSPECTOR_HEIGHT.max, area.height - top - gap));
  return { ...prefs, width, right, top, height };
}

/** 手柄在左下角，缩放时固定右上角。每次计算从按下时的矩形开始，碰边后反向拖动不漂移。 */
export function adjustInspector(start: InspectorPrefs, area: FrameSize, action: InspectorAction, dx: number, dy: number): InspectorPrefs {
  const gap = INSPECTOR_INSET;
  if (action === 'move') {
    return {
      ...start,
      right: within(start.right - dx, gap, area.width - start.width - gap),
      top: within(start.top + dy, gap, area.height - (start.folded ? foldedSpace : start.height) - gap),
    };
  }
  return {
    ...start,
    width: within(start.width - dx, SIDE_LIMITS.right.min, Math.min(SIDE_LIMITS.right.max, area.width - start.right - gap)),
    height: within(start.height + dy, INSPECTOR_HEIGHT.min, Math.min(INSPECTOR_HEIGHT.max, area.height - start.top - gap)),
  };
}
