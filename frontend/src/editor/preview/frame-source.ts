import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import type { MakoClient } from '../../client';
import { micros, type PreviewSize, type RenderBackend } from '../../protocol';
import type { CaptureFrame, FrozenFrame } from '../model/frame-sample';
import { formatTime } from '../model/time';
import type { EditorSession } from '../session/editor-session';
import type { PreviewReplacement, ShownFrame } from './PreviewPanel';

export interface FrameInput {
  shown: ShownFrame | undefined;
  replacement: PreviewReplacement | undefined;
  element: HTMLImageElement | HTMLCanvasElement | null;
  size: PreviewSize;
  backend: RenderBackend | undefined;
}

export const FrameSource = createContext<{ current: FrameInput | null } | null>(null);

export function useFrameSource(shown: FrameInput['shown'], replacement: FrameInput['replacement'], size: PreviewSize,
  backend: FrameInput['backend']) {
  const port = useContext(FrameSource);
  const image = useRef<HTMLImageElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    if (!port) return;
    const source = { shown, replacement, size, backend, element: image.current ?? canvas.current };
    port.current = source;
    return () => { if (port.current === source) port.current = null; };
  });
  return { image, canvas };
}

function readImage(image: HTMLImageElement | ImageBitmap): ImageData {
  const canvas = document.createElement('canvas');
  canvas.width = 'naturalWidth' in image ? image.naturalWidth : image.width;
  canvas.height = 'naturalHeight' in image ? image.naturalHeight : image.height;
  const context = canvas.getContext('2d', { colorSpace: 'srgb' });
  if (!canvas.width || !canvas.height || !context) throw new Error('当前画面尚未就绪。');
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height, { colorSpace: 'srgb' });
}

export function captureFrame(client: MakoClient, session: EditorSession,
  source: () => FrameInput | null, fallback: () => { timeUs: number; size: PreviewSize; backend: FrameInput['backend'] }): CaptureFrame {
  return async signal => {
    signal.throwIfAborted();
    const revision = session.latestRevision;
    const frame = source();
    const element = frame?.element;
    const replacement = frame?.replacement;
    const snapshot = (pixels: ImageData, label: string): FrozenFrame => {
      signal.throwIfAborted();
      if (session.isDisposed || revision !== session.latestRevision) throw new Error('工程已变化，请重新取色。');
      return { pixels, label };
    };
    if (replacement) {
      if (!replacement.imageUrl || !(element instanceof HTMLImageElement) || !element.complete ||
        element.currentSrc !== replacement.imageUrl) throw new Error('替换画面尚未就绪，请稍后重试。');
      return snapshot(readImage(element), replacement.title);
    }
    const shown = frame?.shown;
    if (frame && (!shown || shown.revision !== revision)) throw new Error('成片预览尚未更新到当前修订。');
    const { timeUs, size, backend } = frame && shown ? { ...frame, timeUs: shown.timeUs } : fallback();
    const time = formatTime(timeUs);
    if (element instanceof HTMLImageElement && element.complete && element.currentSrc === element.src) {
      return snapshot(readImage(element), '成片 · ' + time);
    }
    // DMA-BUF 使用 2D。SHM 的生产 WebGL2 未保留绘图缓冲，直接 drawImage 可能静默返回全黑。
    if (element instanceof HTMLCanvasElement && element.dataset.previewTransport === 'dma-buf') {
      try {
        const pixels = element.getContext('2d')?.getImageData(0, 0, element.width, element.height, { colorSpace: 'srgb' });
        if (pixels) return snapshot(pixels, '成片 · ' + time);
      } catch { /* 只读回退使用下方同一时刻的静帧。 */ }
    }
    if (!session.supports('preview.create.static-project') || !session.supports('preview.frame-requests'))
      throw new Error('当前连接无法取得成片静帧。');
    const still = await client.preview.renderStill({
      projectSessionId: session.projectSessionId, sourceRevision: revision, timeUs: micros(timeUs),
      size, ...(backend && { renderBackend: backend }), signal,
    });
    signal.throwIfAborted();
    const { source: receipt } = still.preview;
    if (!still.verified || receipt.kind !== 'project' || receipt.sourceId !== session.projectSessionId ||
      receipt.sourceRevision !== revision || still.frame.sourceRevision !== revision ||
      still.frame.timeUs !== micros(timeUs) || still.frame.width !== size.width || still.frame.height !== size.height ||
      (backend && still.frame.renderBackend !== backend)) {
      throw new Error('未取得与当前预览匹配的静帧，请稍后重试。');
    }
    const bitmap = await createImageBitmap(still.blob);
    try {
      return snapshot(readImage(bitmap), '重新渲染的成片静帧 · ' + time);
    } finally { bitmap.close(); }
  };
}
