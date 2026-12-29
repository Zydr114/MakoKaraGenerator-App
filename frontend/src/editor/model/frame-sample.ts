import type { Rgba } from './settings';

export interface FrozenFrame {
  pixels: ImageData;
  label: string;
}
export type CaptureFrame = (signal: AbortSignal) => Promise<FrozenFrame>;
export interface Point { x: number; y: number }

/** 在独立的冻结帧上取样。指针和 DOMRect 同为 CSS 像素，DPR 已体现在固有尺寸中。 */
export function framePoint(rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  image: Pick<ImageData, 'width' | 'height'>, x: number, y: number): Point | undefined {
  const scale = Math.min(rect.width / image.width, rect.height / image.height);
  if (!Number.isFinite(scale) || scale <= 0) return;
  const left = rect.left + (rect.width - image.width * scale) / 2;
  const top = rect.top + (rect.height - image.height * scale) / 2;
  const u = (x - left) / scale;
  const v = (y - top) / scale;
  if (u < 0 || v < 0 || u > image.width || v > image.height) return;
  return { x: Math.min(image.width - 1, Math.floor(u)), y: Math.min(image.height - 1, Math.floor(v)) };
}

export function pixelAt(image: ImageData, point: Point): Rgba {
  const i = (point.y * image.width + point.x) * 4;
  const bytes = image.data;
  return { red: bytes[i]!, green: bytes[i + 1]!, blue: bytes[i + 2]!, alpha: bytes[i + 3]! };
}
