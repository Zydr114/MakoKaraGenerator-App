// 工作区布局（界面改版 §2.6）：本机记的栏宽与时间轴高度，窗口宽度断点。

import { describe, expect, it } from 'vitest';
import { SIDE_LIMITS, isOverlaySide, parseLayout, parseTimelineHeight, timelineSize, widthMode } from '../../src/editor/workspace/layout-prefs';

describe('工作区尺寸', () => {
  it('没有记录或记录坏了时用默认栏宽', () => {
    const initial = { left: SIDE_LIMITS.left.initial, right: SIDE_LIMITS.right.initial };
    expect(parseLayout(null)).toEqual(initial);
    expect(parseLayout('{坏')).toEqual(initial);
    expect(parseLayout('[1,2]')).toEqual(initial);
    expect(parseLayout('{"left":"300","timeline":null}')).toEqual(initial);
    expect(parseLayout(null, 'library')).toEqual({ ...initial, right: 400 });
    expect(parseLayout(null, 'picture')).toEqual({ ...initial, left: 280, right: 360 });
  });

  it('侧栏尺寸不再保留按页的时间轴高度', () => {
    expect(parseLayout('{"left":100,"right":999,"timeline":180.6}')).toEqual({ left: 240, right: 440 });
  });

  it('只迁移有效的旧歌词页高度，显式复位后不再回读', () => {
    const legacy = '{"timeline":180.6}';
    expect(parseTimelineHeight(null, legacy)).toBe(181);
    expect(parseTimelineHeight('320', legacy)).toBe(320);
    expect(parseTimelineHeight('null', legacy)).toBeUndefined();
    for (const bad of ['40', '5000', '"300"', 'null', '{}', '坏']) {
      expect(parseTimelineHeight(null, `{"timeline":${bad}}`)).toBeUndefined();
      expect(parseTimelineHeight(bad, legacy)).toBeUndefined();
    }
  });

  it('快编默认展开完整波形并留出正文空间，短窗临时限制手调值', () => {
    expect([640, 720, 900, 1080, 1440].map(h => timelineSize(h, undefined, true).value)).toEqual([150, 160, 225, 270, 280]);
    expect(timelineSize(720, 350, true)).toEqual({ value: 210, max: 210 });
    expect(timelineSize(900, 350, true).value).toBe(350);
  });

  it('紧凑预设只缩短默认波形，保留手调上限和快编空间', () => {
    const heights = [540, 640, 720, 900, 1080, 1440];
    expect(heights.map(h => timelineSize(h, undefined, false, 'compact').value)).toEqual([150, 160, 180, 225, 270, 280]);
    for (const h of heights) {
      expect(timelineSize(h, 420, false, 'compact')).toEqual(timelineSize(h, 420));
      expect(timelineSize(h, undefined, true, 'compact')).toEqual(timelineSize(h, undefined, true));
    }
  });

  it('默认高度线性插值，手调值受当前窗口和全局上下限约束', () => {
    expect([540, 640, 680, 720, 810, 900, 1080].map(h => timelineSize(h).value)).toEqual([150, 235, 257, 278, 331, 384, 384]);
    expect(timelineSize(720, 420)).toEqual({ value: 278, max: 278 });
    expect(timelineSize(1080, 550)).toEqual({ value: 480, max: 480 });
    expect(timelineSize(1080, 40)).toEqual({ value: 150, max: 480 });
  });
});

describe('宽度断点', () => {
  it('画面页仅在 960 以下收起右栏，包括联动皮肤', () => {
    for (const linked of [false, true]) {
      expect(widthMode(1280, 'picture', linked)).toBe('docked');
      expect(widthMode(1279, 'picture', linked)).toBe('leftOverlay');
      expect(widthMode(960, 'picture', linked)).toBe('leftOverlay');
      expect(widthMode(959, 'picture', linked)).toBe('bothOverlay');
    }
  });

  it('≥1440 两栏常驻，1200～1439 右栏覆盖，更窄时两栏都覆盖', () => {
    expect(widthMode(1440)).toBe('docked');
    expect(widthMode(1439)).toBe('rightOverlay');
    expect(widthMode(1200)).toBe('rightOverlay');
    expect(widthMode(1199)).toBe('bothOverlay');
    expect(isOverlaySide('rightOverlay', 'left')).toBe(false);
    expect(isOverlaySide('rightOverlay', 'right')).toBe(true);
    expect(isOverlaySide('bothOverlay', 'left')).toBe(true);
  });
});

it('1920 宽屏放大到 150% 时，编排与外观仍允许停靠或使用主题声明的浮窗', () => {
  for (const page of ['orchestration', 'appearance'] as const) {
    expect(widthMode(1920 / 1.5, page)).toBe('docked');
    expect(widthMode(1366, page)).toBe('docked');
    expect(widthMode(1920 / 1.25, page)).toBe('docked');
    expect(widthMode(1199, page)).toBe('bothOverlay');
  }
});
