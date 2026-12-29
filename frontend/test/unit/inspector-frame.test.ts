import { describe, expect, it } from 'vitest';
import { fitInspector, adjustInspector } from '../../src/editor/workspace/inspector-frame';
import { defaultInspector, parseLayout } from '../../src/editor/workspace/layout-prefs';

const area = { width: 1100, height: 560 };
const start = defaultInspector(true, 340);

describe('浮动检查器的约束', () => {
  it('无声明时忽略浮动数据，支持首次停靠和首次浮动，分项复原损坏的本机记录', () => {
    const json = '{"inspector":{"right":-1,"top":"left","height":3000,"width":0,"floating":"bad","folded":true}}';
    expect(parseLayout(json).inspector).toBeUndefined();
    expect(parseLayout(null, 'appearance', { floatingInspector: 'docked' }).inspector).toEqual(defaultInspector(false, 340));
    expect(parseLayout(json, 'appearance', { floatingInspector: 'floating' }).inspector)
      .toEqual({ ...start, folded: true, right: 0, width: 300, height: 900 });
    expect(parseLayout('{"right":381}', 'appearance', { floatingInspector: 'floating' }).inspector?.width).toBe(381);
  });

  it('缩小画布只限制实际位置和尺寸，恢复时不丢原来的偏好', () => {
    const saved = { ...start, top: 104, right: 490 };
    expect(fitInspector(saved, { width: 700, height: 260 })).toEqual({ ...start, right: 348, top: 28, height: 220 });
    expect(fitInspector(saved, { width: 280, height: 140 })).toEqual({ ...start, right: 12, top: 12, width: 256, height: 116 });
    expect(fitInspector(saved, area)).toEqual(saved);
  });

  it('移动不改变大小，左下角缩放保持右上角，所有方向都保留可拖动边距', () => {
    expect(adjustInspector(start, area, 'move', -9999, 9999)).toEqual({ ...start, right: 748, top: 108 });
    expect(adjustInspector(start, area, 'move', 9999, -9999)).toEqual({ ...start, right: 12, top: 12 });
    expect(adjustInspector(start, area, 'resize', -800, 800)).toEqual({ ...start, width: 440, height: 494 });
    expect(adjustInspector(start, area, 'resize', 800, -800)).toEqual({ ...start, width: 300, height: 220 });
  });
});
