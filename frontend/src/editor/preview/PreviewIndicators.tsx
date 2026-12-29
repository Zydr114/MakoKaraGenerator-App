import { memo, useEffect, useState } from 'react';
import type { RenderBackend } from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import { RENDER_BACKEND_LABEL } from '../model/render-device';
import { useObservable } from '../ui/hooks';
import { PLAYBACK_INTERVAL_MS, type PreviewViewState } from './preview-controller';

type Tone = 'off' | 'pending' | 'ok' | 'error';

function Signal({ kind, tone, label, detail }: {
  kind: 'device' | 'preview' | 'audio';
  tone: Tone;
  label: string;
  detail: string;
}) {
  return <span className="preview-signal" data-signal={kind} data-tone={tone} role="img"
    title={detail} aria-label={`${label}，${detail}`}>
    <i aria-hidden />{label}
  </span>;
}

/** 只在连续预览播放期间采样。显示帧时间经过节流，差值只作粗略监测，不代表输出延迟。 */
function ClockSignal({ audio, readFrame }: { audio: AudioController; readFrame: () => number | undefined }) {
  const [sample, setSample] = useState<{ deltaMs: number; delayed: boolean }>();
  useEffect(() => {
    const measure = () => {
      const rate = audio.audibleRate;
      const frameTimeUs = readFrame();
      if (!rate || frameTimeUs === undefined) return setSample(undefined);
      const deltaMs = Math.round((frameTimeUs - audio.playheadUs()) / 1000);
      setSample({ deltaMs, delayed: Math.abs(deltaMs) > PLAYBACK_INTERVAL_MS * rate });
    };
    measure();
    const timer = setInterval(measure, PLAYBACK_INTERVAL_MS);
    const unsubscribe = audio.timelineReset$.subscribe(() => setSample(undefined));
    return () => { clearInterval(timer); unsubscribe(); };
  }, [audio, readFrame]);
  if (!sample) return <Signal kind="audio" tone="pending" label="音频时钟" detail="等待播放时钟取样" />;
  const { deltaMs, delayed } = sample;
  return <Signal kind="audio" tone={delayed ? 'pending' : 'ok'} label={delayed ? '时钟偏移' : '音频时钟'}
    detail={`最近显示帧相对音频播放头约 ${deltaMs > 0 ? '+' : ''}${deltaMs} ms${delayed ? '，已超过一个校正周期' : ''}`} />;
}

function AudioSignal({ audio, readFrame }: { audio: AudioController; readFrame: (() => number | undefined) | undefined }) {
  const state = useObservable(audio.state$);
  if (state.status === 'error' || state.error) return <Signal kind="audio" tone="error" label="音频异常" detail={state.error ?? '音频不可用'} />;
  if (state.status === 'loading') return <Signal kind="audio" tone="pending" label="音频载入" detail="正在读取音频" />;
  if (!state.playing) return <Signal kind="audio" tone="off" label="音频暂停" detail="音频已就绪，播放头已暂停" />;
  if (!readFrame) return <Signal kind="audio" tone="ok" label="音频播放" detail="音频播放中，当前未监测连续预览时钟" />;
  return <ClockSignal audio={audio} readFrame={readFrame} />;
}

/** 设备只认已显示帧的来源，不能把用户偏好或首帧前的候选设备当作实际渲染设备。 */
export const PreviewIndicators = memo(function PreviewIndicators({ available, backend, status, current, audio, readStreamTimeUs }: {
  available: boolean;
  backend: RenderBackend | undefined;
  status: PreviewViewState['status'];
  current: boolean;
  audio: AudioController | null;
  /** 桌面连续预览提供当前播放代次中实际显示过的帧时间。 */
  readStreamTimeUs?: () => number | undefined;
}) {
  const continuous = !!readStreamTimeUs;
  // 静态预览播放时周期性请求下一帧，已显示的帧仍然有效，避免灯随每次请求闪烁。
  const ready = current && (status === 'ready' || (!continuous && status === 'rendering'));
  const tone = !available ? 'off' : status === 'error' ? 'error' : ready ? 'ok' : 'pending';
  const device = backend && available ? RENDER_BACKEND_LABEL[backend] : undefined;
  const detail = !available ? '预览不可用' : status === 'error' ? '预览失败'
    : !ready ? '等待当前修订的画面' : continuous ? '连续预览已出帧' : '静态预览，播放时低频更新';
  return <span className="preview-signals" role="group" aria-label="预览状态">
    <Signal kind="device" tone={device || tone !== 'ok' ? tone : 'off'} label={device ?? '渲染'}
      detail={device ? `已显示帧由 ${device} 渲染` : '暂无渲染设备记录'} />
    <Signal kind="preview" tone={tone} label={continuous ? '连续预览' : '静态预览'} detail={detail} />
    {audio
      ? <AudioSignal audio={audio} readFrame={tone === 'ok' ? readStreamTimeUs : undefined} />
      : <Signal kind="audio" tone="off" label="无音频" detail="工程未加载音频" />}
  </span>;
});
