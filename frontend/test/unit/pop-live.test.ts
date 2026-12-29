import { describe, expect, it } from 'vitest';
import { makeShow, recordTap, TAP_TIMEOUT_MS } from '../../src/editor/shell/pop-live';

describe('Mako POP 隐藏演出', () => {
  it('保留四次打点间隔，包括两秒停顿，并为首尾留出时间', () => {
    const taps = [8342, 8531, 10531, 10867].reduce<number[]>(recordTap, []);
    expect(makeShow(taps.slice(0, 3))).toBeNull();
    const show = makeShow(taps)!;
    expect(show.cues).toEqual([420, 609, 2609, 2945]);
    expect(show.duration).toBeGreaterThan(show.cues[3]!);
  });

  it('间隔过长时从本次重新计数', () => {
    expect(recordTap([10, 20], 20 + TAP_TIMEOUT_MS)).toEqual([20 + TAP_TIMEOUT_MS]);
  });

  it.each([
    [500, 470, 530, 'HUMAN METRONOME'],
    [500, 500, 531, 'PERFECT!'],
    [0, 0, 0, 'OVERDRIVE!'],
    [110, 160, 220, 'OVERDRIVE!'],
    [1000, 1200, 1600, 'BALLAD!'],
    [720, 740, 700, 'PERFECT!'],
    [950, 550, 210, 'ACCELERANDO!'],
    [250, 1660, 310, 'JAZZ!'],
    [400, 490, 390, 'NICE TIMING!'],
  ] as const)('间隔 %i / %i / %i ms → %s', (a, b, c, title) => {
    const { rating } = makeShow([0, a, a + b, a + b + c])!;
    expect(rating.title).toBe(title);
    expect(!!rating.gold).toBe(title === 'HUMAN METRONOME');
  });
});
