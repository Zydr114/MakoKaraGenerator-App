// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { MakoClient } from '../../src/client';
import { revision } from '../../src/protocol';
import { framePoint, pixelAt } from '../../src/editor/model/frame-sample';
import { captureFrame, type FrameInput } from '../../src/editor/preview/frame-source';
import type { EditorSession } from '../../src/editor/session/editor-session';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([1, 2])('maps a letterboxed quadrant frame at DPR %d and zoom 1.25', dpr => {
  const rect = { left: -10, top: 57, width: 500, height: 250 };
  const size = 2 * dpr;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    data.set([x >= dpr ? 255 : 0, y >= dpr ? 255 : 0, 0, x >= dpr && y >= dpr ? 127 : 255], (y * size + x) * 4);
  }
  const frame = { data, width: size, height: size } as ImageData;
  const sample = (x: number, y: number) => pixelAt(frame, framePoint(rect, frame, x, y)!);
  expect(framePoint(rect, frame, 114, 100)).toBeUndefined();
  expect(framePoint(rect, frame, 366, 100)).toBeUndefined();
  expect(sample(115, 57)).toMatchObject({ red: 0, green: 0 });
  expect(sample(365, 57)).toMatchObject({ red: 255, green: 0 });
  expect(sample(115, 307)).toMatchObject({ red: 0, green: 255 });
  expect(sample(365, 307)).toEqual({ red: 255, green: 255, blue: 0, alpha: 127 });
  expect(framePoint({ ...rect, width: 250, height: 500 }, frame, 10, 57)).toBeUndefined();
});

it.each(['shm', 'dma-buf'])('uses the exact frame metadata when %s cannot be read, never replaces a candidate', async transport => {
  const element = document.createElement('canvas');
  element.dataset.previewTransport = transport;
  const pixels = { width: 2, height: 2, data: new Uint8ClampedArray(16) };
  const read = vi.fn(() => pixels);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return this === element ? null : { drawImage() {}, getImageData: read } as unknown as CanvasRenderingContext2D;
  });
  const close = vi.fn();
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 2, close }));
  const receipt = {
    blob: new Blob(), verified: true,
    preview: { source: { kind: 'project', sourceId: 's', sourceRevision: '4' } },
    frame: { sourceRevision: '4', timeUs: '524', width: 320, height: 180, renderBackend: 'gpu' },
  };
  const renderStill = vi.fn(async () => receipt);
  const session = { projectSessionId: 's', latestRevision: revision('4'), supports: () => true };
  const frame: FrameInput = { element, backend: 'gpu', size: { width: 320, height: 180 },
    shown: { revision: revision('4'), timeUs: 524 }, replacement: undefined };
  const capture = captureFrame({ preview: { renderStill } } as unknown as MakoClient, session as unknown as EditorSession,
    () => frame, () => { throw new Error('unexpected'); });
  const { signal } = new AbortController();
  expect((await capture(signal)).pixels).toBe(pixels);
  expect(renderStill).toHaveBeenCalledExactlyOnceWith({ projectSessionId: 's', sourceRevision: '4', timeUs: '524',
    size: frame.size, renderBackend: 'gpu', signal });
  expect(close).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(1);
  frame.replacement = { imageUrl: 'blob:candidate', title: '试调', hint: '', placeholder: '' };
  await expect(capture(signal)).rejects.toThrow('替换画面');
  frame.replacement = undefined;
  session.latestRevision = revision('5');
  await expect(capture(signal)).rejects.toThrow('当前修订');
  expect(renderStill).toHaveBeenCalledTimes(1);
  session.latestRevision = revision('4');
  receipt.frame.timeUs = '520';
  await expect(capture(signal)).rejects.toThrow('匹配');
  expect(read).toHaveBeenCalledTimes(1);
});

it('reads a displayed DMA-BUF canvas once without requesting another frame', async () => {
  const element = document.createElement('canvas');
  element.dataset.previewTransport = 'dma-buf';
  const pixels = { width: 2, height: 2, data: new Uint8ClampedArray(16) };
  const read = vi.fn(() => pixels);
  vi.spyOn(element, 'getContext').mockReturnValue({ getImageData: read } as unknown as CanvasRenderingContext2D);
  const session = { latestRevision: revision('4') } as EditorSession;
  const capture = captureFrame({} as MakoClient, session, () => ({
    element, backend: 'gpu', size: { width: 2, height: 2 }, replacement: undefined,
    shown: { revision: revision('4'), timeUs: 524 },
  }), () => { throw new Error('unexpected'); });
  expect((await capture(new AbortController().signal)).pixels).toBe(pixels);
  expect(read).toHaveBeenCalledTimes(1);
});
