// MakoClient 门面（设计 §3.9）：按领域暴露方法，内部组合 transport／session／事件流／命令队列／任务等待。
// API 方法只覆盖规范中已实现的路由；没有的能力不在客户端里假装存在。
//
// 一次“连接”绑定一个 Server 进程（hostInstanceId）。Server 重启后旧身份全部失效：
// 状态变为 hostRestarted、清空队列并发出 reset，由页面调用 reinitialize() 重新取启动信息并登记。

import type { AuthorPackageConfigurationInput, AuthorSourceInspectionResponse } from '../protocol/author-source-inspection';
import type {
  AuthorPackageFileReplacementInspection,
  AuthorPackageFileReplacementInspectionInput,
  AuthorPackageFilesInput,
  AuthorPackageFilesResponse,
} from '../protocol/author-package-files';
import type { AuthorDraftClaimResponse, AuthorSourceRevisionsResponse, ProfileAuthorDraftListResponse } from '../protocol/author-history';
import type { GpuPreviewCreateInput, GpuPreviewReplaceInput, GpuPreviewStreamListResponse, GpuPreviewStreamState } from '../protocol';
import type { AudioExportPlan, AudioMatrix, AudioModelsResponse, AudioModelState, MdxModel } from '../protocol';

import {
  DIRECTORY_PAGE_MAX,
  LYRIC_WINDOW_MAX_LIMIT,
  TEMPLATE_LIST_MAX_LIMIT,
  WAVEFORM_WINDOW_MAX_BUCKETS,
  assertSafeJsonInteger,
  decodePeakWindow,
  nextSequence,
  type AnalysisCapabilities,
  type AssetResponse,
  type BackendCapabilities,
  type BackendEvent,
  type ClientStateResponse,
  type ClosePreviewInput,
  type CloseProjectInput,
  type CreatePreviewInput,
  type PresetApplicationPreviewInput,
  type PreviewFrameInspectionResponse,
  type TemplatePreviewInput,
  type CreateProjectSessionInput,
  type EditableLyricLine,
  type ExportCapabilities,
  type ExportJobInput,
  type ExportResultReport,
  type FileAccess,
  type FileHandleInput,
  type FileHandleResponse,
  type FileRootsResponse,
  type JobDiagnosticsPage,
  type JobResponse,
  type LyricBranchesPage,
  type LyricTimingTarget,
  type LyricWindowPage,
  type LyricsExportInput,
  type LyricsExportPlan,
  type LyricsExportPlanInput,
  type LyricsExportResponse,
  type LyricsImportPlan,
  type LyricsImportPlanInput,
  type LyricsLinesResponse,
  type BackendDiagnostic,
  type Micros,
  type OpenProjectInput,
  type PerformersReadModel,
  type StyleExpressionEvaluateRequest,
  type StyleExpressionEvaluateResponse,
  type PreviewAlphaMode,
  type PreviewDiagnosticsPage,
  type PreviewFrameAcceptedResponse,
  type PreviewFrameMetadata,
  type PreviewFrameRequestInput,
  type PreviewRenderBackendInput,
  type PreviewRuntimeInfo,
  type PreviewSessionResponse,
  type PreviewSourceRevision,
  type PreviewSessionStateResponse,
  type PreviewSize,
  type CollaborationResponse,
  type ReviewChangeRequest,
  type McpCreateGrantRequest,
  type McpCreateGrantResponse,
  type McpPauseRequest,
  type McpUserResponseRequest,
  type McpStatusResponse,
  type ProjectCommand,
  type ProjectCommandRequest,
  type ProjectCommandResponse,
  type ProjectDirectoryEntriesResponse,
  type ProjectDirectoryEntry,
  type ProjectHistoryResponse,
  type ProjectPathGrantResponse,
  type ProjectResource,
  type ProjectResourcesResponse,
  type ProjectSessionSummary,
  type ProjectSettings,
  type ProjectPresetApplicationsResponse,
  type ProjectPresetApplicationRecipesResponse,
  type ProjectPresetApplicationSnapshotResponse,
  type ProjectGeometryReferenceResponse,
  type ProjectLineLocalTransformResponse,
  type ProjectLinePresentationResponse,
  type ProjectOrchestrationResponse,
  type ProjectStyleResponse,
  type ProjectColorsResponse,
  type RecentProjectOpenGrantRequest,
  type RecentProjectsResponse,
  type RecoverProjectInput,
  type RecoveryCandidatesResponse,
  type StyleTarget,
  type EffectPackageInspectInput,
  type EffectPackageInspectResponse,
  type AuthorAdoptResponse,
  type AuthorCompilation,
  type AuthorDraft,
  type AuthorDraftConfigurationInput,
  type AuthorDraftCreateInput,
  type AuthorDraftDeleteResponse,
  type AuthorDraftListResponse,
  type AuthorDraftSampleSelection,
  type AuthorDraftSourcesResponse,
  type AuthorSourceFile,
  type AuthorSourceRevisionResponse,
  type AuthorValidationInput,
  type ScriptConfigurationCommand,
  type ScriptConfigurationCommandResponse,
  type ScriptConfigurationDetailResponse,
  type ScriptConfigurationListResponse,
  type FontInspectInput,
  type FontInspectResponse,
  type FontListResponse,
  type ProjectResolvedStyleResponse,
  type ResolvedStyleQuery,
  type TemplateArchiveExportResponse,
  type TemplateDetailResponse,
  type TemplateFullDetailResponse,
  type TemplateImportPreflightResponse,
  type TemplateImportResponse,
  type TemplatePreviewOptionsResponse,
  type TemplatePreviewSource,
  type TemplateLibrariesResponse,
  type TemplateLibraryCommand,
  type TemplateLibraryCommandResponse,
  type TemplateLibraryId,
  type TemplateListResponse,
  type TemplateSummary,
  type ProjectWaveform,
  type RenderBackend,
  type RenderBackendsResponse,
  type ReplacePreviewInput,
  type PreviewSource,
  type SceneMeasurementRequest,
  type SceneMeasurementResponse,
  type Revision,
  type SaveProjectInput,
  type Sequence,
  type ValidationCapabilities,
  type ValidationDiagnostic,
  type ValidationJobInput,
  type ValidationReport,
  type WaveformWindow,
} from '../protocol';
import {
  fetchBinary,
  inferContentType,
  preflightUpload,
  sha256Hex,
  type BinaryResult,
  type FetchBinaryOptions,
} from './binary';
import type { BootstrapInfo, BootstrapProvider } from './bootstrap';
import { ReceiptFactory, ServerClock, toMetadata, type Receipt } from './clock';
import { ProjectCommandQueue } from './command-queue';
import {
  BackendError,
  ConnectionUnavailableError,
  NetworkError,
  OutcomeUnknownError,
  PreviewFailedError,
  isAbortError,
} from './errors';
import { EventStream, type EventStreamLog, type EventStreamStatus } from './event-stream';
import { MemoryIdentityStore, WebStorageIdentityStore, type IdentityStore } from './identity-store';
import { JobWatcher, type WaitForJobOptions } from './job-watcher';
import { Emitter, ObservableValue, type Unsubscribe } from './observable';
import { MAX_READ_RETRIES, RECEIPT_RETRY_MARGIN_MS, decideRetry, retryDelayMs } from './retry';
import { ClientSession, type SessionSnapshot } from './session';
import { HttpTransport, type ExchangeObserver, type TransportRequest, type TransportResponse } from './transport';

export interface MakoSnapshot extends SessionSnapshot {
  baseUrl?: string;
  /** 服务端时间 − 本地时间（毫秒）。 */
  serverOffsetMs: number;
  events: { status: EventStreamStatus; cursor?: string; reconnects: number; received: number };
  productVersion?: string;
}

export interface MakoClientEvents extends Record<string, unknown> {
  /** SSE 业务事件（只是提示）。 */
  event: BackendEvent;
  /** 事件流连接日志：连接、断开、重连、resync。 */
  'stream-log': EventStreamLog;
  /** 事件流缺口后已重新读取 client state；订阅者应重读自己关心的权威状态。 */
  resync: { reason: string; state: ClientStateResponse };
  /** 旧连接身份全部作废（主机重启或重新初始化），页面应丢弃所有工程／预览／任务 ID。 */
  reset: { reason: string };
  log: string;
}

export interface BrowserEnvironment {
  onVisible?: (callback: () => void) => Unsubscribe;
  onPageHide?: (callback: () => void) => Unsubscribe;
  onPageShow?: (callback: (persisted: boolean) => void) => Unsubscribe;
}

export interface MakoClientOptions {
  /** 默认：有 sessionStorage 时用它，否则内存。 */
  identityStore?: IdentityStore;
  fetch?: typeof fetch;
  /** 每次 HTTP 往返（已打码）的观察者，供控制台和测试留档使用。 */
  onExchange?: ExchangeObserver;
  /** 默认在浏览器中自动接 visibilitychange／pagehide／pageshow；传 null 关闭。 */
  environment?: BrowserEnvironment | null;
  jobPollIntervalMs?: number;
  previewPollIntervalMs?: number;
  /** 事件流空闲判死时间，默认 45 秒。 */
  eventIdleTimeoutMs?: number;
}

interface Connection {
  signal: AbortSignal;
  initialized: boolean;
  probing: Promise<void> | undefined;
  lastProbeAt: number;
  bootstrap: BootstrapInfo;
  transport: HttpTransport;
  session: ClientSession;
  clock: ServerClock;
  receipts: ReceiptFactory;
  events: EventStream;
  capabilities: BackendCapabilities | undefined;
  disposers: Unsubscribe[];
}

export interface ExportPreviewResult {
  blob: Blob;
  sequence: number;
  frameIndex?: number;
  timeUs?: number;
}

function previewInteger(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name);
  if (raw === null || !/^\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

export interface StillFrameResult {
  frame: PreviewFrameMetadata;
  blob: Blob;
  sha256: string;
  verified: boolean;
  preview: PreviewSessionResponse;
}

function disconnectedSnapshot(state: SessionSnapshot['state'] = 'connecting', reason?: string): MakoSnapshot {
  return {
    state,
    heartbeat: 'idle',
    resumeCount: 0,
    serverOffsetMs: 0,
    events: { status: 'stopped', reconnects: 0, received: 0 },
    ...(reason ? { reason } : {}),
  };
}

const UNUSABLE_STATES = new Set(['needsRegistration', 'hostRestarted', 'failed', 'disposed']);

/**
 * 服务端要同步准备媒体的命令（换音频、设背景媒体）可能要几十秒，单次请求的超时放宽。
 * 超时后仍按回执重试（同一 requestId），由服务端去重。
 */
const SLOW_COMMAND_TIMEOUT_MS: Partial<Record<ProjectCommand['type'], number>> = {
  'audio.replaceAsset': 180_000,
  'composition.setBackgroundAsset': 180_000,
  'lyrics.importAsset': 120_000,
};

/**
 * 一次性静态帧（renderStill／候选试看／模板试样）同时最多几个。后端每个 client 默认只保留 4 个预览会话，
 * 关闭又是异步释放的，要给页面上长期开着的预览留位置。
 */
const MAX_TRANSIENT_PREVIEWS = 2;
/** 创建预览会话遇到 429 sessionQuotaExceeded 时的退避（毫秒）：等关闭中的会话释放，之后仍满就报给调用方。 */
const PREVIEW_QUOTA_RETRY_MS = [200, 400, 800, 1600, 3200];

export class MakoClient extends Emitter<MakoClientEvents> {
  readonly state$: ObservableValue<MakoSnapshot>;

  private readonly provider: BootstrapProvider;
  private readonly options: MakoClientOptions;
  private readonly identityStore: IdentityStore;
  private readonly queue: ProjectCommandQueue;
  private readonly jobWatcher: JobWatcher;
  private conn: Connection | undefined;
  private lifetime: AbortController | undefined;
  private environmentDisposers: Unsubscribe[] = [];
  private disposed = false;
  private initializing: Promise<void> | undefined;
  private transientPreviews = 0;
  private readonly transientWaiters: (() => void)[] = [];

  private constructor(provider: BootstrapProvider, options: MakoClientOptions) {
    super();
    this.provider = provider;
    this.options = options;
    this.identityStore = options.identityStore ?? defaultIdentityStore();
    this.state$ = new ObservableValue(disconnectedSnapshot());
    this.queue = new ProjectCommandQueue({
      readRevision: async (id) => (await this.projects.get(id)).projectRevision,
    });
    this.jobWatcher = new JobWatcher({
      getJob: (id, signal) => this.jobs.get(id, signal),
      onEvent: (handler) => this.on('event', handler),
      onResync: (handler) => this.on('resync', () => handler()),
      ...(options.jobPollIntervalMs !== undefined ? { pollIntervalMs: options.jobPollIntervalMs } : {}),
    });
    this.on('event', (event) => this.observeEvent(event));
  }

  /** 创建客户端但不连接；连接失败时页面仍能拿到对象显示状态并重试。 */
  static create(provider: BootstrapProvider, options: MakoClientOptions = {}): MakoClient {
    const client = new MakoClient(provider, options);
    client.attachEnvironment();
    return client;
  }

  static async connect(provider: BootstrapProvider, options: MakoClientOptions = {}): Promise<MakoClient> {
    const client = MakoClient.create(provider, options);
    try {
      await client.initialize();
      return client;
    } catch (error) {
      client.dispose();
      throw error;
    }
  }

  /**
   * 取启动信息 → health → resume 或新登记 → 读能力与 client state → 连接事件流。
   * 并发调用（例如自动重连与手动点击同时发生）共用同一次初始化，避免多登记一个 client。
   */
  initialize(): Promise<void> {
    return this.startConnection();
  }

  /** 主机重启或需要重新登记后由页面调用：丢弃旧身份，重新取启动信息并连接。 */
  reinitialize(reason = '重新初始化'): Promise<void> {
    return this.startConnection(reason);
  }

  /** needsRegistration：放弃旧身份，新登记一个 client。 */
  registerNew(): Promise<void> {
    return this.startConnection('重新登记', true);
  }

  private startConnection(reason?: string, registerNew = false): Promise<void> {
    if (this.disposed) return Promise.reject(new ConnectionUnavailableError('disposed'));
    if (this.initializing) return this.initializing;
    this.teardownConnection();
    const lifetime = new AbortController();
    this.lifetime = lifetime;
    // 先记录进行中的操作，再通知订阅者；同步触发的重连也复用本次初始化。
    this.initializing = Promise.resolve()
      .then(() => this.doInitialize(lifetime.signal, registerNew))
      .finally(() => { this.initializing = undefined; });
    this.state$.set(disconnectedSnapshot());
    if (reason) this.emit('reset', { reason });
    return this.initializing;
  }

  private async doInitialize(signal: AbortSignal, registerNew: boolean): Promise<void> {
    try {
      signal.throwIfAborted();
      const bootstrap = await this.provider.get(signal);
      signal.throwIfAborted();
      const conn = this.createConnection(bootstrap, signal);
      await (registerNew ? conn.session.registerNew() : conn.session.initialize());
      signal.throwIfAborted();
      await this.readCapabilities(conn);
      signal.throwIfAborted();
      const state = await this.readClientState(conn);
      signal.throwIfAborted();
      if (UNUSABLE_STATES.has(conn.session.state)) throw new ConnectionUnavailableError(conn.session.state);
      for (const summary of state.sessions) this.queue.observeRevision(summary.projectSessionId, summary.projectRevision);
      // 首次 SSE 响应头可能要等到心跳才送达。订阅已启动即可编辑，断线与退避由 events.status 表达。
      conn.events.start(state.eventCursor);
      signal.throwIfAborted();
      conn.initialized = true;
      this.refreshSnapshot(conn);
    } catch (error) {
      if (!signal.aborted) {
        const session = this.conn?.session.snapshot.get();
        const lost = session?.state === 'hostRestarted' || session?.state === 'needsRegistration';
        this.teardownConnection();
        this.state$.set(disconnectedSnapshot(lost ? session.state : 'failed', lost ? session.reason : describe(error)));
      }
      throw error;
    }
  }

  private createConnection(bootstrap: BootstrapInfo, signal: AbortSignal): Connection {
    const clock = new ServerClock();
    let session: ClientSession | undefined;
    const transport = new HttpTransport({
      baseUrl: bootstrap.baseUrl,
      authHeaders: (kind) => session?.authHeaders(kind) ?? {},
      ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
      ...(this.options.onExchange ? { observer: this.options.onExchange } : {}),
    });
    session = new ClientSession({
      bootstrap,
      transport,
      clock,
      store: this.identityStore,
      log: (message) => this.emit('log', message),
    });
    const conn: Connection = {
      signal,
      initialized: false,
      probing: undefined,
      lastProbeAt: Number.NEGATIVE_INFINITY,
      bootstrap,
      transport,
      session,
      clock,
      receipts: new ReceiptFactory(clock, () => session.identity.hostInstanceId, {
        maxWindowSeconds: () => conn.capabilities?.maxCommandRetryWindowSeconds,
      }),
      events: new EventStream({
        transport,
        session,
        onResync: (reason) => this.resync(conn, reason),
        ...(this.options.eventIdleTimeoutMs !== undefined ? { idleTimeoutMs: this.options.eventIdleTimeoutMs } : {}),
      }),
      capabilities: undefined,
      disposers: [],
    };
    this.conn = conn;
    conn.disposers.push(
      session.snapshot.subscribe(() => this.onSessionChange(conn)),
      conn.events.on('event', (event) => {
        this.refreshSnapshot(conn);
        this.emit('event', event);
      }),
      conn.events.on('log', (log) => {
        this.emit('stream-log', log);
        if (log.kind === 'backoff') void this.probeServer();
      }),
      conn.events.on('status', () => this.refreshSnapshot(conn)),
    );
    this.refreshSnapshot(conn);

    return conn;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const dispose of this.environmentDisposers) dispose();
    this.teardownConnection();
    this.state$.set(disconnectedSnapshot('disposed'));
  }

  // ── 连接与状态 ─────────────────────────────────────────

  async capabilities(refresh = false): Promise<BackendCapabilities> {
    const conn = this.requireConn();
    if (conn.capabilities && !refresh) return conn.capabilities;
    return this.readCapabilities(conn);
  }

  private async readCapabilities(conn: Connection): Promise<BackendCapabilities> {
    const { data } = await this.sendOnConnection<BackendCapabilities>(conn, {
      method: 'GET', path: '/api/v1/capabilities', auth: 'access', label: 'capabilities', signal: conn.signal,
    });
    conn.signal.throwIfAborted();
    conn.clock.observe(data.serverTimeUtc);
    conn.capabilities = data;
    this.refreshSnapshot(conn);
    return data;
  }

  /** 音频分析能力（规范 §12.1）：是否可用、音频格式与时长上限。 */
  async analysisCapabilities(): Promise<AnalysisCapabilities> {
    const { data } = await this.send<AnalysisCapabilities>({ method: 'GET', path: '/api/v1/analysis-capabilities', auth: 'access', label: 'analysisCapabilities' });
    return data;
  }

  /** 正式验证能力（规范 §10.1）：是否可用、每种输出最多验证几帧、画布上限。 */
  async validationCapabilities(): Promise<ValidationCapabilities> {
    const { data } = await this.send<ValidationCapabilities>({ method: 'GET', path: '/api/v1/validation-capabilities', auth: 'access', label: 'validationCapabilities' });
    return data;
  }

  /** 导出能力（规范 §11.1）：可用的格式与质量；限制字段省略表示部署没有施加。 */
  async exportCapabilities(): Promise<ExportCapabilities> {
    const { data } = await this.send<ExportCapabilities>({ method: 'GET', path: '/api/v1/export-capabilities', auth: 'access', label: 'exportCapabilities' });
    return data;
  }

  readonly audioModels = {
    list: async (): Promise<AudioModelsResponse> => {
      const { data } = await this.send<AudioModelsResponse>({ method: 'GET', path: '/api/v1/audio-models', auth: 'access', label: 'audioModels.list' });
      return data;
    },
    register: async (model: MdxModel): Promise<AudioModelState> => {
      const { data } = await this.send<AudioModelState>({ method: 'POST', path: '/api/v1/audio-models', json: model, auth: 'access', label: 'audioModels.register' });
      return data;
    },
    import: async (id: string, file: Blob, signal?: AbortSignal): Promise<AudioModelState> => {
      const { data } = await this.send<AudioModelState>({ method: 'POST', path: `/api/v1/audio-models/${enc(id)}/content`,
        body: file, contentType: 'application/octet-stream', auth: 'access', label: 'audioModels.import', timeoutMs: 1_800_000,
        ...(signal ? { signal } : {}) });
      return data;
    },
    download: async (id: string, signal?: AbortSignal): Promise<AudioModelState> => {
      const { data } = await this.send<AudioModelState>({ method: 'POST', path: `/api/v1/audio-models/${enc(id)}/download`,
        auth: 'access', label: 'audioModels.download', timeoutMs: 1_800_000, ...(signal ? { signal } : {}) });
      return data;
    },
  };

  async audioExportPlan(matrix: AudioMatrix, signal?: AbortSignal): Promise<AudioExportPlan> {
    const { data } = await this.send<AudioExportPlan>({ method: 'POST', path: '/api/v1/audio-export-plan', json: matrix,
      auth: 'access', label: 'audioExportPlan', ...(signal ? { signal } : {}) });
    return data;
  }

  /** 当前 profile 的恢复候选（规范 §8），没有分页。 */
  async recoveryCandidates(): Promise<RecoveryCandidatesResponse> {
    const { data } = await this.send<RecoveryCandidatesResponse>({ method: 'GET', path: '/api/v1/recovery-candidates', auth: 'access', label: 'recoveryCandidates' });
    return data;
  }

  async clientState(): Promise<ClientStateResponse> {
    return this.readClientState(this.requireConn());
  }

  private async readClientState(conn: Connection): Promise<ClientStateResponse> {
    const { clientId } = conn.session.identity;
    const { data } = await this.sendOnConnection<ClientStateResponse>(conn, {
      method: 'GET',
      path: `/api/v1/clients/${enc(clientId)}/state`,
      auth: 'access',
      label: 'clients.state',
      signal: conn.signal,
    });
    conn.signal.throwIfAborted();
    data.sessions.forEach(checkSummary);
    return data;
  }

  heartbeat(): Promise<void> {
    return this.requireConn().session.heartbeat();
  }

  resume(): Promise<void> {
    return this.requireConn().session.resume();
  }

  /** 调试：断开事件流并立即重连；传入游标可人为制造缺口。 */
  reconnectEvents(cursorOverride?: string): void {
    this.requireConn().events.reconnect(cursorOverride);
  }

  /** 调试：断开事件流并保持断开（保留游标），用于验证断线期间的事件能否用 Last-Event-ID 续接。 */
  disconnectEvents(): void {
    this.requireConn().events.stop();
  }

  /** 从最近游标重新连接事件流。 */
  connectEvents(): void {
    const conn = this.requireConn();
    if (conn.session.state === 'ready') conn.events.start(conn.events.cursor);
  }

  /**
   * 网络层连不上 Server 时核对启动信息。Server 重启后监听端口是随机的，旧地址直接不可达，
   * 永远等不到 401／409；因此重新向可信启动器取 bootstrap，地址或 hostInstanceId 变化即判定主机已重启
   * （后端交接 §3.4：不能只等待 hostRestarted）。启动信息暂时不可用（Server 正在重启）时保持现状。
   */
  probeServer(): Promise<void> {
    const conn = this.conn;
    if (!conn || conn.session.state === 'hostRestarted') return Promise.resolve();
    const now = Date.now();
    if (conn.probing || now - conn.lastProbeAt < 3000) return conn.probing ?? Promise.resolve();
    conn.lastProbeAt = now;
    conn.probing = (async () => {
      let latest: BootstrapInfo;
      try {
        latest = await this.provider.get(conn.signal);
      } catch (error) {
        if (!conn.signal.aborted) this.emit('log', `启动信息暂不可用：${describe(error)}`);
        return;
      }
      if (conn.signal.aborted) return;
      const knownHost = conn.session.snapshot.get().hostInstanceId;
      if (
        latest.baseUrl !== conn.bootstrap.baseUrl ||
        (latest.hostInstanceId !== undefined && knownHost !== undefined && latest.hostInstanceId !== knownHost)
      ) {
        conn.session.markHostRestarted(`Server 已重启（启动信息已变化：${latest.baseUrl}）`);
      }
    })().finally(() => {
      conn.probing = undefined;
    });
    return conn.probing;
  }

  get baseUrl(): string | undefined {
    return this.conn?.bootstrap.baseUrl;
  }

  // ── 资源 ──────────────────────────────────────────────

  readonly assets = {
    /**
     * 原始字节上传。文件名放在 ?fileName=（URLSearchParams 编码），中文名不写进请求头：
     * Fetch 的 Headers 只接受 ByteString（后端审查 F3）。回执放在请求头。
     */
    upload: async (
      file: Blob,
      options: { fileName: string; contentType?: string; signal?: AbortSignal },
    ): Promise<AssetResponse> => {
      const conn = this.requireConn();
      const capabilities = conn.capabilities ?? (await this.capabilities());
      const contentType = options.contentType ?? inferContentType(options.fileName, file.type, capabilities.assetMimeTypes);
      preflightUpload(file, options.fileName, contentType, capabilities);
      const receipt = conn.receipts.create('upload');
      const { data } = await this.send<AssetResponse>(
        {
          method: 'POST',
          path: '/api/v1/assets',
          query: { fileName: options.fileName },
          body: file,
          contentType,
          headers: {
            'X-Mako-Request-Id': receipt.requestId,
            'X-Mako-Host-Instance-Id': receipt.hostInstanceId,
            'X-Mako-Valid-Until-Utc': receipt.validUntilUtc,
          },
          auth: 'access',
          timeoutMs: 120_000,
          label: 'assets.upload',
          ...(options.signal ? { signal: options.signal } : {}),
        },
        receipt,
      );
      return data;
    },

    fetchContent: (assetId: string, options?: FetchBinaryOptions): Promise<BinaryResult> =>
      fetchBinary(this.sender, `/api/v1/assets/${enc(assetId)}/content`, options),

    /**
     * 歌词导入规划（规范 §6.12）：识别格式、编码与来源，返回报告和预览行。只读，不改任何工程，没有回执。
     * 解析失败也是 200，原因在 preparationError。
     */
    lyricsImportPlan: async (input: LyricsImportPlanInput, signal?: AbortSignal): Promise<LyricsImportPlan> => {
      const { data } = await this.send<LyricsImportPlan>({
        method: 'POST',
        path: '/api/v1/lyrics-import-plans',
        json: input,
        auth: 'access',
        label: 'assets.lyricsImportPlan',
        ...(signal ? { signal } : {}),
      });
      return data;
    },
  };

  // ── 工程 ──────────────────────────────────────────────

  private async readProject<T extends { projectRevision: Revision }>(projectSessionId: string, request: TransportRequest): Promise<T> {
    const observe = this.queue.revisionObserver(projectSessionId);
    const { data } = await this.send<T>(request);
    observe(data.projectRevision);
    return data;
  }

  readonly projects = {
    /** 同步新建，201 返回摘要（不是 202 job）。服务端会做真实音频准备，可能需要数十秒。 */
    create: async (input: CreateProjectSessionInput, signal?: AbortSignal): Promise<ProjectSessionSummary> => {
      assertSafeJsonInteger(input.composition?.outputDurationUs, 'composition.outputDurationUs');
      const receipt = this.requireConn().receipts.create('create');
      const { data } = await this.send<ProjectSessionSummary>(
        {
          method: 'POST',
          path: '/api/v1/project-sessions',
          json: { ...input, metadata: toMetadata(receipt) },
          auth: 'access',
          timeoutMs: 180_000,
          label: 'projects.create',
          ...(signal ? { signal } : {}),
        },
        receipt,
      );
      checkSummary(data);
      this.queue.observeRevision(data.projectSessionId, data.projectRevision);
      return data;
    },

    get: async (projectSessionId: string, signal?: AbortSignal): Promise<ProjectSessionSummary> => {
      const observe = this.queue.revisionObserver(projectSessionId);
      const { data } = await this.send<ProjectSessionSummary>({
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}`,
        auth: 'access',
        label: 'projects.get',
        ...(signal ? { signal } : {}),
      });
      checkSummary(data);
      observe(data.projectRevision);
      return data;
    },

    history: async (projectSessionId: string): Promise<ProjectHistoryResponse> => {
      return this.readProject<ProjectHistoryResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/history`,
        auth: 'access',
        label: 'projects.history',
      });
    },

    /** 读取一个来源的全部最小行／元素投影。没有来源列表入口，新建工程的主来源是 primary。 */
    lyrics: async (projectSessionId: string, branchId = 'primary'): Promise<LyricsLinesResponse> => {
      return this.readProject<LyricsLinesResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/lyrics/lines`,
        query: { branchId },
        auth: 'access',
        label: 'projects.lyrics',
      });
    },

    // ── W1 读模型（合同 1.1.0，规范 §6.4） ──
    // 三个读取都必须带 expectedRevision；修订过期 409 revisionConflict，调用方从 summary 重来。

    /** 来源列表的一页。 */
    branches: async (
      projectSessionId: string,
      expectedRevision: Revision,
      page: { offset?: number; limit?: number } = {},
    ): Promise<LyricBranchesPage> => {
      return this.readProject<LyricBranchesPage>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/lyrics/branches`,
        query: { expectedRevision, ...pageQuery(page) },
        auth: 'access',
        label: 'projects.branches',
      });
    },

    /** 一个来源的一页可编辑行（每页最多 100 行）。 */
    lyricWindow: async (
      projectSessionId: string,
      branchId: string,
      expectedRevision: Revision,
      page: { offset?: number; limit?: number } = {},
    ): Promise<LyricWindowPage> => {
      return this.readProject<LyricWindowPage>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/lyrics/window`,
        query: { branchId, expectedRevision, ...pageQuery(page) },
        auth: 'access',
        label: 'projects.lyricWindow',
      });
    },

    /**
     * 同一修订下沿 nextOffset 读完一个来源的全部行。
     * 413 resourceTooLarge 时把 limit 减半重试；减到 1 仍超预算（单行过大）就抛出。
     */
    allLines: async (projectSessionId: string, branchId: string, expectedRevision: Revision): Promise<EditableLyricLine[]> => {
      const lines: EditableLyricLine[] = [];
      let offset = 0;
      let limit = LYRIC_WINDOW_MAX_LIMIT;
      for (;;) {
        let page: LyricWindowPage;
        try {
          page = await this.projects.lyricWindow(projectSessionId, branchId, expectedRevision, { offset, limit });
        } catch (error) {
          if (error instanceof BackendError && error.code === 'resourceTooLarge' && limit > 1) {
            limit = Math.max(1, Math.floor(limit / 2));
            continue;
          }
          throw error;
        }
        if (page.projectRevision !== expectedRevision) {
          throw new Error(`窗口修订 ${page.projectRevision} 与请求的 ${expectedRevision} 不一致。`);
        }
        lines.push(...page.lines);
        if (page.nextOffset === undefined || page.lines.length === 0) return lines;
        offset = page.nextOffset;
      }
    },

    colors: (projectSessionId: string, expectedRevision: Revision, signal?: AbortSignal) =>
      this.readProject<ProjectColorsResponse>(projectSessionId, {
        method: 'GET', path: `/api/v1/project-sessions/${enc(projectSessionId)}/colors`, query: { expectedRevision },
        auth: 'access', label: 'projects.colors', ...(signal && { signal }),
      }),

    /** 读取目标本层覆写与静态继承。 */
    style: async (projectSessionId: string, target: StyleTarget, expectedRevision: Revision, signal?: AbortSignal): Promise<ProjectStyleResponse> => {
      return this.readProject<ProjectStyleResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/style`,
        query: target.kind === 'clip'
          ? { expectedRevision, targetKind: target.kind, branchId: target.branchId, clipId: target.clipId }
          : target.kind === 'node'
            ? { expectedRevision, targetKind: target.kind, nodeId: target.nodeId }
            : { expectedRevision, ...target },
        auth: 'access',
        label: 'projects.style',
        ...(signal ? { signal } : {}),
      });
    },

    /** 工程里的全部模板分配（G15）：失效目标也照常返回；不含库里是否有新版本的判断。 */
    presetApplications: async (projectSessionId: string, expectedRevision: Revision): Promise<ProjectPresetApplicationsResponse> => {
      return this.readProject<ProjectPresetApplicationsResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/preset-applications`,
        query: { expectedRevision },
        auth: 'access',
        label: 'projects.presetApplications',
      });
    },

    presetApplicationSnapshot: async (projectSessionId: string, applicationId: string, expectedRevision: Revision): Promise<ProjectPresetApplicationSnapshotResponse> => {
      return this.readProject<ProjectPresetApplicationSnapshotResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/preset-applications/${enc(applicationId)}/snapshot`,
        query: { expectedRevision },
        auth: 'access',
        label: 'projects.presetApplicationSnapshot',
      });
    },

    presetApplicationRecipes: async (projectSessionId: string, applicationId: string, expectedRevision: Revision): Promise<ProjectPresetApplicationRecipesResponse> => {
      return this.readProject<ProjectPresetApplicationRecipesResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/preset-applications/${enc(applicationId)}/recipes`,
        query: { expectedRevision },
        auth: 'access',
        label: 'projects.presetApplicationRecipes',
      });
    },

    /** 精确读取当前修订的演唱者表。 */
    performers: async (projectSessionId: string, expectedRevision: Revision, signal?: AbortSignal): Promise<PerformersReadModel> => {
      const observe = this.queue.revisionObserver(projectSessionId);
      const { data } = await this.send<PerformersReadModel>({
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/performers`,
        query: { expectedRevision },
        auth: 'access',
        label: 'projects.performers',
        ...(signal ? { signal } : {}),
      });
      observe(expectedRevision);
      return data;
    },

    /** 目标的静态样式与逐属性来源，包含模板和本层覆写。 */
    resolvedStyle: async (projectSessionId: string, expectedRevision: Revision, query: ResolvedStyleQuery, signal?: AbortSignal): Promise<ProjectResolvedStyleResponse> => {
      return this.readProject<ProjectResolvedStyleResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/resolved-style`,
        query: { expectedRevision, ...query },
        auth: 'access',
        label: 'projects.resolvedStyle',
        ...(signal ? { signal } : {}),
      });
    },

    /** 编排结构、每个来源的默认容器、片段与前奏：不含画面几何与最终外观。 */
    orchestration: async (projectSessionId: string, expectedRevision: Revision): Promise<ProjectOrchestrationResponse> => {
      return this.readProject<ProjectOrchestrationResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/orchestration`,
        query: { expectedRevision },
        auth: 'access',
        label: 'projects.orchestration',
      });
    },

    /** 单节点的固定容器参考几何（G22-A）：画布坐标的四角与世界矩阵；不含文字测量与动画，不是最终像素。 */
    geometryReference: async (projectSessionId: string, expectedRevision: Revision, nodeId: string): Promise<ProjectGeometryReferenceResponse> => {
      return this.readProject<ProjectGeometryReferenceResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/orchestration/geometry`,
        query: { expectedRevision, nodeId },
        auth: 'access',
        label: 'projects.geometryReference',
      });
    },

    /** 单句局部变换（G24）：transform 为 null 表示没有覆写。 */
    lineLocalTransform: async (
      projectSessionId: string,
      expectedRevision: Revision,
      branchId: string,
      lineId: string,
    ): Promise<ProjectLineLocalTransformResponse> => {
      return this.readProject<ProjectLineLocalTransformResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/orchestration/line-local-transform`,
        query: { expectedRevision, branchId, lineId },
        auth: 'access',
        label: 'projects.lineLocalTransform',
      });
    },

    /** 单句展示（1.24.0）：本句的局部变换与进入动画覆盖、实际生效的进入动画和它的来源（本句、工程或没有）。 */
    linePresentation: async (
      projectSessionId: string,
      expectedRevision: Revision,
      branchId: string,
      lineId: string,
    ): Promise<ProjectLinePresentationResponse> => {
      return this.readProject<ProjectLinePresentationResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/orchestration/line-presentation`,
        query: { expectedRevision, branchId, lineId },
        auth: 'access',
        label: 'projects.linePresentation',
      });
    },

    /**
     * 真实 Worker 同帧测量（1.24.0）：同一次采样的元素几何与 PNG。只读，没有 metadata、回执与历史；
     * 后端全局并发 2、每个客户端 1，单次最长 20 秒。
     */
    measureScene: async (projectSessionId: string, request: SceneMeasurementRequest, signal?: AbortSignal): Promise<SceneMeasurementResponse> => {
      signal?.throwIfAborted();
      const observe = this.queue.revisionObserver(projectSessionId);
      const { data } = await this.send<SceneMeasurementResponse>({
        method: 'POST',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/orchestration/measurements`,
        json: request,
        auth: 'access',
        label: 'projects.measureScene',
        ...(signal ? { signal } : {}),
      });
      signal?.throwIfAborted();
      observe(data.projectRevision);
      return data;
    },

    settings: async (projectSessionId: string, expectedRevision: Revision): Promise<ProjectSettings> => {
      return this.readProject<ProjectSettings>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/settings`,
        query: { expectedRevision },
        auth: 'access',
        label: 'projects.settings',
      });
    },

    /** 工程音频的波形元数据（G11）。不带修订，与歌词修订无关；不可用时 available:false 并给出原因。 */
    waveform: async (projectSessionId: string, signal?: AbortSignal): Promise<ProjectWaveform> => {
      const { data } = await this.send<ProjectWaveform>({
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/waveform`,
        auth: 'access',
        label: 'projects.waveform',
        ...(signal ? { signal } : {}),
      });
      return data;
    },

    /** 一段峰值窗口：返回 count 对 (min, max)，交错存放。waveformId 过期时 404 resourceNotFound。 */
    waveformPeaks: async (projectSessionId: string, window: WaveformWindow, signal?: AbortSignal): Promise<Float32Array> => {
      if (!Number.isInteger(window.count) || window.count < 1 || window.count > WAVEFORM_WINDOW_MAX_BUCKETS) {
        throw new RangeError(`峰值窗口 count 必须在 1..${WAVEFORM_WINDOW_MAX_BUCKETS}：${window.count}`);
      }
      const { data } = await this.send<Blob | null>({
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/waveform/peaks`,
        query: { waveformId: window.waveformId, level: String(window.level), start: String(window.start), count: String(window.count) },
        auth: 'access',
        response: 'blob',
        label: 'projects.waveformPeaks',
        ...(signal ? { signal } : {}),
      });
      const values = decodePeakWindow(await data!.arrayBuffer());
      if (values.length !== window.count * 2) throw new Error(`峰值窗口应有 ${window.count} 个桶，实际 ${values.length / 2} 个`);
      return values;
    },

    /** 经工程命令队列串行发出，expectedRevision 由队列填写。 */
    command: (projectSessionId: string, command: ProjectCommand, guard?: (revision: Revision) => boolean): Promise<ProjectCommandResponse> =>
      this.queue.enqueue(
        projectSessionId,
        async (expectedRevision) => {
          if (guard && !guard(expectedRevision)) throw new Error('工程状态已变化，未发送操作。');
          const receipt = this.requireConn().receipts.create('cmd');
          const body: ProjectCommandRequest = { expectedRevision, command, ...toMetadata(receipt) };
          const timeoutMs = SLOW_COMMAND_TIMEOUT_MS[command.type];
          const { data } = await this.send<ProjectCommandResponse>(
            {
              method: 'POST',
              path: `/api/v1/project-sessions/${enc(projectSessionId)}/commands`,
              json: body,
              auth: 'access',
              label: `projects.command:${command.type}`,
              ...(timeoutMs ? { timeoutMs } : {}),
            },
            receipt,
          );
          return data;
        },
        (response) => (response.changed ? response.projectRevision : undefined),
      ),

    setTimeRange: (projectSessionId: string, target: LyricTimingTarget, startUs: Micros, endUs: Micros) =>
      this.projects.command(projectSessionId, { type: 'lyrics.setTimeRange', target, startUs, endUs }),

    undo: (projectSessionId: string) => this.projects.command(projectSessionId, { type: 'history.undo' }),

    redo: (projectSessionId: string) => this.projects.command(projectSessionId, { type: 'history.redo' }),

    /** 202：只表示已接受；用 jobs.waitForTerminal 等待结果。 */
    save: (projectSessionId: string, input: SaveProjectInput = {}): Promise<JobResponse> =>
      this.queue.enqueue(projectSessionId, (expectedRevision) =>
        this.postJob(`/api/v1/project-sessions/${enc(projectSessionId)}/save-jobs`, 'save', {
          expectedRevision,
          ...input,
        }),
      ),

    /** 202：关闭成功终态后会话才移除；保存→关闭→重开须分别等前一 job 成功。 */
    close: (projectSessionId: string, input: CloseProjectInput = {}): Promise<JobResponse> =>
      this.queue.enqueue(projectSessionId, (expectedRevision) =>
        this.postJob(`/api/v1/project-sessions/${enc(projectSessionId)}/close`, 'close', {
          expectedRevision,
          ...input,
        }),
      ),

    open: (input: OpenProjectInput): Promise<JobResponse> => this.postJob('/api/v1/project-sessions/open-jobs', 'open', { ...input }),

    /** 202：从恢复候选恢复一个工程（规范 §7）；成功终态的 result 是新会话的摘要。 */
    recover: (input: RecoverProjectInput): Promise<JobResponse> => this.postJob('/api/v1/project-sessions/recover-jobs', 'recover', { ...input }),

    /** 资源清单的一页（规范 §17.2）：精确修订，每页 1～100。 */
    resources: async (
      projectSessionId: string,
      expectedRevision: Revision,
      page: { offset?: number; limit?: number } = {},
    ): Promise<ProjectResourcesResponse> => {
      return this.readProject<ProjectResourcesResponse>(projectSessionId, {
        method: 'GET',
        path: `/api/v1/project-sessions/${enc(projectSessionId)}/resources`,
        query: { expectedRevision, offset: String(page.offset ?? 0), limit: String(page.limit ?? 100) },
        auth: 'access',
        label: 'projects.resources',
      });
    },

    /** 同一修订下的全部资源；不拼接不同修订（修订变了由服务端 409）。 */
    resourcesAll: async (projectSessionId: string, expectedRevision: Revision): Promise<ProjectResource[]> => {
      const all: ProjectResource[] = [];
      for (let offset: number | undefined = 0; offset !== undefined; ) {
        const page = await this.projects.resources(projectSessionId, expectedRevision, { offset, limit: 100 });
        all.push(...page.resources);
        offset = page.nextOffset !== undefined && page.nextOffset > offset ? page.nextOffset : undefined;
      }
      return all;
    },

    /** 歌词导出评估（规范 §17.3）：201 返回固定快照上的计划与损失；不推进工程历史。 */
    lyricsExportPlan: async (projectSessionId: string, expectedRevision: Revision, input: LyricsExportPlanInput): Promise<LyricsExportPlan> => {
      const receipt = this.requireConn().receipts.create('lyrics-plan');
      const { data } = await this.send<LyricsExportPlan>(
        {
          method: 'POST',
          path: `/api/v1/project-sessions/${enc(projectSessionId)}/lyrics-export-plans`,
          json: { expectedRevision, ...input, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'projects.lyricsExportPlan',
        },
        receipt,
      );
      return data;
    },

    /** 按计划导出歌词文件：修订必须与计划一致；有损失时必须 acceptLosses。 */
    lyricsExport: async (projectSessionId: string, expectedRevision: Revision, input: LyricsExportInput): Promise<LyricsExportResponse> => {
      const receipt = this.requireConn().receipts.create('lyrics-export');
      const { data } = await this.send<LyricsExportResponse>(
        {
          method: 'POST',
          path: `/api/v1/project-sessions/${enc(projectSessionId)}/lyrics-exports`,
          json: { expectedRevision, ...input, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'projects.lyricsExport',
        },
        receipt,
      );
      return data;
    },

    /** 202：正式验证工程当前修订（规范 §10.2）。之后的编辑不改变任务的输入。 */
    validate: (projectSessionId: string, input: ValidationJobInput): Promise<JobResponse> =>
      this.queue.enqueue(projectSessionId, (expectedRevision) =>
        this.postJob(`/api/v1/project-sessions/${enc(projectSessionId)}/validation-jobs`, 'validation', { expectedRevision, ...input }),
      ),

    /** 202：导出工程当前修订（规范 §11.2）。要求显式正输出时长。 */
    exportVideo: (projectSessionId: string, input: ExportJobInput): Promise<JobResponse> =>
      this.queue.enqueue(projectSessionId, (expectedRevision) =>
        this.postJob(`/api/v1/project-sessions/${enc(projectSessionId)}/export-jobs`, 'export', { expectedRevision, ...input }),
      ),

    /**
     * 202：离线分析工程当前的音频（规范 §12.2）。分析本身不改工程；成功后用 audio.analysis.apply 显式采用。
     * 走命令队列，expectedRevision 是发出时的精确修订。
     */
    analyze: (projectSessionId: string): Promise<JobResponse> =>
      this.queue.enqueue(projectSessionId, (expectedRevision) =>
        this.postJob(`/api/v1/project-sessions/${enc(projectSessionId)}/analysis-jobs`, 'analysis', { expectedRevision }),
      ),

    knownRevision: (projectSessionId: string): Revision | undefined => this.queue.knownRevision(projectSessionId),
  };

  readonly styleExpressions = {
    evaluate: async (input: StyleExpressionEvaluateRequest, signal?: AbortSignal): Promise<StyleExpressionEvaluateResponse> => {
      const { data } = await this.send<StyleExpressionEvaluateResponse>({
        method: 'POST',
        path: '/api/v1/style-expressions/evaluate',
        json: input,
        auth: 'access',
        label: 'styleExpressions.evaluate',
        ...(signal ? { signal } : {}),
      });
      return data;
    },
  };

  // ── 目录授权 ───────────────────────────────────────────

  readonly files = {
    roots: async (): Promise<FileRootsResponse> =>
      (await this.send<FileRootsResponse>({ method: 'GET', path: '/api/v1/file-roots', auth: 'access', label: 'files.roots' })).data,

    /** 授权根下一层目录的一页（规范 §17.1）。relativePath 为空表示根。 */
    entries: async (
      rootGrantId: string,
      relativePath: string,
      page: { offset?: number; limit?: number } = {},
      signal?: AbortSignal,
    ): Promise<ProjectDirectoryEntriesResponse> => {
      const { data } = await this.send<ProjectDirectoryEntriesResponse>({
        method: 'GET',
        path: `/api/v1/file-roots/${enc(rootGrantId)}/entries`,
        query: { relativePath, offset: String(page.offset ?? 0), limit: String(page.limit ?? DIRECTORY_PAGE_MAX) },
        auth: 'access',
        label: 'files.entries',
        ...(signal ? { signal } : {}),
      });
      return data;
    },

    /**
     * 一层目录的全部条目。分页不是快照：翻页途中 totalCount 变了（目录被改动）就从第一页重读，最多重读两次，
     * 仍不一致时返回最后一次读到的完整结果。
     */
    listAll: async (rootGrantId: string, relativePath: string, signal?: AbortSignal): Promise<ProjectDirectoryEntry[]> => {
      for (let attempt = 0; ; attempt++) {
        const first = await this.files.entries(rootGrantId, relativePath, { offset: 0 }, signal);
        const all = [...first.entries];
        let consistent = true;
        let next = first.nextOffset;
        while (next !== undefined && next > 0 && all.length < first.totalCount) {
          const page = await this.files.entries(rootGrantId, relativePath, { offset: next }, signal);
          if (page.totalCount !== first.totalCount) {
            consistent = false;
            break;
          }
          all.push(...page.entries);
          next = page.nextOffset !== undefined && page.nextOffset > next ? page.nextOffset : undefined;
        }
        if (consistent || attempt >= 2) return all;
      }
    },

    createHandle: async (input: FileHandleInput): Promise<FileHandleResponse> => {
      const receipt = this.requireConn().receipts.create('handle');
      const { data } = await this.send<FileHandleResponse>(
        {
          method: 'POST',
          path: '/api/v1/file-handles',
          json: { ...input, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'files.createHandle',
        },
        receipt,
      );
      return data;
    },
  };

  /** GUI 只经已登录的 HTTP 客户端管理当前工程的授权。MCP 凭证不用于这些请求。 */
  readonly mcp = {
    status: async (signal?: AbortSignal): Promise<McpStatusResponse> =>
      (await this.send<McpStatusResponse>({
        method: 'GET', path: '/api/v1/mcp/status', auth: 'access', label: 'mcp.status',
        ...(signal ? { signal } : {}),
      })).data,

    createGrant: async (projectSessionId: string, allowEdit: boolean,
      options?: Pick<McpCreateGrantRequest, 'local' | 'allowLibrary' | 'port' | 'allowSave' | 'allowNetwork' | 'saveTargetHandleId' | 'importDirectoryHandleId'>): Promise<McpCreateGrantResponse> => {
      const receipt = this.requireConn().receipts.create('mcp-grant');
      const json: McpCreateGrantRequest = { ...options, projectSessionId, allowEdit, metadata: toMetadata(receipt) };
      return (await this.send<McpCreateGrantResponse>({
        method: 'POST', path: '/api/v1/mcp/grants', json, auth: 'access', label: 'mcp.createGrant',
      }, receipt)).data;
    },

    setPaused: async (grantId: string, paused: boolean): Promise<McpStatusResponse> => {
      const receipt = this.requireConn().receipts.create('mcp-pause');
      const json: McpPauseRequest = { paused, metadata: toMetadata(receipt) };
      return (await this.send<McpStatusResponse>({
        method: 'POST', path: `/api/v1/mcp/grants/${enc(grantId)}/pause`, json, auth: 'access', label: 'mcp.setPaused',
      }, receipt)).data;
    },

    respond: async (grantId: string, response: Omit<McpUserResponseRequest, 'metadata'>): Promise<McpStatusResponse> => {
      const receipt = this.requireConn().receipts.create('mcp-respond');
      const json: McpUserResponseRequest = { ...response, metadata: toMetadata(receipt) };
      return (await this.send<McpStatusResponse>({
        method: 'POST', path: `/api/v1/mcp/grants/${enc(grantId)}/respond`, json, auth: 'access', label: 'mcp.respond',
      }, receipt)).data;
    },

    revokeGrant: async (grantId: string): Promise<McpStatusResponse> =>
      (await this.send<McpStatusResponse>({
        method: 'DELETE', path: `/api/v1/mcp/grants/${enc(grantId)}`, auth: 'access', label: 'mcp.revokeGrant',
      })).data,
  };

  /** 审片草稿与人类决定只走 GUI 的 HTTP 会话，独立于工程编辑队列和撤销历史。 */
  readonly collaboration = {
    read: async (sessionId: string, signal?: AbortSignal): Promise<CollaborationResponse> =>
      (await this.send<CollaborationResponse>({
        method: 'GET', path: `/api/v1/project-sessions/${enc(sessionId)}/collaboration`,
        auth: 'access', label: 'collaboration.read', ...(signal ? { signal } : {}),
      })).data,
    change: async (sessionId: string, input: Omit<ReviewChangeRequest, 'metadata'>): Promise<CollaborationResponse> => {
      const receipt = this.requireConn().receipts.create('review');
      const json: ReviewChangeRequest = { ...input, metadata: toMetadata(receipt) };
      return (await this.send<CollaborationResponse>({
        method: 'POST', path: `/api/v1/project-sessions/${enc(sessionId)}/collaboration`,
        json, auth: 'access', label: 'collaboration.change',
      }, receipt)).data;
    },
    frame: (sessionId: string, artifactId: string, frameIndex: number, signal?: AbortSignal) =>
      fetchBinary(this.sender,
        `/api/v1/project-sessions/${enc(sessionId)}/collaboration/previews/${enc(artifactId)}/frames/${frameIndex}`,
        signal ? { signal } : {}),
    media: (sessionId: string, artifactId: string, options?: FetchBinaryOptions) =>
      fetchBinary(this.sender, `/api/v1/project-sessions/${enc(sessionId)}/collaboration/media/${enc(artifactId)}`, options),
  };

  // ── 最近工程 ──────────────────────────────────────────

  readonly recentProjects = {
    list: async (): Promise<RecentProjectsResponse> =>
      (await this.send<RecentProjectsResponse>({
        method: 'GET', path: '/api/v1/recent-projects', auth: 'access', label: 'recentProjects.list',
      })).data,

    openGrant: async (entryId: string, request: { access?: FileAccess } = {}): Promise<ProjectPathGrantResponse> => {
      const receipt = this.requireConn().receipts.create('recent-open-grant');
      const json: RecentProjectOpenGrantRequest = { ...request, metadata: toMetadata(receipt) };
      const { data } = await this.send<ProjectPathGrantResponse>(
        {
          method: 'POST',
          path: `/api/v1/recent-projects/${enc(entryId)}/open-grant`,
          json,
          auth: 'access',
          label: 'recentProjects.openGrant',
        },
        receipt,
      );
      return data;
    },

    remove: async (entryId: string): Promise<RecentProjectsResponse> =>
      (await this.send<RecentProjectsResponse>({
        method: 'DELETE', path: `/api/v1/recent-projects/${enc(entryId)}`, auth: 'access', label: 'recentProjects.remove',
      })).data,

    clear: async (): Promise<RecentProjectsResponse> =>
      (await this.send<RecentProjectsResponse>({
        method: 'DELETE', path: '/api/v1/recent-projects', auth: 'access', label: 'recentProjects.clear',
      })).data,
  };

  // ── 任务 ──────────────────────────────────────────────

  readonly jobs = {
    get: async (jobId: string, signal?: AbortSignal): Promise<JobResponse> => {
      const { data } = await this.send<JobResponse>({
        method: 'GET',
        path: `/api/v1/jobs/${enc(jobId)}`,
        auth: 'access',
        label: 'jobs.get',
        ...(signal ? { signal } : {}),
      });
      if (data.result) checkSummary(data.result);
      return data;
    },

    /** 返回值只代表“已请求取消”，仍需等待终态。cancel 正文直接就是回执三元组。 */
    cancel: async (jobId: string): Promise<JobResponse> => {
      const receipt = this.requireConn().receipts.create('cancel');
      const { data } = await this.send<JobResponse>(
        { method: 'POST', path: `/api/v1/jobs/${enc(jobId)}/cancel`, json: toMetadata(receipt), auth: 'access', label: 'jobs.cancel' },
        receipt,
      );
      return data;
    },

    /** 正式验证的完整报告（原始 JSON）。没有登记报告时 404 jobNotFound。 */
    validationResult: async (jobId: string): Promise<ValidationReport> => {
      const { data } = await this.send<ValidationReport>({ method: 'GET', path: `/api/v1/jobs/${enc(jobId)}/validation-result`, auth: 'access', label: 'jobs.validationResult' });
      return data;
    },

    validationDiagnostics: async (jobId: string, cursor?: string): Promise<JobDiagnosticsPage<ValidationDiagnostic>> => {
      const { data } = await this.send<JobDiagnosticsPage<ValidationDiagnostic>>({
        method: 'GET',
        path: `/api/v1/jobs/${enc(jobId)}/validation-diagnostics`,
        ...(cursor ? { query: { cursor } } : {}),
        auth: 'access',
        label: 'jobs.validationDiagnostics',
      });
      return data;
    },

    /** 导出报告：成功报告或 kind=exportFailure 的失败报告；200 不代表导出成功。 */
    exportResult: async (jobId: string): Promise<ExportResultReport> => {
      const { data } = await this.send<ExportResultReport>({ method: 'GET', path: `/api/v1/jobs/${enc(jobId)}/export-result`, auth: 'access', label: 'jobs.exportResult' });
      return data;
    },

    exportDiagnostics: async (jobId: string, cursor?: string): Promise<JobDiagnosticsPage<BackendDiagnostic>> => {
      const { data } = await this.send<JobDiagnosticsPage<BackendDiagnostic>>({
        method: 'GET',
        path: `/api/v1/jobs/${enc(jobId)}/export-diagnostics`,
        ...(cursor ? { query: { cursor } } : {}),
        auth: 'access',
        label: 'jobs.exportDiagnostics',
      });
      return data;
    },

    exportPreview: async (jobId: string, options?: { signal?: AbortSignal }): Promise<ExportPreviewResult | null> => {
      const { status, data, headers } = await this.sender<Blob | null>({
        method: 'GET',
        path: `/api/v1/jobs/${enc(jobId)}/export-preview`,
        auth: 'access',
        response: 'blob',
        label: 'jobs.exportPreview',
        ...options,
      });
      if (status === 204) return null;
      const sequence = previewInteger(headers, 'X-Mako-Preview-Seq');
      if (status !== 200 || !data || !sequence) throw new Error('导出预览帧缺少图像或有效序号。');
      const frameIndex = previewInteger(headers, 'X-Mako-Frame-Index');
      const timeUs = previewInteger(headers, 'X-Mako-Time-Us');
      return { blob: data, sequence, ...(frameIndex !== undefined && { frameIndex }), ...(timeUs !== undefined && { timeUs }) };
    },

    /** 导出成片（认证读取，成片可能很大，超时放宽到 10 分钟）。 */
    exportContent: (jobId: string, options?: FetchBinaryOptions): Promise<BinaryResult> =>
      fetchBinary(this.sender, `/api/v1/jobs/${enc(jobId)}/export-content`, { timeoutMs: 600_000, ...options }),

    waitForTerminal: async (jobId: string, options?: WaitForJobOptions): Promise<JobResponse> => {
      const job = await this.jobWatcher.waitForTerminal(jobId, options);
      if (job.state === 'succeeded' && job.projectSessionId) {
        if (job.kind === 'close') this.queue.forget(job.projectSessionId);
        else if (job.result) this.queue.observeRevision(job.result.projectSessionId, job.result.projectRevision);
      }
      return job;
    },
  };

  /** 歌词导出的产物（规范 §17.3）：认证读取，保留 300 秒。 */
  readonly lyricsExports = {
    content: (exportId: string, options?: FetchBinaryOptions): Promise<BinaryResult> =>
      fetchBinary(this.sender, `/api/v1/lyrics-exports/${enc(exportId)}/content`, options),
  };

  // ── 预览 ──────────────────────────────────────────────

  /** 模板库（规范 §13）：与工程无关；库修订做 CAS，个人库没有入口时修订为 'missing'。 */
  readonly templates = {
    libraries: async (): Promise<TemplateLibrariesResponse> =>
      (await this.send<TemplateLibrariesResponse>({ method: 'GET', path: '/api/v1/template-libraries', auth: 'access', label: 'templates.libraries' })).data,

    /** 一页摘要。首次读取可省略 expectedRevision；翻页时必须带首次返回的修订。limit 1..100。 */
    list: async (
      libraryId: TemplateLibraryId,
      options: { offset?: number; limit?: number; expectedRevision?: string } = {},
    ): Promise<TemplateListResponse> => {
      const query: Record<string, string> = {};
      if (options.offset !== undefined) query.offset = String(options.offset);
      if (options.limit !== undefined) query.limit = String(options.limit);
      if (options.expectedRevision !== undefined) query.expectedRevision = options.expectedRevision;
      const { data } = await this.send<TemplateListResponse>({
        method: 'GET',
        path: `/api/v1/template-libraries/${enc(libraryId)}/templates`,
        query,
        auth: 'access',
        label: 'templates.list',
      });
      return data;
    },

    /** 同一修订下读完全部摘要；翻页途中库被修改（409）就从头再读，最多 3 次。 */
    listAll: async (libraryId: TemplateLibraryId): Promise<{ revision: string; templates: TemplateSummary[] }> => {
      for (let attempt = 1; ; attempt++) {
        try {
          const first = await this.templates.list(libraryId, { limit: TEMPLATE_LIST_MAX_LIMIT });
          const templates = [...first.templates];
          let next = first.nextOffset;
          while (next !== undefined) {
            const page = await this.templates.list(libraryId, { offset: next, limit: TEMPLATE_LIST_MAX_LIMIT, expectedRevision: first.revision });
            templates.push(...page.templates);
            next = page.templates.length > 0 ? page.nextOffset : undefined;
          }
          return { revision: first.revision, templates };
        } catch (error) {
          if (attempt < 3 && error instanceof BackendError && error.code === 'revisionConflict') continue;
          throw error;
        }
      }
    },

    detail: async (libraryId: TemplateLibraryId, templateId: string, expectedRevision: string): Promise<TemplateDetailResponse> =>
      (
        await this.send<TemplateDetailResponse>({
          method: 'GET',
          path: `/api/v1/template-libraries/${enc(libraryId)}/templates/detail`,
          query: { expectedRevision, templateId },
          auth: 'access',
          label: 'templates.detail',
        })
      ).data,

    /** 完整定义（规范 §24.1）：任何模板都给出定义；包是绑定这个库修订的 library 引用，库一改就要重读。 */
    fullDetail: async (libraryId: TemplateLibraryId, templateId: string, expectedRevision: string): Promise<TemplateFullDetailResponse> =>
      (
        await this.send<TemplateFullDetailResponse>({
          method: 'GET',
          path: `/api/v1/template-libraries/${enc(libraryId)}/templates/detail`,
          query: { expectedRevision, templateId, definitionFormat: 'full' },
          auth: 'access',
          label: 'templates.fullDetail',
        })
      ).data,

    /** 只对 personal。409 表示库已被修改：重读后再决定是否重发，不要盲目重放。 */
    command: async (libraryId: TemplateLibraryId, expectedRevision: string, command: TemplateLibraryCommand): Promise<TemplateLibraryCommandResponse> => {
      const receipt = this.requireConn().receipts.create('template');
      const { data } = await this.send<TemplateLibraryCommandResponse>(
        {
          method: 'POST',
          path: `/api/v1/template-libraries/${enc(libraryId)}/commands`,
          json: { expectedRevision, metadata: toMetadata(receipt), command },
          auth: 'access',
          label: `templates.command:${command.type}`,
        },
        receipt,
      );
      return data;
    },

    /** 工坊样本与能用的目标、三个材质槽（规范 §24.3）。只读，不建会话。 */
    previewOptions: async (source: TemplatePreviewSource, signal?: AbortSignal): Promise<TemplatePreviewOptionsResponse> =>
      (
        await this.send<TemplatePreviewOptionsResponse>({
          method: 'POST',
          path: '/api/v1/template-preview-options',
          json: { source },
          auth: 'access',
          label: 'templates.previewOptions',
          ...(signal ? { signal } : {}),
        })
      ).data,

    /** 把选中的模板打成 .mktpl（规范 §17.5）：固定库快照，之后库再改也不影响归档字节。templateIds 1..100。 */
    exportArchive: async (libraryId: TemplateLibraryId, expectedRevision: string, templateIds: string[]): Promise<TemplateArchiveExportResponse> => {
      const receipt = this.requireConn().receipts.create('template-transfer');
      const { data } = await this.send<TemplateArchiveExportResponse>(
        {
          method: 'POST',
          path: `/api/v1/template-libraries/${enc(libraryId)}/exports`,
          json: { expectedRevision, templateIds, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'templates.exportArchive',
        },
        receipt,
      );
      return data;
    },

    /** 读导出的归档（保留 300 秒）。 */
    archive: (exportId: string, options?: FetchBinaryOptions): Promise<BinaryResult> =>
      fetchBinary(this.sender, `/api/v1/template-transfers/${enc(exportId)}/archive`, options),

    /** 预检上传的 .mktpl：列出里面的模板，不写库。preflightId 只能用一次。 */
    preflightImport: async (libraryId: TemplateLibraryId, assetId: string): Promise<TemplateImportPreflightResponse> => {
      const receipt = this.requireConn().receipts.create('template-transfer');
      const { data } = await this.send<TemplateImportPreflightResponse>(
        {
          method: 'POST',
          path: `/api/v1/template-libraries/${enc(libraryId)}/imports/preflight`,
          json: { assetId, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'templates.preflightImport',
        },
        receipt,
      );
      return data;
    },

    /** 凭预检导入全部模板，一律生成新 ID；一次写库，失败不留下部分模板。 */
    importArchive: async (libraryId: TemplateLibraryId, expectedRevision: string, preflightId: string): Promise<TemplateImportResponse> => {
      const receipt = this.requireConn().receipts.create('template-transfer');
      const { data } = await this.send<TemplateImportResponse>(
        {
          method: 'POST',
          path: `/api/v1/template-libraries/${enc(libraryId)}/imports`,
          json: { expectedRevision, preflightId, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'templates.importArchive',
        },
        receipt,
      );
      return data;
    },
  };

  /** 效果包（规范 §24.2）：只读检查包结构与参数，不运行脚本。 */
  readonly effectPackages = {
    inspect: async (input: EffectPackageInspectInput, signal?: AbortSignal): Promise<EffectPackageInspectResponse> =>
      (
        await this.send<EffectPackageInspectResponse>({
          method: 'POST',
          path: '/api/v1/effect-packages/inspect',
          json: input,
          auth: 'access',
          label: 'effectPackages.inspect',
          ...(signal ? { signal } : {}),
        })
      ).data,
  };

  /**
   * 作者草稿（规范 §21）：只属于当前 client，换 client 或 Server 重启后读不到（G33）。
   * 有副作用的请求都带精确草稿修订；修订过期是 409，重读草稿后由调用方决定是否重发。
   */
  readonly drafts = {
    /** 201。每个 client 最多 16 个草稿（429 requestQuotaExceeded）。 */
    create: async (input: AuthorDraftCreateInput): Promise<AuthorDraft> => {
      const receipt = this.requireConn().receipts.create('draft');
      const { data } = await this.send<AuthorDraft>(
        { method: 'POST', path: '/api/v1/drafts', json: { ...input, metadata: toMetadata(receipt) }, auth: 'access', label: 'drafts.create' },
        receipt,
      );
      return data;
    },

    list: async (): Promise<AuthorDraftListResponse> =>
      (await this.send<AuthorDraftListResponse>({ method: 'GET', path: '/api/v1/drafts', auth: 'access', label: 'drafts.list' })).data,

    get: async (draftId: string, signal?: AbortSignal): Promise<AuthorDraft> =>
      (
        await this.send<AuthorDraft>({
          method: 'GET',
          path: `/api/v1/drafts/${enc(draftId)}`,
          auth: 'access',
          label: 'drafts.get',
          ...(signal ? { signal } : {}),
        })
      ).data,

    /** 草稿保留的某个源码修订的 C# 文件（两个修订都必填）；草稿修订过期 409，修订不存在或包里没有 C# 文件 404。 */
    sources: async (draftId: string, expectedDraftRevision: string, sourceRevision: string): Promise<AuthorDraftSourcesResponse> =>
      (
        await this.send<AuthorDraftSourcesResponse>({
          method: 'GET',
          path: `/api/v1/drafts/${enc(draftId)}/sources`,
          query: { expectedDraftRevision, sourceRevision },
          auth: 'access',
          label: 'drafts.sources',
        })
      ).data,

    /** 精确草稿修订下的完整 manifest、文本与只读二进制描述。 */
    packageFiles: async (draftId: string, expectedDraftRevision: string, sourceRevision: string): Promise<AuthorPackageFilesResponse> =>
      (await this.send<AuthorPackageFilesResponse>({
        method: 'GET', path: `/api/v1/drafts/${enc(draftId)}/package-files`,
        query: { expectedDraftRevision, sourceRevision }, auth: 'access', label: 'drafts.packageFiles',
      })).data,

    /** 精确草稿修订下的一页保留源码修订（字典序）；after 为上一页的 nextAfterSourceRevision。 */
    sourceRevisions: async (draftId: string, expectedDraftRevision: string, after?: string): Promise<AuthorSourceRevisionsResponse> =>
      (await this.send<AuthorSourceRevisionsResponse>({
        method: 'GET', path: `/api/v1/drafts/${enc(draftId)}/source-revisions`,
        query: { expectedDraftRevision, ...(after ? { afterSourceRevision: after } : {}) }, auth: 'access', label: 'drafts.sourceRevisions',
      })).data,

    /** 下载草稿保留的某个源码修订的完整 .mkfx 包。 */
    downloadPackage: async (draftId: string, expectedDraftRevision: string, sourceRevision: string): Promise<Blob> => {
      const { data } = await this.send<Blob | null>({
        method: 'GET', path: `/api/v1/drafts/${enc(draftId)}/package`,
        query: { expectedDraftRevision, sourceRevision }, auth: 'access', response: 'blob', label: 'drafts.downloadPackage',
      });
      if (!data) throw new Error('后端没有返回效果包内容。');
      return data;
    },

    /** exact CAS 下读取此草稿 retained source 的声明；不创建 reference 或资源。 */
    inspectSource: async (draftId: string, expectedDraftRevision: string, sourceRevision: string): Promise<AuthorSourceInspectionResponse> =>
      (await this.send<AuthorSourceInspectionResponse>({
        method: 'GET', path: `/api/v1/drafts/${enc(draftId)}/source-inspection`,
        query: { expectedDraftRevision, sourceRevision }, auth: 'access', label: 'drafts.inspectSource',
      })).data,

    /**
     * 只读检查：草稿某个保留修订里的图片或字体换成已上传资源会怎样（合同 1.49.0）。
     * 与保存同一套校验；格式不同、解码失败等以 BackendError 拒绝，尺寸、家族名变化只在 warnings 里提醒。
     */
    inspectPackageFileReplacement: async (
      draftId: string,
      expectedDraftRevision: string,
      input: AuthorPackageFileReplacementInspectionInput,
      signal?: AbortSignal,
    ): Promise<AuthorPackageFileReplacementInspection> =>
      (await this.send<AuthorPackageFileReplacementInspection>({
        method: 'POST', path: `/api/v1/drafts/${enc(draftId)}/package-file-replacement-inspection`,
        json: { expectedDraftRevision, ...input }, auth: 'access', label: 'drafts.inspectPackageFileReplacement',
        ...(signal ? { signal } : {}),
      })).data,

    /** 原子保存完整包文本及可选的图片/字体替换；SDK2 不自动采用或改变在用来源，服务重算摘要。 */
    savePackageFiles: async (draftId: string, expectedDraftRevision: string, input: AuthorPackageFilesInput): Promise<AuthorDraft> => {
      const receipt = this.requireConn().receipts.create('draft-package-files');
      const { data } = await this.send<AuthorDraft>({
        method: 'PUT', path: `/api/v1/drafts/${enc(draftId)}/package-files`,
        json: { expectedDraftRevision, ...input, metadata: toMetadata(receipt) },
        auth: 'access', label: 'drafts.savePackageFiles',
      }, receipt);
      return data;
    },

    /** 提交完整配置；内容相同是 no-op（草稿修订不变）。 */
    setConfiguration: async (draftId: string, expectedDraftRevision: string, configuration: AuthorDraftConfigurationInput): Promise<AuthorDraft> => {
      const receipt = this.requireConn().receipts.create('draft-configuration');
      const { data } = await this.send<AuthorDraft>(
        {
          method: 'PUT',
          path: `/api/v1/drafts/${enc(draftId)}/configuration`,
          json: { expectedDraftRevision, configuration, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'drafts.setConfiguration',
        },
        receipt,
      );
      return data;
    },

    /** 保存一个源码修订：必须是现有的全部且仅全部 C# 文件（G34）。保存后在用修订换成新修订。 */
    saveSources: async (draftId: string, expectedDraftRevision: string, files: AuthorSourceFile[]): Promise<AuthorSourceRevisionResponse> => {
      const receipt = this.requireConn().receipts.create('draft-sources');
      const { data } = await this.send<AuthorSourceRevisionResponse>(
        {
          method: 'POST',
          path: `/api/v1/drafts/${enc(draftId)}/source-revision-jobs`,
          json: { expectedDraftRevision, files, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'drafts.saveSources',
        },
        receipt,
      );
      return data;
    },

    /** 202：异步编译固定修订；省略 sourceRevision 取最新，结果用 compilationResult 读。 */
    compile: (draftId: string, expectedDraftRevision: string, sourceRevision?: string): Promise<JobResponse> =>
      this.postJob(`/api/v1/drafts/${enc(draftId)}/compilation-jobs`, 'author-compilation', { expectedDraftRevision, executionMode: 'async', ...(sourceRevision ? { sourceRevision } : {}) }),

    /** 最近一次编译；没编译过时 404。 */
    compilation: async (draftId: string): Promise<AuthorCompilation> =>
      (await this.send<AuthorCompilation>({ method: 'GET', path: `/api/v1/drafts/${enc(draftId)}/compilation`, auth: 'access', label: 'drafts.compilation' })).data,

    compilationResult: async (jobId: string): Promise<AuthorCompilation> =>
      (await this.send<AuthorCompilation>({ method: 'GET', path: `/api/v1/jobs/${enc(jobId)}/compilation-result`, auth: 'access', label: 'drafts.compilationResult' })).data,

    /** 202：作者验证，任务 kind 是 validation；报告与诊断用 jobs.validationResult／validationDiagnostics 读。 */
    validate: (draftId: string, expectedDraftRevision: string, input: AuthorValidationInput): Promise<JobResponse> =>
      this.postJob(`/api/v1/drafts/${enc(draftId)}/validation-jobs`, 'author-validation', { expectedDraftRevision, ...input }),

    /** 改用一个保留的修订；SDK2 C# 修订必须已有成功编译记录。 */
    adopt: async (draftId: string, expectedDraftRevision: string, sourceRevision: string, configuration?: AuthorPackageConfigurationInput | null): Promise<AuthorAdoptResponse> => {
      const receipt = this.requireConn().receipts.create('draft-adopt');
      const { data } = await this.send<AuthorAdoptResponse>(
        {
          method: 'POST',
          path: `/api/v1/drafts/${enc(draftId)}/adopt-source-revision`,
          json: { expectedDraftRevision, sourceRevision, metadata: toMetadata(receipt), ...(configuration === undefined ? {} : { configuration }) },
          auth: 'access',
          label: 'drafts.adopt',
        },
        receipt,
      );
      return data;
    },

    delete: async (draftId: string, expectedDraftRevision: string): Promise<AuthorDraftDeleteResponse> => {
      const receipt = this.requireConn().receipts.create('draft-delete');
      const { data } = await this.send<AuthorDraftDeleteResponse>(
        {
          method: 'DELETE',
          path: `/api/v1/drafts/${enc(draftId)}`,
          json: { expectedDraftRevision, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'drafts.delete',
        },
        receipt,
      );
      return data;
    },
  };

  /** 个人配置库（界面叫效果组件库，规范 §21）：属于 profile；命令带库修订做 CAS，409 时重读再决定。 */
  /** profile 里的作者草稿：跨客户端发现与显式认领（Server 重启、换标签页后恢复）。 */
  readonly profileDrafts = {
    list: async (after?: string): Promise<ProfileAuthorDraftListResponse> =>
      (await this.send<ProfileAuthorDraftListResponse>({
        method: 'GET', path: '/api/v1/profile/author-drafts', ...(after ? { query: { afterDraftId: after } } : {}),
        auth: 'access', label: 'profileDrafts.list',
      })).data,

    /** 按发现时的内容修订和所有权修订认领；活动 owner、CAS 冲突或配额满时拒绝。 */
    claim: async (draftId: string, expectedDraftRevision: string, expectedOwnershipRevision: string): Promise<AuthorDraftClaimResponse> => {
      const receipt = this.requireConn().receipts.create('draft-claim');
      const { data } = await this.send<AuthorDraftClaimResponse>({
        method: 'POST', path: `/api/v1/profile/author-drafts/${enc(draftId)}/claim`,
        json: { expectedDraftRevision, expectedOwnershipRevision, metadata: toMetadata(receipt) },
        auth: 'access', label: 'profileDrafts.claim',
      }, receipt);
      return data;
    },
  };

  readonly scriptConfigurations = {
    list: async (): Promise<ScriptConfigurationListResponse> =>
      (await this.send<ScriptConfigurationListResponse>({ method: 'GET', path: '/api/v1/script-configurations', auth: 'access', label: 'scriptConfigurations.list' })).data,

    /** 要带精确库修订（过期 409）。 */
    detail: async (configurationId: string, expectedRevision: string): Promise<ScriptConfigurationDetailResponse> =>
      (
        await this.send<ScriptConfigurationDetailResponse>({
          method: 'GET',
          path: `/api/v1/script-configurations/${enc(configurationId)}`,
          query: { expectedRevision },
          auth: 'access',
          label: 'scriptConfigurations.detail',
        })
      ).data,

    command: async (expectedRevision: string, command: ScriptConfigurationCommand): Promise<ScriptConfigurationCommandResponse> => {
      const receipt = this.requireConn().receipts.create('script-configuration');
      const { data } = await this.send<ScriptConfigurationCommandResponse>(
        {
          method: 'POST',
          path: '/api/v1/script-configurations/commands',
          json: { expectedRevision, metadata: toMetadata(receipt), command },
          auth: 'access',
          label: `scriptConfigurations.command:${command.type}`,
        },
        receipt,
      );
      return data;
    },
  };

  /** 渲染 Worker 的字体环境（规范 §6.12）。 */
  readonly fonts = {
    list: async (): Promise<FontListResponse> =>
      (await this.send<FontListResponse>({ method: 'GET', path: '/api/v1/fonts', auth: 'access', label: 'fonts.list' })).data,

    /** 一段文字在某字体下逐元素的实际字体、回退与缺字。 */
    inspect: async (input: FontInspectInput, signal?: AbortSignal): Promise<FontInspectResponse> =>
      (
        await this.send<FontInspectResponse>({
          method: 'POST',
          path: '/api/v1/fonts/inspect',
          json: input,
          auth: 'access',
          label: 'fonts.inspect',
          ...(signal ? { signal } : {}),
        })
      ).data,
  };

  readonly gpuPreview = {
    create: async (input: GpuPreviewCreateInput): Promise<GpuPreviewStreamState> => {
      const receipt = this.requireConn().receipts.create('preview');
      return (await this.send<GpuPreviewStreamState>({ method:'POST', path:'/api/v1/gpu-preview-streams', json:{...input,metadata:toMetadata(receipt)}, auth:'access', label:'gpuPreview.create', timeoutMs: 90_000 },receipt)).data;
    },
    list: async (): Promise<GpuPreviewStreamListResponse> =>
      (await this.send<GpuPreviewStreamListResponse>({ method:'GET', path:'/api/v1/gpu-preview-streams', auth:'access', label:'gpuPreview.list' })).data,
    read: async (streamId: string): Promise<GpuPreviewStreamState> =>
      (await this.send<GpuPreviewStreamState>({ method:'GET',path:`/api/v1/gpu-preview-streams/${enc(streamId)}`,auth:'access',label:'gpuPreview.read' })).data,
    replaceInput: async (streamId: string, input: GpuPreviewReplaceInput): Promise<GpuPreviewStreamState> => {
      const receipt=this.requireConn().receipts.create('preview-input');
      return (await this.send<GpuPreviewStreamState>({ method:'PUT',path:`/api/v1/gpu-preview-streams/${enc(streamId)}/source`,json:{...input,metadata:toMetadata(receipt)},auth:'access',label:'gpuPreview.replaceInput', timeoutMs: 90_000 },receipt)).data;
    },
    resize: async (streamId: string, input: { expectedStreamRevision:string;size:PreviewSize }): Promise<GpuPreviewStreamState> => {
      const receipt=this.requireConn().receipts.create('preview-input');
      return (await this.send<GpuPreviewStreamState>({ method:'PUT',path:`/api/v1/gpu-preview-streams/${enc(streamId)}/size`,json:{...input,metadata:toMetadata(receipt)},auth:'access',label:'gpuPreview.resize', timeoutMs: 90_000 },receipt)).data;
    },
    close: async (streamId: string, expectedStreamRevision:string): Promise<GpuPreviewStreamState> => {
      const receipt=this.requireConn().receipts.create('preview');
      return (await this.send<GpuPreviewStreamState>({ method:'DELETE',path:`/api/v1/gpu-preview-streams/${enc(streamId)}`,json:{expectedStreamRevision,metadata:toMetadata(receipt)},auth:'access',label:'gpuPreview.close', timeoutMs: 60_000 },receipt)).data;
    },
  };

  readonly preview = {
    runtimeInfo: async (): Promise<PreviewRuntimeInfo> =>
      (await this.send<PreviewRuntimeInfo>({ method: 'GET', path: '/api/v1/runtime-info', auth: 'access', label: 'preview.runtimeInfo' })).data,

    /** 启动默认设备与 CPU、GPU 的检查结果（1.39.0，规范 §25.1）。每次调用都是 Worker 当时的真实检查。 */
    renderBackends: async (): Promise<RenderBackendsResponse> =>
      (await this.send<RenderBackendsResponse>({ method: 'GET', path: '/api/v1/render-backends', auth: 'access', label: 'preview.renderBackends' })).data,

    /**
     * 创建预览会话；会话数到上限（429 sessionQuotaExceeded）时短暂退避重试，三个 create 都一样。
     * signal 只停止退避重试，不中止已经发出的创建：服务端可能已经建好，调用方拿到回执后要自己关闭。
     */
    create: (input: CreatePreviewInput, signal?: AbortSignal): Promise<PreviewSessionResponse> =>
      this.withPreviewQuota(async () => {
        const receipt = this.requireConn().receipts.create('preview');
        const { data } = await this.send<PreviewSessionResponse>(
          {
            method: 'POST',
            path: '/api/v1/preview-sessions',
            json: { ...input, purpose: 'preview', metadata: toMetadata(receipt) },
            auth: 'access',
            label: 'preview.create',
          },
          receipt,
        );
        return data;
      }, signal),

    /** 模板候选试看（G16）：只读，返回 previewKind=presetCandidate 的预览会话；输入固定，工程或模板变了要重新创建。 */
    createPresetCandidate: (projectSessionId: string, input: PresetApplicationPreviewInput, signal?: AbortSignal): Promise<PreviewSessionResponse> =>
      this.withPreviewQuota(async () => {
        const receipt = this.requireConn().receipts.create('preview');
        const { data } = await this.send<PreviewSessionResponse>(
          {
            method: 'POST',
            path: `/api/v1/project-sessions/${enc(projectSessionId)}/preset-application-previews`,
            json: { ...input, metadata: toMetadata(receipt) },
            auth: 'access',
            label: 'preview.createPresetCandidate',
          },
          receipt,
        );
        return data;
      }, signal),

    /** 模板固定试样（G17）：脱离工程，在版本化样本上画一个模板；不写库、不改工程。 */
    createTemplatePreview: (input: TemplatePreviewInput, signal?: AbortSignal): Promise<PreviewSessionResponse> =>
      this.withPreviewQuota(async () => {
        const receipt = this.requireConn().receipts.create('preview');
        const { data } = await this.send<PreviewSessionResponse>(
          {
            method: 'POST',
            path: '/api/v1/template-preview-sessions',
            json: { ...input, metadata: toMetadata(receipt) },
            auth: 'access',
            label: 'preview.createTemplatePreview',
          },
          receipt,
        );
        return data;
      }, signal),

    /**
     * 作者草稿试样（规范 §21）：previewKind=authorDraft、committable=false。草稿改了以后用 replaceInput 换成新修订，
     * 不必重建；authorSourceRevision 必须等于草稿的在用修订。
     */
    createAuthorDraft: (
      input: {
        draftId: string;
        draftRevision: string;
        authorSourceRevision: string;
        sample: AuthorDraftSampleSelection;
        size: PreviewSize;
        alphaMode?: PreviewAlphaMode;
        renderBackend?: RenderBackend | null;
      },
      signal?: AbortSignal,
    ): Promise<PreviewSessionResponse> =>
      this.preview.create(
        {
          source: authorDraftSource(input.draftId, input.draftRevision, input.authorSourceRevision, input.sample),
          size: input.size,
          alphaMode: input.alphaMode ?? 'opaque',
          previewKind: 'authorDraft',
          committable: false,
          ...(input.renderBackend ? { renderBackend: input.renderBackend } : {}),
        },
        signal,
      ),

    /** 工程编辑后显式换输入；服务不会自动追随工程最新修订。 */
    replaceInput: async (previewId: string, input: ReplacePreviewInput): Promise<PreviewSessionResponse> => {
      const receipt = this.requireConn().receipts.create('preview-input');
      const { data } = await this.send<PreviewSessionResponse>(
        {
          method: 'PUT',
          path: `/api/v1/preview-sessions/${enc(previewId)}/input`,
          json: { ...input, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'preview.replaceInput',
        },
        receipt,
      );
      return data;
    },

    /**
     * 只给已有预览换设备（规范 §25.3）：相同设备是 no-op；不同设备成功后换新代次、旧帧作废，调用方采用返回的代次再取帧。
     * 失败时旧状态不变；previewGenerationConflict 要先 GET 重新同步。
     */
    setRenderBackend: async (previewId: string, input: PreviewRenderBackendInput): Promise<PreviewSessionResponse> => {
      const receipt = this.requireConn().receipts.create('preview-render-backend');
      const { data } = await this.send<PreviewSessionResponse>(
        {
          method: 'PUT',
          path: `/api/v1/preview-sessions/${enc(previewId)}/render-backend`,
          json: { ...input, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'preview.setRenderBackend',
        },
        receipt,
      );
      return data;
    },

    /** 202 只代表接受；seek 会返回新代次，调用方采用响应中的 previewGeneration。 */
    requestFrame: async (previewId: string, input: PreviewFrameRequestInput): Promise<PreviewFrameAcceptedResponse> => {
      const receipt = this.requireConn().receipts.create('frame');
      const { data } = await this.send<PreviewFrameAcceptedResponse>(
        {
          method: 'POST',
          path: `/api/v1/preview-sessions/${enc(previewId)}/frame-requests`,
          json: { ...input, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'preview.requestFrame',
        },
        receipt,
      );
      return data;
    },

    get: async (previewId: string, signal?: AbortSignal): Promise<PreviewSessionStateResponse> =>
      (
        await this.send<PreviewSessionStateResponse>({
          method: 'GET',
          path: `/api/v1/preview-sessions/${enc(previewId)}`,
          auth: 'access',
          label: 'preview.get',
          ...(signal ? { signal } : {}),
        })
      ).data,

    close: async (previewId: string, input: ClosePreviewInput): Promise<PreviewSessionStateResponse> => {
      const receipt = this.requireConn().receipts.create('preview-close');
      const { data } = await this.send<PreviewSessionStateResponse>(
        {
          method: 'POST',
          path: `/api/v1/preview-sessions/${enc(previewId)}/close`,
          json: { ...input, metadata: toMetadata(receipt) },
          auth: 'access',
          label: 'preview.close',
        },
        receipt,
      );
      return data;
    },

    /**
     * 尽力关闭（离开页面或丢弃会话时用），不抛错：代次或修订对不上（409，例如关闭时还有 seek 或换输入在途）
     * 就按 GET 读到的当前状态再关一次；会话已经没了算关上。
     */
    closeBestEffort: async (previewId: string, input: ClosePreviewInput): Promise<void> => {
      try {
        await this.preview.close(previewId, input);
      } catch (error) {
        if (!(error instanceof BackendError) || error.status !== 409) return;
        const current = await this.preview.get(previewId).catch(() => undefined);
        if (!current) return;
        await this.preview
          .close(previewId, { expectedPreviewGeneration: current.session.previewGeneration, expectedSourceRevision: current.session.source.sourceRevision })
          .catch(() => undefined);
      }
    },

    diagnostics: async (previewId: string, cursor?: string, limit?: number, signal?: AbortSignal): Promise<PreviewDiagnosticsPage> =>
      (
        await this.send<PreviewDiagnosticsPage>({
          method: 'GET',
          path: `/api/v1/preview-sessions/${enc(previewId)}/diagnostics`,
          query: { cursor, limit: limit === undefined ? undefined : String(limit) },
          auth: 'access',
          label: 'preview.diagnostics',
          ...(signal && { signal }),
        })
      ).data,

    /**
     * 等待匹配 previewId／generation／sourceRevision 且序号不早于 requestSeq 的帧。
     * 预览事件是有界 advisory，可能丢失，所以同时低频 GET 状态（GET 始终权威）。
     */
    waitForFrame: (
      previewId: string,
      expect: { generation: string; sourceRevision: PreviewSourceRevision; requestSeq: Sequence },
      options: { signal?: AbortSignal; timeoutMs?: number } = {},
    ): Promise<PreviewFrameMetadata> =>
      new Promise((resolve, reject) => {
        let settled = false;
        let checking = false;
        let hinted = false;
        const pollMs = this.options.previewPollIntervalMs ?? 500;
        const cleanups: (() => void)[] = [];
        const finish = (fn: () => void) => {
          if (settled) return;
          settled = true;
          cleanups.forEach((c) => c());
          fn();
        };
        const check = async (fromEvent = false) => {
          if (settled) return;
          if (checking) {
            // 事件可能先于旧 GET 的响应抵达。合并为一次补读，慢请求期间的轮询不积压。
            hinted ||= fromEvent;
            return;
          }
          checking = true;
          hinted = false;
          try {
            const state = await this.preview.get(previewId, options.signal);
            const frame = state.session.latestFrame;
            if (
              frame &&
              frame.previewGeneration === expect.generation &&
              frame.sourceRevision === expect.sourceRevision &&
              BigInt(frame.requestSeq) >= BigInt(expect.requestSeq)
            ) {
              finish(() => resolve(frame));
            } else if (state.session.state === 'failed') {
              finish(() => reject(new PreviewFailedError(state.failure, state.renderFailureCode)));
            } else if (state.session.state === 'closed' || state.session.state === 'closing') {
              finish(() => reject(new Error('预览会话已关闭。')));
            }
          } catch (error) {
            finish(() => reject(error));
          } finally {
            checking = false;
            if (hinted && !settled) void check();
          }
        };
        cleanups.push(
          this.on('event', (event) => {
            if (event.preview?.previewId === previewId) void check(true);
          }),
          this.on('resync', () => void check(true)),
        );
        const timer = setInterval(() => void check(), pollMs);
        cleanups.push(() => clearInterval(timer));
        const timeout = setTimeout(
          () => finish(() => reject(new Error('等待预览帧超时。'))),
          options.timeoutMs ?? 60_000,
        );
        cleanups.push(() => clearTimeout(timeout));
        if (options.signal) {
          const onAbort = () => finish(() => reject(abortError()));
          if (options.signal.aborted) return onAbort();
          options.signal.addEventListener('abort', onAbort, { once: true });
          cleanups.push(() => options.signal?.removeEventListener('abort', onAbort));
        }
        void check();
      }),

    /** 鉴权读取 PNG 字节并核对 SHA-256 与大小。帧过期（410 previewFrameExpired）属于可恢复情况。 */
    fetchFrame: async (frame: PreviewFrameMetadata, signal?: AbortSignal): Promise<{ blob: Blob; sha256: string; verified: boolean }> => {
      const result = await fetchBinary(this.sender, frame.content.contentUrl, signal ? { signal } : {});
      if (!result.blob) throw new Error(`预览帧没有正文（HTTP ${result.status}）。`);
      const sha256 = await sha256Hex(result.blob);
      return { blob: result.blob, sha256, verified: sha256 === frame.content.sha256 && result.blob.size === frame.content.sizeBytes };
    },

    /**
     * 读取一帧的检查投影（合同 1.48.0）。帧元数据没有 inspectionUrl（取帧时没带 inspect）时返回 undefined；
     * 回执与帧身份（frameId、代次、来源修订、时刻）不一致时抛错。投影与帧同寿命：过期是 410 previewFrameExpired。
     */
    readInspection: async (frame: PreviewFrameMetadata, signal?: AbortSignal): Promise<PreviewFrameInspectionResponse | undefined> => {
      if (!frame.inspectionUrl) return undefined;
      const { data } = await this.send<PreviewFrameInspectionResponse>({
        method: 'GET',
        path: frame.inspectionUrl,
        auth: 'access',
        label: 'preview.inspection',
        ...(signal ? { signal } : {}),
      });
      if (
        data.frameId !== frame.frameId ||
        data.previewId !== frame.previewId ||
        data.previewGeneration !== frame.previewGeneration ||
        data.sourceRevision !== frame.sourceRevision ||
        data.timeUs !== frame.timeUs
      )
        throw new Error('检查投影与帧身份不一致。');
      return data;
    },

    /**
     * 静态预览一帧：以精确修订创建预览 → 请求一帧 → 等待就绪 → 读取 PNG → 关闭预览。
     * 先读字节再关闭：关闭后帧可能 404。一次性帧同时最多 MAX_TRANSIENT_PREVIEWS 个，多出的排队。
     */
    renderStill: (input: {
      projectSessionId: string;
      sourceRevision: Revision;
      timeUs: Micros;
      size: PreviewSize;
      alphaMode?: PreviewAlphaMode;
      renderBackend?: RenderBackend | null;
      signal?: AbortSignal;
    }): Promise<StillFrameResult> =>
      this.transientStill(
        () =>
          this.preview.create({
            source: { kind: 'project', sourceId: input.projectSessionId, sourceRevision: input.sourceRevision },
            size: input.size,
            alphaMode: input.alphaMode ?? 'opaque',
            ...(input.renderBackend ? { renderBackend: input.renderBackend } : {}),
          }, input.signal),
        input.timeUs,
        input.signal,
      ),

    /**
     * 静态预览多帧（如导出页首帧与末帧缩略图）：复用同一个一次性预览会话顺序取帧，
     * 避免并发创建多个会话导致背景视频被重复拷贝和重复编译。
     */
    renderStills: (input: {
      projectSessionId: string;
      sourceRevision: Revision;
      timesUs: readonly Micros[];
      size: PreviewSize;
      alphaMode?: PreviewAlphaMode;
      renderBackend?: RenderBackend | null;
      signal?: AbortSignal;
    }): Promise<StillFrameResult[]> =>
      this.transientStills(
        () =>
          this.preview.create({
            source: { kind: 'project', sourceId: input.projectSessionId, sourceRevision: input.sourceRevision },
            size: input.size,
            alphaMode: input.alphaMode ?? 'opaque',
            ...(input.renderBackend ? { renderBackend: input.renderBackend } : {}),
          }, input.signal),
        input.timesUs,
        input.signal,
      ),

    /** 模板候选试看一帧（G16）：创建候选 → 请求一帧 → 等待就绪 → 读取 PNG → 关闭。工程和模板库都不变。 */
    renderCandidateStill: async (
      projectSessionId: string,
      input: PresetApplicationPreviewInput & { timeUs: Micros; signal?: AbortSignal },
    ): Promise<StillFrameResult> => {
      const { timeUs, signal, ...request } = input;
      return this.transientStill(() => this.preview.createPresetCandidate(projectSessionId, request, signal), timeUs, signal);
    },

    /** 模板固定试样一帧（G17）：创建试样 → 请求一帧 → 等待就绪 → 读取 PNG → 关闭。 */
    renderTemplateStill: (input: TemplatePreviewInput & { timeUs: Micros; signal?: AbortSignal }): Promise<StillFrameResult> => {
      const { timeUs, signal, ...request } = input;
      return this.transientStill(() => this.preview.createTemplatePreview(request, signal), timeUs, signal);
    },
  };

  /** 一次性静态帧：先排队占一个名额，再创建会话、取一帧、关闭；名额在关闭请求返回后才让出。 */
  private async transientStill(create: () => Promise<PreviewSessionResponse>, timeUs: Micros, signal?: AbortSignal): Promise<StillFrameResult> {
    const [result] = await this.transientStills(create, [timeUs], signal);
    return result!;
  }

  /** 一次性静态多帧：只占一个名额并复用同一个预览会话顺序取帧，关闭后再释放名额。 */
  private async transientStills(create: () => Promise<PreviewSessionResponse>, timesUs: readonly Micros[], signal?: AbortSignal): Promise<StillFrameResult[]> {
    if (timesUs.length === 0) return [];
    await this.acquireTransientPreview(signal);
    try {
      if (signal?.aborted) throw abortError();
      return await this.stillsOf(await create(), timesUs, signal);
    } finally {
      this.releaseTransientPreview();
    }
  }

  private acquireTransientPreview(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortError());
    if (this.transientPreviews < MAX_TRANSIENT_PREVIEWS) {
      this.transientPreviews++;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const grant = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        const index = this.transientWaiters.indexOf(grant);
        if (index >= 0) this.transientWaiters.splice(index, 1);
        reject(abortError());
      };
      this.transientWaiters.push(grant);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** 有人排队就把名额直接交给下一个，计数不变。 */
  private releaseTransientPreview(): void {
    const next = this.transientWaiters.shift();
    if (next) next();
    else this.transientPreviews--;
  }

  /** 名额满时退避重试；signal 中止后不再发新的创建（已经发出的照常等结果）。 */
  private async withPreviewQuota<T>(create: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw abortError();
      try {
        return await create();
      } catch (error) {
        const delay = PREVIEW_QUOTA_RETRY_MS[attempt];
        if (delay === undefined || !(error instanceof BackendError && error.code === 'sessionQuotaExceeded')) throw error;
        await sleep(delay, signal);
      }
    }
  }

  /** 在刚建好的预览会话上顺序取一帧或多帧，读完字节后关闭会话（关闭后帧可能 404）。 */
  private async stillsOf(preview: PreviewSessionResponse, timesUs: readonly Micros[], signal?: AbortSignal): Promise<StillFrameResult[]> {
    const sourceRevision = preview.source.sourceRevision;
    let requestSeq: Sequence | undefined;
    const results: StillFrameResult[] = [];
    try {
      for (const timeUs of timesUs) {
        if (signal?.aborted) throw abortError();
        requestSeq = nextSequence(requestSeq);
        const accepted = await this.preview.requestFrame(preview.previewId, {
          expectedSourceRevision: sourceRevision,
          previewGeneration: preview.previewGeneration,
          requestSeq,
          timeUs,
          intent: 'playback',
        });
        const frame = await this.preview.waitForFrame(
          preview.previewId,
          { generation: accepted.previewGeneration, sourceRevision, requestSeq },
          signal ? { signal } : {},
        );
        const content = await this.preview.fetchFrame(frame, signal);
        results.push({ frame, preview, ...content });
      }
      return results;
    } finally {
      await this.preview.closeBestEffort(preview.previewId, { expectedPreviewGeneration: preview.previewGeneration, expectedSourceRevision: sourceRevision });
    }
  }

  /** Stream authorized export files through the Electron main process to a selected directory. */
  writeExportFiles(jobId: string, directoryId: string, projectName: string): Promise<{ displayPath: string; fileCount: number }> {
    const session = this.requireConn().session;
    const authorization = session.authHeaders('access').Authorization;
    const desktop = window.makoDesktopFiles;
    if (!desktop || !authorization) throw new Error('保存独立视频需要已连接的桌面应用。');
    return desktop.writeExportFiles({ directoryId, jobId, projectName, clientId: session.identity.clientId, authorization });
  }

  /** 鉴权读取任意二进制端点（相对路径用 baseUrl 拼接）。 */
  fetchBinary(url: string, options?: FetchBinaryOptions): Promise<BinaryResult> {
    return fetchBinary(this.sender, url, options);
  }

  // ── 内部：请求发送与重试 ───────────────────────────────

  private readonly sender = <T>(request: TransportRequest) => this.send<T>(request);

  /**
   * 发送请求并按决策表重试（设计 §3.3）。有 receipt 的是有副作用请求：
   * 重试一律复用同一 requestId 和同一 deadline，直到 deadline 前 5 秒，之后报告结果未知。
   */
  private async send<T>(request: TransportRequest, receipt?: Receipt): Promise<TransportResponse<T>> {
    return this.sendOnConnection<T>(this.requireConn(), request, receipt);
  }

  /** 初始化期间，只有读取能力和状态可以直接使用已有凭证、尚未就绪的连接。 */
  private async sendOnConnection<T>(conn: Connection, request: TransportRequest, receipt?: Receipt): Promise<TransportResponse<T>> {
    let resumed = false;
    for (let attempt = 0; ; attempt++) {
      if (UNUSABLE_STATES.has(conn.session.state)) {
        throw new ConnectionUnavailableError(conn.session.state);
      }
      try {
        return await conn.transport.request<T>(request);
      } catch (error) {
        if (isAbortError(error)) throw error;
        const decision = decideRetry(error, receipt !== undefined);
        if (conn.signal.aborted) {
          if (receipt && (decision === 'retry' || decision === 'unknownOutcome')) throw new OutcomeUnknownError(receipt.requestId, error);
          throw error;
        }
        if (decision === 'resume' && !resumed) {
          resumed = true;
          await conn.session.resume();
          continue;
        }
        if (decision === 'reauthenticate') {
          const state = await conn.session.handleUnauthorized();
          if (state === 'ready' && !resumed) {
            resumed = true;
            continue;
          }
          throw state === 'ready' ? error : new ConnectionUnavailableError(state, { cause: error });
        }
        if (decision === 'hostRestarted') {
          conn.session.markHostRestarted();
          throw new ConnectionUnavailableError('hostRestarted', { cause: error });
        }
        if (decision === 'unknownOutcome' && receipt) throw new OutcomeUnknownError(receipt.requestId, error);
        if (decision === 'retry') {
          const delay = retryDelayMs(attempt);
          if (receipt) {
            if (conn.clock.now() + delay >= receipt.deadlineMs - RECEIPT_RETRY_MARGIN_MS) {
              throw new OutcomeUnknownError(receipt.requestId, error);
            }
          } else if (attempt >= MAX_READ_RETRIES) {
            void this.probeServer();
            throw error;
          }
          if (error instanceof NetworkError && attempt >= 1) {
            // 连续连不上：核对启动信息，Server 已换地址时不再对旧地址空转。
            await this.probeServer();
            if (conn.session.state === 'hostRestarted') throw new ConnectionUnavailableError('hostRestarted', { cause: error });
          }
          await sleep(delay, request.signal);
          continue;
        }
        throw error;
      }
    }
  }

  private async postJob(path: string, operation: string, body: Record<string, unknown>): Promise<JobResponse> {
    const receipt = this.requireConn().receipts.create(operation);
    const { data } = await this.send<JobResponse>(
      { method: 'POST', path, json: { ...body, metadata: toMetadata(receipt) }, auth: 'access', label: `jobs.${operation}` },
      receipt,
    );
    return data;
  }

  /** 事件流 resync：重新 GET client state，通知订阅者重读，返回新游标。 */
  private async resync(conn: Connection, reason: string): Promise<string> {
    const state = await this.readClientState(conn);
    conn.signal.throwIfAborted();
    for (const summary of state.sessions) this.queue.observeRevision(summary.projectSessionId, summary.projectRevision);
    this.emit('resync', { reason, state });
    return state.eventCursor;
  }

  private observeEvent(event: BackendEvent): void {
    const summary = event.summary;
    if (!summary || event.hostInstanceId !== this.conn?.session.snapshot.get().hostInstanceId) return;
    try {
      checkSummary(summary);
    } catch {
      return;
    }
    if (event.type === 'project.closed') this.queue.forget(summary.projectSessionId);
    else this.queue.observeRevision(summary.projectSessionId, summary.projectRevision);
  }

  private onSessionChange(conn: Connection): void {
    if (this.conn !== conn) return;
    const state = conn.session.state;
    if (state === 'ready' && conn.session.snapshot.get().heartbeat === 'failing') void this.probeServer();
    if (UNUSABLE_STATES.has(state)) {
      conn.events.stop();
      if (state === 'hostRestarted') {
        this.queue.reset('Server 已重启');
        this.emit('reset', { reason: conn.session.snapshot.get().reason ?? 'Server 已重启' });
      }
    }
    this.refreshSnapshot(conn);
  }

  private refreshSnapshot(conn: Connection): void {
    if (this.conn !== conn) return;
    const session = conn.session.snapshot.get();
    const cursor = conn.events.cursor;
    this.state$.set({
      ...session,
      // 会话 ready 仅表示凭证可用，编辑器还要等待能力、状态与事件订阅。
      state: conn.initialized || UNUSABLE_STATES.has(session.state) ? session.state : 'connecting',
      baseUrl: conn.bootstrap.baseUrl,
      serverOffsetMs: conn.clock.offset,
      events: { status: conn.events.status, ...(cursor ? { cursor } : {}), ...conn.events.stats },
      ...(conn.capabilities ? { productVersion: conn.capabilities.productVersion } : {}),
    });
  }

  private requireConn(): Connection {
    if (!this.conn?.initialized || this.disposed) throw new ConnectionUnavailableError(this.disposed ? 'disposed' : this.state$.get().state);
    return this.conn;
  }

  private teardownConnection(): void {
    const conn = this.conn;
    this.conn = undefined;
    this.lifetime?.abort();
    this.lifetime = undefined;
    if (!conn) return;
    this.queue.reset('连接已断开');
    conn.events.stop();
    conn.session.dispose();
    for (const dispose of conn.disposers) dispose();
  }

  private attachEnvironment(): void {
    const env = this.options.environment === undefined ? browserEnvironment() : this.options.environment;
    if (!env) return;
    if (env.onVisible) this.environmentDisposers.push(env.onVisible(() => this.conn?.session.notifyVisible()));
    // 页面隐藏／卸载时主动断开事件流，释放服务端连接名额；bfcache 恢复时续接。
    if (env.onPageHide) this.environmentDisposers.push(env.onPageHide(() => this.conn?.events.stop()));
    if (env.onPageShow) {
      this.environmentDisposers.push(
        env.onPageShow((persisted) => {
          const conn = this.conn;
          if (!persisted || !conn?.initialized || conn.session.state !== 'ready') return;
          conn.session.notifyVisible();
          conn.events.start(conn.events.cursor);
        }),
      );
    }
  }
}

function defaultIdentityStore(): IdentityStore {
  try {
    if (typeof sessionStorage !== 'undefined') return new WebStorageIdentityStore(sessionStorage);
  } catch {
    // 访问被禁止时退回内存。
  }
  return new MemoryIdentityStore();
}

function browserEnvironment(): BrowserEnvironment | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  return {
    onVisible: (callback) => {
      const handler = () => {
        if (document.visibilityState === 'visible') callback();
      };
      document.addEventListener('visibilitychange', handler);
      return () => document.removeEventListener('visibilitychange', handler);
    },
    onPageHide: (callback) => {
      window.addEventListener('pagehide', callback);
      return () => window.removeEventListener('pagehide', callback);
    },
    onPageShow: (callback) => {
      const handler = (event: PageTransitionEvent) => callback(event.persisted);
      window.addEventListener('pageshow', handler);
      return () => window.removeEventListener('pageshow', handler);
    },
  };
}

/** 两个仍为 JSON number 的 Int64 字段要求安全整数。 */
function checkSummary(summary: ProjectSessionSummary): void {
  assertSafeJsonInteger(summary.audioDurationUs, 'summary.audioDurationUs');
}

/** 作者草稿的预览来源；建会话与换输入共用。 */
export function authorDraftSource(draftId: string, draftRevision: string, authorSourceRevision: string, sample: AuthorDraftSampleSelection): PreviewSource {
  return { kind: 'authorDraft', sourceId: draftId, sourceRevision: draftRevision, authorSourceRevision, templateSample: sample };
}

function enc(id: string): string {
  return encodeURIComponent(id);
}

function describe(error: unknown): string {
  if (error instanceof BackendError) return `${error.code ?? `HTTP ${error.status}`}：${error.message}`;
  return error instanceof Error ? error.message : String(error);
}

function abortError(): DOMException {
  return new DOMException('已中止', 'AbortError');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function pageQuery(page: { offset?: number; limit?: number }): Record<string, string | undefined> {
  return {
    offset: page.offset === undefined ? undefined : String(page.offset),
    limit: page.limit === undefined ? undefined : String(page.limit),
  };
}
