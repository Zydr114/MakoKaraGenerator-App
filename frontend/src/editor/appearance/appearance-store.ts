import { BackendError, ObservableValue, type MakoClient, type Unsubscribe } from '../../client';
import {
  isNewerRevision,
  micros,
  type PresetApplication,
  type PreviewSize,
  type ProjectCommand,
  type ProjectResolvedStyleResponse,
  type ProjectStyleResponse,
  type Revision,
  type CanonicalStyle,
  type FullTemplateDefinition,
  type EffectPackageSchema,
  type ProjectPresetApplicationRecipesResponse,
  type StyleChange,
  type StylePropertyPath,
  type StyleCommand,
  type TemplateLibraryId,
  type TemplateSummary,
} from '../../protocol';
import {
  commandTargets,
  lineTarget,
  MAX_TARGETS,
  PROJECT_TARGET,
  reconcileTargets,
  targetCountText,
  targetKey,
  targetsSignature,
  tokenTarget,
  type AppearanceTarget,
} from '../model/appearance-targets';
import { undoAction } from '../session/undo-action';
import { toast } from '../ui/feedback';
import { parseSourcePath, type SourceContext } from '../model/style-sources';
import { deepEqual } from '../model/json-text';
import { appearanceTemplate, colorExpressionPath, effectiveRecipes, propertyValue, resolvedQuery, styleTarget, summarizeStyles, wholeProperties, type StyleSelection } from './appearance-style';
import type { OrchestrationModel } from '../model/orchestration';
import { applicationsOn, indexApplications, type ApplicationIndex } from '../model/preset-applications';
import { FOLLOW_DEFAULT, renderBackendField, type RenderBackendRequest } from '../model/render-device';
import type { EditorSession } from '../session/editor-session';
import type { EditorLine } from '../model/lyrics';

/** 预设预览需要的 Worker 输入（合同 §9）：工程含模板分配时 Host 自动选它。 */
export const PRESETS_PREVIEW_PROFILE = 'static-lyrics-scene-presets-v1';
/** 模板候选试看（G16）。 */
export const CANDIDATE_PREVIEW = 'project-sessions.preset-application-previews.create';
/** 外观来源（合同 1.37.0）。 */
export const RESOLVED_STYLE_READ = 'project-sessions.resolved-style.read';

export const STYLE_SELECTION_LIMIT = 64;
const STYLE_READ_CONCURRENCY = 4;

export interface SelectionStyleState {
  key: string;
  /** 当前展示数据对应的目标键；切换目标加载期间保留上一份数据以防右栏闪烁。 */
  dataKey?: string;
  revision: Revision;
  status: 'loading' | 'ready' | 'error' | 'limited';
  selection?: StyleSelection;
  /** 实际读取的修订及整组选区的槽位依赖；容器布局由同步时的编排模型判定。 */
  slotDependency?: { readRevision: Revision; mayChangeSlot: boolean; containerIds: ReadonlySet<string> };
  /** 单选时保留完整来源投影。 */
  resolved?: ProjectResolvedStyleResponse;
  local?: ProjectStyleResponse;
  evaluationFailures?: { target: AppearanceTarget; diagnostics: ProjectResolvedStyleResponse['evaluationDiagnostics'] }[];
  error?: string;
}

/** 工程里的全部分配，按工程修订读取；同一修订重读时保留上一次的结果。 */
export interface ApplicationsState {
  revision: Revision;
  status: 'loading' | 'ready' | 'error';
  index?: ApplicationIndex;
  error?: string;
}

export interface AppearanceState {
  /** 原选区已消失。需用户重新选择后才能编辑建议目标。 */
  reselect?: string;
  targets: readonly AppearanceTarget[];
  /** Shift 连选的锚点。 */
  anchorKey?: string;
  styles?: SelectionStyleState;
  sourcesOpen?: boolean;
  writingStyle?: boolean;
  /** 后端开放分配读取时才有。 */
  applications?: ApplicationsState;
  /** 后端预览能否渲染含模板分配的工程；未知时为 undefined。 */
  presetsPreview?: boolean;
  /** 分配命令（应用、停用、移除、更新）进行中。 */
  applying?: boolean;
  /** 最近一次应用；工程修订仍是应用后的修订时可以一键撤销。 */
  lastApplied?: { templateName: string; targetText: string; revision: Revision };
  /** 模板选择器里正在试看的模板。 */
  trial?: TrialState;
}

/** 试看的一帧：按工程修订、播放头和目标生成，不写工程。 */
export interface TrialState {
  /** 库、模板、模板修订、目标；换了任何一项就是另一次试看。 */
  key: string;
  status: 'loading' | 'ready' | 'error';
  templateName: string;
  targetText: string;
  revision: Revision;
  timeUs: number;
  frame?: Blob;
  sha256?: string;
  error?: string;
}

interface TrialRequest {
  key: string;
  libraryId: TemplateLibraryId;
  libraryRevision: string;
  template: TemplateSummary;
  targets: readonly AppearanceTarget[];
  branchInputs: Record<string, string> | undefined;
  timeUs: number;
  size: PreviewSize;
}

/** 应用的结果：stale 表示模板库在读取之后又改了，后端拒绝了这份快照。 */
export type ApplyResult = 'applied' | 'unchanged' | 'stale' | 'failed';

type RecipeCommand = Extract<ProjectCommand, { type:
  'presetApplications.patchRecipeOverride' | 'presetApplications.restoreRecipeOverride' | 'presetApplications.forkToTargets' }>;

const STALE_TEXT = '模板库已更新，已重新读取。请确认后再应用。';

function styleSelectionKey(targets: readonly AppearanceTarget[]): string {
  return JSON.stringify(targets.map(styleTarget));
}

export function templateTrialKey(libraryId: TemplateLibraryId, libraryRevision: string, template: TemplateSummary, signature: string, branchInputs?: Record<string, string>): string {
  return [libraryId, libraryRevision, template.templateId, template.templateRevision, signature, JSON.stringify(branchInputs ?? {})].join('|');
}

export class AppearanceStore {
  readonly state$ = new ObservableValue<AppearanceState>({ targets: [PROJECT_TARGET] });
  private readonly unsubscribe: Unsubscribe;
  private styleAbort?: AbortController;
  private applicationsSeq = 0;
  private readonly packages = new Map<string, { revision: Revision; result: Promise<EffectPackageSchema>; data?: EffectPackageSchema }>();
  private readonly recipes = new Map<string, { revision: Revision; result: Promise<ProjectPresetApplicationRecipesResponse>; data?: ProjectPresetApplicationRecipesResponse }>();
  private trialRequest: TrialRequest | undefined;
  private trialAbort: AbortController | undefined;
  /** 编排结构：片段、节点目标的有效性和名称；还没读到时为 undefined。 */
  private orchestration: OrchestrationModel | undefined;
  private disposed = false;
  private targetsPaused = false;
  private lastCursor: EditorSession['navigationCursor'] | EditorSession['navigationRange'];

  constructor(
    readonly client: MakoClient,
    private readonly session: EditorSession,
    /** 渲染设备偏好：候选试看按它传 renderBackend（渲染设备设计 §2.2）。 */
    readonly device: RenderBackendRequest = FOLLOW_DEFAULT,
  ) {
    this.unsubscribe = session.state$.subscribe(() => this.sync());
    void client.preview.runtimeInfo().then(
      (info) => this.patch({ presetsPreview: info.enabled && (info.sourceProfiles ?? []).includes(PRESETS_PREVIEW_PROFILE) }),
      () => undefined,
    );
    this.sync();
  }

  get state(): AppearanceState {
    return this.state$.get();
  }

  /** 编排结构（外观页从编排状态传进来）：读到新修订时去掉已不存在的片段和节点目标。 */
  setOrchestration(model: OrchestrationModel | undefined): void {
    if (model === this.orchestration) return;
    this.orchestration = model;
    this.sync();
  }

  get orchestrationModel(): OrchestrationModel | undefined {
    return this.orchestration;
  }

  /**
   * 换目标。单选行或文本单元时同步“当前行”：时间轴切到它的来源并选中它。
   * 选片段时时间轴切到片段的来源（片段轨显示它）。
   */
  setTargets(targets: readonly AppearanceTarget[], anchorKey?: string): void {
    if (targets.length === 0) return;
    const anchor = anchorKey ?? targetKey(targets.at(-1)!);
    const only = targets.length === 1 ? targets[0]! : undefined;
    if (only && (only.kind === 'line' || only.kind === 'token')) {
      this.session.selectBranch(only.branchId);
      const cursor = this.session.state.selection;
      if (!(only.kind === 'token' && cursor?.lineId === only.lineId && cursor.tokenId === only.tokenId)) {
        this.session.select({ lineId: only.lineId, ...(only.kind === 'token' ? { tokenId: only.tokenId } : {}) });
      } else if (this.session.navigationRange) this.session.shareLineRange([]);
    } else if (targets[0]?.kind === 'clip') this.session.selectBranch(targets[0].branchId);
    else if (targets.length > 1 && targets.every(t => t.kind === 'line')) {
      const branchId = targets[0]!.branchId;
      if (targets.every(t => t.branchId === branchId)) {
        this.session.selectBranch(branchId);
        this.session.shareLineRange(targets.map(t => t.lineId), targets.find(t => targetKey(t) === anchor)?.lineId);
      }
    }
    this.projectTargets(targets, anchor);
  }

  /** 画面页已统一处理跨页光标。这里仅绑定属性与模板，不能再次导航。 */
  projectTargets(targets: readonly AppearanceTarget[], anchorKey?: string): void {
    if (!targets.length) return;
    this.patch({ targets, reselect: undefined, anchorKey: anchorKey ?? targetKey(targets.at(-1)!) });
    this.lastCursor = this.session.navigationRange ?? this.session.navigationCursor;
    this.sync();
  }

  /** 前奏没有通用样式目标。保留外观页原选择，同时拒绝迟到的属性写入和候选请求。 */
  pauseTargets(paused: boolean): void {
    this.targetsPaused = paused;
    if (paused) this.endTrial();
  }

  requireReselection(message: string): void {
    this.endTrial();
    this.patch({ reselect: message });
  }

  /** 从样式库返回时恢复原目标（W7 设计 §2.7）：有目标已经不存在时不改选择，返回 false。 */
  restoreTargets(targets: readonly AppearanceTarget[]): boolean {
    const { linesByBranch, branches, branchId } = this.session.state;
    const branchIds = branches?.map((b) => b.id) ?? [branchId];
    if (targets.length === 0 || reconcileTargets(targets, branchIds, linesByBranch, this.orchestration) !== targets) return false;
    this.setTargets(targets);
    return true;
  }

  /** 节点目标的应用范围（检查器的“包括里面的句子”）：只改下一次试看和应用，不改已有的分配。 */
  setIncludeDescendants(includeDescendants: boolean): void {
    const { targets } = this.state;
    const only = targets.length === 1 ? targets[0] : undefined;
    if (only?.kind !== 'node' || only.includeDescendants === includeDescendants) return;
    this.patch({ targets: [{ ...only, includeDescendants }] });
  }

  /** 从歌词看成片或本句外观。观看某一帧不应取消多选或把当前注音拍退成整句。 */
  focusLyricLine(line: EditorLine): void {
    const { state, navigationRange } = this.session;
    if (!state.lines.includes(line)) return;
    if (navigationRange) {
      this.followRange(navigationRange);
    } else if (state.selection?.lineId === line.id && state.selection.tokenId) {
      const target = lineTarget(line);
      this.lastCursor = this.session.navigationCursor;
      this.patch({ targets: [target], anchorKey: targetKey(target), reselect: undefined });
      this.sync();
    } else this.setTargets([lineTarget(line)]);
  }

  private followRange(selection: NonNullable<EditorSession['navigationRange']>): void {
    this.lastCursor = selection;
    const ids = new Set(selection.lineIds);
    const lines = this.session.state.lines.filter(l => ids.has(l.id));
    const anchor = lines.find(l => l.id === selection.anchorId) ?? lines[0];
    if (ids.size > MAX_TARGETS || lines.length !== ids.size) {
      this.patch({ targets: [anchor ? lineTarget(anchor) : PROJECT_TARGET], anchorKey: undefined,
        reselect: ids.size > MAX_TARGETS ? `一次最多修改 ${MAX_TARGETS} 行。请重新选择范围。` : '原选区有句子已不存在，请重新选择范围。' });
    } else {
      this.patch({ targets: lines.map(lineTarget), anchorKey: targetKey(lineTarget(anchor!)), reselect: undefined });
    }
    this.sync();
  }

  /** 只跟随其他页面的新选择。保留本页主动选中的层级和多选，不改写注音拍。 */
  followCurrentLine(): void {
    const selection = this.session.navigationRange ?? this.session.navigationCursor;
    if (this.state.reselect || !selection || this.lastCursor === selection) return;
    if ('lineIds' in selection) return this.followRange(selection);
    this.lastCursor = selection;
    const line = this.session.state.lines.find((l) => l.id === selection.lineId);
    if (!line || (selection.tokenId && !line.tokens.some(t => t.id === selection.tokenId))) return;
    const target = selection.tokenId ? tokenTarget(line, selection.tokenId) : lineTarget(line);
    this.patch({ targets: [target], anchorKey: targetKey(target) });
    this.sync();
  }

  /**
   * 把模板应用到当前全部目标：一条 presetApplications.apply，整批成功或整批拒绝，一条历史（W3 设计 §2.6）。
   * libraryRevision 是读到这个模板时的库修订；后端按它固定模板快照，对不上时 404（字段 command.templateRevision）。
   * branchInputs 要恰好覆盖模板声明的来源输入名（W7 设计 §2.7）；模板没有输入时省略。
   */
  async apply(
    libraryId: TemplateLibraryId, libraryRevision: string, template: TemplateSummary,
    branchInputs?: Record<string, string>, guard?: (revision: Revision) => boolean,
  ): Promise<ApplyResult> {
    if (this.targetsPaused || this.state.reselect) return 'failed';
    const targets = this.state.targets;
    const result = await this.run({
      type: 'presetApplications.apply',
      templateLibraryId: libraryId,
      templateId: template.templateId,
      templateRevision: libraryRevision,
      targets: commandTargets(targets),
      ...(branchInputs ? { branchInputs } : {}),
    }, guard);
    if (result.status === 'applied') this.patch({ lastApplied: { templateName: template.name, targetText: targetCountText(targets, this.orchestration), revision: result.revision } });
    return result.status;
  }

  /**
   * 用库里当前的版本更新一个分配（同一模板身份，保留分配 ID 与启用状态）。不带 branchInputs：后端沿用原分配的来源输入映射。
   * 内容相同时后端不产生修订和历史。库修订对不上时与 apply 相同，返回 stale。
   */
  async update(
    application: PresetApplication, libraryId: TemplateLibraryId, libraryRevision: string,
    guard?: (revision: Revision) => boolean,
  ): Promise<ApplyResult> {
    const result = await this.run({
      type: 'presetApplications.update',
      applicationId: application.applicationId,
      templateLibraryId: libraryId,
      templateId: application.snapshot.templateId,
      templateRevision: libraryRevision,
    }, guard);
    if (result.status === 'unchanged') this.session.notify({ level: 'info', message: `“${application.snapshot.name}”已经是库里的当前版本。` });
    return result.status;
  }

  /** 停用或重新启用一个分配；停用的分配留在工程里，不起作用。 */
  async setEnabled(application: PresetApplication, enabled: boolean): Promise<boolean> {
    return (await this.run({ type: 'presetApplications.setEnabled', applicationId: application.applicationId, enabled })).status !== 'failed';
  }

  /** 一次移除多个分配（最多 1000 个），一条历史；失效目标上的分配也能移除。 */
  async remove(applicationIds: readonly string[]): Promise<boolean> {
    if (applicationIds.length === 0) return true;
    return (await this.run({ type: 'presetApplications.remove', applicationIds: [...applicationIds] })).status !== 'failed';
  }

  private async run(command: ProjectCommand, guard?: (revision: Revision) => boolean): Promise<{ status: 'applied'; revision: Revision } | { status: Exclude<ApplyResult, 'applied'> }> {
    if (this.state.applying) return { status: 'failed' };
    this.patch({ applying: true });
    try {
      const response = await this.session.command(command, guard ? { guard } : undefined);
      if (!response) {
        if (this.session.state.notice?.code !== 'resourceNotFound' || (command.type !== 'presetApplications.apply' && command.type !== 'presetApplications.update')) {
          return { status: 'failed' };
        }
        this.session.notify({ level: 'warning', message: STALE_TEXT, code: 'resourceNotFound' });
        return { status: 'stale' };
      }
      return response.changed ? { status: 'applied', revision: response.projectRevision } : { status: 'unchanged' };
    } finally {
      this.patch({ applying: undefined });
    }
  }

  /** 能否试看：后端开放候选试看，且预览支持含模板分配的工程。 */
  get canTrial(): boolean {
    return this.session.supports(CANDIDATE_PREVIEW) && this.state.presetsPreview === true;
  }

  /**
   * 试看模板（G16）：在当前修订、timeUs 时刻，把模板临时套到当前全部目标上渲染一帧；不写工程、不产生历史。
   * 只保留最新一次：换模板时中止上一次。工程修订变了（含 409）时按新修订重新生成。
   */
  trial(libraryId: TemplateLibraryId, libraryRevision: string, template: TemplateSummary, timeUs: number, size: PreviewSize, branchInputs?: Record<string, string>): void {
    if (this.targetsPaused || this.state.reselect) return;
    const targets = this.state.targets;
    const key = templateTrialKey(libraryId, libraryRevision, template, targetsSignature(targets), branchInputs);
    const at = Math.max(0, Math.round(timeUs));
    const current = this.trialRequest;
    if (current && current.key === key && current.timeUs === at) return;
    this.trialRequest = { key, libraryId, libraryRevision, template, targets, branchInputs, timeUs: at, size };
    void this.runTrial();
  }

  /** 结束试看（关闭选择器或应用之后）。 */
  endTrial(): void {
    this.trialRequest = undefined;
    this.trialAbort?.abort();
    this.trialAbort = undefined;
    if (this.state.trial) this.patch({ trial: undefined });
  }

  private async runTrial(): Promise<void> {
    const request = this.trialRequest;
    if (!request || this.disposed) return;
    const revision = this.session.latestRevision;
    const previous = this.state.trial;
    if (previous && previous.key === request.key && previous.revision === revision && previous.timeUs === request.timeUs && previous.status !== 'error') return;
    this.trialAbort?.abort();
    const abort = new AbortController();
    this.trialAbort = abort;
    const base = { key: request.key, templateName: request.template.name, targetText: targetCountText(request.targets, this.orchestration), revision, timeUs: request.timeUs };
    this.patch({ trial: { ...base, status: 'loading' } });
    try {
      const still = await this.client.preview.renderCandidateStill(this.session.projectSessionId, {
        expectedProjectRevision: revision,
        templateLibraryId: request.libraryId,
        templateLibraryRevision: request.libraryRevision,
        templateId: request.template.templateId,
        templateRevision: request.template.templateRevision,
        targets: commandTargets(request.targets),
        ...(request.branchInputs ? { branchInputs: request.branchInputs } : {}),
        size: request.size,
        ...renderBackendField(this.device),
        timeUs: micros(request.timeUs),
        signal: abort.signal,
      });
      if (abort.signal.aborted || this.trialRequest !== request) return;
      this.patch({ trial: { ...base, status: 'ready', frame: still.blob, sha256: still.sha256 } });
    } catch (error) {
      if (abort.signal.aborted || this.trialRequest !== request) return;
      // 修订已过期：工程刷新后 sync 按新修订重来。
      if (error instanceof BackendError && error.code === 'revisionConflict') return;
      this.patch({ trial: { ...base, status: 'error', error: trialErrorText(error) } });
    } finally {
      if (this.trialAbort === abort) this.trialAbort = undefined;
    }
  }

  /** 最近一次应用之后工程没有再变，才能用它的“撤销”。 */
  get canUndoApply(): boolean {
    const last = this.state.lastApplied;
    return !!last && last.revision === this.session.state.summary.projectRevision && this.session.state.summary.canUndo;
  }

  async undoApply(): Promise<void> {
    const revision = this.state.lastApplied?.revision;
    if (!revision || !this.canUndoApply || this.session.state.pendingCommands || this.session.latestRevision !== revision) return;
    this.patch({ lastApplied: undefined });
    await this.session.undo({ guard: current => current === revision });
  }

  setSourcesOpen(open: boolean): void {
    this.patch({ sourcesOpen: open });
  }

  reloadStyles(): void {
    this.patch({ styles: undefined });
    this.sync();
  }

  get sourceContext(): SourceContext {
    const { branches, linesByBranch } = this.session.state;
    const apps = this.state.applications;
    const applications = apps?.status === 'ready' && apps.revision === this.session.latestRevision ? apps.index?.byId : undefined;
    return { branches, linesByBranch, applications, model: this.orchestration };
  }

  get historyRevision(): Revision | undefined {
    return this.session.historyRevision;
  }

  get canReadSources(): boolean {
    return this.session.supports(RESOLVED_STYLE_READ);
  }

  hasFreshStyles(styles: SelectionStyleState | undefined): styles is SelectionStyleState {
    // 选区先发布再加载，存储中的样式键在同步前可能仍指向上一选区。
    return !this.targetsPaused && !this.state.reselect && styles?.status === 'ready' && styles === this.state.styles
      && (styles.dataKey ?? styles.key) === styles.key && styles.key === styleSelectionKey(this.state.targets)
      && styles.revision === this.session.latestRevision;
  }

  get canPatchStyles(): boolean {
    const state = this.session.state;
    const styles = this.state.styles;
    return this.hasFreshStyles(styles) && !!styles.selection
      && !state.summary.isReadOnly && !state.syncing && !state.pendingCommands && !this.state.writingStyle
      && this.session.supportsCommand('styles.patch');
  }

  get canRestoreStyles(): boolean {
    return this.canPatchStyles && this.session.supportsCommand('styles.restore');
  }

  patchStyles(changes: StyleChange[], options?: { explicit?: boolean; feedback?: string }): Promise<boolean> {
    if (!this.canPatchStyles || !changes.length) return Promise.resolve(false);
    const selection = this.state.styles!.selection!;
    // 取色器关闭也会触发 onCommit。值未变时保留原继承关系。
    const edits = options?.explicit ? changes : changes.filter(c => {
      const expression = colorExpressionPath(c.property);
      return selection.mixed.has(c.property) || (expression && propertyValue(selection.first, expression) != null)
        || !deepEqual(c.value, propertyValue(selection.first, c.property));
    });
    if (!edits.length) return Promise.resolve(true);
    return this.writeStyle({ type: 'styles.patch', targets: this.state.targets.map(styleTarget), changes: edits }, options?.feedback);
  }

  restoreStyles(properties: StylePropertyPath[], feedback?: string): Promise<boolean> {
    if (!this.canRestoreStyles || !properties.length) return Promise.resolve(false);
    return this.writeStyle({ type: 'styles.restore', targets: this.state.targets.map(styleTarget), properties: wholeProperties(properties) }, feedback);
  }

  restoreAllLocal(): Promise<boolean> {
    return this.restoreStyles([...(this.state.styles?.selection?.local ?? [])]);
  }

  /** 只查正在检查的这一句。上限、并发与批量选区相同，未读到的字不能视作继承。 */
  async lineWordFills(styles: SelectionStyleState, signal: AbortSignal) {
    const parent = this.state.targets[0];
    if (parent?.kind !== 'line' || this.state.targets.length !== 1 || !this.hasFreshStyles(styles) || !styles.resolved) return;
    const line = this.session.state.linesByBranch[parent.branchId]?.find(item => item.id === parent.lineId);
    if (!line) return;
    const id = this.session.projectSessionId;
    const words = line.tokens.slice(0, STYLE_SELECTION_LIMIT);
    const entries: { index: number; text: string; resolved: ProjectResolvedStyleResponse }[] = [];
    let next = 0;
    const worker = async () => {
      while (!signal.aborted && !this.disposed && this.hasFreshStyles(styles) && next < words.length) {
        const index = next++;
        const word = words[index]!;
        const query = { branchId: parent.branchId, lineId: parent.lineId, tokenId: word.id };
        try {
          const resolved = await this.client.projects.resolvedStyle(id, styles.revision, query, signal);
          const ctx = resolved.context;
          if (resolved.projectSessionId === id && resolved.projectRevision === styles.revision
            && ctx.branchId === query.branchId && ctx.lineId === query.lineId && ctx.tokenId === word.id
            && resolved.sources.some(s => s.property === 'sung.fill')) {
            entries.push({ index, text: word.text, resolved });
          }
        } catch {
          // 独立字是补充说明。不让一个不可读的字阻塞本句编辑，也不拿父层颜色填空。
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(words.length, STYLE_READ_CONCURRENCY) }, worker));
    if (signal.aborted || this.disposed || !this.hasFreshStyles(styles)) return;
    return { entries: entries.sort((a, b) => a.index - b.index), unverified: line.tokens.length - entries.length };
  }

  /** 在句子面板上只删除点名的字的已唱色。不得将父层选区交给通用「恢复」命令。 */
  async restoreWordFill(styles: SelectionStyleState, child: ProjectResolvedStyleResponse): Promise<boolean> {
    const parent = this.state.targets[0];
    if (parent?.kind !== 'line' || this.state.targets.length !== 1 || !this.canRestoreStyles || !this.hasFreshStyles(styles)
      || child.projectSessionId !== this.session.projectSessionId || child.projectRevision !== styles.revision) return false;
    const { branchId, lineId, tokenId } = child.context;
    if (branchId !== parent.branchId || lineId !== parent.lineId || !tokenId) return false;
    const word = this.session.state.linesByBranch[branchId]?.find(line => line.id === lineId)?.tokens.find(t => t.id === tokenId);
    const path = child.sources.find(s => s.property === 'sung.fill')?.sourcePath;
    const source = path && parseSourcePath(path);
    if (!word || !source || source.kind !== 'token' || source.branchId !== branchId || source.lineId !== lineId || source.tokenId !== tokenId) return false;
    return this.writeStyle({ type: 'styles.restore', targets: [{ kind: 'token', branchId, lineId, tokenId }], properties: ['sung.fill'] },
      `已移除「${word.text.trim() || '空格'}」单独设置的已唱色`);
  }

  private async writeStyle(command: StyleCommand, feedback?: string): Promise<boolean> {
    const viewed = this.state.styles;
    if (!this.hasFreshStyles(viewed)) return false;
    this.patch({ writingStyle: true });
    try {
      const response = await this.session.command(command, {
        guard: revision => !this.disposed && revision === viewed.revision && this.hasFreshStyles(viewed),
      });
      if (response?.changed && feedback) {
        toast(feedback, response.canUndo ? undoAction(this.session, response.projectRevision) : undefined);
      }
      if (!response) this.reloadStyles();
      return !!response;
    } finally {
      this.patch({ writingStyle: undefined });
    }
  }

  peekMaterial(packageId: string, packageRevision: string): EffectPackageSchema | undefined {
    return this.packages.get(JSON.stringify([packageId, packageRevision]))?.data;
  }

  inspectMaterial(packageId: string, packageRevision: string, projectRevision: Revision): Promise<EffectPackageSchema> {
    const key = JSON.stringify([packageId, packageRevision]);
    const cached = this.packages.get(key);
    if (cached) {
      if (cached.revision === projectRevision) return cached.result;
      // 固定包的 Schema 跨修订相同；旧修订在途请求若失败，再按调用方的修订读取。
      return cached.result.catch(() => this.inspectMaterial(packageId, packageRevision, projectRevision));
    }
    const result = this.client.effectPackages.inspect({ reference: {
      kind: 'project', projectSessionId: this.session.projectSessionId, projectRevision, packageId, packageRevision,
    } }).then(pkg => {
      if (!pkg.structureValid) throw new Error(pkg.diagnostics.map(d => d.message).join('；') || '效果包结构无效。');
      const { structureValid, exports, parameters, files } = pkg;
      const schema: EffectPackageSchema = { structureValid, exports, parameters, files };
      const entry = this.packages.get(key);
      if (entry?.result === result) entry.data = schema;
      return schema;
    }).catch(error => {
      this.packages.delete(key);
      throw error;
    });
    this.packages.set(key, { revision: projectRevision, result });
    return result;
  }

  peekRecipes(applicationId: string, revision: Revision): ProjectPresetApplicationRecipesResponse | undefined {
    const cached = this.recipes.get(applicationId);
    if (!cached?.data) return undefined;
    if (cached.revision === revision) return cached.data;
    if (this.session.hasOnlyTimingChanges(cached.revision, revision)) return { ...cached.data, projectRevision: revision };
    return undefined;
  }

  applicationRecipes(applicationId: string, revision: Revision): Promise<ProjectPresetApplicationRecipesResponse> {
    const cached = this.recipes.get(applicationId);
    if (cached?.revision === revision) return cached.result;
    if (cached?.data && this.session.hasOnlyTimingChanges(cached.revision, revision)) {
      const data = { ...cached.data, projectRevision: revision };
      const result = Promise.resolve(data);
      this.recipes.set(applicationId, { revision, result, data });
      return result;
    }
    const result = this.client.projects.presetApplicationRecipes(this.session.projectSessionId, applicationId, revision)
      .then(data => {
        if (this.recipes.get(applicationId)?.result === result) this.recipes.set(applicationId, { revision, result, data });
        return data;
      }, error => {
        // 409 在同一修订重试没有意义，切换分页也应等待新修订。
        const conflict = error instanceof BackendError && error.code === 'revisionConflict';
        if (!conflict && this.recipes.get(applicationId)?.result === result) this.recipes.delete(applicationId);
        throw error;
      });
    this.recipes.set(applicationId, { revision, result });
    return result;
  }

  canWriteApplication(type: RecipeCommand['type']): boolean {
    const { summary, syncing, pendingCommands } = this.session.state;
    const { styles, targets, applications } = this.state;
    if (summary.isReadOnly || syncing || pendingCommands || this.state.applying || !this.session.supportsCommand(type)) return false;
    if (type !== 'presetApplications.forkToTargets') return true;
    if (targets.length !== 1 || !this.hasFreshStyles(styles) || !styles.resolved) return false;
    // 未开放分配读取的连接由后端检查冲突；已开放时只使用当前修订的完整索引。
    if (!applications) return !this.session.supports('project-sessions.preset-applications.read');
    return applications.status === 'ready' && applications.revision === styles.revision
      && !!applications.index && applicationsOn(applications.index, targets).length === 0;
  }

  private async writeApplication(command: RecipeCommand): Promise<boolean> {
    return this.canWriteApplication(command.type) && (await this.run(command)).status !== 'failed';
  }

  patchRecipeOverride(applicationId: string, recipeId: string, patch: { enabled?: boolean; parametersJson?: string }): Promise<boolean> {
    const base = { type: 'presetApplications.patchRecipeOverride', applicationId, recipeId } as const;
    if (patch.enabled !== undefined) return this.writeApplication({ ...base, ...patch, enabled: patch.enabled });
    if (patch.parametersJson !== undefined) return this.writeApplication({ ...base, parametersJson: patch.parametersJson });
    return Promise.resolve(false);
  }

  restoreRecipeOverride(applicationId: string, recipeId?: string, parameterId?: string): Promise<boolean> {
    if (parameterId !== undefined && recipeId === undefined) return Promise.resolve(false);
    return this.writeApplication({ type: 'presetApplications.restoreRecipeOverride', applicationId,
      ...(recipeId !== undefined && { recipeId }), ...(parameterId !== undefined && { parameterId }) });
  }

  forkApplication(applicationId: string, styles = this.state.styles): Promise<boolean> {
    if (!this.hasFreshStyles(styles)) return Promise.resolve(false);
    return this.writeApplication({ type: 'presetApplications.forkToTargets', applicationId, targets: commandTargets(this.state.targets) });
  }

  async templateFromSelection(name: string, application?: PresetApplication): Promise<FullTemplateDefinition> {
    const { styles, targets } = this.state;
    if (targets.length !== 1 || !this.hasFreshStyles(styles) || !styles.resolved) {
      throw new Error('请等待当前目标的样式读取完成。');
    }
    // 纯计时修订可复用样式值，包引用仍须绑定当前工程修订。
    const resolved = { ...styles.resolved, projectRevision: styles.revision };
    const kind = targets[0]!.kind === 'token' ? 'token' : application?.snapshot.kind ?? 'line';
    if (!application?.snapshot.hasEffectRecipes) return appearanceTemplate(name, kind, resolved, []);
    const id = this.session.projectSessionId;
    const [snapshot, project] = await Promise.all([
      this.client.projects.presetApplicationSnapshot(id, application.applicationId, styles.revision),
      this.applicationRecipes(application.applicationId, styles.revision),
    ]);
    return appearanceTemplate(name, kind, resolved, effectiveRecipes(snapshot.definition.effectRecipes, project.recipes));
  }

  dispose(): void {
    this.endTrial();
    this.disposed = true;
    this.styleAbort?.abort();
    this.unsubscribe();
  }

  /** 重新读取分配（例如读取失败后）。 */
  reloadApplications(): void {
    this.patch({ applications: undefined });
    this.sync();
  }

  /** 工程变化后：去掉失效目标；按最新修订读取分配及当前选区的样式。 */
  private sync(): void {
    if (this.disposed) return;
    const { linesByBranch, branches, branchId } = this.session.state;
    const branchIds = branches?.map((b) => b.id) ?? [branchId];
    const targets = reconcileTargets(this.state.targets, branchIds, linesByBranch, this.orchestration);
    if (targets !== this.state.targets) {
      const kept = targets.some(target => this.state.targets.includes(target));
      const reselect = kept ? undefined : targets[0]?.kind === 'line'
        ? '选中的字已不存在。可以改选原句，或在左侧重新选择。'
        : '原外观目标已不存在。请重新选择，当前不会修改其他目标。';
      this.patch({ targets, anchorKey: undefined, reselect });
    }
    const revision = this.session.latestRevision;
    // 删除、合并或撤销后，会话修订先于结构到达。等新模型确认片段和节点仍然存在再请求样式。
    const waitingForModel = this.orchestration && isNewerRevision(revision, this.orchestration.revision)
      && targets.some(t => t.kind === 'clip' || t.kind === 'node')
      && !this.session.hasOnlyTimingChanges(this.orchestration.revision, revision)
      && !this.session.hasOnlyBackgroundChanges(this.orchestration.revision, revision);
    // 应用进行中不重试：应用成功后选择器就关了。
    if (!waitingForModel && !this.state.reselect && this.trialRequest && !this.state.applying && this.state.trial?.revision !== revision) void this.runTrial();

    if (this.session.supports('project-sessions.preset-applications.read')) {
      const current = this.state.applications;
      if (current?.revision !== revision) {
        if (current?.status === 'ready' && (this.session.hasOnlyTimingChanges(current.revision, revision)
          || this.session.hasOnlyBackgroundChanges(current.revision, revision))) {
          this.patch({ applications: { ...current, revision } });
        } else {
          void this.readApplications(revision);
        }
      }
    }

    if (waitingForModel) return;
    if (this.session.state.syncing && this.session.state.linesRevision !== revision
        && targets.some(t => t.kind === 'line' || t.kind === 'token')) return;
    const key = styleSelectionKey(targets);
    const current = this.state.styles;
    if (current?.key === key) {
      const dependency = current.slotDependency;
      if (current.revision === revision && (!dependency || dependency.readRevision === revision)) return;
      if (current.status === 'ready' && dependency && this.session.hasOnlyBackgroundChanges(dependency.readRevision, revision)) {
        this.patch({ styles: {
          ...current, revision, slotDependency: { ...dependency, readRevision: revision },
          ...(current.local && { local: { ...current.local, projectRevision: revision } }),
          ...(current.resolved && { resolved: { ...current.resolved, projectRevision: revision } }),
        } });
        return;
      }
      // 跨修订复用后，迟到的编排模型也要重新核对所有相关容器。
      if (current.status === 'ready' && dependency && !dependency.mayChangeSlot
          && this.session.hasOnlyTimingChanges(dependency.readRevision, revision)) {
        const model = this.orchestration;
        const staticContainers = !dependency.containerIds.size || (model
          && (model.revision === revision || this.session.hasOnlyTimingChanges(model.revision, revision))
          && [...dependency.containerIds].every(id => model.byId.get(id)?.layout?.kind === 'Auto'));
        if (staticContainers) {
          if (current.revision !== revision) this.patch({ styles: { ...current, revision } });
          return;
        }
      }
    }
    this.styleAbort?.abort();
    if (targets.length > STYLE_SELECTION_LIMIT) {
      this.patch({ styles: { key, revision, status: 'limited' } });
      return;
    }
    const readLocal = this.session.supports('project-sessions.style.read');
    const readResolved = this.canReadSources;
    if (readLocal || readResolved) void this.readStyles(targets, key, revision, readLocal, readResolved);
    else if (current) this.patch({ styles: undefined });
  }

  private async readStyles(targets: readonly AppearanceTarget[], key: string, revision: Revision, readLocal: boolean, readResolved: boolean): Promise<void> {
    const abort = new AbortController();
    this.styleAbort = abort;
    const previous = this.state.styles;
    // 切换目标或刷新修订时保留上一份已就绪数据，避免右栏检查器瞬间塌陷闪烁。
    const preserved = previous && previous.status !== 'limited' && previous.status !== 'error'
      ? {
          ...(previous.selection && { selection: previous.selection }),
          ...(previous.resolved && { resolved: previous.resolved }),
          ...(previous.local && { local: previous.local }),
          ...(previous.dataKey || previous.selection || previous.resolved ? { dataKey: previous.dataKey ?? previous.key } : {}),
        }
      : {};
    this.patch({ styles: { ...preserved, key, revision, status: 'loading' } });
    const entries: { local: StyleChange[]; style: CanonicalStyle }[] = [];
    const containerIds = new Set<string>();
    let mayChangeSlot = !readResolved && targets.some(target => target.kind === 'line' || target.kind === 'token');
    let single: Pick<SelectionStyleState, 'local' | 'resolved'> = {};
    const id = this.session.projectSessionId;
    const failures: NonNullable<SelectionStyleState['evaluationFailures']> = [];
    let next = 0;
    const worker = async () => {
      while (!abort.signal.aborted && next < targets.length) {
        const index = next++;
        const target = styleTarget(targets[index]!);
        const [local, resolved] = await Promise.all([
          readLocal ? this.client.projects.style(id, target, revision, abort.signal) : undefined,
          readResolved ? this.client.projects.resolvedStyle(id, revision, resolvedQuery(target), abort.signal) : undefined,
        ]);
        const context = resolved?.context;
        if (context?.contextKind === 'scheduledSlot') mayChangeSlot = true;
        if (context?.contextKind === 'container') containerIds.add(context.containerId);
        if (targets.length === 1) single = { ...(local && { local }), ...(resolved && { resolved }) };
        if (resolved?.evaluationDiagnostics.length) failures[index] = { target: targets[index]!, diagnostics: resolved.evaluationDiagnostics };
        if (local && resolved) entries[index] = { local: local.local, style: resolved.definition };
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(targets.length, STYLE_READ_CONCURRENCY) }, worker));
      if (abort.signal.aborted) return;
      const selection = entries.length === targets.length ? summarizeStyles(entries) : undefined;
      this.patch({ styles: { key, dataKey: key, revision, status: 'ready', ...(selection && { selection }), ...single,
        slotDependency: { readRevision: revision, mayChangeSlot, containerIds },
        ...(failures.length && { evaluationFailures: failures.filter(Boolean) }) } });
    } catch (error) {
      if (abort.signal.aborted) return;
      abort.abort();
      if (error instanceof BackendError && error.code === 'revisionConflict') return;
      this.patch({ styles: { key, revision, status: 'error', error: `读取目标样式失败：${error instanceof Error ? error.message : String(error)}` } });
    }
  }

  private async readApplications(revision: Revision): Promise<void> {
    const seq = ++this.applicationsSeq;
    const previous = this.state.applications;
    this.patch({ applications: { revision, status: 'loading', ...(previous?.index ? { index: previous.index } : {}) } });
    try {
      const response = await this.client.projects.presetApplications(this.session.projectSessionId, revision);
      if (seq === this.applicationsSeq) this.patch({ applications: { revision, status: 'ready', index: indexApplications(response.applications) } });
    } catch (error) {
      if (seq !== this.applicationsSeq) return;
      if (error instanceof BackendError && error.code === 'revisionConflict') return;
      const message = `读取模板分配失败：${error instanceof Error ? error.message : String(error)}`;
      this.patch({ applications: { revision, status: 'error', error: message, ...(previous?.index ? { index: previous.index } : {}) } });
    }
  }

  private patch(partial: { [K in keyof AppearanceState]?: AppearanceState[K] | undefined }): void {
    if (this.disposed) return;
    const next: Record<string, unknown> = { ...this.state$.get() };
    for (const [k, v] of Object.entries(partial)) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    this.state$.set(next as unknown as AppearanceState);
  }
}

function trialErrorText(error: unknown): string {
  if (error instanceof BackendError) {
    if (error.code === 'resourceNotFound') return '模板库已更新，请关闭后重新选择。';
    if (error.code === 'commandRejected' || error.code === 'commandNotSupported') return `不能试看：${error.message}`;
  }
  return `试看失败：${error instanceof Error ? error.message : String(error)}`;
}
