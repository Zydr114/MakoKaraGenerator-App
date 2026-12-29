import { describe, expect, it } from 'vitest';
import { timelineLayout, resizeTimeline } from '../../src/editor/model/timeline-layout';
import { endUs, fitViewport, followFixedPlayhead, MIN_US_PER_PX, xOf } from '../../src/editor/model/timeline';

describe('统一时间轴布局', () => {
  it.each([[640, 235, 20, 95, 5], [720, 278, 20, 138, 5], [900, 384, 24, 146, 8]])(
    '%i 高窗口在固定画布预算内分配波形和参考行', (_, height, row, wave, count) => {
      const ruler = row === 20 ? 20 : 22;
      const result = timelineLayout(height, 100);
      expect(result).toEqual({ minimapHeight: row, rowHeight: row, referenceHeight: count * row, stageHeight: wave + ruler });
      expect(timelineLayout(height, 0).stageHeight).toBe(height - row);
    });
  it('手调区间内每个高度都有完整波形和整数个参考行', () => {
    for (let h = 150; h <= 480; h++) {
      const { rowHeight, minimapHeight, referenceHeight, stageHeight } = timelineLayout(h, 99);
      expect(minimapHeight + referenceHeight + stageHeight).toBe(h);
      expect(referenceHeight % rowHeight).toBe(0);
      expect(stageHeight).toBeGreaterThanOrEqual(90);
    }
  });
  it('开关全高右栏后全曲、局部视口和固定播放头仍与原时刻对齐', () => {
    const duration = 12_000_000;
    const full = fitViewport(duration, 1408);
    const local = { ...full, startUs: 2_100_000, usPerPx: 4120 };
    for (const view of [full, local, followFixedPlayhead(local, 0), followFixedPlayhead(local, duration)]) {
      const narrow = resizeTimeline(view, 1040, duration);
      expect(narrow.startUs).toBe(view.startUs);
      expect(endUs(narrow)).toBeCloseTo(endUs(view));
      expect(xOf(narrow, 4_000_000) / 1040).toBeCloseTo(xOf(view, 4_000_000) / 1408);
      expect(resizeTimeline(narrow, 1408, duration).usPerPx).toBeCloseTo(view.usPerPx);
    }
  });
  it('仅在缩放极限和音频总长处夹紧', () => {
    const view = { widthPx: 1000, startUs: 0, usPerPx: 12000 };
    expect(resizeTimeline(view, 1200, 8_000_000)).toEqual(fitViewport(8_000_000, 1200));
    expect(resizeTimeline(view, 0, 8_000_000)).toBe(view);
    expect(resizeTimeline({ ...view, usPerPx: MIN_US_PER_PX }, 1200, 0).usPerPx).toBe(MIN_US_PER_PX);
  });
});
