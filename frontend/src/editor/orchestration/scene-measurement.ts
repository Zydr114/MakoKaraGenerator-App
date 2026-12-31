// 同帧测量（W4 设计 §13.6、§13.8）：编排页画布的叠加层和布局参考模式用。
// 只保留最新想测的一次，取消旧请求后串行发送（后端每个客户端同时只能有一个测量）；结果带着它的请求，
// 由页面按修订与时刻判断是否和当前画面对得上。失败时保留上一份结果并写明原因：名额用完（429）最多按 1、2、4 秒退避重试，
// 修订过期（409）等下一次请求，不当作错误。不依赖 React。

import { BackendError, ObservableValue, type MakoClient } from '../../client';
import type { RenderBackend, Revision, SceneMeasurement, SceneMeasurementMode } from '../../protocol';
import { toMicros } from '../model/time';

export const SCENE_MEASUREMENT = 'orchestration.measurements.scene-measurement-v1';
export const TIME_GEOMETRY = 'orchestration.measurements.time-geometry-v1';
const QUOTA_RETRY_MS = [1_000, 2_000, 4_000];
const SETTLE_MS = 300;

export interface MeasurementWant {
  mode: SceneMeasurementMode;
  revision: Revision;
  /** time 模式的时刻（微秒）；layout 模式是 null。 */
  timeUs: number | null;
  /** 输出 PNG 的尺寸（不超过 1280×720）；几何总是画布坐标。 */
  width: number;
  height: number;
}

export interface MeasurementResult {
  want: MeasurementWant;
  measurement: SceneMeasurement;
  /** layout 模式：PNG 的 object URL，画布显示它。 */
  imageUrl?: string;
}

export interface SceneMeasurementViewState {
  status: 'idle' | 'measuring' | 'ready' | 'error';
  /** 最近一次成功的测量。 */
  result?: MeasurementResult;
  error?: string;
}

export function sameWant(a: MeasurementWant, b: MeasurementWant): boolean {
  return a.mode === b.mode && a.revision === b.revision && a.timeUs === b.timeUs && a.width === b.width && a.height === b.height;
}

/** 失败原因（§13.6）。 */
export function measurementFailureText(error: unknown): string {
  if (error instanceof BackendError) {
    const code = error.failureCode;
    if (code && /^[A-Za-z0-9_]{1,80}$/.test(code)) {
      const message = code === 'SceneMeasurementDeadlineExceeded' ? '画面测量超过 20 秒，请稍后重试。'
        : code === 'SceneMeasurementImageBudgetExceeded' ? '布局参考图过大，请简化背景后重试。'
        : code === 'SceneMeasurementBudgetExceeded' ? '画面测量数据超出上限，请减少元素或简化工程。'
        : code === 'WorkerRuntimeDiagnosticError' ? '效果运行出错，请检查预览诊断。'
        : code === 'SceneMeasurementWorkerFailed' ? '画面测量进程未能完成，请重试。'
        : code === 'PackageBackendUnsupported' ? '此工程的效果包需要 GPU 才能测量，请在顶栏选择 GPU。'
        : code.startsWith('RenderBackend') ? '画面测量设备不可用，请检查渲染设备。'
        : error.message;
      return `${message}（${code}）`;
    }
    if (error.status === 413) return '画面太复杂，不能测量。';
    if (error.status === 429) return '测量请求太多，稍后再试。';
    if (error.code === 'taskUnavailable' || error.status === 503) return '画面测量暂时不可用。';
    return `测量失败：${error.message}`;
  }
  return `测量失败：${error instanceof Error ? error.message : String(error)}`;
}

function pngBlob(base64: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: 'image/png' });
}

function waitForRetry(delayMs: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener('abort', finish, { once: true });
  });
}

export class SceneMeasurementController {
  readonly state$ = new ObservableValue<SceneMeasurementViewState>({ status: 'idle' });
  private want: MeasurementWant | undefined;
  private tracked: { want: MeasurementWant; since: number; sent: boolean } | undefined;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  private active: { want: MeasurementWant; abort: AbortController } | undefined;
  private running = false;
  private disposed = false;
  private readonly renderBackend: RenderBackend | undefined;
  private readonly timeGeometry: boolean;

  constructor(
    private readonly client: MakoClient,
    private readonly projectSessionId: string,
    /** 设备变化时由画布重建控制器，避免复用另一台设备的测量结果。 */
    options?: { renderBackend?: RenderBackend | undefined; timeGeometry?: boolean },
  ) {
    this.renderBackend = options?.renderBackend;
    this.timeGeometry = !!options?.timeGeometry;
  }

  get state(): SceneMeasurementViewState {
    return this.state$.get();
  }

  private cancelSettle(): void {
    clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
  }

  /** 播放或拖动开始即取消旧任务，不等下一个时刻稳定。显式重试也必须仍是当前请求。 */
  track(want: MeasurementWant | undefined, now: number, retry = false): void {
    if (this.disposed) return;
    if (!want || !this.tracked || !sameWant(this.tracked.want, want)) {
      this.cancelSettle();
      this.want = undefined;
      this.active?.abort.abort();
      if (this.state.status === 'measuring' || this.state.status === 'error')
        this.patch({ status: this.state.result ? 'ready' : 'idle', error: undefined });
      this.tracked = want ? { want, since: now, sent: false } : undefined;
    }
    const tracked = this.tracked;
    if (!tracked || (tracked.sent && !(retry && this.state.status === 'error'))) return;
    const remaining = SETTLE_MS - (now - tracked.since);
    if (tracked.want.mode === 'time' && remaining > 0) {
      this.settleTimer ??= setTimeout(() => {
        this.settleTimer = undefined;
        this.track(tracked.want, performance.now());
      }, Math.ceil(remaining));
      return;
    }
    this.cancelSettle();
    tracked.sent = true;
    this.measure(tracked.want);
  }

  /** 取消不同的在途请求，只处理最新的一次。与上次成功的结果相同时不再测。 */
  measure(want: MeasurementWant): void {
    if (this.disposed) return;
    const active = this.active;
    if (active && !active.abort.signal.aborted && sameWant(active.want, want)) return;
    this.want = want;
    active?.abort.abort();
    if (!this.running) void this.pump();
  }

  private async pump(): Promise<void> {
    this.running = true;
    try {
      while (this.want && !this.disposed) {
        const want = this.want;
        this.want = undefined;
        const { result, status } = this.state;
        if (result && status !== 'error' && sameWant(result.want, want)) {
          if (status !== 'ready') this.patch({ status: 'ready' });
          continue;
        }
        const abort = new AbortController();
        this.active = { want, abort };
        this.patch({ status: 'measuring', error: undefined });
        await this.run(want, abort.signal);
        this.active = undefined;
      }
    } finally {
      this.active = undefined;
      this.running = false;
    }
  }

  private async run(want: MeasurementWant, signal: AbortSignal): Promise<void> {
    let width = want.width, height = want.height;
    let quotaRetries = 0;
    while (!signal.aborted) {
      try {
        const response = await this.client.projects.measureScene(this.projectSessionId, {
          expectedRevision: want.revision,
          mode: want.mode,
          timeUs: want.mode === 'time' && want.timeUs !== null ? toMicros(want.timeUs) : null,
          width, height,
          alphaMode: 'opaque',
          ...(this.timeGeometry && want.mode === 'time' ? { geometryOnly: true } : {}),
          ...(this.renderBackend ? { renderBackend: this.renderBackend } : {}),
        }, signal);
        if (signal.aborted) return;
        let imageUrl: string | undefined;
        if (want.mode === 'layout') {
          if (!response.measurement.png) throw new Error('布局参考图缺失。');
          imageUrl = URL.createObjectURL(pngBlob(response.measurement.png));
        }
        const previous = this.state.result?.imageUrl;
        this.patch({ status: 'ready', result: { want, measurement: response.measurement, ...(imageUrl ? { imageUrl } : {}) }, error: undefined });
        if (previous) URL.revokeObjectURL(previous);
        return;
      } catch (error) {
        if (signal.aborted) return;
        // 仅对后端明确识别的图片超限降一次分辨率。几何使用原画布坐标，缓存键保持原始请求。
        if (want.mode === 'layout' && width === want.width && width >= 2 && height >= 2 &&
            error instanceof BackendError && error.status === 413 && error.failureCode === 'SceneMeasurementImageBudgetExceeded') {
          width = Math.floor(width / 2);
          height = Math.floor(height / 2);
          continue;
        }
        const delay = QUOTA_RETRY_MS[quotaRetries];
        if (error instanceof BackendError && error.status === 429 && delay !== undefined) {
          quotaRetries++;
          await waitForRetry(delay, signal);
          continue;
        }
        if (error instanceof BackendError && error.status === 409 && error.code === 'revisionConflict') {
          this.patch({ status: this.state.result ? 'ready' : 'idle' });
        } else {
          this.patch({ status: 'error', error: measurementFailureText(error) });
        }
        return;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelSettle();
    this.want = undefined;
    this.active?.abort.abort();
    const url = this.state.result?.imageUrl;
    if (url) URL.revokeObjectURL(url);
  }

  private patch(partial: { [K in keyof SceneMeasurementViewState]?: SceneMeasurementViewState[K] | undefined }): void {
    if (this.disposed) return;
    const next: Record<string, unknown> = { ...this.state$.get() };
    for (const [key, value] of Object.entries(partial)) {
      if (value === undefined) delete next[key];
      else next[key] = value;
    }
    this.state$.set(next as unknown as SceneMeasurementViewState);
  }
}
