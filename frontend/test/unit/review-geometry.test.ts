import { expect, it } from 'vitest';
import { decodedFrame, frameAtTimeUs, frameTimeUs, pointRegion, videoBounds, videoPoint, videoRegion } from '../../src/editor/collaboration/review-geometry';

const film = { fpsNumerator: 30000, fpsDenominator: 1001, frameCount: 300001, width: 1920, height: 1080 };
it('暂停帧往返精确保留 NTSC 首尾帧与边界前一微秒，点选贴边不会越界', () => {
  for (const frame of [1, 2, 3, 299999, 300000]) {
    const us = frameTimeUs(film, frame);
    expect(frameAtTimeUs(film, us)).toBe(frame);
    expect(frameAtTimeUs(film, us - 1)).toBe(frame - 1);
  }
  expect(frameAtTimeUs(film, Number.MAX_SAFE_INTEGER)).toBe(film.frameCount - 1);
  expect(frameAtTimeUs(film, -1)).toBe(0);
  const p = pointRegion({ x: 0, y: 1 });
  expect(p.x).toBe(0);
  expect(p.y + p.height).toBe(1);
  expect(p.width * p.height).toBeGreaterThan(0);
});
it('按固定制品时间基精确定位首帧、分数帧率、长视频末帧，不吸附边界外和帧间时间', () => {
  expect(frameTimeUs(film, 0)).toBe(0);
  expect(frameTimeUs(film, 1)).toBe(33366);
  expect(frameTimeUs(film, 300000)).toBe(10010000000);
  expect(decodedFrame(film, 0.033)).toBe(1);
  expect(decodedFrame(film, 10010)).toBe(300000);
  expect(decodedFrame(film, 10010.033)).toBeUndefined();
  expect(decodedFrame(film, 0.015)).toBeUndefined();
  expect(decodedFrame(film, NaN)).toBeUndefined();
  expect(() => frameTimeUs(film, 300001)).toThrow();
  expect(() => frameTimeUs(film, -1)).toThrow();
});

it('横画幅排除上下黑边，归一化矩形不依赖拖动方向或画布相对页面的偏移', () => {
  const b = videoBounds({ left: 10, top: 5, width: 800, height: 600 }, film);
  expect(b).toEqual({ left: 10, top: 80, width: 800, height: 450 });
  expect(videoPoint(b, 25, 79)).toBeUndefined();
  expect(videoPoint(b, 25, 531)).toBeUndefined();
  const end = videoPoint(b, 610, 305)!;
  const start = videoPoint(b, 210, 80)!;
  expect(videoRegion(end, start)).toEqual({ x: 0.25, y: 0, width: 0.5, height: 0.5 });
  expect(videoRegion(end, end)).toBeUndefined();
});

it('竖画幅排除左右黑边，支持两端精确贴边', () => {
  const b = videoBounds({ left: 0, top: 0, width: 800, height: 800 }, { width: 1080, height: 1920 });
  expect(videoPoint(b, 174, 0)).toBeUndefined();
  expect(videoPoint(b, 175, 0)).toEqual({ x: 0, y: 0 });
  expect(videoPoint(b, 625, 800)).toEqual({ x: 1, y: 1 });
  expect(videoPoint(b, 626, 800)).toBeUndefined();
});
