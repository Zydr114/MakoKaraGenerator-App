import { it, expect } from 'vitest';
import { estimateOffset, heardTime, recordSample } from '../../src/editor/audio/tap-clock';
import { applyTagOffsetUs } from '../../src/editor/phonetics/timing-preferences';

it.each([-65, 80])('采样跳过预热、重复、失配与离群值，偏移 %i', delay => {
  const samples = new Map<number, number>();
  for (let beat = 0; beat < 20; beat++) {
    const time = beat * 500 + (beat === 8 ? 190 : delay + beat % 3 - 1);
    recordSample(samples, time);
    recordSample(samples, time + 5);
  }
  expect(estimateOffset(samples)).toMatchObject({ offset: delay, count: 15 });
  expect(estimateOffset(new Map())).toBeUndefined();
  expect(applyTagOffsetUs(1000000, delay, .5)).toBe(1000000 - delay * 500);
});

it('输出时间戳和延迟回退二选一，按下时刻扣除事件排队耗时', () => {
  const ctx = { currentTime: 4, outputLatency: .07, baseLatency: .03 };
  expect(heardTime(ctx, 980, 1000)).toBeCloseTo(3.88);
  expect(heardTime({ ...ctx, getOutputTimestamp: () => ({ performanceTime: 900, contextTime: 3.7 }) }, 980, 1000)).toBeCloseTo(3.78);
});
