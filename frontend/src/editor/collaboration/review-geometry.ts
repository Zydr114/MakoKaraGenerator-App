import type { ReviewFilmDto, ReviewNoteDto, ReviewRegionDto } from '../../protocol';

type Rate = Pick<ReviewFilmDto, 'fpsNumerator' | 'fpsDenominator' | 'frameCount'>;
type Size = Pick<ReviewFilmDto, 'width' | 'height'>;
export interface VideoBounds extends Size { left: number; top: number }
export interface VideoPoint { x: number; y: number }

/** 批注两端均包含在内。没有帧的工程意见不叠加在画面上。 */
export function noteAtFrame(note: ReviewNoteDto, frame: number) {
  return note.frameIndex !== undefined && frame >= note.frameIndex && frame <= (note.endFrameIndex ?? note.frameIndex);
}

/** 与送审制品固定的 CompositionFramePlan 相同，帧号从零计，起始时刻向下取整。 */
export function frameTimeUs(film: Rate, frame: number): number {
  if (!Number.isSafeInteger(frame) || frame < 0 || frame >= film.frameCount) throw new RangeError('帧号超出成片范围。');
  return Number(BigInt(frame) * 1_000_000n * BigInt(film.fpsDenominator) / BigInt(film.fpsNumerator));
}

/** frameTimeUs 向下取整的逆运算。直接 floor(t * fps) 会把 29.97 fps 的 33366 微秒判成第 0 帧。 */
export function frameAtTimeUs(rate: Rate, us: number): number {
  const next = BigInt(Math.max(0, Math.floor(us))) + 1n;
  const index = (next * BigInt(rate.fpsNumerator) - 1n) / (1_000_000n * BigInt(rate.fpsDenominator));
  return Math.min(Number(index), rate.frameCount - 1);
}

/** 只接受解码帧的 PTS。容忍容器时间基舍入到毫秒，拒绝帧间歧义和越界值。 */
export function decodedFrame(film: Rate, mediaTime: number): number | undefined {
  if (!Number.isFinite(mediaTime) || mediaTime < 0) return;
  const duration = film.fpsDenominator / film.fpsNumerator;
  const frame = Math.round(mediaTime / duration);
  if (frame >= film.frameCount || Math.abs(mediaTime - frame * duration) > Math.min(0.0011, duration / 4)) return;
  return frame;
}

/** object-fit: contain 居中后的真实画幅。指针与 DOMRect 均用 CSS 像素。 */
export function videoBounds(box: VideoBounds, film: Size): VideoBounds {
  const scale = Math.min(box.width / film.width, box.height / film.height);
  const width = film.width * scale;
  const height = film.height * scale;
  return { width, height, left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2 };
}

export function videoPoint(bounds: VideoBounds, clientX: number, clientY: number): VideoPoint | undefined {
  if (!(bounds.width > 0 && bounds.height > 0)) return;
  const x = (clientX - bounds.left) / bounds.width;
  const y = (clientY - bounds.top) / bounds.height;
  return x >= 0 && y >= 0 && x <= 1 && y <= 1 ? { x, y } : undefined;
}

export function videoRegion(a: VideoPoint, b: VideoPoint): ReviewRegionDto | undefined {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const width = Math.abs(a.x - b.x);
  const height = Math.abs(a.y - b.y);
  if (width > 0 && height > 0) return { x, y, width, height };
}

/** 用一小块画面保存点击位置，区域始终落在有效画幅内。 */
export function pointRegion({ x, y }: VideoPoint): ReviewRegionDto {
  const left = Math.max(0, x - 0.01);
  const top = Math.max(0, y - 0.01);
  return { x: left, y: top, width: Math.min(1, x + 0.01) - left, height: Math.min(1, y + 0.01) - top };
}
