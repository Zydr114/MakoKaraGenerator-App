import { BackendError, ObservableValue, type MakoClient } from '../../client';
import { BackendPeakSource } from '../model/backend-peaks';
import { buildPyramid, pyramidSource, type PeakSource } from '../model/peaks';
import { secondsToUs, usToSeconds } from '../model/time';

import { AudioAnalysisEngine } from './audio-analysis-engine';
import { BufferPlayback } from './buffer-playback';
import { loadPreservePitch, savePreservePitch } from './playback-preferences';
import { prepareStretch } from './stretch-node';

export interface AudioState {
  status: 'loading' | 'ready' | 'error';
  error?: string | undefined;
  /** 浏览器解码得到的时长（微秒）；元数据就绪前为 0。 */
  durationUs: number;
  playing: boolean;
  rate: number;
  preservePitch: boolean;
  /** 单次回放。退出或手动定位后立即清空，不改变循环设置。 */
  rangeEndUs?: number | undefined;
  /** 循环播放区间（例如“循环本行”）。 */
  loop?: { startUs: number; endUs: number } | undefined;
  /** 波形：取到元数据或解码完成前为 undefined；失败时播放仍可用。 */
  peaks?: PeakSource | undefined;
  peaksError?: string | undefined;
  /** 没用上后端波形的原因（改用浏览器解码时）。 */
  peaksFallback?: string | undefined;
  /** 浏览器侧 Web Worker 声学分析引擎（双层 RMS 波形、人声滤波、分块 STFT、Onset、F0 音高）。 */
  analysis?: AudioAnalysisEngine | undefined;
}

export interface AudioSource {
  assetId: string;
  projectSessionId: string;
  /** 后端公布了波形读取能力（project-sessions.waveform.read 与 .peaks.read）。 */
  backendWaveform: boolean;
}

/** 后端说波形不可用的原因。 */
const UNAVAILABLE_TEXT: Record<string, string> = {
  noAudio: '工程没有音频',
  cacheBudgetExceeded: '后端波形缓存已满',
  audioIdentityChanged: '音频文件已变化',
};

export const MIN_PLAYBACK_RATE = 0.25;
export const MAX_PLAYBACK_RATE = 2.0;

export function clampPlaybackRate(rate: number): number {
  if (!Number.isFinite(rate)) return 1;
  const clamped = Math.max(MIN_PLAYBACK_RATE, Math.min(MAX_PLAYBACK_RATE, rate));
  return Math.round(clamped * 100) / 100;
}

// Bound both the pre-decode allocation estimate and the second PCM copy for the worklet.
const MAX_PCM_BYTES = 256 * 1024 * 1024;
const MAX_ENCODED_BYTES = 128 * 1024 * 1024;

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function waitForMetadata(audio: HTMLAudioElement, url: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const events = new AbortController();
    const abort = () => finish(new Error('音频加载已取消'));
    const finish = (error?: Error) => {
      events.abort();
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    audio.addEventListener('loadedmetadata', () => finish(), { signal: events.signal });
    audio.addEventListener('error', () => finish(new Error('浏览器无法播放这个音频。')), { signal: events.signal });
    signal.addEventListener('abort', abort, { once: true });
    audio.src = url;
  });
}

/** Playback and waveform fallback share the one authenticated Blob and decode job. */
function sharedDecoder(blob: Blob, duration: number, context: AudioContext | undefined, signal: AbortSignal) {
  let pending: Promise<AudioBuffer> | undefined;
  async function decode(): Promise<AudioBuffer> {
    signal.throwIfAborted();
    const sampleRate = context?.sampleRate ?? 44_100;
    if (blob.size > MAX_ENCODED_BYTES || !Number.isFinite(duration) || duration * sampleRate * 2 * 4 > MAX_PCM_BYTES) {
      throw new Error('音频超过内存解码预算');
    }
    const bytes = await blob.arrayBuffer();
    signal.throwIfAborted();
    const decoder = context ?? new OfflineAudioContext(1, 1, sampleRate);
    const buffer = await decoder.decodeAudioData(bytes);
    if (buffer.length * buffer.numberOfChannels * 4 > MAX_PCM_BYTES) throw new Error('音频超过内存解码预算');
    return buffer;
  }
  return () => pending ??= decode();
}

export class AudioController {
  readonly state$ = new ObservableValue<AudioState>({
    status: 'loading', durationUs: 0, playing: false, rate: 1, preservePitch: loadPreservePitch(),
  });
  /** Explicit seek/loop boundary; GPU clocks must not infer it from time going backwards. */
  readonly timelineReset$ = new ObservableValue(0);
  private readonly audio = new Audio();
  private context?: AudioContext | undefined;
  private engine?: BufferPlayback | undefined;
  private analysis?: AudioAnalysisEngine | undefined;
  private url?: string | undefined;
  private lifetime = new AbortController();
  private disposed = false;
  private playRequest = 0;
  private playPending = false;
  private boundaryFrame?: number | undefined;
  private rangeReturn: { timeUs: number; signal: AbortSignal } | undefined;

  constructor() {
    this.audio.preload = 'metadata';
    this.configureElement(1, this.state.preservePitch);
  }

  private configureElement(rate: number, preserve: boolean): void {
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
    this.audio.preservesPitch = preserve;
    const legacy = this.audio as HTMLAudioElement & { webkitPreservesPitch?: boolean; mozPreservesPitch?: boolean };
    if ('webkitPreservesPitch' in legacy) legacy.webkitPreservesPitch = preserve;
    if ('mozPreservesPitch' in legacy) legacy.mozPreservesPitch = preserve;
  }

  async load(client: MakoClient, source: AudioSource): Promise<void> {
    if (this.disposed) return;
    this.release();
    this.lifetime = new AbortController();
    const { signal } = this.lifetime;
    this.state$.set({ status: 'loading', durationUs: 0, playing: false, rate: this.state.rate, preservePitch: this.state.preservePitch });
    try {
      const result = await client.assets.fetchContent(source.assetId, { signal });
      signal.throwIfAborted();
      if (!result.blob) throw new Error(`读取音频失败（HTTP ${result.status}）。`);
      this.url = URL.createObjectURL(result.blob);
      await waitForMetadata(this.audio, this.url, signal);
      signal.throwIfAborted();
      // Metadata also lets us avoid expanding long compressed files to two full PCM copies.
      const context = this.createContext();
      this.context = context;
      const decode = sharedDecoder(result.blob, this.audio.duration, context, signal);
      const analysis = new AudioAnalysisEngine({ decodeAudio: decode });
      this.analysis = analysis;
      this.patch({ analysis });
      void this.loadPeaks(client, source, decode, signal);
      if (context) await this.prepareEngine(context, decode, signal);
      signal.throwIfAborted();
      this.configureElement(this.state.rate, this.state.preservePitch);
      this.listenToElement(signal);
      this.patch({ status: 'ready', durationUs: this.durationUs() });
    } catch (error) {
      if (!signal.aborted) this.patch({ status: 'error', error: message(error) });
    }
  }

  private createContext(): AudioContext | undefined {
    if (typeof AudioContext === 'undefined' || typeof AudioWorkletNode === 'undefined') return;
    try {
      const context = new AudioContext({ latencyHint: 'interactive' });
      if (context.audioWorklet) return context;
      void context.close();
    } catch { /* Use the metadata-ready media element. */ }
    return undefined;
  }

  private async prepareEngine(context: AudioContext, decode: () => Promise<AudioBuffer>, signal: AbortSignal): Promise<void> {
    // Upstream resolves its factory on a port 'ready' message. A failed WASM
    // constructor may never send it, so bound that handshake (not file decoding).
    const handshake = new AbortController();
    const cancel = () => handshake.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const buffer = await decode();
      signal.throwIfAborted();
      this.analysis?.attachBuffer(buffer);
      signal.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(cancel, 8000);
      const cancelled = new Promise<never>((_, reject) =>
        handshake.signal.addEventListener('abort', () => reject(new Error('Worklet 初始化已取消')), { once: true }));
      const { node, latency } = await Promise.race([prepareStretch(context, buffer, handshake.signal), cancelled]);
      signal.throwIfAborted();
      this.engine = new BufferPlayback(context, buffer, node, latency, () => this.onEnded());
      this.engine.seek(this.audio.currentTime);
      this.engine.configure(this.state.rate, this.state.preservePitch);
      node.onprocessorerror = () => {
        if (signal.aborted || !this.engine) return;
        const seconds = this.engine.currentTime();
        const resume = this.engine.playing || this.playPending;
        this.releaseEngine();
        this.audio.currentTime = seconds;
        if (resume) void this.play();
      };
    } catch {
      if (!signal.aborted) this.releaseEngine();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }
  }

  private listenToElement(signal: AbortSignal): void {
    const sync = () => {
      if (!this.engine) this.patch({ playing: this.playing, durationUs: this.durationUs() });
    };
    for (const type of ['play', 'pause', 'durationchange']) this.audio.addEventListener(type, sync, { signal });
    this.audio.addEventListener('ended', () => { if (!this.engine) this.onEnded(); }, { signal });
    this.audio.addEventListener('error', () => {
      if (!this.engine) this.patch({ status: 'error', error: '浏览器无法播放这个音频。', playing: false });
    }, { signal });
  }

  private async loadPeaks(client: MakoClient, source: AudioSource, decode: () => Promise<AudioBuffer>, signal: AbortSignal): Promise<void> {
    let fallbackReason = '后端没有提供波形';
    if (source.backendWaveform) {
      try {
        const meta = await client.projects.waveform(source.projectSessionId);
        if (signal.aborted) return;
        if (meta.available) {
          const peaks = new BackendPeakSource(meta,
            (request, requestSignal) => client.projects.waveformPeaks(source.projectSessionId, { waveformId: meta.waveformId, ...request }, requestSignal),
            { isFatal: (error) => error instanceof BackendError && error.status === 404,
              onLost: () => void this.decodePeaks(decode, '后端波形已失效', signal) });
          this.patch({ peaks });
          return;
        }
        fallbackReason = UNAVAILABLE_TEXT[meta.reason] ?? meta.reason;
      } catch (error) {
        fallbackReason = `读取后端波形失败：${message(error)}`;
      }
    }
    await this.decodePeaks(decode, fallbackReason, signal);
  }

  private async decodePeaks(decode: () => Promise<AudioBuffer>, reason: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return;
    this.state.peaks?.dispose();
    this.patch({ peaks: undefined, peaksFallback: reason });
    try {
      const buffer = await decode();
      if (signal.aborted) return;
      this.analysis?.attachBuffer(buffer);
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
      this.patch({ peaks: pyramidSource(buildPyramid(channels, buffer.sampleRate)) });
    } catch (error) {
      if (!signal.aborted) this.patch({ peaksError: `无法解码波形：${message(error)}` });
    }
  }

  playheadUs(): number { return secondsToUs(this.engine?.currentTime() ?? this.audio.currentTime); }

  keyTimeUs(eventMs: number): number {
    if (this.engine) return secondsToUs(Math.max(0, this.engine.atKey(eventMs)));
    const elapsed = this.playing ? Math.max(0, performance.now() - eventMs) * this.state.rate / 1000 : 0;
    return secondsToUs(Math.max(0, this.audio.currentTime - elapsed));
  }
  get playing(): boolean { return this.engine?.playing ?? (!this.audio.paused && !this.audio.ended); }
  /** GPU extrapolation follows the rate at the device, including preroll before the first sample. */
  get audibleRate(): number { return this.engine?.audibleRate ?? (this.playing ? this.state.rate : 0); }
  get state(): AudioState { return this.state$.get(); }

  async play(): Promise<void> {
    if (this.state.status !== 'ready' || this.disposed || this.playing) return;
    const id = ++this.playRequest;
    this.playPending = true;
    try {
      if (this.engine) {
        await this.engine.resume();
        if (id !== this.playRequest) return;
        this.engine.play();
      } else {
        await this.audio.play();
      }
      if (id !== this.playRequest) return;
      this.patch({ playing: this.playing, error: undefined });
      this.watchBoundary();
    } catch (error) {
      if (id === this.playRequest) {
        this.rangeReturn = undefined;
        this.patch({ playing: false, rangeEndUs: undefined, error: `无法开始播放：${message(error)}` });
      }
    } finally {
      if (id === this.playRequest) this.playPending = false;
    }
  }

  pause(): void {
    ++this.playRequest;
    this.playPending = false;
    this.rangeReturn = undefined;
    this.cancelBoundary();
    this.engine?.pause();
    this.audio.pause();
    this.patch({ playing: false, rangeEndUs: undefined });
  }

  toggle(): void {
    if (this.playing || this.playPending) this.pause();
    else void this.play();
  }

  private moveTo(us: number): void {
    const clamped = Math.max(0, Math.min(us, this.state.durationUs || Infinity));
    if (this.engine) this.engine.seek(usToSeconds(clamped));
    else this.audio.currentTime = usToSeconds(clamped);
  }

  seek(us: number): void {
    this.rangeReturn = undefined;
    if (this.state.rangeEndUs !== undefined) this.patch({ rangeEndUs: undefined });
    this.moveTo(us);
    this.timelineReset$.set(this.timelineReset$.get() + 1);
  }

  setRate(rate: number): number {
    const clamped = clampPlaybackRate(rate);
    this.configureElement(clamped, this.state.preservePitch);
    this.engine?.configure(clamped, this.state.preservePitch);
    this.patch({ rate: clamped });
    return clamped;
  }

  stepRate(delta: number): number { return this.setRate(this.state.rate + delta); }

  setPreservePitch(preserve: boolean): boolean {
    savePreservePitch(preserve);
    this.configureElement(this.state.rate, preserve);
    this.engine?.configure(this.state.rate, preserve);
    this.patch({ preservePitch: preserve });
    return preserve;
  }

  rewind(ms: number, keepPlaying = false): number {
    const targetUs = Math.max(0, this.playheadUs() - Math.max(0, Math.round(ms * 1000)));
    this.seek(targetUs);
    if (keepPlaying && !this.playing) void this.play();
    return targetUs;
  }

  /** 自然播完可回到试看的帧。手动定位、中途暂停、切换目标或开始另一段时不再回跳。 */
  playRange(startUs: number, endUs: number, returnTo?: { timeUs: number; signal: AbortSignal }): void {
    this.seek(startUs);
    this.rangeReturn = returnTo;
    this.patch({ rangeEndUs: Math.min(endUs, this.state.durationUs) });
    if (this.playing) this.watchBoundary();
    else void this.play();
  }

  setLoop(loop: AudioState['loop']): void {
    this.patch({ loop });
    if (loop) this.seek(loop.startUs);
    this.watchBoundary();
  }

  private cancelBoundary(): void {
    if (this.boundaryFrame !== undefined) cancelAnimationFrame(this.boundaryFrame);
    this.boundaryFrame = undefined;
  }

  private watchBoundary(): void {
    if (!this.playing || this.boundaryFrame !== undefined || (this.state.rangeEndUs === undefined && !this.state.loop)) return;
    this.boundaryFrame = requestAnimationFrame(() => {
      this.boundaryFrame = undefined;
      const now = this.playheadUs();
      if (this.state.rangeEndUs !== undefined) {
        if (now >= this.state.rangeEndUs) this.finishRange();
      } else if (this.state.loop && now >= this.state.loop.endUs) {
        this.seek(this.state.loop.startUs);
      }
      this.watchBoundary();
    });
  }

  private finishRange(): void {
    const end = this.state.rangeEndUs!;
    const anchor = this.rangeReturn;
    this.pause();
    if (anchor && !anchor.signal.aborted) this.seek(anchor.timeUs);
    else this.moveTo(end);
    this.patch({ playing: false });
  }

  private onEnded(): void {
    this.cancelBoundary();
    if (this.state.rangeEndUs !== undefined) this.finishRange();
    else if (this.state.loop) {
      this.seek(this.state.loop.startUs);
      void this.play();
    } else this.patch({ playing: false });
  }

  private durationUs(): number {
    const duration = this.engine?.duration ?? this.audio.duration;
    return Number.isFinite(duration) ? secondsToUs(duration) : 0;
  }

  private releaseEngine(): void {
    this.engine?.dispose();
    this.engine = undefined;
    if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => {});
    this.context = undefined;
  }

  private release(): void {
    ++this.playRequest;
    this.playPending = false;
    this.rangeReturn = undefined;
    this.cancelBoundary();
    this.lifetime.abort();
    this.state.peaks?.dispose();
    this.analysis?.dispose();
    this.analysis = undefined;
    this.releaseEngine();
    this.audio.pause();
    if (this.url) {
      this.audio.removeAttribute('src');
      this.audio.load();
      URL.revokeObjectURL(this.url);
      this.url = undefined;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.release();
    // A backend peak source retains its lazy decoder (and the full PCM buffer)
    // for onLost. Drop the observable reference even if UI cleanup holds us briefly.
    this.state$.set({ status: 'loading', durationUs: 0, playing: false, rate: this.state.rate, preservePitch: this.state.preservePitch });
  }

  private patch(partial: Partial<AudioState>): void {
    if (!this.disposed) this.state$.set({ ...this.state, ...partial });
  }
}
