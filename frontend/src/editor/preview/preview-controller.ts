// PreviewController（W1 设计 §4.7）：一个工程一条静态预览会话。
// 只保留“最新想看的时刻＋修订”，同时只有一条请求在途；时间前进用 playback，后退用 seek（新代次）；
// 修订变化先 PUT input 换输入。帧按 generation／sourceRevision／requestSeq 核对后才显示，晚到的丢弃。
// 渲染设备（渲染设备设计 §2.3）：创建时带偏好；偏好变了，下一次取帧前用 PUT render-backend 换设备。
// 设备错误（创建或换设备）之后不再取帧，改偏好或 retry() 才再试，不会悄悄用原来的设备继续出新帧。
// 每帧显示后读一次诊断页（只含最新发布的帧），缺背景兜底时给出提示，不影响画面（合同 1.49.2）。
// 会话一定要关：释放时有请求在途（包括还没返回的创建），等它结束再按最新代次关闭；丢弃会话前也先关闭，
// 否则每个客户端 4 个预览会话的名额很快被占满（429 sessionQuotaExceeded）。

import { BackendError, ObservableValue, OutcomeUnknownError, PreviewFailedError, type MakoClient } from '../../client';
import { nextSequence, type Generation, type PreviewSize, type RenderBackend, type Revision, type Sequence } from '../../protocol';
import { previewFallbackText } from '../model/background-fallback';
import { RENDER_BACKEND_LABEL, type RenderBackendChoice } from '../model/render-device';
import { toMicros } from '../model/time';
import { renderBackendErrorText } from './render-device';

/** 播放时静帧请求间隔，也是桌面连续预览按音频主时钟校正的周期。 */
export const PLAYBACK_INTERVAL_MS = 500;

export interface PreviewViewState {
  status: 'idle' | 'rendering' | 'ready' | 'error';
  /** 当前显示的帧（object URL），以及它对应的时刻与修订。 */
  frameUrl?: string;
  frameTimeUs?: number;
  frameRevision?: Revision;
  /** 正在显示的帧实际用的设备（帧元数据）。 */
  frameBackend?: RenderBackend;
  error?: string;
  /** 设备错误：停止取帧，等改偏好或重试。 */
  deviceBlocked?: boolean;
  /** 正在显示的帧用了缺背景兜底时的提示。 */
  fallback?: string;
}

/** 创建或换设备时的设备错误（field=renderBackend）；记下来，之后的取帧直接报它。 */
class RenderBackendBlocked extends Error {
  override readonly name = 'RenderBackendBlocked';
}

interface Want {
  timeUs: number;
  revision: Revision;
}

/** 预览上限（runtime-info 的 maxPixelWidth／maxPixelHeight，W3 设计 §2.7）。 */
export const MAX_PREVIEW_SIZE: PreviewSize = { width: 1280, height: 720 };

/** 按画布比例缩到不超过上限，不放大；宽高取偶数。画布未知时按 16:9。 */
export function fitPreviewSize(canvasWidth: number | undefined, canvasHeight: number | undefined, max: PreviewSize = MAX_PREVIEW_SIZE): PreviewSize {
  const width = canvasWidth && canvasWidth > 0 ? canvasWidth : 1920;
  const height = canvasHeight && canvasHeight > 0 ? canvasHeight : 1080;
  const scale = Math.min(1, max.width / width, max.height / height);
  const even = (value: number) => Math.max(2, Math.floor((value * scale) / 2) * 2);
  return { width: even(width), height: even(height) };
}

export class PreviewController {
  readonly state$ = new ObservableValue<PreviewViewState>({ status: 'idle' });
  private previewId: string | undefined;
  private generation: Generation | undefined;
  private sourceRevision: Revision | undefined;
  private lastTimeUs: number | undefined;
  private seq: Sequence | undefined;
  private want: Want | undefined;
  /** 最近一次 show 的时刻与修订：换设备或重试时重新请求它。 */
  private lastWant: Want | undefined;
  /** 会话固定的设备（回执里的 renderBackend）。 */
  private sessionBackend: RenderBackend | undefined;
  private blocked: RenderBackendBlocked | undefined;
  /** 背景媒体特征分析推进后，同一修订的固定输入需要重新捕获。 */
  private inputStale = false;
  private running = false;
  private disposed = false;
  /** 新定位可打断上一帧的读取，但必须等完所有会改变服务端代次的写请求。 */
  private frameRead: { target: Want; controller: AbortController } | undefined;
  /** 释放时停止创建的退避重试。 */
  private readonly abort = new AbortController();

  constructor(
    private readonly client: MakoClient,
    private readonly projectSessionId: string,
    private readonly size: PreviewSize,
    private choice: RenderBackendChoice = { request: undefined, target: undefined },
  ) {}

  /** 连续播放时保留进行中的读取，避免慢于采样周期时一直没有画面。 */
  show(timeUs: number, revision: Revision, reason: 'position' | 'playback' = 'position'): void {
    if (this.disposed) return;
    const read = this.frameRead;
    this.want = { timeUs: Math.max(0, Math.round(timeUs)), revision };
    this.lastWant = this.want;
    // 排队的播放采样可能比当前等待的帧更新，定位要和实际在途目标比较。
    if (read && (read.target.revision !== revision || this.want.timeUs < read.target.timeUs
        || (reason === 'position' && this.want.timeUs !== read.target.timeUs))) read.controller.abort();
    if (!this.running) void this.pump();
  }

  /** 偏好变了：清掉设备错误，按新设备重画当前时刻。 */
  setRenderBackend(choice: RenderBackendChoice): void {
    if (choice.request === this.choice.request && choice.target === this.choice.target) return;
    this.choice = choice;
    if (choice.target && choice.target !== this.sessionBackend) this.frameRead?.controller.abort();
    this.retry();
  }

  /** 背景媒体特征分析推进：按同一修订重新固定输入，再画最近的时刻。 */
  refreshInput(): void {
    if (this.disposed || (!this.previewId && !this.running)) return;
    this.inputStale = true;
    this.frameRead?.controller.abort();
    this.want ??= this.lastWant;
    if (this.want && !this.running) void this.pump();
  }

  /** 设备错误后再试一次（创建或换设备）。 */
  retry(): void {
    if (this.disposed) return;
    this.blocked = undefined;
    this.want ??= this.lastWant;
    if (this.want && !this.running) void this.pump();
  }

  private async pump(): Promise<void> {
    this.running = true;
    try {
      while (this.want && !this.disposed) {
        const want = this.want;
        this.want = undefined;
        const current = this.state$.get();
        const sameBackend = this.choice.target === undefined || current.frameBackend === this.choice.target;
        if (current.status === 'ready' && current.frameTimeUs === want.timeUs && current.frameRevision === want.revision && sameBackend && !this.inputStale) continue;
        if (this.blocked) {
          this.patch({ status: 'error', error: this.blocked.message, deviceBlocked: true });
          continue;
        }
        if (current.status !== 'rendering') this.patch({ status: 'rendering' });
        if (this.disposed || this.want) continue;
        const choice = this.choice;
        try {
          await this.render(want);
        } catch (error) {
          if (this.disposed) return;
          if (error instanceof RenderBackendBlocked) {
            if (this.choice !== choice) {
              this.blocked = undefined; // 旧设备的迟到失败不能阻止已经排队的切换。
              continue;
            }
            this.patch({ status: 'error', error: error.message, deviceBlocked: true });
            continue;
          }
          // 修订已过期（工程又被编辑）或帧已过期：等下一次 show，不当作错误。
          if (error instanceof BackendError && (error.code === 'revisionConflict' || error.code === 'previewFrameExpired')) {
            this.patch({ status: this.state$.get().frameUrl ? 'ready' : 'idle' });
            continue;
          }
          // 会话已经没了：下次重建。代次或序号乱了：先关掉旧会话（占着名额），下次重建。
          if (error instanceof BackendError && error.code === 'previewSessionNotFound') {
            this.forgetSession();
            this.want ??= want;
            continue;
          }
          if (error instanceof BackendError && (error.code === 'previewGenerationConflict' || error.code === 'previewRequestOutOfOrder')) {
            await this.closeSession();
            this.want ??= want;
            continue;
          }
          this.patch({ status: 'error', error: describe(error), deviceBlocked: undefined });
        } finally {
          this.frameRead = undefined;
        }
      }
    } finally {
      this.running = false;
      // 释放时还有请求在途：现在都结束了，会话 ID 和代次是最新的。
      if (this.disposed) void this.closeSession();
    }
  }

  private async render(want: Want): Promise<void> {
    const source = { kind: 'project' as const, sourceId: this.projectSessionId, sourceRevision: want.revision };
    if (!this.previewId) {
      this.inputStale = false;
      const request = this.choice.request;
      const created = await this.client.preview
        .create({ source, size: this.size, alphaMode: 'opaque', ...(request ? { renderBackend: request } : {}) }, this.abort.signal)
        .catch((error: unknown) => {
          throw this.blockOnDeviceError(error, () => `${renderBackendErrorText(error)}。可以在顶栏改用别的渲染设备。`);
        });
      this.previewId = created.previewId;
      this.generation = created.previewGeneration;
      this.sessionBackend = created.renderBackend;
      this.sourceRevision = want.revision;
      this.lastTimeUs = undefined;
      if (this.disposed || this.want) return;
    }
    const target = this.choice.target;
    if (target && this.sessionBackend !== target) {
      // 相同设备是 no-op；不同设备成功后换新代次，同代次的播放时刻从头算。失败时旧会话不变。
      const from = this.sessionBackend;
      const switched = await this.client.preview
        .setRenderBackend(this.previewId, { expectedPreviewGeneration: this.generation!, renderBackend: target })
        .catch((error: unknown) => {
          throw this.blockOnDeviceError(
            error,
            () => `没有换到 ${RENDER_BACKEND_LABEL[target]}：${renderBackendErrorText(error)}。${from ? `画面是 ${RENDER_BACKEND_LABEL[from]} 渲染的最后一帧。` : ''}`,
          );
        });
      this.generation = switched.previewGeneration;
      this.sessionBackend = switched.renderBackend;
      this.lastTimeUs = undefined;
      if (this.disposed || this.want) return;
    }
    if (this.sourceRevision !== want.revision || this.inputStale) {
      // 换源期间的新通知需要单独保留。请求失败时同一修订仍需重新固定媒体输入。
      const refreshingMedia = this.inputStale;
      this.inputStale = false;
      try {
        const replaced = await this.client.preview.replaceInput(this.previewId, {
          expectedPreviewGeneration: this.generation!,
          expectedSourceRevision: this.sourceRevision!,
          source,
          size: this.size,
          alphaMode: 'opaque',
        });
        this.generation = replaced.previewGeneration;
      } catch (error) {
        if (refreshingMedia) {
          this.inputStale = true;
          // 结果未知时不能对旧代次重发。尽力关闭会话，冲突由 closeBestEffort 读回代次再关闭。
          if (error instanceof OutcomeUnknownError) await this.closeSession();
        }
        throw error;
      }
      this.sourceRevision = want.revision;
      this.lastTimeUs = undefined;
      if (this.disposed || this.want) return;
    }

    // 同代次 playback 时间不能后退；后退用 seek（服务端换新代次）。
    const intent = this.lastTimeUs === undefined || want.timeUs >= this.lastTimeUs ? 'playback' : 'seek';
    this.seq = nextSequence(this.seq);
    this.frameRead = { target: want, controller: new AbortController() };
    const signal = this.frameRead.controller.signal;
    const accepted = await this.client.preview.requestFrame(this.previewId, {
      expectedSourceRevision: want.revision,
      previewGeneration: this.generation!,
      requestSeq: this.seq,
      timeUs: toMicros(want.timeUs),
      intent,
    });
    this.generation = accepted.previewGeneration;
    this.lastTimeUs = want.timeUs;
    if (signal.aborted) return;
    try {
      await this.readFrame(this.previewId, want, signal);
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  private async readFrame(previewId: string, want: Want, signal: AbortSignal): Promise<void> {
    const frame = await this.client.preview.waitForFrame(
      previewId,
      { generation: this.generation!, sourceRevision: want.revision, requestSeq: this.seq! },
      { signal },
    );
    if (signal.aborted) return;
    const binary = await this.client.fetchBinary(frame.content.contentUrl, { signal });
    if (!binary.blob || signal.aborted) return;
    const previous = this.state$.get().frameUrl;
    this.patch({
      status: 'ready',
      frameUrl: URL.createObjectURL(binary.blob),
      frameTimeUs: want.timeUs,
      frameRevision: want.revision,
      frameBackend: frame.renderBackend,
      error: undefined,
      deviceBlocked: undefined,
      fallback: undefined,
    });
    if (previous) URL.revokeObjectURL(previous);
    if (signal.aborted) return;
    const fallback = await this.fallbackOf(previewId, signal);
    if (fallback && !signal.aborted) this.patch({ fallback });
  }

  /** 诊断页只放最新发布的一帧；按顺序取帧，这里读到的就是刚显示的帧。读不到时不提示。 */
  private async fallbackOf(previewId: string, signal: AbortSignal): Promise<string | undefined> {
    try {
      return previewFallbackText((await this.client.preview.diagnostics(previewId, undefined, undefined, signal)).diagnostics);
    } catch {
      return undefined;
    }
  }

  /** 设备错误记下来并换成 RenderBackendBlocked；别的错误原样返回。 */
  private blockOnDeviceError(error: unknown, message: () => string): unknown {
    if (renderBackendErrorText(error) === undefined) return error;
    this.blocked = new RenderBackendBlocked(message());
    return this.blocked;
  }

  private forgetSession(): void {
    this.previewId = undefined;
    this.generation = undefined;
    this.sessionBackend = undefined;
    this.sourceRevision = undefined;
    this.lastTimeUs = undefined;
  }

  /** 关闭当前会话（尽力而为），之后再取帧会重建。 */
  private async closeSession(): Promise<void> {
    const { previewId, generation, sourceRevision } = this;
    this.forgetSession();
    if (previewId && generation && sourceRevision) {
      await this.client.preview.closeBestEffort(previewId, { expectedPreviewGeneration: generation, expectedSourceRevision: sourceRevision });
    }
  }

  /** 释放帧并关闭服务端预览会话；有请求在途时由 pump 在它结束后关闭。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.frameRead?.controller.abort();
    this.abort.abort();
    const url = this.state$.get().frameUrl;
    if (url) URL.revokeObjectURL(url);
    if (!this.running) void this.closeSession();
  }

  /** 值为 undefined 的键从状态中删除。 */
  private patch(partial: { [K in keyof PreviewViewState]?: PreviewViewState[K] | undefined }): void {
    if (this.disposed) return;
    const next: Record<string, unknown> = { ...this.state$.get() };
    for (const [key, value] of Object.entries(partial)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    this.state$.set(next as unknown as PreviewViewState);
  }
}

function describe(error: unknown): string {
  if (error instanceof PreviewFailedError) {
    const code = error.renderFailureCode ?? error.failure?.failureCode;
    return code && !error.message.includes(code) ? `渲染失败（${code}）：${error.message}` : `渲染失败：${error.message}`;
  }
  if (error instanceof BackendError) return `${error.message}（${error.code ?? error.status}）`;
  return error instanceof Error ? error.message : String(error);
}
