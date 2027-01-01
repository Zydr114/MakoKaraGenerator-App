import { useEffect, useState, type ReactNode } from 'react';
import { microsToNumber, type ReviewPreviewDto } from '../../protocol';
import { formatTime } from '../model/time';
import { PreviewStage } from '../preview/PreviewPanel';
import { Button } from '../ui/Button';
import { useObjectUrl } from '../ui/hooks';
import { frameAtTimeUs, frameTimeUs } from './review-geometry';
import type { ReviewStore } from './review-store';

/** 每侧只保留最近一帧。切换画面即撤销未完成的请求，拖动对比位置时先等播放头停稳。 */
export function useHistoryFrame(store: ReviewStore, artifact: string | undefined, frame: number, comparing = false) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; blob?: Blob }>();
  const key = artifact + '/' + frame + '/' + attempt;
  useEffect(() => {
    if (!artifact || (result?.key === key && result.blob)) return;
    const request = new AbortController();
    const read = async () => {
      const response = await store.api.frame(store.sessionId, artifact, frame, request.signal);
      if (request.signal.aborted) return;
      if (response.status !== 200 || !response.blob?.size || response.contentType?.split(';')[0] !== 'image/png') {
        throw new Error('无效的历史帧');
      }
      setResult({ key, blob: response.blob });
    };
    const start = () => void read().catch(() => { if (!request.signal.aborted) setResult({ key }); });
    const timer = comparing ? setTimeout(start, 100) : undefined;
    if (!comparing) start();
    return () => { clearTimeout(timer); request.abort(); };
  }, [store, artifact, frame, key, comparing]);
  const imageUrl = useObjectUrl(result?.key === key ? result.blob : undefined);
  return { imageUrl, error: result?.key === key && !result.blob, retry: () => retry(n => n + 1) };
}

type Snapshot = ReturnType<typeof useHistoryFrame>;

/** 两侧以本轮帧的起始微秒为准。上一轮时长较短时不以尾帧冒充缺少的时间段。 */
export function ReviewComparison({ store, preview, parent, frame, current, children }: {
  store: ReviewStore; preview: ReviewPreviewDto; parent: ReviewPreviewDto; frame: number; current: Snapshot; children: ReactNode;
}) {
  const us = frameTimeUs(preview, frame);
  const previous = us < microsToNumber(parent.durationUs) ? frameAtTimeUs(parent, us) : undefined;
  const original = useHistoryFrame(store, previous === undefined ? undefined : parent.artifactId, previous ?? 0, true);
  return <div className="review-comparison" aria-label="两轮画面对比">
    <SnapshotPane label="上一轮" preview={parent} frame={previous} image={original} />
    <SnapshotPane label="本轮" preview={preview} frame={frame} image={current}>{children}</SnapshotPane>
  </div>;
}

function SnapshotPane({ label, preview, frame, image, children }: {
  label: string; preview: ReviewPreviewDto; frame: number | undefined; image: Snapshot; children?: ReactNode;
}) {
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const url = image.imageUrl;
  const error = image.error || (!!url && failed === url);
  return <figure>
    <figcaption>{label}{frame !== undefined && <span> · {formatTime(frameTimeUs(preview, frame))} · 帧 {frame}</span>}</figcaption>
    {frame === undefined ? <div className="review-placeholder">此时已超出上一轮时长</div>
      : error ? <div className="review-placeholder" role="alert">画面读取失败
        <Button size="sm" icon="refresh" onPress={image.retry}>重试</Button>
      </div>
      : <PreviewStage size={preview}>
        {url && <img key={url} src={url} alt={label} onLoad={() => setLoaded(url)} onError={() => setFailed(url)} />}
        {url && loaded === url ? children : <span className="preview-overlay">正在读取画面…</span>}
      </PreviewStage>}
  </figure>;
}
