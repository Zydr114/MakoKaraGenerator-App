import type { DesktopPreviewBridge, DesktopPreviewEvent, GpuPlaybackState, GpuPreviewStreamState } from '../../protocol';
import { InputReplacementEvents } from './frame-notifications';

/** 建流或换源期间采样已过期时，刷新时钟并按播放速率外推。 */
export function freshPlayback(playback: GpuPlaybackState): GpuPlaybackState {
  const now = performance.now();
  const ageMs = now - playback.samplePerformanceMs;
  if (ageMs <= 1000) return playback;
  if (playback.mode === 'paused') return { ...playback, samplePerformanceMs: now };
  return {
    ...playback,
    mediaTimeUs: Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, playback.mediaTimeUs + Math.round(ageMs * 1000 * playback.rate))),
    samplePerformanceMs: now,
  };
}

function samePausedTarget(sent: GpuPlaybackState | undefined, next: GpuPlaybackState): boolean {
  return sent?.mode === 'paused' && next.mode === 'paused'
    && sent.mediaTimeUs === next.mediaTimeUs && sent.timelineResetId === next.timelineResetId
    && sent.targetFps === next.targetFps && sent.rate === next.rate;
}

/**
 * HTTP 换源期间仍由原附着独占桌面通道。一次只提交一个 IPC，其余仅保留最新播放目标。
 * 换源结束后先收完此次 IPC，才能交出附着权。换池时由新附着重新提交当前目标。
 */
export class InputReplacement extends InputReplacementEvents {
  private sending: Promise<void> | undefined;
  private stopped = false;
  controlSeq: number | undefined;

  constructor(
    previous: GpuPreviewStreamState,
    private readonly bridge: DesktopPreviewBridge,
    private sent: GpuPlaybackState | undefined,
    private readonly latest: () => GpuPlaybackState | undefined,
  ) {
    super(previous);
  }

  forward(): void {
    if (this.stopped || this.sending) return;
    this.sending = Promise.resolve().then(async () => {
      try {
        while (!this.stopped) {
          const playback = this.latest();
          if (!playback || playback === this.sent || samePausedTarget(this.sent, playback)) return;
          this.controlSeq = (await this.bridge.setPlaybackState(freshPlayback(playback))).controlSeq;
          this.sent = playback;
        }
      } catch {
        // 旧池可能已排空。HTTP 确认后走常规控制路径，仍失败则由控制器报告并停止。
        this.sent = undefined;
        this.stopped = true;
      } finally {
        this.sending = undefined;
      }
    });
  }

  async finish(response: Promise<GpuPreviewStreamState>): Promise<GpuPreviewStreamState> {
    try {
      // An edit and a seek can arrive in the same UI turn, before the queued
      // replacement starts. A paused timeline may never send another sample.
      const target = this.latest();
      if (target && this.sent && (target.mode !== this.sent.mode ||
          (target.mode === 'paused' ? target.mediaTimeUs !== this.sent.mediaTimeUs
            : target.timelineResetId !== this.sent.timelineResetId))) {
        this.forward();
      }
      return await response;
    } finally {
      this.stopped = true;
      await this.sending;
    }
  }

  /** 只允许 HTTP 证实同流、同生产者、同池后使用。 */
  canReuse(playback: GpuPlaybackState): boolean {
    return samePausedTarget(this.sent, playback) || (this.controlSeq !== undefined && playback === this.sent);
  }
}

/** 桌面端最多等待 1 秒确认暂停帧。换源回执后仍缺帧时只补发一次，正常迟到的帧仍可显示。 */
export class PausedFrameRetry {
  private pending: {
    stream: GpuPreviewStreamState;
    playback: GpuPlaybackState;
    controlSeq: number | undefined;
    timer: ReturnType<typeof setTimeout>;
    due: boolean;
  } | undefined;

  constructor(private readonly schedule: () => void) {}

  get due(): boolean { return !!this.pending?.due; }

  watch(stream: GpuPreviewStreamState, playback: GpuPlaybackState, controlSeq: number | undefined): void {
    this.clear();
    if (playback.mode !== 'paused') return;
    this.pending = { stream, playback, controlSeq, timer: setTimeout(() => this.request(), 2000), due: false };
  }

  private request(): void {
    if (!this.pending || this.pending.due) return;
    this.pending.due = true;
    this.schedule();
  }

  observe(event: DesktopPreviewEvent): void {
    if (!this.pending) return;
    const { stream, playback, controlSeq } = this.pending;
    if (event.streamId !== stream.streamId || event.producerEpoch !== stream.producerEpoch
        || event.inputGeneration !== stream.inputGeneration || event.timelineResetId !== playback.timelineResetId
        || event.timeUs !== playback.mediaTimeUs) return;
    if (event.type === 'drawn') this.clear();
    if (event.type === 'paused-frame-dropped' && event.controlSeq !== undefined && event.controlSeq === controlSeq) this.request();
  }

  clear(): void {
    if (this.pending) clearTimeout(this.pending.timer);
    this.pending = undefined;
  }
}
