import { sha256Hex, type BinaryResult, type FetchBinaryOptions } from '../../client';
import type { ReviewFilmDto } from '../../protocol';

type ReadMedia = (options: FetchBinaryOptions) => Promise<BinaryResult>;
export interface PlaybackSource {
  blob: Blob;
  release(): Promise<void>;
}

const chunkSize = 16 * 1024 * 1024;
const memoryThreshold = 64 * 1024 * 1024;

/** 大文件分段写入当前站点的临时文件，避免在 JS 堆中展开整部长片。 */
async function temporaryVideo(film: ReviewFilmDto) {
  if (!navigator.storage?.getDirectory) return;
  const root = await navigator.storage.getDirectory();
  const name = 'mako-review-' + crypto.randomUUID() + (film.mimeType === 'video/webm' ? '.webm' : '.mp4');
  const handle = await root.getFileHandle(name, { create: true });
  const release = async () => { await root.removeEntry(name).catch(() => {}); };
  try {
    return { handle, writer: await handle.createWritable(), release };
  } catch (error) {
    await release();
    throw error;
  }
}

/** 只接受同一已登记制品的正文，不把 GUI 身份或 HTTP 地址交给 video。 */
export async function readReviewMedia(
  film: ReviewFilmDto, read: ReadMedia, signal: AbortSignal, progress: (fraction: number) => void,
): Promise<PlaybackSource> {
  const size = Number(film.sizeBytes);
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('审片文件大小无效。');
  const digest = film.sha256.toLowerCase();
  const etag = '"' + digest + '"';
  const small = size <= memoryThreshold;
  const file = small ? undefined : await temporaryVideo(film).catch(() => undefined);
  const parts: Blob[] = [];
  try {
    for (let start = 0; start < size; start += chunkSize) {
      signal.throwIfAborted();
      const end = small ? size - 1 : Math.min(start + chunkSize, size) - 1;
      const result = await read(small ? { signal } : { signal, range: `bytes=${start}-${end}`, ifRange: etag });
      signal.throwIfAborted();
      if (result.status !== (small ? 200 : 206) || result.blob?.size !== end - start + 1 ||
          result.contentType?.split(';')[0] !== film.mimeType ||
          (!small && (result.etag !== etag || result.contentRange !== `bytes ${start}-${end}/${size}`))) {
        throw new Error('审片制品或分段与本轮不匹配，请刷新后重试。');
      }
      if (small && await sha256Hex(result.blob) !== digest) throw new Error('成片摘要不匹配，请重新读取。');
      if (file) await file.writer.write(result.blob);
      else parts.push(result.blob);
      progress((end + 1) / size);
      if (small) break;
    }
    signal.throwIfAborted();
    if (!file) return { blob: new Blob(parts, { type: film.mimeType }), release: async () => {} };
    await file.writer.close();
    const blob = await file.handle.getFile();
    if (blob.size !== size) throw new Error('审片缓存不完整，请检查本机剩余空间。');
    return { blob, release: file.release };
  } catch (error) {
    await file?.writer.abort().catch(() => {});
    await file?.release();
    throw error;
  }
}
