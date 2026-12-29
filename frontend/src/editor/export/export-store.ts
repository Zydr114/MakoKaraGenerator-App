// 导出页状态（W5 设计 §2.4）：能力、格式选择、编排里各来源的动画策略（歌词时间检查用）、实时抽帧与导出性能，
// 正式验证与导出任务各一个（进度、取消、终态后的报告与诊断、成片下载）。
// 不依赖 React。每个工程一个，由 App 持有；离开导出页时任务不停，回来仍能看到。

import { BackendError, ObservableValue, OutcomeUnknownError, type MakoClient } from '../../client';
import {
  EXPORT_QUALITIES,
  isExportFailureReport,
  type BackendDiagnostic,
  type ExportCapabilities,
  type ExportFailureReport,
  type ExportFormat,
  type ExportMetrics,
  type ExportQuality,
  type ExportReport,
  type ExportVideoEncoder,
  type JobResponse,
  type JobSummary,
  type MotionBlurSettings,
  type Revision,
  type ValidationCapabilities,
  type ValidationReport,
  type AudioMatrix,
  type AudioModelsResponse,
  type AudioExportPlan,
} from '../../protocol';
import { FOLLOW_DEFAULT, renderBackendField, type RenderBackendRequest } from '../model/render-device';
import { isTimed } from '../model/lyrics';
import { failureText, isTerminal, jobFailureText } from '../model/render-job';
import { renderBackendErrorText } from '../preview/render-device';
import { FORMAT_ORDER, exportFormat, selectedEncoder } from '../model/export-format';
import { canSetSpeed, encodingControls, type EncodingDraft } from '../model/export-encoding';
import { timingProblems, type TimingProblem, type TimingSpot } from '../model/export-readiness';
import { errorText, type EditorSession, type EditorState } from '../session/editor-session';

export type RenderKind = 'validation' | 'export';

export type SubmitPhase = 'submitting' | 'reconciling';

export interface JobTrack {
  kind: RenderKind;
  /** 最近一次读到的任务（事件摘要合并进来）。 */
  job: JobResponse;
  separationDevice?: string;
  cancelling: boolean;
  /** 终态后的报告已读完（或读取失败）。事件摘要可能先带来终态，这之前报告还没读。 */
  settled: boolean;
  /** 终态后读取的报告。 */
  validationReport?: ValidationReport;
  exportReport?: ExportReport;
  failureReport?: ExportFailureReport;
  /** 失败、取消、结果未知时的说明。 */
  error?: string;
}

export interface ExportSample {
  completedFrames: number;
  totalFrames: number;
  elapsedSeconds: number;
  instantFps?: number;
  averageFps?: number;
  cpuPercent?: number;
  gpuPercent?: number;
  outputBytes?: number;
}

interface PreviewFrame {
  jobId: string;
  url?: string;
  sequence: number;
  frameIndex?: number;
  timeUs?: number;
}

/** 只读取任务所在修订的主歌词一次。随抽帧时间前进，最多留一帧，优先避开句首、句尾。 */
function lyricFrameSelector(state: EditorState, revision: Revision) {
  if (state.refreshFailed || state.syncing || state.summary.projectRevision !== revision || state.linesRevision !== revision) return;
  const lines = state.linesByBranch[state.primaryBranchId ?? state.branchId] ?? [];
  const spans = lines.flatMap(line => isTimed(line) && line.text.trim() && line.endUs > line.startUs
    ? [{ start: line.startUs, end: line.endUs }] : []).sort((a, b) => b.start - a.start);
  const margin = 300_000;
  let best = -1;
  return (time: number) => {
    while (spans.length && spans.at(-1)!.end <= time) spans.pop();
    const span = spans.at(-1);
    if (!span || time < span.start) return false;
    const score = Math.min(time - span.start, span.end - time);
    if (score <= best) return false;
    best = score;
    if (score >= margin) spans.length = 0;
    return true;
  };
}

export interface ExportState {
  /** 还没读到时为 undefined；读取失败时为 null。 */
  capabilities?: ExportCapabilities | null | undefined;
  validationCapabilities?: ValidationCapabilities | null | undefined;
  capabilitiesError?: string;
  format: ExportFormat;
  quality?: ExportQuality;
  videoEncoder?: ExportVideoEncoder;
  encodingDraft?: EncodingDraft | undefined;
  includeAudio: boolean;
  /** 只用于下一次成功登记的导出。省略时由后端固定当前工程的快门设置。 */
  motionBlurOverride?: MotionBlurSettings | undefined;
  /** 可选高级验证：启用后执行完整逐帧解码验证（ffprobe -count_frames），较慢。 */
  fullDecodeVerification?: boolean;
  audioMatrix?: AudioMatrix | undefined;
  audioModels?: AudioModelsResponse;
  audioModelsError?: string | undefined;
  audioModelBusy?: string | undefined;
  audioPlan?: AudioExportPlan | undefined;
  /** 编排里各来源的动画策略（按修订读；后端没有编排读取时为空）。 */
  policies?: { revision: Revision; byBranch: Record<string, string | null | undefined>; failed?: boolean };
  /** 仅在这份估算清单内记录用户主动定位到哪里，不表示核对通过。 */
  estimateVisits?: { targets: NonNullable<EditorState['estimates']>['targets']; count: number };
  livePreviewEnabled: boolean;
  livePreview?: PreviewFrame;
  lyricPreview?: PreviewFrame | undefined;
  exportTelemetry?: { jobId: string; latest?: ExportMetrics; samples: ExportSample[] };
  /** 正式验证每种输出检查的帧数；未改时用默认值。 */
  validationFrames?: number;
  validation?: JobTrack;
  exportJob?: JobTrack;
  /** 正在提交请求，或在结果未知后向后端核对权威状态。 */
  submitting?: Partial<Record<RenderKind, SubmitPhase>> | undefined;
  /** 发起任务时就被拒绝（例如 422）。 */
  submitError?: { kind: RenderKind; text: string } | undefined;
}

export const ORCHESTRATION_READ = 'project-sessions.orchestration.read';

export interface TimingReview {
  problems: readonly TimingProblem[];
  spots: readonly TimingSpot[];
  status: 'checking' | 'stale' | 'fallback' | 'ready';
  revision: Revision;
}

export class ExportStore {
  readonly state$ = new ObservableValue<ExportState>({ format: 'opaqueMp4', videoEncoder: 'auto', includeAudio: true, livePreviewEnabled: true });
  private readonly abort = new AbortController();
  private formatInitialized = false;
  private previewRequest: AbortController | undefined;
  private wantedSequence = 0;
  private selectLyricFrame: ((time: number) => boolean) | undefined;
  private policiesRevision: Revision | undefined;
  private reviewed?: {
    lines: EditorState['linesByBranch'];
    branches: EditorState['branches'];
    policies: ExportState['policies'];
    value: TimingReview;
  };

  constructor(
    private readonly client: MakoClient,
    private readonly session: EditorSession,
    /** 渲染设备偏好：正式验证、导出都按它传 renderBackend（渲染设备设计 §2.2）。 */
    private readonly device: RenderBackendRequest = FOLLOW_DEFAULT,
  ) {
    void this.loadCapabilities();
  }

  get state(): ExportState {
    return this.state$.get();
  }

  private patch(next: Partial<ExportState>): void {
    if (this.abort.signal.aborted) return;
    this.state$.set({ ...this.state, ...next });
  }

  dispose(): void {
    this.abort.abort();
    this.clearPreview();
  }

  // ── 能力与选择 ──

  async loadCapabilities(): Promise<void> {
    this.patch({ capabilities: undefined, validationCapabilities: undefined });
    const [exportCaps, validationCaps] = await Promise.allSettled([this.client.exportCapabilities(), this.client.validationCapabilities()]);
    this.patch({
      capabilities: exportCaps.status === 'fulfilled' ? exportCaps.value : null,
      validationCapabilities: validationCaps.status === 'fulfilled' ? validationCaps.value : null,
      ...(exportCaps.status === 'rejected' ? { capabilitiesError: `读取导出能力失败：${errorText(exportCaps.reason)}` } : {}),
    });
    const caps = exportCaps.status === 'fulfilled' ? exportCaps.value : undefined;
    if (!caps) return;
    if (this.state.quality === undefined) this.patch({ quality: isQuality(caps.quality) ? caps.quality : 'standard' });
    // 只在尚未选择格式时调整初始选项，较迟返回的能力不能改写用户已做的选择。
    const { format } = this.state;
    this.setFormat(!this.formatInitialized && caps.enabled && !caps.formats.includes(format)
      ? FORMAT_ORDER.find(id => caps.formats.includes(id)) ?? format : format);
  }

  setFormat(format: ExportFormat): void {
    this.formatInitialized = true;
    const profile = exportFormat(format, this.state.capabilities);
    this.patch({
      format,
      ...(profile.selectableEncoder && { videoEncoder: selectedEncoder(profile, this.state.videoEncoder) }),
      ...(format !== this.state.format || !profile.qualityRange ? { encodingDraft: undefined } : {}),
    });
  }

  setQuality(quality: ExportQuality): void {
    this.patch({ quality });
  }

  setVideoEncoder(videoEncoder: ExportVideoEncoder): void {
    const draft = this.state.encodingDraft;
    const profile = exportFormat(this.state.format, this.state.capabilities);
    this.patch({ videoEncoder, ...(draft && !canSetSpeed(profile, videoEncoder) && { encodingDraft: { ...draft, speedPreset: 'default' } }) });
  }

  setEncodingDraft(encodingDraft: EncodingDraft | undefined): void {
    this.patch({ encodingDraft });
  }

  setIncludeAudio(includeAudio: boolean): void {
    const draft = this.state.encodingDraft;
    this.patch({ includeAudio, ...(draft && !includeAudio && { encodingDraft: { ...draft, audioBitrate: '' } }) });
  }

  setMotionBlurOverride(motionBlurOverride: MotionBlurSettings | undefined): void {
    if (!this.submitting('export')) this.patch({ motionBlurOverride });
  }

  setFullDecodeVerification(fullDecodeVerification: boolean): void {
    this.patch({ fullDecodeVerification });
  }

  planAudioMatrix(matrix: AudioMatrix, signal: AbortSignal): Promise<AudioExportPlan> {
    return this.client.audioExportPlan(matrix, signal);
  }

  applyAudioMatrix(matrix: AudioMatrix, plan: AudioExportPlan): void {
    this.patch({ audioMatrix: matrix, audioPlan: plan });
  }

  clearAudioMatrix(): void {
    this.patch({ audioMatrix: undefined, audioPlan: undefined });
  }

  async writeExportFiles(directoryId: string, projectName: string) {
    const track = this.state.exportJob;
    if (!track?.exportReport || track.exportReport.audioMatrix?.fileSet !== 'files-v1')
      throw new Error('还没有可以写入目录的独立视频。');
    return this.client.writeExportFiles(track.job.jobId, directoryId, projectName);
  }

  async loadAudioModels(): Promise<void> {
    try { this.patch({ audioModels: await this.client.audioModels.list(), audioModelsError: undefined }); }
    catch (error) { this.patch({ audioModelsError: errorText(error) }); }
  }

  async prepareAudioModel(id: string, file?: File): Promise<void> {
    if (this.state.audioModelBusy) return;
    this.patch({ audioModelBusy: id, audioModelsError: undefined });
    try {
      if (file) await this.client.audioModels.import(id, file, this.abort.signal);
      else await this.client.audioModels.download(id, this.abort.signal);
      await this.loadAudioModels();
    } catch (error) { this.patch({ audioModelsError: errorText(error) }); }
    finally { this.patch({ audioModelBusy: undefined }); }
  }

  async registerAudioModel(file: File) {
    if (this.state.audioModelBusy) return;
    this.patch({ audioModelBusy: 'register', audioModelsError: undefined });
    try {
      const result = await this.client.audioModels.register(JSON.parse(await file.text()));
      await this.loadAudioModels();
      return result.model;
    } catch (error) { this.patch({ audioModelsError: errorText(error) }); }
    finally { this.patch({ audioModelBusy: undefined }); }
  }

  setValidationFrames(frames: number): void {
    this.patch({ validationFrames: frames });
  }

  /** 只在导出或暂停修复时调用，纯计时修订复用已确认的分轨策略。 */
  async loadPolicies(revision: Revision): Promise<void> {
    if (!this.session.supports(ORCHESTRATION_READ) || this.policiesRevision === revision || this.abort.signal.aborted) return;
    this.policiesRevision = revision;
    const saved = this.state.policies;
    if (saved && !saved.failed && this.session.hasOnlyTimingChanges(saved.revision, revision)) {
      this.patch({ policies: { ...saved, revision } });
      return;
    }
    try {
      const orchestration = await this.client.projects.orchestration(this.session.projectSessionId, revision);
      if (this.policiesRevision !== revision) return;
      if (orchestration.projectRevision !== revision || orchestration.projectSessionId !== this.session.projectSessionId) {
        throw new Error('编排与当前工程修订不符');
      }
      const byBranch: Record<string, string | null | undefined> = {};
      for (const program of orchestration.programs) byBranch[program.branchId] = program.animationPolicy;
      this.patch({ policies: { revision, byBranch } });
    } catch {
      if (this.policiesRevision !== revision) return;
      this.policiesRevision = undefined;
      this.patch({ policies: { revision, byBranch: {}, failed: true } });
    }
  }

  /** 不订阅音频。遥测、选区和任务进度的变化不重算全曲。 */
  timingReview(): TimingReview {
    const state = this.session.state;
    const revision = state.summary.projectRevision;
    const latest = this.session.latestRevision;
    const stale = state.refreshFailed || (latest !== undefined && latest !== revision);
    const policies = this.state.policies;
    const pending = this.session.supports(ORCHESTRATION_READ) && policies?.revision !== revision;
    if (state.pendingCommands || state.syncing || stale || pending) {
      return { status: stale && !state.syncing && !state.pendingCommands ? 'stale' : 'checking', problems: [], spots: [], revision };
    }
    const { branches, linesByBranch: lines } = state;
    const cached = this.reviewed;
    if (cached && cached.lines === lines && cached.branches === branches && cached.value.revision === revision && cached.policies === policies) {
      return cached.value;
    }
    const sources = branches ?? [{ id: state.branchId, name: '主歌词', role: 'primary' as const, timingMode: 'independent' as const }];
    const problems = timingProblems(sources.map(b => ({ ...b, animationPolicy: policies?.byBranch[b.id] })), lines);
    const value: TimingReview = { status: policies?.failed ? 'fallback' : 'ready', revision, problems, spots: problems.flatMap(p => p.spots) };
    this.reviewed = { lines, branches, policies, value };
    return value;
  }

  get estimateCursor() {
    const estimates = this.session.state.estimates;
    if (!estimates?.targets.length || estimates.revision !== this.session.latestRevision) return;
    const { targets } = estimates;
    const visits = this.state.estimateVisits;
    const count = visits?.targets === targets ? visits.count : 0;
    const index = count % targets.length;
    return { target: targets[index]!, index, finished: count === targets.length };
  }

  visitEstimate(index: number): void {
    const targets = this.session.state.estimates?.targets;
    if (targets && this.estimateCursor?.index === index) this.patch({ estimateVisits: { targets, count: index + 1 } });
  }

  setLivePreviewEnabled(enabled: boolean): void {
    if (enabled === this.state.livePreviewEnabled) return;
    if (!enabled) {
      this.previewRequest?.abort();
      this.previewRequest = undefined;
    }
    this.patch({ livePreviewEnabled: enabled });
    if (enabled) void this.fetchPreview();
  }

  private clearPreview(): void {
    this.previewRequest?.abort();
    this.previewRequest = undefined;
    this.wantedSequence = 0;
    this.selectLyricFrame = undefined;
    const { livePreview, lyricPreview } = this.state;
    if (livePreview?.url) URL.revokeObjectURL(livePreview.url);
    if (lyricPreview?.url && lyricPreview !== livePreview) URL.revokeObjectURL(lyricPreview.url);
  }

  private async fetchPreview(): Promise<void> {
    const { livePreview: preview, livePreviewEnabled } = this.state;
    const wanted = this.wantedSequence;
    if (!preview || !livePreviewEnabled || this.abort.signal.aborted || this.previewRequest || wanted <= preview.sequence) return;
    const request = new AbortController();
    this.previewRequest = request;
    try {
      const result = await this.client.jobs.exportPreview(preview.jobId, { signal: request.signal });
      const current = this.state.livePreview;
      if (request.signal.aborted || current?.jobId !== preview.jobId || !result || result.sequence <= current.sequence) return;
      const { blob, ...metadata } = result;
      const retained = this.state.lyricPreview;
      const frame = { jobId: preview.jobId, url: URL.createObjectURL(blob), ...metadata };
      const keep = frame.timeUs !== undefined && this.selectLyricFrame?.(frame.timeUs);
      this.patch({ livePreview: frame, ...(keep && { lyricPreview: frame }) });
      // 预览和回看可共享同一张 JPEG，无需再次请求或渲染。
      if (current.url && current !== retained) URL.revokeObjectURL(current.url);
      if (keep && retained?.url) URL.revokeObjectURL(retained.url);
    } catch {
      // 抽帧读取失败时保留已显示的画面，下一次进度更新可以重试。
    } finally {
      if (this.previewRequest === request) {
        this.previewRequest = undefined;
        // 请求期间只记最新序号；204 不自旋，等下一次进度通知。
        if (this.wantedSequence > wanted) void this.fetchPreview();
      }
    }
  }

  // ── 正式验证与导出任务 ──

  submitting(kind: RenderKind): SubmitPhase | undefined {
    return this.state.submitting?.[kind];
  }

  running(kind: RenderKind): boolean {
    if (this.submitting(kind)) return true;
    const track = kind === 'validation' ? this.state.validation : this.state.exportJob;
    return !!track && (!isTerminal(track.job.state) || !track.settled);
  }

  async startValidation(framesPerOutput: number): Promise<void> {
    await this.start('validation', () => this.client.projects.validate(this.session.projectSessionId, { framesPerOutput, ...renderBackendField(this.device) }));
  }

  async startExport(includeAudio: boolean): Promise<void> {
    const { format, quality, videoEncoder, audioMatrix, fullDecodeVerification, motionBlurOverride } = this.state;
    const profile = exportFormat(format, this.state.capabilities);
    const withAudio = includeAudio && profile.supportsAudio;
    const encoding = encodingControls(profile, videoEncoder, withAudio, this.state.encodingDraft);
    if (encoding?.error) {
      this.patch({ submitError: { kind: 'export', text: encoding.error } });
      return;
    }
    await this.start('export', () =>
      this.client.projects.exportVideo(this.session.projectSessionId, {
        format,
        includeAudio: withAudio,
        ...(motionBlurOverride && { motionBlur: motionBlurOverride }),
        ...(withAudio && audioMatrix ? { audioMatrix } : {}),
        ...(profile.supportsQuality && quality ? { quality } : {}),
        ...(profile.selectableEncoder ? { videoEncoder: selectedEncoder(profile, videoEncoder) } : {}),
        ...(encoding?.options && { encodingOptions: encoding.options }),
        ...(fullDecodeVerification ? { verificationMode: 'fullDecode' as const } : {}),
        ...renderBackendField(this.device),
      }),
    );
  }

  private setSubmitting(kind: RenderKind, phase: SubmitPhase | undefined): void {
    const next: Partial<Record<RenderKind, SubmitPhase>> = { ...this.state.submitting };
    if (phase) next[kind] = phase;
    else delete next[kind];
    this.patch({ submitting: Object.keys(next).length > 0 ? next : undefined });
  }

  private async start(kind: RenderKind, create: () => Promise<JobResponse>): Promise<void> {
    if (this.running(kind)) return;
    this.setSubmitting(kind, 'submitting');
    if (this.state.submitError?.kind === kind) this.patch({ submitError: undefined });
    let job: JobResponse | undefined;
    try {
      job = await create();
    } catch (error) {
      if (this.abort.signal.aborted) return;
      if (error instanceof OutcomeUnknownError) {
        job = await this.reconcileSubmittedJob(kind);
        if (this.abort.signal.aborted) return;
        if (!job) {
          this.setSubmitting(kind, undefined);
          return;
        }
      } else {
        this.setSubmitting(kind, undefined);
        const code = error instanceof BackendError ? (error.failureCode ?? error.code ?? undefined) : undefined;
        const device = renderBackendErrorText(error);
        this.patch({ submitError: { kind, text: device ? `${device}。可以在顶栏改用别的渲染设备后重新开始。` : failureText(code, errorText(error)) } });
        return;
      }
    }
    // 拒绝和结果仍未知时保留草稿供重试。登记成功（含核对接管）后才恢复继承。
    if (kind === 'export' && this.state.motionBlurOverride) this.patch({ motionBlurOverride: undefined });
    this.setSubmitting(kind, undefined);
    if (this.abort.signal.aborted) return;
    this.setTrack(kind, { kind, job, cancelling: false, settled: false });
    await this.watch(kind, job.jobId);
  }

  /** 提交结果未知时重新读取权威 client state：若后端已创建并运行同类任务则自动接管跟踪，否则提示可安全重试。 */
  private async reconcileSubmittedJob(kind: RenderKind): Promise<JobResponse | undefined> {
    this.setSubmitting(kind, 'reconciling');
    try {
      const state = await this.client.clientState();
      if (this.abort.signal.aborted) return undefined;
      const active = (state.jobs ?? []).find(
        (item) => item.kind === kind && item.projectSessionId === this.session.projectSessionId && !isTerminal(item.state),
      );
      if (active) {
        return await this.client.jobs.get(active.jobId, this.abort.signal);
      }
      this.patch({
        submitError: {
          kind,
          text: '提交请求的结果未知，已向后端核对权威状态：当前没有进行中的任务，可以安全重试。',
        },
      });
      return undefined;
    } catch (reconcileError) {
      if (this.abort.signal.aborted) return undefined;
      this.patch({
        submitError: {
          kind,
          text: `提交请求的结果未知，且核对后端权威状态失败：${errorText(reconcileError)}。请确认后端状态后再决定是否重试。`,
        },
      });
      return undefined;
    }
  }

  private track(kind: RenderKind): JobTrack | undefined {
    return kind === 'validation' ? this.state.validation : this.state.exportJob;
  }

  private setTrack(kind: RenderKind, track: JobTrack): void {
    if (kind === 'validation') {
      this.patch({ validation: track });
      return;
    }
    const { job } = track;
    const previous = this.state.exportJob;
    const isNewJob = previous?.job.jobId !== job.jobId;
    const progress = job.progress;
    const separationDevice = progress?.phaseDevice ?? (isNewJob ? undefined : previous?.separationDevice);
    const exportJob = { ...track };
    if (separationDevice === undefined) delete exportJob.separationDevice;
    else exportJob.separationDevice = separationDevice;
    if (previous?.job === job) {
      this.patch({ exportJob });
      return;
    }

    if (isNewJob) this.clearPreview();
    if (!this.selectLyricFrame && job.input && (!job.projectSessionId || job.projectSessionId === this.session.projectSessionId)) {
      this.selectLyricFrame = lyricFrameSelector(this.session.state, job.input.sourceRevision);
    }
    const telemetry = isNewJob ? undefined : this.state.exportTelemetry;
    let samples = telemetry?.samples ?? [];
    let latest = telemetry?.latest;
    const metrics = progress?.exportMetrics;
    if (progress && metrics) {
      const last = samples.at(-1);
      const elapsedSeconds = metrics.elapsedSeconds ?? last?.elapsedSeconds ?? 0;
      // SSE 与轮询可交错抵达。较早的快照不能倒退曲线或覆盖最新读数。
      if (!last || (elapsedSeconds >= last.elapsedSeconds && progress.completedFrames >= last.completedFrames)) {
        latest = metrics;
        if (last?.elapsedSeconds !== elapsedSeconds || last.completedFrames !== progress.completedFrames) {
          samples = [...samples.slice(-179), {
            completedFrames: progress.completedFrames,
            totalFrames: progress.totalFrames,
            elapsedSeconds,
            ...(metrics.instantFps !== undefined && { instantFps: metrics.instantFps }),
            ...(metrics.averageFps !== undefined && { averageFps: metrics.averageFps }),
            ...(metrics.cpuUtilizationPercent !== undefined && { cpuPercent: metrics.cpuUtilizationPercent }),
            ...(metrics.gpuUtilizationPercent !== undefined && { gpuPercent: metrics.gpuUtilizationPercent }),
            ...(metrics.currentOutputBytes !== undefined && { outputBytes: metrics.currentOutputBytes }),
          }];
        }
      }
      this.wantedSequence = Math.max(this.wantedSequence, metrics.previewSequence ?? 0);
    }
    this.patch({
      exportJob,
      ...(isNewJob && { livePreview: { jobId: job.jobId, sequence: 0 }, lyricPreview: undefined }),
      exportTelemetry: { jobId: job.jobId, samples, ...(latest && { latest }) },
    });
    if (metrics?.previewSequence) void this.fetchPreview();
  }

  private update(kind: RenderKind, jobId: string, patch: (track: JobTrack) => JobTrack): void {
    const track = this.track(kind);
    if (track?.job.jobId === jobId) this.setTrack(kind, patch(track));
  }

  private async watch(kind: RenderKind, jobId: string): Promise<void> {
    let job: JobResponse;
    try {
      job = await this.client.jobs.waitForTerminal(jobId, {
        signal: this.abort.signal,
        onProgress: (current) => this.update(kind, jobId, (t) => ({ ...t, job: mergeJob(t.job, current) })),
      });
    } catch (error) {
      if (this.abort.signal.aborted) return;
      this.update(kind, jobId, (t) => ({ ...t, settled: true, error: `读取任务状态失败：${errorText(error)}` }));
      return;
    }
    this.update(kind, jobId, (t) => ({ ...t, job, cancelling: false }));
    try {
      if (kind === 'validation') await this.finishValidation(job);
      else await this.finishExport(job);
    } catch (error) {
      if (this.abort.signal.aborted) return;
      this.update(kind, jobId, (t) => ({ ...t, error: `读取报告失败：${errorText(error)}` }));
    } finally {
      this.update(kind, jobId, (t) => ({ ...t, settled: true }));
    }
  }

  /** 验证没通过时任务是 failed，但完整报告照样发布（validationResult 在）；执行错误时没有报告。 */
  private async finishValidation(job: JobResponse): Promise<void> {
    if (job.validationResult) {
      const report = await this.client.jobs.validationResult(job.jobId);
      this.update('validation', job.jobId, (t) => ({ ...t, validationReport: report }));
      return;
    }
    this.update('validation', job.jobId, (t) => ({ ...t, error: terminalText(job) }));
  }

  private async finishExport(job: JobResponse): Promise<void> {
    if (job.state === 'succeeded' || job.failureReportRef) {
      const report = await this.client.jobs.exportResult(job.jobId);
      if (isExportFailureReport(report)) {
        this.update('export', job.jobId, (t) => ({ ...t, failureReport: report, error: terminalText(job, report.failureCode) }));
      } else {
        this.update('export', job.jobId, (t) => ({ ...t, exportReport: report }));
      }
      return;
    }
    this.update('export', job.jobId, (t) => ({ ...t, error: terminalText(job) }));
  }

  /** 请求取消；之后一直显示“正在取消”，直到真正的终态。 */
  async cancel(kind: RenderKind): Promise<void> {
    const track = this.track(kind);
    if (!track || isTerminal(track.job.state) || !track.job.canCancel) return;
    const jobId = track.job.jobId;
    this.update(kind, jobId, (t) => ({ ...t, cancelling: true }));
    try {
      await this.client.jobs.cancel(jobId);
    } catch (error) {
      this.update(kind, jobId, (t) => ({ ...t, cancelling: false, error: `取消没有成功：${errorText(error)}` }));
    }
  }

  /** 取成片（认证读取）。成片保留 1 小时，过期后 404／410。 */
  async download(): Promise<{ blob: Blob; fileName: string | null; contentType: string }> {
    const track = this.state.exportJob;
    if (!track?.exportReport || !track.job.exportResult) throw new Error('还没有可以下载的成片。');
    try {
      const result = await this.client.jobs.exportContent(track.job.jobId, { signal: this.abort.signal });
      if (!result.blob) throw new Error(`成片没有正文（HTTP ${result.status}）。`);
      return { blob: result.blob, fileName: result.fileName, contentType: track.job.exportResult.artifact.contentType };
    } catch (error) {
      if (error instanceof BackendError && (error.status === 404 || error.status === 410)) throw new Error('成片已过期（只保留 1 小时），请重新导出。');
      throw error;
    }
  }
}

function isQuality(value: string): value is ExportQuality {
  return (EXPORT_QUALITIES as readonly string[]).includes(value);
}

/** 事件摘要只带状态和进度：合并进已有的完整任务。 */
function mergeJob(job: JobResponse, current: JobResponse | JobSummary): JobResponse {
  if ('cancellationRequested' in current) return current;
  return {
    ...job,
    state: current.state,
    canCancel: current.canCancel,
    ...(current.progress ? { progress: current.progress } : {}),
    ...(current.failureCode ? { failureCode: current.failureCode } : {}),
  };
}

function terminalText(job: JobResponse, failureCode?: string): string {
  if (job.state === 'cancelled') return '已取消。';
  if (job.state === 'unknown') return '结果未知：后端没能确认这个任务的结果。';
  return jobFailureText(job, failureCode);
}

export type { BackendDiagnostic };
