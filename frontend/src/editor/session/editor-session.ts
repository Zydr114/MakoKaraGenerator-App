// EditorSession（W1 设计 §4.3、W2 设计 §2.2）：一个已打开工程的读模型缓存、选择与命令发送。
// 不依赖 React；页面通过 state$ 订阅。工程内容以后端为准，这里只按修订整体替换缓存，不本地改写。
// 缓存全部来源的行（逐字预览与翻译关联需要），lines 是当前来源的视图。

import { BackendError, ObservableValue, OutcomeUnknownError, type MakoClient, type Unsubscribe } from '../../client';
import { t, type ErrorMessageCode } from '../../i18n';
import {
  isNewerRevision,
  LYRIC_WINDOW_MAX_LIMIT,
  type AnalysisProgress,
  type Composition,
  type PerformerDto,
  type ProjectChangeSet,
  type ProjectCommand,
  type LyricBranchSummary,
  type ProjectCommandResponse,
  type ProjectEditCommand,
  type ProjectSessionSummary,
  type ProjectStyleResponse,
  type ProjectResolvedStyleResponse,
  type ProjectSettings,
  type Revision,
  type TokenTarget,
} from '../../protocol';
import { editBatches } from '../model/edit-batches';
import { fromEditableLine, fromMinimalLine, reconcileSelection, type EditorLine, type EditorToken, type Selection } from '../model/lyrics';
import type { FrameRate } from '../model/time';

/** 读模型来源：原最小投影（lyrics/lines），或 S1 可编辑窗口（按 capabilities 自动选择）。 */
export type ReadModelKind = 'minimal' | 'editable';

export interface EditorNotice {
  level: 'info' | 'warning' | 'error';
  message: string;
  /** 后端错误码或 failureCode，供界面就地提示。 */
  code?: string;
  retryKey?: string;
}

export interface EditorState {
  summary: ProjectSessionSummary;
  /** 只保留本次会话的成功估算，遇到可能改动歌词的修订即失效。不改写后端 Edited 状态。 */
  estimates?: { revision: Revision; targets: readonly TokenTarget[] };
  readModel: ReadModelKind;
  branchId: string;
  branches?: LyricBranchSummary[];
  performers: readonly PerformerDto[];
  /** 主来源（可编辑读模型才有）。 */
  primaryBranchId?: string;
  settings?: ProjectSettings;
  /** 当前来源的行（linesByBranch[branchId] 的视图）。 */
  lines: EditorLine[];
  /** 全部来源的行。 */
  linesByBranch: Readonly<Record<string, EditorLine[]>>;
  /** lines 对应的工程修订。 */
  linesRevision?: Revision;
  selection?: Selection;
  /** 跨页共享的多行选区。只保存用户明确选中的行，不把片段高亮当作选区。 */
  lineRange?: { branchId: string; lineIds: readonly string[]; anchorId: string };
  /** 正在重读读模型。 */
  syncing: boolean;
  /** 刷新中断后不能按照旧投影宣称检查通过。 */
  refreshFailed?: boolean;
  /** 已发出、尚未返回的命令数。 */
  pendingCommands: number;
  notice?: EditorNotice;
}

/** 补丁：值为 undefined 的键会从状态中删除。 */
type EditorPatch = { [K in keyof EditorState]?: EditorState[K] | undefined };

/** 后端稳定错误码与领域拒绝（422 commandRejected）failureCode 到 i18n 键的统一映射；未知原因回退后端 message。 */
const ERROR_CODE_KEY: Readonly<Record<string, `errors.${ErrorMessageCode}`>> = {
  Untimed: 'errors.Untimed',
  InvalidRange: 'errors.InvalidRange',
  NudgeOutOfBounds: 'errors.NudgeOutOfBounds',
  BeyondContentDuration: 'errors.BeyondContentDuration',
  DomainValidationFailed: 'errors.DomainValidationFailed',
  TargetStale: 'errors.TargetStale',
  WorkspaceStale: 'errors.WorkspaceStale',
  InvalidTarget: 'errors.InvalidTarget',
  IdentifierExhausted: 'errors.IdentifierExhausted',
  PrimaryBranchProtected: 'errors.PrimaryBranchProtected',
  InvalidConfiguration: 'errors.InvalidConfiguration',
  InvalidPrimaryLine: 'errors.InvalidPrimaryLine',
  InvalidPresentation: 'errors.InvalidPresentation',
  InvalidCanvasSize: 'errors.InvalidCanvasSize',
  InvalidFrameRate: 'errors.InvalidFrameRate',
  InvalidOutputDuration: 'errors.InvalidOutputDuration',
  MediaDurationUnavailable: 'errors.MediaDurationUnavailable',
  EmptyImport: 'errors.EmptyImport',
  EmptyText: 'errors.EmptyText',
  unsupportedMediaType: 'errors.unsupportedMediaType',
  resourceTooLarge: 'errors.resourceTooLarge',
  resourceQuotaExceeded: 'errors.resourceQuotaExceeded',
  requestQuotaExceeded: 'errors.requestQuotaExceeded',
  resourceUnauthorized: 'errors.resourceUnauthorized',
  taskUnavailable: 'errors.taskUnavailable',
  invalidRequest: 'errors.invalidRequest',
  unauthorizedClient: 'errors.unauthorizedClient',
  resourceEmpty: 'errors.resourceEmpty',
  resourcePathNotAllowed: 'errors.resourcePathNotAllowed',
  resourceNotFound: 'errors.resourceNotFound',
  lyricsImportFailed: 'errors.lyricsImportFailed',
  emptyLyrics: 'errors.emptyLyrics',
  noAudioStream: 'errors.noAudioStream',
  audioPreparationFailed: 'errors.audioPreparationFailed',
  sessionNotFound: 'errors.sessionNotFound',
  hostRestarted: 'errors.hostRestarted',
  sessionConflict: 'errors.sessionConflict',
  revisionConflict: 'errors.revisionConflict',
  commandNotSupported: 'errors.commandNotSupported',
  commandRejected: 'errors.commandRejected',
  requestExpired: 'errors.requestExpired',
  requestIdReuse: 'errors.requestIdReuse',
  clientQuotaExceeded: 'errors.clientQuotaExceeded',
  clientTokenExpired: 'errors.clientTokenExpired',
  sessionQuotaExceeded: 'errors.sessionQuotaExceeded',
  resourceExpired: 'errors.resourceExpired',
  pathNotAllowed: 'errors.pathNotAllowed',
  writeLeaseConflict: 'errors.writeLeaseConflict',
  readOnlySession: 'errors.readOnlySession',
  sessionClosing: 'errors.sessionClosing',
  dirtySession: 'errors.dirtySession',
  jobNotFound: 'errors.jobNotFound',
  activeJobs: 'errors.activeJobs',
  projectLoadFailed: 'errors.projectLoadFailed',
  operationNotCancellable: 'errors.operationNotCancellable',
  internalError: 'errors.internalError',
  previewSessionNotFound: 'errors.previewSessionNotFound',
  previewGenerationConflict: 'errors.previewGenerationConflict',
  previewRequestOutOfOrder: 'errors.previewRequestOutOfOrder',
  previewFrameNotFound: 'errors.previewFrameNotFound',
  previewFrameExpired: 'errors.previewFrameExpired',
  diagnosticCursorExpired: 'errors.diagnosticCursorExpired',
  diagnosticLimitExceeded: 'errors.diagnosticLimitExceeded',
  previewUnavailable: 'errors.previewUnavailable',
  validationFailed: 'errors.validationFailed',
  taskExecutionFailed: 'errors.taskExecutionFailed',
  exportInputRejected: 'errors.exportInputRejected',
  exportAudioUnsupported: 'errors.exportAudioUnsupported',
  exportArtifactNotFound: 'errors.exportArtifactNotFound',
  exportArtifactExpired: 'errors.exportArtifactExpired',
  previewInspectionUnavailable: 'errors.previewInspectionUnavailable',
};

export interface CommandOptions {
  batchSize?: number;
  /** 跨来源快编保存时保留当前位置，不跳到最后一条修改建议的来源和首行。 */
  preserveSelection?: boolean;
  /** 区分按字数估算与使用同一命令的手动批量微调。 */
  estimatedByLength?: boolean;
  onReceipt?: (receipt: ProjectCommandResponse) => void;
  /** 在 FIFO 队列实际发送前检查，不允许把旧目标套用到更新的修订。 */
  guard?: (revision: Revision) => boolean;
  /** 仅在相同目标的同一操作重试成功时清理原拒绝提示。不传给后端。 */
  retryKey?: string;
  /** 这条命令的 failureCode 说明；返回 undefined 时用通用说明。 */
  failureText?: (failureCode: string) => string | undefined;
}

/** 后端错误的本地化说明：已知的 failureCode／错误码通过 i18n t() 查表，其余回退后端的 message。 */
export function errorText(error: unknown): string {
  const code = error instanceof BackendError ? (error.failureCode ?? error.code ?? undefined) : undefined;
  const key = code ? ERROR_CODE_KEY[code] : undefined;
  return (key && t(key)) || (error instanceof Error ? error.message : String(error));
}

/** 分析任务失败的常见原因（规范 §12.2）。 */
const ANALYSIS_FAILURE_TEXT: Record<string, string> = {
  WorkerAnalysisTimedOut: '分析超时。',
  WorkerAnalysisProfileMismatch: '后端的分析组件版本不匹配，暂时不能分析。',
  WorkerAnalysisBudgetExceeded: '音频超过当前分析支持的15分钟或分析结果预算，请缩短音频后重试。',
  WorkerAnalysisResultInvalid: '音频分析结果无效，请重试。',
  WorkerAnalysisSourceMismatch: '音频在分析期间发生变化，请重新选择音频。',
  WorkerAnalysisInputRejected: '音频格式或编码参数不受分析支持。',
  AudioAnalysisFailed: '音频内容无法完成分析，请检查文件后重试。',
};

/** 时间命令的 DomainValidationFailed 有更具体的含义。 */
const TIMING_DOMAIN_TEXT = '时间越出了所在行，或与相邻元素重叠、倒序。';
/** applyEdits 的 413：回执预算装不下这批修改的反馈（W6 设计 §0），不是文件太大。 */
const BATCH_TOO_LARGE_TEXT = '一次修改的内容太多，超出了后端的回执预算，请分几次操作。';

/** 命令响应里建议的选择：等刷新完成（新 ID 进入缓存）后再应用。 */
interface SelectionHint {
  branchId?: string;
  /** null 表示清空选择。 */
  selection?: Selection | null;
}

/** 只影响时间的 changeSet 区域（规范 §6.5）；出现其他区域时整体重读。 */
const TIMING_AREAS = new Set(['lyricsTiming', 'lyricsRubyTiming', 'timeline', 'renderInputs']);
// 底色与画布尺寸共用 composition 区域。只认本地、单条背景命令的连续回执。
const BACKGROUND_COMMANDS = new Set<ProjectCommand['type']>([
  'composition.setBackgroundColor', 'composition.setBackgroundAsset', 'composition.clearBackground',
  'composition.setBackgroundFit', 'composition.setBackgroundPlayback',
]);
/** 一次完整读取最多试几次（每次都因为修订前进而冲突时）。 */
const READ_ATTEMPTS = 20;
/** 不进歌词读模型的区域（W4 设计 §2.5）：编排页、外观页按修订各自读取，这里只更新摘要。 */
const OWN_READ_AREAS = new Set(['orchestration', 'presetApplications', 'performers']);

/** changeSet 只涉及编排或分配（可以带 renderInputs），且不涉及行。 */
function outsideLyrics(changeSet: ProjectChangeSet): boolean {
  if (changeSet.lineIds.length > 0) return false;
  // Roster CRUD preserves every lyric ID, including references to removed performers.
  if (changeSet.requiresFullRefresh)
    return changeSet.areas.includes('performers') && changeSet.areas.every(a => a === 'performers' || a === 'renderInputs');
  return changeSet.areas.some((a) => OWN_READ_AREAS.has(a)) && changeSet.areas.every((a) => OWN_READ_AREAS.has(a) || a === 'renderInputs');
}

type VisualRefresh = 'settings' | 'presentation';

/** 只含已知视觉投影的变化。styles 的行和元素 ID 是样式目标，不在歌词窗口内。 */
function visualRefresh(change: ProjectChangeSet, command?: ProjectCommand['type']): VisualRefresh | undefined {
  const { areas } = change;
  if (!areas.includes('renderInputs')) return;
  if (!change.branchIds.length && !change.lineIds.length && !change.tokenIds.length) {
    if (areas.includes('composition') && areas.every(a => a === 'composition' || a === 'timeline' || a === 'renderInputs')) return 'settings';
    if (areas.includes('background') && areas.includes('settings')
        && areas.every(a => a === 'background' || a === 'settings' || a === 'resources' || a === 'renderInputs')) return 'settings';
    if (areas.includes('lineLocalTransform') && areas.includes('orchestration')
        && areas.every(a => a === 'orchestration' || a === 'lineLocalTransform' || a === 'renderInputs')) return 'presentation';
  }
  if (areas.includes('styles') && areas.every(a => a === 'styles' || a === 'renderInputs')) return 'presentation';
  // 通用编排区域也可能来自包含歌词修改的组合撤销。只信任已知视觉命令的直接回执。
  if ((command?.startsWith('orchestration.') || command?.startsWith('styles.') || command?.startsWith('presetApplications.'))
      && areas.includes('orchestration')
      && areas.every(a => a === 'styles' || a === 'orchestration' || a === 'presetApplications' || a === 'renderInputs')) return 'presentation';
}

// 撤销、重做画面设置时服务端只报告 project。只信任回执中刚移到对侧的已知设置历史项。
const COMPOSITION_HISTORY = new Set([
  'composition.duration', 'composition.canvas', 'composition.frame-rate', 'composition.background', 'composition.motion-blur',
]);
function preservesEstimates(type: ProjectCommand['type'], response: ProjectCommandResponse): boolean {
  const change = response.changeSet;
  if (change.lineIds.length || change.tokenIds.length) return false;
  if (outsideLyrics(change)) return true;
  if (change.branchIds.length) return false;
  const areas = change.areas;
  if (areas.includes('composition') && areas.every(a => a === 'composition' || a === 'timeline' || a === 'renderInputs')) return true;
  const moved = type === 'history.undo' ? response.redoName : type === 'history.redo' ? response.undoName : undefined;
  return areas.length === 1 && areas[0] === 'project' && !!moved && COMPOSITION_HISTORY.has(moved);
}

const EDITABLE_FEATURES = [
  'project-sessions.lyrics.branches.read',
  'project-sessions.lyrics.window.read',
  'project-sessions.settings.read',
];

export class EditorSession {
  readonly state$: ObservableValue<EditorState>;
  readonly projectSessionId: string;
  private readonly client: MakoClient;
  /** 新建时由本页给出的画面设置；没有设置读取（S1）时用它确定帧率。 */
  private readonly createdComposition: Composition | undefined;
  /** 后端公布的 capabilities.features。 */
  private readonly features: ReadonlySet<string>;
  /** 刷新循环（单飞）；循环内按顺序读取，结果按修订单调应用。 */
  private refreshing: Promise<void> | undefined;
  /** 待整体重读。 */
  private fullRefresh = false;
  private settingsStale = false;
  private performersStale = false;
  /** 待按缓存行序重读的行 ID。 */
  private readonly staleLines = new Set<string>();
  /** 已经据以安排刷新的最新修订：同一修订的命令响应与 project.changed 事件只处理一次。 */
  private invalidatedRevision: Revision | undefined;
  /** 从此修订到当前摘要修订之间的每一步都已确认为纯计时变化。 */
  private timingChangesSince: Revision | undefined;
  private backgroundChangesSince: Revision | undefined;
  /** 只保存最近一条本会话写入的修订对，不持有回执中的素材与导入报告。 */
  private lastWrite: { before: Revision; after: Revision } | undefined;
  private lastHistoryRevision: Revision | undefined;

  /** 只有本地明确撤销或重做才能清空当前编辑目标尚未提交的字段。 */
  get historyRevision(): Revision | undefined {
    return this.lastHistoryRevision;
  }
  private disposed = false;
  /** 批量合并同一同步阶段内的多次 patch，避免一次命令/刷新连发多次全量通知。 */
  private batchDepth = 0;
  private draftState: EditorState | undefined;
  private draftDirty = false;
  /** 用户每改一次选择加一；命令的建议选择只在发出命令后用户没再改过选择时应用。 */
  private selectionVersion = 0;
  private chosenCursor: Selection | undefined;
  private readonly unsubscribe: Unsubscribe;

  private constructor(client: MakoClient, summary: ProjectSessionSummary, features: readonly string[], composition?: Composition) {
    this.client = client;
    this.features = new Set(features);
    const readModel: ReadModelKind = EDITABLE_FEATURES.every((f) => this.features.has(f)) ? 'editable' : 'minimal';
    this.projectSessionId = summary.projectSessionId;
    this.createdComposition = composition;
    this.state$ = new ObservableValue<EditorState>({
      summary,
      readModel,
      branchId: 'primary',
      performers: [],
      lines: [],
      linesByBranch: {},
      syncing: false,
      pendingCommands: 0,
    });
    // 事件只是提示：另一个标签页的修改或错过的事件都通过重读拿到权威状态。
    const offEvent = client.on('event', (event) => {
      if (event.type !== 'project.changed' || event.summary?.projectSessionId !== this.projectSessionId) return;
      // 先把新修订和同步状态一起发布，避免侧栏带着新修订去读取刚删除的旧句。
      const summary = event.summary;
      this.batch(() => { void this.invalidate(summary.projectRevision, event.changeSet, summary); });
    });
    const offResync = client.on('resync', () => void this.refresh());
    this.unsubscribe = () => {
      offEvent();
      offResync();
    };
  }

  /** 接上一个已在服务端打开的工程会话并读取读模型。 */
  static async attach(client: MakoClient, projectSessionId: string,
    options: { composition?: Composition; summary?: ProjectSessionSummary } = {}): Promise<EditorSession> {
    const [summary, capabilities] = await Promise.all([
      options.summary?.projectSessionId === projectSessionId ? options.summary : client.projects.get(projectSessionId),
      client.capabilities(),
    ]);
    const session = new EditorSession(client, summary, capabilities.features, options.composition);
    await session.refresh();
    return session;
  }

  get state(): EditorState {
    return this.draftState ?? this.state$.get();
  }

  /** 后端是否开放某条命令（按 capabilities.features 的 project-sessions.commands.<type>）。 */
  supportsCommand(type: ProjectCommand['type']): boolean {
    return this.features.has(`project-sessions.commands.${type}`);
  }

  /** 后端是否公布某项 capabilities.features。 */
  supports(feature: string): boolean {
    return this.features.has(feature);
  }

  /** 已知的最新工程修订（命令队列只接受更大的修订）。 */
  get latestRevision(): Revision {
    const known = this.client.projects.knownRevision(this.projectSessionId);
    const { projectRevision } = this.state.summary;
    return known !== undefined && isNewerRevision(known, projectRevision) ? known : projectRevision;
  }

  /** 多层调用只返回成功与否时，核对从操作前至今是否恰好有一条可撤销的本地写入。 */
  undoRevisionAfter(before: Revision): Revision | undefined {
    const last = this.lastWrite;
    return !this.disposed && last?.before === before && last.after === this.latestRevision && this.state.summary.canUndo
      ? last.after : undefined;
  }

  /** 从缓存修订到目标修订的变化均已确认为纯歌词计时变化。 */
  hasOnlyTimingChanges(from: Revision, to: Revision): boolean {
    return to === this.state.summary.projectRevision
      && this.timingChangesSince !== undefined
      && !isNewerRevision(this.timingChangesSince, from)
      && isNewerRevision(to, from);
  }

  /** 仅可复用不依赖背景的编排、样式投影。渲染输入和设置仍按新修订刷新。 */
  hasOnlyBackgroundChanges(from: Revision, to: Revision): boolean {
    return to === this.state.summary.projectRevision
      && this.backgroundChangesSince !== undefined
      && !isNewerRevision(this.backgroundChangesSince, from)
      && isNewerRevision(to, from);
  }

  /** 同一修订下读取句子的直接覆盖和包含模板的最终静态样式。 */
  async readLineStyle(branchId: string, lineId: string, revision: Revision): Promise<{ local: ProjectStyleResponse; resolved?: ProjectResolvedStyleResponse; resolvedError?: string }> {
    const [local, resolved] = await Promise.allSettled([
      this.client.projects.style(this.projectSessionId, { kind: 'line', branchId, lineId }, revision),
      this.client.projects.resolvedStyle(this.projectSessionId, revision, { branchId, lineId }),
    ]);
    if (local.status === 'rejected') throw local.reason;
    return resolved.status === 'fulfilled'
      ? { local: local.value, resolved: resolved.value }
      : { local: local.value, resolvedError: errorText(resolved.reason) };
  }

  get frameRate(): FrameRate | undefined {
    const settings = this.state.settings;
    if (settings) return { numerator: settings.frameRateNumerator, denominator: settings.frameRateDenominator };
    const composition = this.createdComposition;
    if (composition) return { numerator: composition.frameRateNumerator ?? 30, denominator: composition.frameRateDenominator ?? 1 };
    return undefined;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
  }

  /** 切换来源：全部来源已在缓存里，只切换视图并清空选择。 */
  selectBranch(branchId: string): void {
    if (branchId === this.state.branchId) return;
    this.selectionVersion++;
    this.chosenCursor = undefined;
    this.patch({ branchId, selection: undefined, lineRange: undefined, lines: this.state.linesByBranch[branchId] ?? [] });
  }

  /** 某来源的行（不存在时为空）。 */
  linesOf(branchId: string): EditorLine[] {
    return this.state.linesByBranch[branchId] ?? [];
  }

  /** 只有明确选过的目标才随页面跳转。删除目标后 reconcileSelection 会换掉原对象，不能把父级当作新选择。 */
  get navigationCursor(): Selection | undefined {
    return this.state.selection === this.chosenCursor ? this.chosenCursor : undefined;
  }

  /** 保持原始 ID 集合，接收页核对是否完整。不要按首尾重建，否则会把间隔中的句子也选上。 */
  get navigationRange() {
    const { lineRange, branchId } = this.state;
    return lineRange?.branchId === branchId ? lineRange : undefined;
  }

  shareLineRange(lineIds: readonly string[], anchorId?: string): void {
    this.selectionVersion++;
    const ids = [...new Set(lineIds)];
    const { branchId, selection, lines } = this.state;
    if (ids.length < 2) {
      if (this.navigationRange) {
        if (selection && this.navigationRange.lineIds.includes(selection.lineId)) this.chosenCursor = selection;
        this.patch({ lineRange: undefined });
      }
      return;
    }
    const anchor = anchorId && ids.includes(anchorId) ? anchorId : ids[0]!;
    const lineRange = { branchId, lineIds: ids, anchorId: anchor };
    // 选区内原有字和注音拍照常保留。从别页选中另一段时，不能继续打在范围外的旧句上。
    if ((!selection || !ids.includes(selection.lineId)) && lines.some(line => line.id === anchor)) {
      this.chosenCursor = undefined;
      this.patch({ lineRange, selection: { lineId: anchor } });
    } else this.patch({ lineRange });
  }

  select(selection: Selection | undefined, options?: { automatic: boolean }): void {
    this.selectionVersion++;
    const clearRange = !options?.automatic && !!this.state.lineRange;
    const next = reconcileSelection(this.state.lines, selection);
    const cur = this.state.selection;
    if (cur === next || (cur && next && cur.lineId === next.lineId && cur.tokenId === next.tokenId && cur.segmentId === next.segmentId)) {
      if (!options?.automatic && next === selection) this.chosenCursor = cur;
      if (clearRange) this.patch({ lineRange: undefined });
      return;
    }
    this.chosenCursor = options?.automatic || next !== selection ? undefined : next;
    this.patch({ selection: next, ...(clearRange && { lineRange: undefined }) });
  }

  notify(notice: EditorNotice): void {
    this.patch({ notice });
  }

  clearNotice(): void {
    if (this.state.notice) this.patch({ notice: undefined });
  }

  /** 等待命令已经触发的回读，避免为了核对结果再次全量加载。 */
  async waitForRefresh(): Promise<void> {
    await this.refreshing;
  }

  /** 整体重读摘要与读模型。与进行中的刷新合并。 */
  refresh(): Promise<void> {
    this.fullRefresh = true;
    this.performersStale = this.supports('project-sessions.performers.read');
    return this.kick();
  }

  /**
   * 修订 revision 带来的变化：按 changeSet 只重读受影响的行；最小投影、结构变化、
   * requiresFullRefresh（含 changeSet 超过 16 KiB 时清空 ID 的情况）或缺少 changeSet 时整体重读。
   * 已确认歌词投影覆盖本修订的视觉变化，只完整回读受影响的模型。
   */
  private invalidate(revision: Revision, changeSet: ProjectChangeSet | undefined, summary?: ProjectSessionSummary,
    commandRefresh?: VisualRefresh): Promise<void> {
    if (this.invalidatedRevision !== undefined && !isNewerRevision(revision, this.invalidatedRevision)) {
      return this.kick();
    }
    const rosterChanged = changeSet?.areas.includes('performers');
    if ((!changeSet || rosterChanged || (changeSet.requiresFullRefresh && !changeSet.areas.length))
      && this.supports('project-sessions.performers.read')) this.performersStale = true;
    this.invalidatedRevision = revision;
    const visual = summary ? this.writeSummary({ ...this.state.summary, ...summary }, changeSet) : commandRefresh;
    if (visual) {
      if (visual === 'settings') this.settingsStale = true;
      return this.kick();
    }
    if (changeSet && this.state.readModel === 'editable' && outsideLyrics(changeSet)) return this.kick();
    if (!changeSet || changeSet.requiresFullRefresh || this.state.readModel === 'minimal') {
      this.fullRefresh = true;
    } else {
      for (const id of changeSet.lineIds) this.staleLines.add(id);
      // 时间变化只列出行和元素；其他区域（正文、结构、来源、设置）一律整体重读。
      if (changeSet.lineIds.length === 0 || changeSet.areas.some((a) => !TIMING_AREAS.has(a))) this.fullRefresh = true;
    }
    return this.kick();
  }

  private needsRefresh(): boolean {
    return this.fullRefresh || this.settingsStale || this.performersStale || this.staleLines.size > 0;
  }

  private kick(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    if (!this.needsRefresh()) return Promise.resolve();
    if (!this.state.syncing) this.patch({ syncing: true });
    this.refreshing = (async () => {
      try {
        while (!this.disposed && this.needsRefresh()) {
          if (!this.state.syncing) this.patch({ syncing: true });
          if (this.fullRefresh) {
            this.fullRefresh = false;
            this.settingsStale = false;
            const invalidatedRevision = this.invalidatedRevision;
            await this.readOnce(invalidatedRevision);
            if (this.state.refreshFailed) this.patch({ refreshFailed: undefined });
            if (invalidatedRevision === this.invalidatedRevision) this.staleLines.clear();
          } else if (this.settingsStale) {
            await this.readSettings();
          } else if (this.performersStale) {
            try {
              await this.readPerformers(this.latestRevision);
            } catch (error) {
              if (!(error instanceof BackendError && error.code === 'revisionConflict')) throw error;
              this.fullRefresh = true;
            }
          } else {
            await this.readStaleLines();
          }
        }
      } catch (error) {
        this.patch({ refreshFailed: true });
        this.report(error, '读取工程失败');
      } finally {
        this.refreshing = undefined;
        if (!this.disposed && this.state.syncing) this.patch({ syncing: false });
      }
    })();
    return this.refreshing;
  }

  private async readSettings(): Promise<void> {
    const revision = this.state.summary.projectRevision;
    try {
      const settings = await this.client.projects.settings(this.projectSessionId, revision);
      if (this.state.summary.projectRevision !== revision) return; // 快速修改，下一轮直接取最新设置。
      if (settings.projectSessionId !== this.projectSessionId || settings.projectRevision !== revision) {
        this.fullRefresh = true;
        return;
      }
      this.settingsStale = false;
      this.patch({ settings, ...(!this.needsRefresh() && { syncing: false }) });
    } catch (error) {
      if (!(error instanceof BackendError && error.code === 'revisionConflict')) throw error;
      if (this.state.summary.projectRevision === revision) this.fullRefresh = true;
    }
  }

  private async readPerformers(revision: Revision): Promise<void> {
    this.performersStale = false;
    try {
      const roster = await this.client.projects.performers(this.projectSessionId, revision);
      if (!this.performersStale) this.patch({ performers: roster.performers });
    } catch (error) {
      this.performersStale = true;
      throw error;
    }
  }

  /** 按来源合并相邻的待读下标；缓存行序失配或遇到 409 时整体重读。 */
  private async readStaleLines(): Promise<void> {
    const revision = this.latestRevision;
    const remaining = new Set(this.staleLines);
    const branches = Object.entries(this.state.linesByBranch).flatMap(([branchId, lines]) => {
      const indices = lines.flatMap((line, index) => remaining.delete(line.id) ? [index] : []);
      return indices.length > 0 ? [{ branchId, lines, indices }] : [];
    });
    if (remaining.size > 0) {
      this.fullRefresh = true;
      return;
    }

    const linesByBranch = { ...this.state.linesByBranch };
    let updated = false;
    try {
      for (const { branchId, lines, indices } of branches) {
        let windowLimit = LYRIC_WINDOW_MAX_LIMIT;
        let updatedLines: EditorLine[] | undefined;
        for (let start = 0; start < indices.length;) {
          const offset = indices[start]!;
          let end = start + 1;
          while (end < indices.length && indices[end]! - offset < windowLimit) end++;
          const limit = indices[end - 1]! - offset + 1;
          let page;
          try {
            page = await this.client.projects.lyricWindow(this.projectSessionId, branchId, revision, { offset, limit });
          } catch (error) {
            if (error instanceof BackendError && error.code === 'resourceTooLarge' && limit > 1) {
              windowLimit = Math.floor(limit / 2);
              continue;
            }
            if (error instanceof BackendError && error.code === 'revisionConflict') {
              this.fullRefresh = true;
              return;
            }
            throw error;
          }
          // 新修订可能在请求期间再次标记了同一行，旧响应不能移除它。
          if (isNewerRevision(this.latestRevision, revision) || this.fullRefresh) return;
          const windowIndices = indices.slice(start, end);
          if (page.projectRevision !== revision || page.branchId !== branchId || page.offset !== offset
            || windowIndices.some((index) => page.lines[index - offset]?.id !== lines[index]!.id)) {
            this.fullRefresh = true;
            return;
          }
          const matches = windowIndices.map((index) =>
            reuseUnchangedLineParts(lines[index], fromEditableLine(page.lines[index - offset]!)),
          );
          updatedLines ??= linesByBranch[branchId] = [...lines];
          for (const [i, index] of windowIndices.entries()) {
            const line = matches[i]!;
            updatedLines[index] = line;
            this.staleLines.delete(line.id);
          }
          updated = true;
          start = end;
        }
      }
    } finally {
      // 网络错误前已完成的窗口仍生效。所有待刷行读完后才推进歌词修订；若刷新队列已清空则一并结束 syncing 减少一次广播。
      if (updated) {
        const done = !this.needsRefresh();
        this.apply({
          linesByBranch,
          ...(this.staleLines.size === 0 ? { linesRevision: revision } : {}),
          ...(done ? { syncing: false } : {}),
        });
      }
    }
  }

  /**
   * 读一次完整读模型。读取途中修订变了（409）就从摘要重来：连续快速撤销时会连着冲突好几次，
   * 只要每次读到的修订都比上次冲突时新就继续；同一修订又冲突，或重试满 READ_ATTEMPTS 次，才放弃。
   */
  private async readOnce(invalidatedRevision?: Revision): Promise<void> {
    // 首次进入编辑器时已有任务终态或刚读取的摘要。只有带修订门禁的投影能校验它。
    const initial = this.state.readModel === 'editable' && this.state.linesRevision === undefined && !this.state.refreshFailed
      ? this.state.summary : undefined;
    let conflicted: Revision | undefined;
    for (let attempt = 1; ; attempt++) {
      let revision: Revision | undefined;
      try {
        const summary = attempt === 1 && initial ? initial : await this.client.projects.get(this.projectSessionId);
        revision = summary.projectRevision;
        if (this.state.readModel === 'editable') {
          const [branchesPage, settings, roster] = await Promise.all([
            this.client.projects.branches(this.projectSessionId, revision),
            this.client.projects.settings(this.projectSessionId, revision),
            this.performersStale ? this.client.projects.performers(this.projectSessionId, revision) : undefined,
          ]);
          const linesByBranch: Record<string, EditorLine[]> = {};
          // 同时在读的来源最多两个，保留来源顺序和单来源窗口的预算退避。
          const branches = branchesPage.branches;
          for (let i = 0; i < branches.length; i += 2) {
            const pair = branches.slice(i, i + 2);
            const pages = await Promise.all(pair.map(b => this.client.projects.allLines(this.projectSessionId, b.id, summary.projectRevision)));
            pair.forEach((branch, index) => { linesByBranch[branch.id] = pages[index]!.map(fromEditableLine); });
          }
          if (roster && !this.fullRefresh && invalidatedRevision === this.invalidatedRevision) this.performersStale = false;
          // 读取期间用户可能换了来源：读完再按当时的来源决定，来源已不存在才回到主来源。
          const branchId = branchesPage.branches.some((b) => b.id === this.state.branchId) ? this.state.branchId : branchesPage.primaryBranchId;
          const done = !this.fullRefresh && !this.performersStale && invalidatedRevision === this.invalidatedRevision;
          this.apply({
            summary,
            branchId,
            branches: branchesPage.branches,
            primaryBranchId: branchesPage.primaryBranchId,
            settings,
            ...(roster && !this.performersStale && { performers: roster.performers }),
            linesByBranch,
            linesRevision: revision,
            ...(done ? { syncing: false } : {}),
          });
        } else {
          if (this.performersStale) await this.readPerformers(revision);
          const response = await this.client.projects.lyrics(this.projectSessionId, this.state.branchId);
          // 最小投影不带修订门禁：摘要与歌词之间若有新命令，以歌词响应自带的修订为准，摘要随后再读。
          const fresh = response.projectRevision === summary.projectRevision ? summary : await this.client.projects.get(this.projectSessionId);
          const done = !this.fullRefresh && !this.performersStale && invalidatedRevision === this.invalidatedRevision;
          this.apply({
            summary: fresh,
            linesByBranch: { [this.state.branchId]: response.lines.map(fromMinimalLine) },
            linesRevision: response.projectRevision,
            ...(done ? { syncing: false } : {}),
          });
        }
        return;
      } catch (error) {
        const advanced = revision !== undefined && (conflicted === undefined || isNewerRevision(revision, conflicted));
        if (error instanceof BackendError && error.code === 'revisionConflict' && advanced && attempt < READ_ATTEMPTS) {
          conflicted = revision;
          continue;
        }
        throw error;
      }
    }
  }

  private apply(next: EditorPatch & { linesByBranch: Record<string, EditorLine[]> }): void {
    const branchId = next.branchId ?? this.state.branchId;
    const lines = next.linesByBranch[branchId] ?? [];
    // 读取期间又有命令返回时，摘要（修订、撤销状态）已经比这次读到的新；内容照常显示，摘要不回退。
    const { summary, ...content } = next;
    const patch = { ...content, lines, selection: reconcileSelection(lines, this.state.selection) };
    if (summary && !isNewerRevision(this.state.summary.projectRevision, summary.projectRevision)) {
      this.trackChanges(summary.projectRevision);
      this.patch({ ...patch, summary });
    } else {
      this.patch(patch);
    }
  }

  private trackChanges(revision: Revision, changeSet?: ProjectChangeSet, previousRevision?: Revision,
    command?: ProjectCommand['type']): boolean {
    const current = this.state.summary.projectRevision;
    if (!isNewerRevision(revision, current)) return false;
    const consecutive = previousRevision === undefined ? BigInt(revision) === BigInt(current) + 1n : previousRevision === current;
    this.backgroundChangesSince = previousRevision === current && command && BACKGROUND_COMMANDS.has(command)
      && BigInt(revision) === BigInt(current) + 1n && changeSet && visualRefresh(changeSet, command) === 'settings'
      && changeSet.areas.includes(command === 'composition.setBackgroundColor' ? 'composition' : 'background')
      ? this.backgroundChangesSince ?? current
      : undefined;
    this.timingChangesSince = consecutive && changeSet && !changeSet.requiresFullRefresh
      && changeSet.areas.length > 0 && changeSet.areas.every((area) => TIMING_AREAS.has(area))
      ? this.timingChangesSince ?? current
      : undefined;
    return consecutive;
  }

  private writeSummary(summary: ProjectSessionSummary, changeSet?: ProjectChangeSet, previousRevision?: Revision,
    command?: ProjectCommand['type']): VisualRefresh | undefined {
    if (!isNewerRevision(this.state.summary.projectRevision, summary.projectRevision)) {
      const consecutive = this.trackChanges(summary.projectRevision, changeSet, previousRevision, command);
      // 歌词未失效且确实覆盖了上一修订时，后续预演与导出可直接复用同一份行投影。
      const covered = consecutive && changeSet && this.state.linesRevision === this.state.summary.projectRevision;
      const visual = covered && this.state.readModel === 'editable' && !this.state.refreshFailed
        && summary.lyricsLineCount === this.state.summary.lyricsLineCount && summary.audioAssetId === this.state.summary.audioAssetId
        && (!this.refreshing || this.settingsStale) && !this.fullRefresh && !this.performersStale && !this.staleLines.size
        ? visualRefresh(changeSet, command) : undefined;
      const unchanged = covered && (visual || outsideLyrics(changeSet));
      this.patch({ summary, ...(unchanged && { linesRevision: summary.projectRevision }) });
      return visual;
    }
  }

  /**
   * 发送一条工程命令。changed 时刷新读模型；no-op 只更新撤销状态。
   * revisionConflict：命令队列已清空待发命令，这里重读并提示，调用方保留自己的草稿。
   * 返回 undefined 表示命令被拒绝或结果未知（已在 notice 中说明）。
   * options.failureText：这条命令自己的 failureCode 说明（同一个代码在不同命令里含义不同时用），查不到时用通用说明。
   */
  async command(command: ProjectCommand, options?: CommandOptions): Promise<ProjectCommandResponse | undefined> {
    const selectionVersion = this.selectionVersion;
    const priorNotice = this.state.notice;
    this.patch({ pendingCommands: this.state.pendingCommands + 1 });
    let decremented = false;
    try {
      const response = await this.client.projects.command(this.projectSessionId, command,
        options?.guard ? rev => !this.disposed && options.guard!(rev) : undefined);
      let refreshed: Promise<void> | undefined;
      let hint: SelectionHint | undefined;
      this.batch(() => {
        const visual = this.writeSummary({
          ...this.state.summary,
          projectRevision: response.projectRevision,
          isDirty: response.isDirty,
          canUndo: response.canUndo,
          canRedo: response.canRedo,
        }, response.changed ? response.changeSet : undefined, response.previousRevision, command.type);
        if (response.changed) {
          // 当前操作已有结果。保留错误、后端诊断和等待期间到来的新提示。
          if (priorNotice && priorNotice === this.state.notice && (
            (!priorNotice.code && priorNotice.level !== 'error') ||
            (options?.retryKey && priorNotice.retryKey === options.retryKey)
          )) {
            this.patch({ notice: undefined });
          }
          this.lastWrite = { before: response.previousRevision, after: response.projectRevision };
          if (command.type === 'history.undo' || command.type === 'history.redo') this.lastHistoryRevision = response.projectRevision;
          const previous = this.state.estimates;
          if (options?.estimatedByLength && command.type === 'lyrics.setTokenTimes' && response.projectRevision === this.latestRevision) {
            const targets = command.changes.map(change => change.target);
            this.patch({ estimates: { revision: response.projectRevision,
              targets: previous?.revision === response.previousRevision ? [...previous.targets, ...targets] : targets } });
          } else if (previous?.revision === response.previousRevision && response.projectRevision === this.latestRevision &&
              preservesEstimates(command.type, response)) {
            this.patch({ estimates: { revision: response.projectRevision, targets: previous.targets } });
          }
          refreshed = this.invalidate(response.projectRevision, response.changeSet, undefined, visual);
          if (!options?.preserveSelection) hint = selectionHint(response);
        } else {
          this.patch({ notice: { level: 'info', message: '没有变化。' } });
        }
        this.patch({ pendingCommands: this.state.pendingCommands - 1 });
        decremented = true;
      });
      // 刷新完成前用户已经选了别的，就不再用这条命令的建议覆盖用户的选择。
      if (hint && refreshed) void refreshed.then(() => this.selectionVersion === selectionVersion && this.applyHint(hint!));
      return response;
    } catch (error) {
      this.batch(() => {
        if (error instanceof BackendError && error.code === 'revisionConflict') {
          this.patch({ notice: { level: 'warning', message: '工程已在别处修改，已重新读取。请检查后再操作。', code: error.code } });
        } else if (error instanceof OutcomeUnknownError) {
          this.patch({ notice: { level: 'warning', message: '请稍候，正在核对结果……' } });
        } else {
          this.report(error, '操作被拒绝', command.type, options);
        }
        void this.refresh();
        this.patch({ pendingCommands: this.state.pendingCommands - 1 });
        decremented = true;
      });
      return undefined;
    } finally {
      if (!decremented) this.patch({ pendingCommands: this.state.pendingCommands - 1 });
    }
  }

  /**
   * 一条历史的批量修改（W6 设计 §2.2）：按 EDIT_BATCH_SIZE 分批，每批一次 project.applyEdits、一条历史。
   * 某一批被拒绝或结果未知就停下（原因已在 notice 里），返回已经提交的修改条数与批数。
   */
  async applyEdits(edits: readonly ProjectEditCommand[], options?: CommandOptions): Promise<{ applied: number; batches: number; total: number }> {
    const batches = editBatches(edits, options?.batchSize);
    let applied = 0;
    let done = 0;
    let previous: Revision | undefined;
    for (const batch of batches) {
      // 续批也使用最初准备的目标。即使前一批返回时队列已吸收其他编辑者的
      // 新修订，仍须在实际发送前检查这批紧接自己的上一份回执。
      const response = await this.command({ type: 'project.applyEdits', edits: batch }, previous === undefined ? options : {
        ...options,
        guard: current => current === previous && (options?.guard?.(current) ?? true),
      });
      if (!response) break;
      previous = response.projectRevision;
      options?.onReceipt?.(response);
      applied += batch.length;
      done++;
    }
    return { applied, batches: done, total: batches.length };
  }

  /**
   * 分析音频并采用（规范 §12）：建分析任务 → 等成功终态 → audio.analysis.apply。
   * 分析本身不改工程（可以边分析边编辑），采用是一条历史。任务失败时抛出带中文说明的错误。
   */
  async analyzeAudio(onProgress: (progress: AnalysisProgress | undefined) => void, signal?: AbortSignal): Promise<ProjectCommandResponse | undefined> {
    const accepted = await this.client.projects.analyze(this.projectSessionId);
    const job = await this.client.jobs.waitForTerminal(accepted.jobId, {
      onProgress: (current) => onProgress(current.analysisProgress),
      ...(signal ? { signal } : {}),
    });
    if (job.state === 'cancelled') throw new Error('分析已取消。');
    if (job.state !== 'succeeded') {
      const code = job.failureCode ?? job.error?.failureCode ?? job.error?.code;
      throw new Error(code && ANALYSIS_FAILURE_TEXT[code] ? ANALYSIS_FAILURE_TEXT[code] : (job.error?.message ?? `分析没有成功（${job.state}）。`));
    }
    return this.command({ type: 'audio.analysis.apply', analysisJobId: job.jobId });
  }

  undo(options?: CommandOptions): Promise<ProjectCommandResponse | undefined> {
    return this.command({ type: 'history.undo' }, options);
  }

  redo(): Promise<ProjectCommandResponse | undefined> {
    return this.command({ type: 'history.redo' });
  }

  /** 摘要变化（例如保存 job 完成）后由调用方写回。 */
  updateSummary(summary: ProjectSessionSummary): void {
    this.writeSummary(summary);
  }

  private applyHint(hint: SelectionHint): void {
    if (this.disposed) return;
    // 建议选择不算用户操作：应用后恢复版本号，后续命令的建议仍然有效。
    const version = this.selectionVersion;
    if (hint.branchId && hint.branchId !== this.state.branchId && this.state.linesByBranch[hint.branchId]) this.selectBranch(hint.branchId);
    if (hint.selection === null) this.select(undefined);
    else if (hint.selection) this.select(hint.selection, { automatic: true });
    this.selectionVersion = version;
  }

  private report(error: unknown, prefix: string, commandType?: string, options?: CommandOptions): void {
    if (this.disposed) return;
    const code = error instanceof BackendError ? (error.failureCode ?? error.code ?? undefined) : undefined;
    const timing = commandType !== undefined && TIMING_COMMANDS.has(commandType);
    const custom = error instanceof BackendError && error.failureCode ? options?.failureText?.(error.failureCode) : undefined;
    const message =
      custom ??
      (code === 'DomainValidationFailed' && timing
        ? TIMING_DOMAIN_TEXT
        : code === 'resourceTooLarge' && commandType === 'project.applyEdits'
          ? BATCH_TOO_LARGE_TEXT
          : errorText(error));
    this.patch({ notice: { level: 'error', message: `${prefix}：${message}`, ...(code ? { code } : {}),
      ...(options?.retryKey && { retryKey: options.retryKey }) } });
  }

  private batch(work: () => void): void {
    this.batchDepth++;
    try {
      work();
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0) {
        const next = this.draftState;
        const dirty = this.draftDirty;
        this.draftState = undefined;
        this.draftDirty = false;
        if (dirty && next && !this.disposed) this.state$.set(next);
      }
    }
  }

  private patch(partial: EditorPatch): void {
    if (this.disposed) return;
    const base = this.draftState ?? this.state$.get();
    const next = { ...base };
    for (const [key, value] of Object.entries(partial) as [keyof EditorState, unknown][]) {
      if (value === undefined) delete next[key];
      else (next as Record<string, unknown>)[key] = value;
    }
    if (this.batchDepth > 0) {
      this.draftState = next;
      this.draftDirty = true;
      return;
    }
    this.state$.set(next);
  }
}

/** 局部回读单行时复用未变化的词元与注音对象引用，使同行内无关字块在 memo 阶段零重渲染。 */
function reuseUnchangedLineParts(prev: EditorLine | undefined, next: EditorLine): EditorLine {
  if (!prev || prev.id !== next.id) return next;
  let reusedTokens = false;
  let prevById: Map<string, EditorToken> | undefined;
  const tokens = next.tokens.map((tok, i) => {
    let old = prev.tokens[i];
    if (!old || old.id !== tok.id) {
      prevById ??= new Map(prev.tokens.map((t) => [t.id, t]));
      old = prevById.get(tok.id);
    }
    if (old && sameEditorToken(old, tok)) {
      reusedTokens = true;
      return old;
    }
    return tok;
  });
  let reusedRuby = false;
  const ruby = next.ruby.map((r, i) => {
    const old = prev.ruby[i];
    if (old && old.id === r.id && old.baseTokenId === r.baseTokenId && sameRubyAnnotation(old, r)) {
      reusedRuby = true;
      return old;
    }
    return r;
  });
  if (!reusedTokens && !reusedRuby) return next;
  return { ...next, tokens, ruby };
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameEditorToken(a: EditorToken, b: EditorToken): boolean {
  return (
    a.id === b.id &&
    a.lineId === b.lineId &&
    a.text === b.text &&
    a.startUs === b.startUs &&
    a.endUs === b.endUs &&
    a.status === b.status &&
    a.phraseEndHint === b.phraseEndHint &&
    sameStringArray(a.performerIds, b.performerIds)
  );
}

function sameRubyAnnotation(a: EditorLine['ruby'][number], b: EditorLine['ruby'][number]): boolean {
  if (
    a.text !== b.text ||
    a.relativeScale !== b.relativeScale ||
    a.gapPx !== b.gapPx ||
    a.alignment !== b.alignment ||
    a.segments.length !== b.segments.length
  ) {
    return false;
  }
  for (let i = 0; i < a.segments.length; i++) {
    const sa = a.segments[i]!;
    const sb = b.segments[i]!;
    if (
      sa.id !== sb.id ||
      sa.text !== sb.text ||
      sa.timingStatus !== sb.timingStatus ||
      sa.time.startUs !== sb.time.startUs ||
      sa.time.endUs !== sb.time.endUs
    ) {
      return false;
    }
  }
  return true;
}

const TIMING_COMMANDS = new Set([
  'lyrics.setTimeRange',
  'lyrics.stampTokenStart',
  'lyrics.stampTokenEnd',
  'lyrics.clearTokenTime',
  'lyrics.nudgeTokenTime',
  'lyrics.shiftLine',
  'lyrics.setTokenTimes',
  'lyrics.strikeBeat',
  'lyrics.closeBeat',
  'lyrics.clearLineTiming',
  'lyrics.clearBranchTiming',
]);

/** 从命令响应里取建议的来源与选择（规范 §6.6～§6.9）；project.applyEdits 取最后一条带建议的结果。 */
export function selectionHint(response: ProjectCommandResponse): SelectionHint | undefined {
  if (response.editResults) {
    for (let i = response.editResults.length - 1; i >= 0; i--) {
      const hint = resultHint(response.editResults[i]!);
      if (hint) return hint;
    }
    return undefined;
  }
  return resultHint(response);
}

type HintSource = Pick<ProjectCommandResponse, 'feedback' | 'tokenResult' | 'importResult' | 'branchResult' | 'rubyResult'>;

function resultHint(response: HintSource): SelectionHint | undefined {
  const content = response.feedback?.selection;
  if (content) return { branchId: content.branchId, selection: content.hasSelection && content.lineId ? { lineId: content.lineId } : null };
  const token = response.tokenResult?.selection;
  if (token) {
    return {
      branchId: token.branchId,
      selection: { lineId: token.lineId, ...(token.hasTokenSelection && token.tokenId ? { tokenId: token.tokenId } : {}) },
    };
  }
  // 注音片段（W6 设计 §2.1）：加、删片段时 selectionChanged，选中建议的片段或只保留文本单元；
  // 改字、改时间时不变，但带着被修改的片段，也选中它。
  const ruby = response.rubyResult;
  if (ruby?.target && (ruby.selectionChanged || ruby.selectedSegmentId)) {
    const { branchId, lineId, tokenId } = ruby.target;
    return { branchId, selection: { lineId, tokenId, ...(ruby.selectedSegmentId ? { segmentId: ruby.selectedSegmentId } : {}) } };
  }
  const imported = response.importResult;
  if (imported) return { branchId: imported.selectedBranchId, selection: { lineId: imported.selectedLineId } };
  if (response.branchResult) return { branchId: response.branchResult.selectedBranchId, selection: null };
  return undefined;
}
