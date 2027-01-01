import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type Ref } from 'react';
import { ObservableValue } from '../../client';
import { microsToNumber, type ReviewNoteDto, type ReviewPreviewDto, type ReviewRegionDto, type Revision } from '../../protocol';
import type { AudioController, AudioState } from '../audio/audio-controller';
import { formatTime } from '../model/time';
import { PreviewPanel, type PreviewReplacement } from '../preview/PreviewPanel';
import type { EditorSession } from '../session/editor-session';
import { AnnotationMarkers, type AnnotationMarker } from '../timeline/TimelineMinimap';
import { Button, IconButton } from '../ui/Button';
import { useObjectUrl, useObservable, useObservableSelector } from '../ui/hooks';
import { frameAtTimeUs, frameTimeUs, noteAtFrame, pointRegion, videoPoint, videoRegion, type VideoPoint } from './review-geometry';
import type { PlayerHandle } from './ReviewPlayer';
import type { ReviewStore } from './review-store';

interface Marks {
  notes: ReviewNoteDto[];
  selectedId: string | undefined;
  editable: boolean;
  onMark: (frame: number, region?: ReviewRegionDto) => void;
}

export interface PausedFrame {
  frame: number;
  stillCurrent(): boolean;
}

export function Box({ region, label, active }: { region: ReviewRegionDto; label?: string; active: boolean }) {
  return <span className="review-box" data-active={active || undefined} style={{
    left: region.x * 100 + '%', top: region.y * 100 + '%', width: region.width * 100 + '%', height: region.height * 100 + '%',
  }}>{label}</span>;
}

/** 只覆盖 PreviewStage 的真实画幅。定位、修订、暂停状态变化会卸载该手势。 */
function AnnotationOverlay({ notes, selectedId, editable, onMark, frame, onReady }: Marks & {
  frame: number | undefined; onReady: ((value: number | undefined) => void) | undefined;
}) {
  const drag = useRef<{ start: VideoPoint; pointer: number }>(null);
  const [region, setRegion] = useState<ReviewRegionDto>();
  const ready = frame !== undefined && editable;
  useLayoutEffect(() => {
    if (!onReady) return;
    onReady(frame);
    return () => onReady(undefined);
  }, [frame, onReady]);
  const point = (e: PointerEvent<HTMLDivElement>) =>
    videoPoint(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
  const clear = () => { drag.current = null; setRegion(undefined); };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (!ready || drag.current || e.button !== 0 || !e.isPrimary) return;
    const start = point(e);
    if (!start) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { start, pointer: e.pointerId };
  };
  const move = (e: PointerEvent<HTMLDivElement>, finish = false) => {
    if (!ready || !drag.current || drag.current.pointer !== e.pointerId) return;
    const { start } = drag.current;
    const end = point(e);
    const box = end && videoRegion(start, end);
    if (!finish) return setRegion(box);
    clear();
    if (end) onMark(frame, box ?? pointRegion(start));
  };
  return <div className="annotation-overlay" data-ready={ready} onPointerDown={down}
    onPointerMove={e => move(e)} onPointerUp={e => move(e, true)} onPointerCancel={clear} onLostPointerCapture={clear}>
    {frame !== undefined && notes.map((note, i) => noteAtFrame(note, frame) && note.region &&
      <Box key={note.annotationId} region={note.region} active={selectedId === note.annotationId} label={String(i + 1)} />)}
    {region && <Box region={region} active />}
  </div>;
}

/** 历史帧只读取授权 PNG。绑定制品和帧号，过期请求不能替换当前帧。 */
function useHistoryFrame(store: ReviewStore, artifact: string | undefined, frame: number) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<{ key: string; blob?: Blob }>();
  const key = artifact + '/' + frame + '/' + attempt;
  useEffect(() => {
    if (!artifact) return;
    const request = new AbortController();
    const read = async () => {
      const response = await store.api.frame(store.sessionId, artifact, frame, request.signal);
      if (request.signal.aborted) return;
      if (response.status !== 200 || !response.blob?.size || response.contentType?.split(';')[0] !== 'image/png') {
        throw new Error('无效的历史帧');
      }
      setResult({ key, blob: response.blob });
    };
    void read().catch(() => { if (!request.signal.aborted) setResult({ key }); });
    return () => request.abort();
  }, [store, artifact, frame, key]);
  const imageUrl = useObjectUrl(result?.key === key ? result.blob : undefined);
  return { imageUrl, error: result?.key === key && !result.blob, retry: () => retry(n => n + 1) };
}

const SILENT = new ObservableValue<AudioState>({ status: 'loading', durationUs: 0, playing: false, rate: 1, preservePitch: true });
const NO_SEEK = new ObservableValue(0);
export function AnnotationPreview({ session, audio, store, preview, revision, history, ref, markers, onPausedFrame, ...marks }: Marks & {
  session: EditorSession; audio: AudioController | null; store: ReviewStore; preview: ReviewPreviewDto;
  revision: Revision; history: boolean; ref: Ref<PlayerHandle>; markers: AnnotationMarker[];
  onPausedFrame: (paused: PausedFrame | undefined) => void;
}) {
  const playing = useObservableSelector(audio?.state$ ?? SILENT, s => s.playing);
  const hasTimeline = useObservableSelector(audio?.state$ ?? SILENT, s => s.status === 'ready' && s.durationUs > 0);
  const reset = useObservable(audio?.timelineReset$ ?? NO_SEEK);
  const [pin, setPin] = useState<{ reset: number; frame: number }>();
  const [ready, setReady] = useState<number>();
  useEffect(() => { if (playing || pin?.reset !== reset) setPin(undefined); }, [playing, reset, pin]);
  const frame = pin?.reset === reset ? pin.frame : frameAtTimeUs(preview, audio?.playheadUs() ?? 0);
  const us = frameTimeUs(preview, frame);
  // 只有实际显示的本轮成片帧可定区间，不能把已移动的播放头当作最近显示的一帧。
  useLayoutEffect(() => {
    if (history || playing || ready !== frame) return;
    onPausedFrame({ frame, stillCurrent: () => !audio?.playing && session.latestRevision === revision &&
      (!audio || audio.timelineReset$.get() === reset) });
    return () => onPausedFrame(undefined);
  }, [onPausedFrame, history, playing, ready, frame, audio, reset, session, revision]);
  const seek = (index: number) => {
    const frame = Math.max(0, Math.min(preview.frameCount - 1, index));
    audio?.pause();
    if (hasTimeline) audio?.seek(frameTimeUs(preview, frame));
    setPin({ frame, reset: audio?.timelineReset$.get() ?? 0 });
  };
  useImperativeHandle(ref, () => ({ seek }));
  const png = useHistoryFrame(store, history ? preview.artifactId : undefined, frame);
  const replacement: PreviewReplacement | undefined = history ? {
    title: '历史画面', placeholder: '正在读取历史帧…', hint: '查看历史画面时不播放当前工程的音频。',
    size: { width: preview.width, height: preview.height }, imageUrl: png.imageUrl,
    error: png.error ? '历史帧读取失败。' : undefined,
  } : undefined;
  const mark = (index: number, region?: ReviewRegionDto) => {
    if (history || audio?.playing || session.latestRevision !== revision || audio && audio.timelineReset$.get() !== reset) return;
    marks.onMark(index, region);
  };
  return <>
    <div className="canvasbar annotation-frame-tools">
      <IconButton icon="skip_previous" label="上一帧" size="sm" isDisabled={playing || frame === 0} onPress={() => seek(frame - 1)} />
      <IconButton icon="skip_next" label="下一帧" size="sm" isDisabled={playing || frame === preview.frameCount - 1} onPress={() => seek(frame + 1)} />
      {!playing && <span>{formatTime(us)} · 帧 {frame}</span>}
      {!hasTimeline && <div className="timeline-minimap review-scrub">
        <input type="range" aria-label="定位画面帧" min={0} max={preview.frameCount - 1} step={1} value={frame}
          onChange={e => seek(e.currentTarget.valueAsNumber)} />
        <AnnotationMarkers markers={markers} durationUs={microsToNumber(preview.durationUs)} />
      </div>}
      {marks.editable && (playing
        ? <Button size="sm" variant="tonal" icon="pause" onPress={() => audio?.pause()}>暂停批注</Button>
        : <Button size="sm" variant="tonal" icon="add" isDisabled={ready !== frame} onPress={() => mark(frame)}>批注此帧</Button>)}
      {png.error && <Button size="sm" variant="tonal" icon="refresh" onPress={png.retry}>重试</Button>}
    </div>
    <PreviewPanel session={session} audio={audio} pausedFrameUs={!history && !playing ? us : undefined} replacement={replacement}
      overlay={shown => {
        let visible: number | undefined;
        if (history) visible = png.imageUrl ? frame : undefined;
        else if (shown?.revision === revision) {
          if (playing && shown.timeUs < microsToNumber(preview.durationUs)) visible = frameAtTimeUs(preview, shown.timeUs);
          if (!playing && shown.timeUs === us) visible = frame;
        }
        return <AnnotationOverlay key={reset + '/' + frame + '/' + (visible !== undefined) + '/' + playing + '/' + marks.editable}
          {...marks} editable={!playing && marks.editable} frame={visible} onReady={playing ? undefined : setReady} onMark={mark} />;
      }} />
  </>;
}
