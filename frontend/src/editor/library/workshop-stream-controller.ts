// 样式库桌面连续预览流控制器：复用工程预览的 DMA-BUF / SHM 零拷贝连续流通道，
// 消除 HTTP 逐帧拉取 PNG 的卡顿，实现 60fps 丝滑试播，并在切换模板/编辑草稿时复用同一 Worker 原地热替换。

import { BackendError, ObservableValue, OutcomeUnknownError, type MakoClient } from '../../client';
import type {
  DesktopPreviewBridge,
  DesktopPreviewEvent,
  GpuDiagnosticsSummary,
  GpuPlaybackState,
  GpuPreviewStreamState,
  GpuPreviewTemplateSource,
  PreviewSize,
  PreviewSource,
  PreviewStreamApi,
  PreviewStreamTransport,
} from '../../protocol';
import { FrameNotifications, sameDiagnostics } from '../preview/frame-notifications';
import { enqueueDesktopPreviewOperation, waitForDesktopPreviewCanvas } from '../preview/gpu-preview-controller';
import { renderBackendErrorText } from '../preview/render-device';
import { freshPlayback, InputReplacement, PausedFrameRetry } from '../preview/input-replacement';
import { knownRenderFailureText } from '../preview/render-failure-text';
import { errorText } from '../session/editor-session';

export type WorkshopStreamPayload =
  | { kind: 'template'; templateSource: GpuPreviewTemplateSource }
  | { kind: 'authorDraft'; source: PreviewSource };

export interface WorkshopStreamTarget {
  /** 输入身份（变化时原地热替换同一 Worker）；不包含模板试样的无渲染影响材质焦点。 */
  key: string;
  api: PreviewStreamApi;
  payload: WorkshopStreamPayload;
  /** 作者草稿的源码修订，用于界面身份显示。 */
  revision?: string;
}

export interface WorkshopStreamViewState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  api?: PreviewStreamApi;
  transport?: PreviewStreamTransport;
  frameTimeUs?: number;
  revision?: string;
  error?: string;
  failureCode?: string;
  diagnostics?: GpuDiagnosticsSummary;
}

const QUARANTINED_FAILURE_CODES = new Set([
  'GpuStreamQuarantined',
  'GpuConsumerCompletionUnknown',
  'GpuStreamOpenQuarantined',
]);

function isAuthorityAmbiguousError(error: unknown): boolean {
  if (error instanceof OutcomeUnknownError) return true;
  if (error instanceof BackendError) {
    return error.code === 'sessionQuotaExceeded' || error.status === 429 || error.status >= 500;
  }
  return false;
}

function isQuotaExceededError(error: unknown): boolean {
  return error instanceof BackendError && (error.code === 'sessionQuotaExceeded' || error.status === 429);
}

function formatStreamError(error: unknown): { message: string; failureCode?: string } {
  const device = renderBackendErrorText(error);
  if (device) {
    const code = error instanceof BackendError ? (error.failureCode ?? undefined) : undefined;
    return { message: `${device}。可以在顶栏改用别的渲染设备。`, ...(code ? { failureCode: code } : {}) };
  }
  if (error instanceof BackendError) {
    const code = error.failureCode ?? undefined;
    const known = knownRenderFailureText(code);
    if (known) return { message: `试样失败：${known}`, ...(code ? { failureCode: code } : {}) };
    return { message: `试样失败：${error.message}`, ...(code ? { failureCode: code } : {}) };
  }
  return { message: `试样失败：${errorText(error)}` };
}

/**
 * 样式库连续流控制器：与工程 GpuPreviewController 共享桌面操作串行队列，
 * 独占同一条连续流配额；在样式库内切换模板、编辑草稿参数、切换样本/目标时原地热替换同一 Worker。
 */
export class WorkshopStreamController {
  readonly state$ = new ObservableValue<WorkshopStreamViewState>({ status: 'idle' });
  private stream: GpuPreviewStreamState | undefined;
  private streamKey: string | undefined;
  private streamApi: PreviewStreamApi | undefined;
  private wantTarget: WorkshopStreamTarget | undefined;
  private wantPlayback: GpuPlaybackState | undefined;
  private sentPlayback: GpuPlaybackState | undefined;
  private enabled = false;
  private disposed = false;
  private running = false;
  private blocked = false;
  private quarantined = false;
  private attached = false;
  private canvasWait: AbortController | undefined;
  private needsRecreate = false;
  private needsReconcile = false;
  private readonly frameNotifications = new FrameNotifications();
  private replacement: InputReplacement | undefined;
  private sentControlSeq: number | undefined;
  private readonly pausedRetry = new PausedFrameRetry(() => this.pump());
  private readonly unsubscribe: () => void;

  constructor(
    private readonly client: MakoClient,
    private readonly size: PreviewSize,
    private readonly bridge: DesktopPreviewBridge,
  ) {
    this.unsubscribe = bridge.onPreviewState(event => this.onPreviewState(event));
  }

  private onPreviewState(event: DesktopPreviewEvent): void {
    if (this.disposed) return;
    const current = this.stream;
    if (
      event.streamId !== undefined &&
      (!current ||
        event.streamId !== current.streamId ||
        event.producerEpoch !== current.producerEpoch ||
        event.inputGeneration !== current.inputGeneration)
    ) {
      if (this.attached) this.replacement?.remember(event);
      return;
    }
    if (event.type === 'failed') {
      this.pausedRetry.clear();
      this.blocked = true;
      this.needsRecreate = true;
      this.needsReconcile = true;
      const message = knownRenderFailureText(event.code) ?? event.code ?? '试样连续预览失败';
      const { diagnostics: _old, failureCode: _failureCode, ...previous } = this.state$.get();
      this.state$.set({
        ...previous,
        status: 'error',
        error: `试样失败：${message}`,
        ...(event.code ? { failureCode: event.code } : {}),
        ...(event.diagnostics ? { diagnostics: event.diagnostics } : {}),
      });
      return;
    }
    if (this.blocked) return;
    this.pausedRetry.observe(event);
    const view = this.state$.get();
    if (event.type !== 'drawn') {
      if (event.diagnostics && !sameDiagnostics(view.diagnostics, event.diagnostics)) {
        this.state$.set({ ...view, diagnostics: event.diagnostics });
      }
      return;
    }
    if (
      this.attached &&
      current &&
      this.streamKey === this.wantTarget?.key &&
      event.streamId === current.streamId &&
      event.producerEpoch === current.producerEpoch &&
      event.inputGeneration === current.inputGeneration &&
      event.timelineResetId === this.wantPlayback?.timelineResetId &&
      event.timeUs !== undefined &&
      this.frameNotifications.shouldPublish(event, view, this.wantPlayback?.mode === 'playing')
    ) {
      const rev = this.wantTarget?.revision;
      this.state$.set({
        status: 'ready',
        api: current.api,
        transport: current.transport,
        frameTimeUs: event.timeUs,
        ...(rev ? { revision: rev } : {}),
        ...(event.diagnostics ? { diagnostics: event.diagnostics } : {}),
      });
    }
  }

  /** 更新目标来源与播放状态；相同 key 的目标不会触发流重建或替换。 */
  set(target: WorkshopStreamTarget | undefined, playback: GpuPlaybackState | undefined): void {
    if (this.disposed) return;
    const targetChanged = target?.key !== this.wantTarget?.key || target?.api !== this.wantTarget?.api;
    if (targetChanged || !target) this.canvasWait?.abort();
    if (targetChanged || playback !== this.wantPlayback) this.pausedRetry.clear();
    this.wantTarget = target;
    this.wantPlayback = playback;
    if (targetChanged && this.blocked && !this.quarantined) {
      this.blocked = false;
      this.sentPlayback = undefined;
    }
    if (!target && this.state$.get().status !== 'idle') {
      this.state$.set({ status: 'idle' });
    }
    this.pump();
  }

  /** 仅更新播放状态（seek / play / pause / loop 回绕），直接下发 IPC 不重建流。 */
  setPlayback(playback: GpuPlaybackState): void {
    if (this.disposed) return;
    this.pausedRetry.clear();
    this.wantPlayback = playback;
    this.replacement?.forward();
    this.pump();
  }

  setEnabled(value: boolean): void {
    if (this.disposed || this.enabled === value) return;
    this.enabled = value;
    this.pausedRetry.clear();
    if (!value) this.canvasWait?.abort();
    this.sentPlayback = undefined;
    this.pump();
  }

  retry(): void {
    if (this.disposed || this.quarantined) return;
    this.blocked = false;
    this.pausedRetry.clear();
    this.sentPlayback = undefined;
    this.pump();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.pausedRetry.clear();
    this.canvasWait?.abort();
    this.unsubscribe();
    this.pump();
  }

  private pump(): void {
    if (this.running) return;
    this.running = true;
    void enqueueDesktopPreviewOperation(() => this.run());
  }

  private async detachIfAttached(): Promise<void> {
    if (!this.attached) return;
    this.pausedRetry.clear();
    await this.bridge.detachPreview();
    this.attached = false;
  }

  private async closeSingleStream(streamId: string, expectedRevision: string): Promise<void> {
    try {
      await this.client.gpuPreview.close(streamId, expectedRevision);
      return;
    } catch (error) {
      if (error instanceof BackendError && error.code === 'sessionNotFound') return;
      if (error instanceof BackendError && error.failureCode && QUARANTINED_FAILURE_CODES.has(error.failureCode)) {
        throw error;
      }
      if (error instanceof BackendError && error.code === 'revisionConflict') {
        let latest: GpuPreviewStreamState;
        try {
          latest = await this.client.gpuPreview.read(streamId);
        } catch (readError) {
          if (readError instanceof BackendError && readError.code === 'sessionNotFound') return;
          throw readError;
        }
        if (latest.quarantined) {
          throw new BackendError(503, {
            code: 'previewUnavailable',
            message: 'GPU 预览已进入故障隔离，请重启应用后重试。',
            ...(latest.failureCode ? { failureCode: latest.failureCode } : {}),
            protocolVersion: '1',
          });
        }
        try {
          await this.client.gpuPreview.close(latest.streamId, latest.streamRevision);
          return;
        } catch (retryError) {
          if (retryError instanceof BackendError && retryError.code === 'sessionNotFound') return;
          throw retryError;
        }
      }
      throw error;
    }
  }

  private async close(): Promise<void> {
    const current = this.stream;
    await this.detachIfAttached();
    if (!current) return;
    try {
      await this.closeSingleStream(current.streamId, current.streamRevision);
    } finally {
      this.stream = undefined;
      this.streamKey = undefined;
      this.streamApi = undefined;
      this.sentPlayback = undefined;
    }
  }

  private async reconcileAuthority(): Promise<{ hadStreams: boolean }> {
    const listFn = this.client.gpuPreview.list;
    if (!listFn) {
      const hadLocal = Boolean(this.stream);
      await this.close();
      return { hadStreams: hadLocal };
    }
    const { streams } = await listFn();
    const quarantined = streams.find((item) => item.quarantined === true);
    if (quarantined) {
      await this.detachIfAttached();
      this.stream = undefined;
      this.streamKey = undefined;
      this.streamApi = undefined;
      this.sentPlayback = undefined;
      throw new BackendError(503, {
        code: 'previewUnavailable',
        message: 'GPU 预览已进入故障隔离，请重启应用后重试。',
        ...(quarantined.failureCode ? { failureCode: quarantined.failureCode } : {}),
        protocolVersion: '1',
      });
    }
    await this.detachIfAttached();
    for (const item of streams) {
      await this.closeSingleStream(item.streamId, item.streamRevision);
    }
    this.stream = undefined;
    this.streamKey = undefined;
    this.streamApi = undefined;
    this.sentPlayback = undefined;
    return { hadStreams: streams.length > 0 };
  }

  private async run(): Promise<void> {
    let autoRecovered = false;
    try {
      for (;;) {
        try {
          for (;;) {
            if (this.quarantined) return;
            if (this.disposed || !this.enabled || !this.wantTarget) {
              if (this.needsReconcile) {
                await this.reconcileAuthority();
                this.needsReconcile = false;
                this.needsRecreate = false;
              } else {
                await this.close();
                this.needsRecreate = false;
              }
              if (!this.disposed && this.enabled && this.wantTarget) continue;
              return;
            }
            if (this.needsReconcile) {
              await this.reconcileAuthority();
              this.needsReconcile = false;
              this.needsRecreate = false;
            } else if (this.needsRecreate) {
              await this.close();
              this.needsRecreate = false;
            }
            const target = this.wantTarget;
            const playback = this.wantPlayback;
            if (!target || !playback || this.blocked) return;

            // 渲染设备 API 变了（vulkan <-> cpu）需要重建流；同 API 下换模板/草稿/样本/目标原地热替换同一 Worker！
            if (this.stream && this.streamApi !== target.api) {
              await this.close();
              if (this.disposed || !this.enabled || this.wantTarget !== target) continue;
            }

            const body = target.payload.kind === 'template'
              ? { templateSource: target.payload.templateSource }
              : { source: target.payload.source };
            if (!this.stream) {
              const { diagnostics: _old, error: _error, failureCode: _failureCode, ...prev } = this.state$.get();
              this.state$.set({ ...prev, status: 'loading', api: target.api });
              const consumerId = await this.bridge.consumerId();
              if (this.disposed || !this.enabled || this.wantTarget !== target) continue;
              this.stream = await this.client.gpuPreview.create({
                ...body,
                size: this.size,
                alphaMode: 'opaque',
                api: target.api,
                consumerId,
              });
              this.streamKey = target.key;
              this.streamApi = target.api;
              this.sentPlayback = undefined;
            } else if (this.streamKey !== target.key) {
              // 同尺寸换模板/草稿走 In-Place 热更新：不提前 detach，若后端返回新池代次再回退重连。
              const prevStream = this.stream;
              const pending = this.replacement = new InputReplacement(prevStream, this.bridge, this.sentPlayback,
                () => this.attached && this.sentPlayback && this.enabled && !this.disposed && !this.blocked
                  && !this.needsReconcile && !this.quarantined && this.wantTarget === target ? this.wantPlayback : undefined);
              try {
                this.stream = await pending.finish(this.client.gpuPreview.replaceInput(prevStream.streamId, {
                  expectedStreamRevision: prevStream.streamRevision,
                  ...body,
                }));
              } finally {
                this.replacement = undefined;
              }
              const nextStream = this.stream;
              this.streamKey = target.key;
              const hotKept = this.attached
                && nextStream.streamId === prevStream.streamId
                && nextStream.producerEpoch === prevStream.producerEpoch
                && nextStream.poolGeneration === prevStream.poolGeneration;
              if (!hotKept) {
                this.sentPlayback = undefined;
                await this.detachIfAttached();
              } else if (!this.blocked && this.enabled && !this.disposed) {
                const latest = this.wantPlayback;
                this.sentPlayback = this.sentPlayback && latest && nextStream.inputGeneration !== prevStream.inputGeneration
                  && pending.canReuse(latest) ? latest : undefined;
                if (latest && this.wantTarget === target) {
                  this.sentControlSeq = pending.controlSeq ?? this.sentControlSeq;
                  this.pausedRetry.watch(nextStream, latest, this.sentPlayback ? this.sentControlSeq : undefined);
                }
                const early = pending.confirmed(nextStream);
                if (early && this.wantTarget?.key === target.key && this.wantTarget.api === target.api) this.onPreviewState(early);
                else if (early?.type === 'failed') this.needsReconcile = true;
              }
            }

            const stream = this.stream;
            if (this.disposed || !this.enabled || this.blocked || this.wantTarget !== target || this.streamKey !== target.key) {
              continue;
            }

            if (!this.attached) {
              const waiting = this.canvasWait = new AbortController();
              this.state$.set({ ...this.state$.get(), api: stream.api, transport: stream.transport });
              await waitForDesktopPreviewCanvas(stream, waiting.signal);
              this.canvasWait = undefined;
              if (waiting.signal.aborted || this.disposed || !this.enabled || this.blocked || this.wantTarget !== target) continue;
              await this.bridge.attachPreview(stream.streamId, stream.inputGeneration);
              this.attached = true;
            }

            const latestPlayback = this.wantPlayback;
            if (this.disposed || !this.enabled || this.blocked || this.wantTarget !== target || !latestPlayback) continue;
            if (this.sentPlayback === latestPlayback && !this.pausedRetry.due) return;
            if (this.pausedRetry.due) {
              this.pausedRetry.clear();
              this.state$.set({ ...this.state$.get(), status: 'loading' });
            }
            this.sentControlSeq = (await this.bridge.setPlaybackState(freshPlayback(latestPlayback))).controlSeq;
            this.sentPlayback = latestPlayback;
          }
        } catch (error) {
          this.pausedRetry.clear();
          if (error instanceof BackendError && error.failureCode && QUARANTINED_FAILURE_CODES.has(error.failureCode)) {
            this.blocked = true;
            this.quarantined = true;
            this.needsRecreate = false;
            this.needsReconcile = false;
            this.state$.set({
              ...this.state$.get(),
              status: 'error',
              error: `GPU 预览已进入故障隔离（${error.failureCode}），请重启应用后重试。`,
              failureCode: error.failureCode,
            });
            return;
          }
          if (!this.disposed && this.enabled && !autoRecovered && isAuthorityAmbiguousError(error)) {
            autoRecovered = true;
            try {
              const { hadStreams } = await this.reconcileAuthority();
              this.needsReconcile = false;
              this.needsRecreate = false;
              if (!(isQuotaExceededError(error) && !hadStreams)) continue;
            } catch (reconcileError) {
              if (
                reconcileError instanceof BackendError &&
                reconcileError.failureCode &&
                QUARANTINED_FAILURE_CODES.has(reconcileError.failureCode)
              ) {
                this.blocked = true;
                this.quarantined = true;
                this.needsRecreate = false;
                this.needsReconcile = false;
                this.state$.set({
                  ...this.state$.get(),
                  status: 'error',
                  error: `GPU 预览已进入故障隔离（${reconcileError.failureCode}），请重启应用后重试。`,
                  failureCode: reconcileError.failureCode,
                });
                return;
              }
            }
          }
          this.blocked = true;
          this.needsRecreate = true;
          this.needsReconcile = true;
          const formatted = formatStreamError(error);
          this.state$.set({
            ...this.state$.get(),
            status: 'error',
            error: formatted.message,
            ...(formatted.failureCode ? { failureCode: formatted.failureCode } : {}),
          });
          if (this.disposed || !this.enabled || !this.wantTarget) {
            try {
              await this.reconcileAuthority();
              this.needsReconcile = false;
              this.needsRecreate = false;
            } catch {
              // 保留错误状态，租约回收作为最终兜底。
            }
          }
          return;
        }
      }
    } finally {
      this.running = false;
    }
  }
}
