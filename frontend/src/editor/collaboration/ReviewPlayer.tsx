import { useEffect, useImperativeHandle, useRef, useState, type PointerEvent, type Ref } from 'react';
import { microsToNumber, type ReviewFilmDto, type ReviewNoteDto, type ReviewRegionDto } from '../../protocol';
import { formatTime, US_PER_SECOND } from '../model/time';
import { Button, IconButton } from '../ui/Button';
import { ProgressBar, Tag } from '../ui/indicators';
import { decodedFrame, frameTimeUs, videoBounds, videoPoint, videoRegion, type VideoPoint } from './review-geometry';
import { readReviewMedia, type PlaybackSource } from './review-media';
import type { ReviewStore } from './review-store';

export interface PlayerHandle { seek(frame: number): void }

interface PlayerProps {
  ref: Ref<PlayerHandle>;
  film: ReviewFilmDto;
  store: ReviewStore;
  notes: ReviewNoteDto[];
  selectedId: string | undefined;
  canAnnotate: boolean;
  onMark: (frame: number, region?: ReviewRegionDto) => void;
  onReady: (ready: boolean) => void;
}

export function ReviewPlayer({ ref, film, store, notes, selectedId, canAnnotate, onMark, onReady }: PlayerProps) {
  const video = useRef<HTMLVideoElement>(null);
  const [url, setUrl] = useState<string>();
  const [attempt, retry] = useState(0);
  const [error, setError] = useState<string>();
  const [progress, setProgress] = useState(0);
  const [paused, setPaused] = useState(true);
  const [loop, setLoop] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [frame, setFrame] = useState<number>();
  const [region, setRegion] = useState<ReviewRegionDto>();
  const [hint, setHint] = useState<string>();
  const [size, setSize] = useState({ width: 0, height: 0 });
  const drag = useRef<{ point: VideoPoint; frame: number; pointerId: number } | undefined>(undefined);
  const target = useRef<number | undefined>(undefined);
  const length = microsToNumber(film.durationUs);
  const { artifactId, sha256 } = film;

  useEffect(() => {
    const controller = new AbortController();
    let source: PlaybackSource | undefined;
    let objectUrl: string | undefined;
    setError(undefined);
    setProgress(0);
    setFrame(undefined);
    setUrl(undefined);
    onReady(false);
    const load = async () => {
      source = await readReviewMedia(film, options => store.api.media(store.sessionId, artifactId, options),
        controller.signal, setProgress);
      if (controller.signal.aborted) { await source.release(); return; }
      objectUrl = URL.createObjectURL(source.blob);
      setUrl(objectUrl);
    };
    void load().catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : '成片加载失败，请重试。');
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      void source?.release();
    };
  }, [store, artifactId, sha256, attempt, onReady]);

  useEffect(() => {
    const el = video.current!;
    const resize = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const el = video.current!;
    if (!el.requestVideoFrameCallback) return;
    let id: number;
    const observe: VideoFrameRequestCallback = (_, metadata) => {
      const decoded = decodedFrame(film, metadata.mediaTime);
      if (target.current === undefined || target.current === decoded) {
        target.current = undefined;
        setFrame(decoded);
        if (decoded !== undefined) setCursor(decoded);
      }
      id = el.requestVideoFrameCallback(observe);
    };
    id = el.requestVideoFrameCallback(observe);
    return () => el.cancelVideoFrameCallback(id);
  }, [artifactId, attempt]);

  const seek = (index: number) => {
    const el = video.current;
    if (!el || !url || error || !el.readyState) return;
    el.pause();
    const next = Math.min(film.frameCount - 1, Math.max(0, index));
    if (frame === next && !el.seeking) return;
    setCursor(next);
    setFrame(undefined);
    target.current = next;
    // 进入目标帧内部，不让容器时间基的舍入落到前一帧。实际批注仍只使用解码 PTS。
    const start = frameTimeUs(film, next);
    const end = next + 1 < film.frameCount ? frameTimeUs(film, next + 1) : length;
    el.currentTime = (start + Math.max(0, end - start) / 2) / US_PER_SECOND;
  };
  useImperativeHandle(ref, () => ({ seek }));

  const toggle = async () => {
    const el = video.current!;
    if (!el.paused) return el.pause();
    target.current = undefined;
    try { await el.play(); }
    catch { setHint('播放失败，请检查当前设备的媒体解码支持。'); }
  };
  const fail = (message: string) => { onReady(false); setError(message); };
  const canMark = canAnnotate && paused && frame !== undefined && !error;
  const point = (e: PointerEvent) => videoPoint(videoBounds(video.current!.getBoundingClientRect(), film), e.clientX, e.clientY);
  const startDrag = (e: PointerEvent<HTMLDivElement>) => {
    if (!canMark || frame === undefined || e.button !== 0 || !e.isPrimary || video.current?.seeking) return;
    const start = point(e);
    if (!start) return;
    setHint(undefined);
    drag.current = { point: start, frame, pointerId: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const clearDrag = () => { drag.current = undefined; setRegion(undefined); };
  const move = (e: PointerEvent, finish: boolean) => {
    const start = drag.current;
    if (!start || e.pointerId !== start.pointerId) return;
    const end = point(e);
    const next = end && videoRegion(start.point, end);
    if (finish) {
      clearDrag();
      if (!end || !canMark || frame !== start.frame || video.current?.seeking) return;
      onMark(start.frame, next);
    } else setRegion(next);
  };
  const bounds = videoBounds({ left: 0, top: 0, ...size }, film);
  const boxes = paused && frame !== undefined ? notes.filter(n => n.frameIndex === frame && n.region) : [];
  return (
    <div className="review-player">
      <div className="review-stage" data-mark={canMark || undefined} onPointerDown={startDrag}
        onPointerMove={e => move(e, false)} onPointerUp={e => move(e, true)}
        onLostPointerCapture={clearDrag} onPointerCancel={clearDrag}>
        <video ref={video} aria-label="本轮固定成片" src={url} loop={loop} playsInline preload="auto"
          onLoadedData={event => {
            const el = event.currentTarget;
            if (el.videoWidth !== film.width || el.videoHeight !== film.height) return fail('解码画幅与送审记录不一致。');
            onReady(true);
          }}
          onError={() => { if (url) fail('浏览器无法解码此成片。请使用支持该视频格式的浏览器或请求重新送审。'); }}
          onPlay={() => { setPaused(false); setHint(undefined); clearDrag(); }}
          onPause={() => setPaused(true)}
          onTimeUpdate={e => {
            if (!e.currentTarget.paused && frame === undefined) {
              setCursor(Math.min(film.frameCount - 1, Math.floor(e.currentTarget.currentTime * film.fpsNumerator / film.fpsDenominator)));
            }
          }} />
        {url && !error && <div className="review-marks" style={bounds}>
          {boxes.map(note => <Box key={note.annotationId} region={note.region!}
            label={String(notes.indexOf(note) + 1)} active={note.annotationId === selectedId} />)}
          {region && <Box region={region} active />}
        </div>}
        {error ? <div className="review-loading" role="alert"><span>{error}</span>
          <Button size="sm" icon="refresh" onPress={() => retry(n => n + 1)}>重新加载</Button>
        </div> : !url && <div className="review-loading">
          正在读取固定成片
          <ProgressBar label="审片文件" value={progress * 100} showLabel />
        </div>}
      </div>
      <div className="review-controls">
        <div className="review-scrub">
          <input type="range" aria-label="定位成片帧" min={0} max={film.frameCount - 1} step={1} value={cursor}
            disabled={!url || !!error} onChange={e => seek(e.currentTarget.valueAsNumber)} />
          {notes.map(n => n.frameIndex !== undefined && <span key={n.annotationId}
            style={{ left: (100 * n.frameIndex / Math.max(1, film.frameCount - 1)) + '%' }} />)}
        </div>
        <div className="mcp-row">
          <IconButton icon="skip_previous" label="上一帧" isDisabled={!url || cursor <= 0} onPress={() => seek(cursor - 1)} />
          <IconButton icon={paused ? 'play_arrow' : 'pause'} label={paused ? '播放成片' : '暂停成片'}
            variant="filled" isDisabled={!url || !!error} onPress={() => void toggle()} />
          <IconButton icon="skip_next" label="下一帧" isDisabled={!url || cursor >= film.frameCount - 1} onPress={() => seek(cursor + 1)} />
          <IconButton icon="repeat" label="循环播放" selected={loop} onSelectedChange={setLoop} />
          <span>{formatTime(frameTimeUs(film, cursor))} / {formatTime(length)}</span>
          <Tag>{frame === undefined ? '待确认帧' : '帧 ' + frame}</Tag>
          <span className="spacer" />
          {canAnnotate && <Button variant="tonal" size="sm" icon="add" isDisabled={!canMark}
            onPress={() => { if (frame !== undefined && !video.current?.seeking) onMark(frame); }}>批注此帧</Button>}
        </div>
        <span>{hint || (canAnnotate && (paused && frame === undefined && url
          ? '正在等待解码帧确认。无法确认时仍可填写总体意见。'
          : '暂停后可在画面内点击或拖动框选。帧号从 0 开始。'))}</span>
      </div>
    </div>
  );
}

function Box({ region, label, active }: { region: ReviewRegionDto; label?: string; active: boolean }) {
  return <span className="review-box" data-active={active || undefined} style={{
    left: region.x * 100 + '%', top: region.y * 100 + '%', width: region.width * 100 + '%', height: region.height * 100 + '%',
  }}>{label}</span>;
}
