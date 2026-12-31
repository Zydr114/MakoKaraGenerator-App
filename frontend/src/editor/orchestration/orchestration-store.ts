// 编排页状态（W4 设计 §2.4、§9.3、§10）：按最新修订读取编排结构，选中节点、片段、句子与歌词分配条的来源，
// 设置默认容器，快速布局的预演与应用（G18，范围模式 G19），片段的新建、改名、改目标容器、删除（G19-B，§11），
// 结构编辑：新建、复制、改名、移动、排序、删除、槽位增删（G20，§12），属性编辑与画布拖动（G21，§13），
// 前奏样式与自动生成（G23，§14.2～§14.6），句子焦点、单句展示、本句微调与进入动画（G24，§14.7、§14.8），
// 片段的调整句子、拆分与合并（§15）。
// 不依赖 React。每个工程一个，切换页面时选择保留。

import { BackendError, ObservableValue, type MakoClient, type Unsubscribe } from '../../client';
import { isNewerRevision } from '../../protocol';
import type {
  BasicLayoutCommandResult,
  CreateNodeKind,
  LeadInGenerationCommandResult,
  LeadInGenerationSettings,
  LeadInStyleSpec,
  StaticMaterial,
  LineLocalTransform,
  OrchestrationClip,
  OrchestrationClipMembersCommand,
  OrchestrationLeadIn,
  OrchestrationPropertiesCommand,
  ProjectCommand,
  ProjectCommandResponse,
  ProjectLinePresentationResponse,
  Revision,
} from '../../protocol';
import {
  basicLayoutFields,
  buildOrchestration,
  clipFailureText,
  copyName,
  extendLineSelection,
  layoutFailureCodeText,
  layoutFailureText,
  lineRange,
  linesBetween,
  normalizeLineSelection,
  programOfNode,
  reorderPlan,
  structureFailureText,
  type LayoutPresetInfo,
  type LineRange,
  type OrchestrationModel,
} from '../model/orchestration';
import { clipMembersFailureText, type ClipMembersOperation } from '../model/orchestration-clip-members';
import { isTimed } from '../model/lyrics';
import {
  createLeadInCommand,
  leadInEditBlock,
  leadInOfLine,
  leadInFailureText,
  setProgramLeadInStyleCommand,
  updateLeadInCommand,
  type LeadInPatch,
  type NewLeadIn,
} from '../model/orchestration-lead-ins';
import { propertyFailureText } from '../model/orchestration-properties';
import { lyricStyleToLeadInAppearance } from '../model/style-overrides';
import { hasDynamicTrackTimes } from '../model/unified-tracks';
import type { CommandOptions, EditorSession } from '../session/editor-session';

export const ORCHESTRATION_READ = 'project-sessions.orchestration.read';
export const LINE_PRESENTATION_READ = 'project-sessions.orchestration.line-presentation.read';

export interface OrchestrationState {
  /** unsupported：后端没有开放编排读模型。 */
  status: 'unsupported' | 'loading' | 'ready' | 'error';
  /** 正在读或最近读到的修订。 */
  revision?: Revision;
  /** 读取期间和读取失败时保留上一份。 */
  model?: OrchestrationModel;
  /** 仅计时发生变化，动态文本与前奏时间正等待合并读回。 */
  trackTimesPending?: boolean;
  error?: string;
  /** 结构树里选中的节点。 */
  selectedId?: string;
  /** 歌词分配条的来源；编排页的时间轴显示它的行。 */
  branchId: string;
  /** 选中的句子（分配条来源里，按来源顺序）：时间轴高亮，快速布局可以只套这几句（G19）。 */
  lineIds?: string[];
  /** 刷新后选中的句子或来源已不存在，必须重新确认布局范围。 */
  rangeWarning?: string;
  /** 上次单独点选（或框选起点）的那句：扩展选择从它开始。 */
  lineAnchor?: string;
  /** 选中的片段：这时 lineIds 是它的句子，selectedId 是它的目标容器。 */
  selectedClipId?: string;
  /** 选中的前奏（分配条来源里的）：这时 lineIds 是它的目标句。 */
  selectedLeadInId?: string;
  leadInStyleFocus?: boolean;
  /** 句子焦点：在时间轴上点选、框选句子，或在画布上双击句子；属性区显示句子（§14.7）。 */
  lineFocus?: boolean;
  /** 歌词分配下面显示的列表：片段或前奏提示，缺省是片段（切换页面时保留）。 */
  panel?: 'clips' | 'leadIns';
  /** 编排命令进行中。 */
  busy?: boolean;
  /** 打开时锁定来源、选区和修订。 */
  layoutTarget?: LayoutTarget;
  /** 快速布局对话框里最近一次预演。 */
  layoutPreview?: LayoutPreviewState;
  /** 有句子焦点、只选了一句时，这一句的单句展示（G24）。 */
  linePresentation?: LinePresentationState;
  /** 自动生成对话框里最近一次预演（G23）。 */
  generationPreview?: GenerationPreviewState;
}

/** 单句展示的读取：按（修订，来源，句子）；修订变了重读时保留上一份，换了句子时先清空。 */
export interface LinePresentationState {
  branchId: string;
  lineId: string;
  revision: Revision;
  status: 'loading' | 'ready' | 'error';
  response?: ProjectLinePresentationResponse;
  error?: string;
}

/** 前奏自动生成的预演：不改工程、不产生历史。 */
export interface GenerationPreviewState {
  branchId: string;
  settings: LeadInGenerationSettings;
  revision: Revision;
  status: 'loading' | 'ready' | 'error';
  result?: LeadInGenerationCommandResult;
  error?: string;
}

/** 原始选区与可用的最小连续段分开保存。只有用户明确选了扩展，才传递额外的行。 */
export interface LayoutTarget {
  projectSessionId: string;
  branchId: string;
  branchName: string;
  revision: Revision;
  lineCount: number;
  selectedIds: readonly string[];
  rangeWarning?: string;
  range: LineRange | undefined;
  expired?: boolean;
}

export type LayoutScope = 'range' | 'source';

/** 应用时只接收原预演对象，不再从页面重组命令。 */
export type LayoutPreviewState = {
  target: LayoutTarget;
  preset: LayoutPresetInfo;
  scope: LayoutScope;
} & (
  | { status: 'loading' }
  | { status: 'ready'; result: BasicLayoutCommandResult }
  | { status: 'error'; error: string }
);

export type OrchestrationResult = 'applied' | 'unchanged' | 'failed';

/** 新建片段的输入：连续、有时间的几句，目标容器，可选名称（空白等于不填）。 */
export interface NewClip {
  lineIds: readonly string[];
  containerId: string;
  name?: string;
}

/** 片段成员命令（§15）的结果：失败时带原因，由对话框就地显示。 */
export type ClipMembersResult = { result: 'applied' | 'unchanged' } | { result: 'failed'; error: string };

/** 句子命令：本句微调。 */
export type LineCommand = Extract<
  ProjectCommand,
  { type: 'orchestration.setLineLocalTransform' }
>;

/** 新建节点的输入（G20-B）：名称空白等于不命名；slotCount 只对轮换容器。 */
export interface NewNode {
  kind: CreateNodeKind;
  /** null 是画布根层。 */
  parentId: string | null;
  name: string;
  slotCount?: number;
}

/** 片段命令的失败原因按片段的对照表说明（W4 设计 §11.6）。 */
const CLIP_OPTIONS = { failureText: clipFailureText };
/** 结构命令的失败原因（W4 设计 §12.6）。 */
const STRUCTURE_OPTIONS = { failureText: structureFailureText };
/** 属性命令的失败原因（W4 设计 §13）。 */
const PROPERTY_OPTIONS = { failureText: propertyFailureText };
/** 前奏样式与自动生成的失败原因（§14.3）。 */
const LEAD_IN_OPTIONS = { failureText: leadInFailureText };
/** 句子命令的失败原因（§14.7）。 */
const LINE_FAILURE_TEXT: Record<string, string> = {
  TargetStale: '这一句已经不在了，请重新选择。',
  PresentationInvalid: '结果没有通过画面结构校验，没有修改。',
};
const LINE_OPTIONS = { failureText: (code: string) => LINE_FAILURE_TEXT[code] };

/** 清空句子、片段、前奏的选择和句子焦点。 */
const NO_LINES = { lineIds: undefined, rangeWarning: undefined, lineAnchor: undefined, selectedClipId: undefined, selectedLeadInId: undefined, leadInStyleFocus: undefined, lineFocus: undefined };
/** 选节点、片段、前奏时结束句子焦点。 */
const NO_FOCUS = { selectedClipId: undefined, selectedLeadInId: undefined, leadInStyleFocus: undefined, lineFocus: undefined };

export type OrchestrationFocus =
  | { kind: 'node'; id: string }
  | { kind: 'clip'; id: string }
  | { kind: 'leadIn'; id: string }
  | { kind: 'leadInStyle' }
  | { kind: 'lines'; ids: string[]; anchor?: string | undefined }
  | { kind: 'none' };

export class OrchestrationStore {
  private selectionOwner: ((focus: OrchestrationFocus) => void) | undefined;
  readonly state$: ObservableValue<OrchestrationState>;
  private readonly unsubscribe: Unsubscribe;
  private seq = 0;
  private previewSeq = 0;
  private generationSeq = 0;
  private presentationSeq = 0;
  /** 快速布局应用或新建片段后，读到这个修订时选中新的默认容器（整个来源）、实际套用的句子（范围）或新片段 clipId。 */
  private follow: { branchId: string; revision: Revision; lineIds?: readonly string[]; clipId?: string } | undefined;
  /** 新建节点、前奏等以后，读到这个修订时再选中新对象。 */
  private afterRead: { revision: Revision; run: (model: OrchestrationModel) => void } | undefined;
  private readonly randomId: () => string;
  private disposed = false;
  private textEditors = 0;
  private trackReaders = 0;
  private dynamicTrackTimes = false;
  private timingTimer: ReturnType<typeof setTimeout> | undefined;
  private lastCursor: EditorSession['navigationCursor'] | EditorSession['navigationRange'];
  /** 前奏被撤销后暂看目标句。只在同一份选区下恢复同一条前奏。 */
  private missingLeadIn: { id: string; lineIds: string[] } | undefined;

  constructor(
    private readonly client: MakoClient,
    private readonly session: EditorSession,
    options?: { randomId?: () => string },
  ) {
    this.randomId = options?.randomId ?? (() => crypto.randomUUID());
    const supported = session.supports(ORCHESTRATION_READ);
    this.state$ = new ObservableValue<OrchestrationState>({ status: supported ? 'loading' : 'unsupported', branchId: session.state.branchId });
    this.unsubscribe = supported ? session.state$.subscribe(() => this.sync()) : () => undefined;
    this.sync();
  }

  get state(): OrchestrationState {
    return this.state$.get();
  }

  /** 画面页接管新建、复制、快速布局等命令的选中请求。读模型刷新本身不改变编辑目标。 */
  routeSelection(select: (focus: OrchestrationFocus) => void): Unsubscribe {
    this.selectionOwner = select;
    return () => { this.selectionOwner = undefined; };
  }

  /** 不写歌词光标。片段/前奏的成员只供高亮，不能取得句子焦点。 */
  projectSelection(branchId: string, focus: OrchestrationFocus): void {
    this.lastCursor = this.session.navigationRange ?? this.session.navigationCursor;
    const program = this.state.model?.programByBranch.get(branchId);
    const clip = focus.kind === 'clip' ? program?.clips?.find(c => c.id === focus.id) : undefined;
    const leadIn = focus.kind === 'leadIn' ? this.leadIn(branchId, focus.id) : undefined;
    const members = clip?.lineIds ?? (leadIn && [leadIn.targetLineId]);
    const ids = focus.kind === 'lines' ? focus.ids : members && lineRange(this.session.linesOf(branchId), members)?.lineIds;
    this.patch({
      ...NO_LINES, branchId, selectedId: focus.kind === 'node' ? focus.id : clip?.containerId,
      selectedClipId: clip?.id, selectedLeadInId: leadIn?.id,
      leadInStyleFocus: focus.kind === 'leadInStyle' || undefined,
      lineIds: ids, lineAnchor: (focus.kind === 'lines' ? focus.anchor : undefined) ?? ids?.[0],
      lineFocus: focus.kind === 'lines' || undefined,
      ...(focus.kind === 'leadInStyle' || leadIn ? { panel: 'leadIns' } : clip ? { panel: 'clips' } : {}),
    });
  }

  /** 编排编辑器创建第一个文本块时也依赖最新默认区间。 */
  watchTextBlockTimes(): Unsubscribe {
    this.textEditors++;
    const { model, status, revision } = this.state;
    if (model && status === 'ready' && model.revision !== revision) this.reload();
    return () => { this.textEditors--; };
  }

  /** 时间轴只在有动态文本或前奏时需要服务端重新解析时间。 */
  watchTrackTimes(): Unsubscribe {
    this.trackReaders++;
    const { trackTimesPending, status, revision } = this.state;
    if (trackTimesPending && status === 'ready' && revision && this.timingTimer === undefined) {
      if (revision === this.session.latestRevision) void this.read(revision, true);
      else this.sync();
    }
    return () => { this.trackReaders--; };
  }

  /** 只接收用户新选的歌词。片段、容器和前奏的关联句不作为新的选区。 */
  followCurrentLine(): void {
    const cursor = this.session.navigationRange ?? this.session.navigationCursor;
    if (!cursor || this.lastCursor === cursor || this.state.layoutTarget) return;
    const branchId = this.session.state.branchId;
    if (branchId !== this.state.branchId) this.setBranch(branchId);
    if ('lineIds' in cursor) {
      this.lastCursor = cursor;
      const range = this.lyricRange(cursor);
      this.patch({ ...NO_LINES, ...range, lineFocus: !!range.lineIds });
      return;
    }
    this.focusLine(branchId, cursor.lineId);
  }

  private lyricRange(cursor: NonNullable<EditorSession['navigationRange']>) {
    const ids = lineRange(this.session.linesOf(cursor.branchId), cursor.lineIds)?.lineIds;
    return {
      lineIds: ids,
      lineAnchor: ids?.includes(cursor.anchorId) ? cursor.anchorId : ids?.[0],
      rangeWarning: ids?.length !== cursor.lineIds.length ? '原选区有句子已不存在，请重新确认布局范围。' : undefined,
    };
  }

  private shareRange(ids: string[]): void {
    this.session.selectBranch(this.state.branchId);
    this.session.shareLineRange(ids, this.state.lineAnchor);
    this.lastCursor = this.session.navigationRange;
  }

  private shareLine(lineId: string, tokenId?: string): void {
    this.session.selectBranch(this.state.branchId);
    const cursor = this.session.navigationCursor;
    // 只选同一句时保留歌词编辑器内已选的字和读音拍。
    if (cursor?.lineId !== lineId || (tokenId && cursor.tokenId !== tokenId)) {
      this.session.select({ lineId, ...(tokenId ? { tokenId } : {}) });
    } else if (this.session.navigationRange) this.session.shareLineRange([]);
    this.lastCursor = this.session.navigationCursor;
  }

  /**
   * 选中节点，取消片段与前奏的选中、结束句子焦点；歌词分配条的来源跟着换到节点所在的来源（其他节点不换），
   * 换了来源时清空选中的句子。
   */
  select(id: string): void {
    if (this.selectionOwner) return this.selectionOwner({ kind: 'node', id });
    const program = this.state.model ? programOfNode(this.state.model, id) : undefined;
    const other = !!program && program.branchId !== this.state.branchId;
    this.patch({ selectedId: id, ...NO_FOCUS, ...(other ? { branchId: program.branchId, ...NO_LINES } : {}) });
  }

  /** 换歌词分配条的来源；选中节点跟着换到它的默认容器，清空选中的句子和片段。 */
  setBranch(branchId: string): void {
    this.lastCursor = this.session.navigationRange ?? this.session.navigationCursor;
    const program = this.state.model?.programByBranch.get(branchId);
    this.patch({ branchId, ...(branchId !== this.state.branchId ? NO_LINES : {}), ...(program ? { selectedId: program.defaultContainerId } : {}) });
  }

  /** 在时间轴上点一句；extend 时从上次点的那句扩展到这一句（含中间的句子）。取得句子焦点，取消片段与前奏的选中。 */
  clickLine(lineId: string, extend: boolean, tokenId?: string): void {
    const lines = this.session.linesOf(this.state.branchId);
    const anchor = extend ? this.state.lineAnchor : undefined;
    const ids = extend ? extendLineSelection(lines, anchor, lineId) : lineRange(lines, [lineId])?.lineIds ?? [];
    if (ids.length === 0) return;
    this.patch({ ...NO_FOCUS, lineIds: ids, rangeWarning: undefined, lineAnchor: anchor !== undefined && ids.length > 1 ? anchor : lineId, lineFocus: true });
    if (ids.length === 1) this.shareLine(lineId, tokenId);
    else this.shareRange(ids);
  }

  /** 时间轴框选：与拖过的时间相交的句子；additive 时加到已选的句子里。取得句子焦点，取消片段与前奏的选中。 */
  selectLines(lineIds: readonly string[], additive: boolean): void {
    const lines = this.session.linesOf(this.state.branchId);
    // 只补上单次框选内部无法直接命中的无时间句。Ctrl 加选的两段之间不补。
    const box = normalizeLineSelection(lines, lineIds);
    const ids = additive ? lineRange(lines, [...(this.state.lineIds ?? []), ...box])?.lineIds ?? [] : box;
    if (ids.length === 0) return;
    this.patch({ ...NO_FOCUS, lineIds: ids, rangeWarning: undefined, lineAnchor: additive && this.state.lineAnchor ? this.state.lineAnchor : ids[0], lineFocus: true });
    if (ids.length === 1) this.shareLine(ids[0]!);
    else this.shareRange(ids);
  }

  /** 在画布上双击句子（§14.8）：只选这一句并取得句子焦点；句子属于别的来源时分配条换过去。 */
  focusLine(branchId: string, lineId: string): void {
    if (!this.session.linesOf(branchId).some((l) => l.id === lineId)) return;
    this.patch({ ...NO_LINES, branchId, lineIds: [lineId], lineAnchor: lineId, lineFocus: true });
    this.shareLine(lineId);
  }

  /** 歌词页通过草稿检查后请求打开一次，返回编排页不再重复弹窗。 */
  private requestedLeadIn: { branchId: string; lineId: string } | undefined;

  lineLeadInAction(branchId: string, lineId: string) {
    const program = this.state.model?.programByBranch.get(branchId);
    const line = this.session.linesOf(branchId).find(l => l.id === lineId);
    if (!this.propertiesReady(this.state) || !line || !program) return { block: '当前歌词或编排不可用。' };
    const existing = leadInOfLine(program, lineId);
    if (existing) return { existing };
    const branch = this.session.state.branches?.find(b => b.id === branchId);
    const block = leadInEditBlock(branch, program)
      ?? (!isTimed(line) ? '这一句没有时间。'
        : this.session.state.summary.isReadOnly ? '工程只读，不能编辑前奏。'
        : !this.session.supportsCommand('orchestration.createLeadIn') ? '后端没有开放前奏创建。' : undefined);
    return { block };
  }

  requestLineLeadIn(target: { branchId: string; lineId: string }) {
    this.requestedLeadIn = target;
  }

  takeLineLeadIn() {
    const target = this.requestedLeadIn;
    this.requestedLeadIn = undefined;
    if (!target) return;
    const { branchId, lineId } = target;
    const action = this.lineLeadInAction(branchId, lineId);
    if (action.block) return { block: action.block };
    this.focusLine(branchId, lineId);
    this.showPanel('leadIns');
    return { lineId, existing: action.existing };
  }

  /** 切换片段列表或前奏列表。 */
  showPanel(panel: 'clips' | 'leadIns', preserveFocus = false): void {
    this.patch({ panel, ...(panel === 'clips' && !preserveFocus ? { leadInStyleFocus: undefined } : {}) });
  }

  /** 在属性区打开当前来源的默认前奏样式。 */
  selectLeadInStyle(): void {
    if (this.selectionOwner) return this.selectionOwner({ kind: 'leadInStyle' });
    this.patch({ ...NO_LINES, panel: 'leadIns', leadInStyleFocus: true });
  }

  /** 取消片段或前奏高亮时恢复原有多选。只有直接取消句子才清空歌词选区。 */
  clearLines(): void {
    if ((this.state.selectedClipId || this.state.selectedLeadInId) && this.session.navigationRange?.branchId === this.state.branchId) {
      this.lastCursor = undefined;
      this.followCurrentLine();
      return;
    }
    if (this.session.navigationRange?.branchId === this.state.branchId) this.session.shareLineRange([]);
    this.lastCursor = this.session.navigationCursor;
    this.patch(NO_LINES);
  }

  /** 选中分配条来源的一个片段：时间轴高亮它的句子，结构树选中它的目标容器。 */
  selectClip(clipId: string): void {
    if (this.selectionOwner) return this.selectionOwner({ kind: 'clip', id: clipId });
    const clip = this.state.model?.programByBranch.get(this.state.branchId)?.clips?.find((c) => c.id === clipId);
    if (!clip) return;
    const ids = lineRange(this.session.linesOf(this.state.branchId), clip.lineIds)?.lineIds;
    this.patch({ ...NO_FOCUS, panel: 'clips', selectedClipId: clip.id, selectedId: clip.containerId, lineIds: ids, rangeWarning: undefined, lineAnchor: ids?.[0] });
  }

  /** 片段高亮只说明布局范围。用户明确选择片段内歌词后，才把这些句子带到歌词和外观页。 */
  selectClipLines(clip: OrchestrationClip): void {
    const { branchId, model, selectedClipId } = this.state;
    if (selectedClipId !== clip.id || !model?.programByBranch.get(branchId)?.clips?.includes(clip) || !this.propertiesReady(this.state)) return;
    const ids = lineRange(this.session.linesOf(branchId), clip.lineIds)?.lineIds;
    if (!ids || ids.length !== clip.lineIds.length) return;
    this.patch({ ...NO_FOCUS, lineIds: ids, rangeWarning: undefined, lineAnchor: ids[0], lineFocus: true });
    if (ids.length === 1) this.shareLine(ids[0]!);
    else this.shareRange(ids);
  }

  /** 选中分配条来源的一个前奏（§14.2）：时间轴高亮它的目标句。 */
  selectLeadIn(leadInId: string): void {
    if (this.selectionOwner) return this.selectionOwner({ kind: 'leadIn', id: leadInId });
    const leadIn = this.leadIn(this.state.branchId, leadInId);
    if (!leadIn) return;
    const ids = lineRange(this.session.linesOf(this.state.branchId), [leadIn.targetLineId])?.lineIds;
    this.patch({ ...NO_FOCUS, panel: 'leadIns', selectedLeadInId: leadIn.id, lineIds: ids, rangeWarning: undefined, lineAnchor: ids?.[0] });
  }

  /** 改来源的默认容器：一条历史；与当前相同时后端是 no-op。 */
  async setDefaultContainer(branchId: string, containerId: string): Promise<OrchestrationResult> {
    this.patch({ busy: true });
    try {
      const response = await this.session.command({ type: 'orchestration.setDefaultContainer', branchId, containerId });
      if (!response) return 'failed';
      return response.changed ? 'applied' : 'unchanged';
    } finally {
      this.patch({ busy: undefined });
    }
  }

  /** 只在打开时计算一次连续段，不能在用户选好预设之后再把范围随选区变化。 */
  openLayout(): void {
    if (this.disposed || this.state.busy || this.state.layoutTarget) return;
    const { branchId, lineIds } = this.state;
    const branch = this.session.state.branches?.find((b) => b.id === branchId);
    const lines = this.session.linesOf(branchId);
    const selectedIds = [...(lineIds ?? [])];
    const selected = selectedIds.length ? lineRange(lines, selectedIds) : undefined;
    let range = selected;
    if (selected && !selected.contiguous) {
      const ids = linesBetween(lines, selected.first, selected.last)!;
      range = { ...selected, lineIds: ids, count: ids.length, contiguous: true };
    }
    this.previewSeq++;
    this.patch({
      layoutTarget: {
        projectSessionId: this.session.projectSessionId, branchId, branchName: branch?.name || branchId,
        revision: this.session.latestRevision, lineCount: branch?.lineCount ?? lines.length, selectedIds, range,
        ...(this.state.rangeWarning ? { rangeWarning: this.state.rangeWarning } : {}),
        expired: selectedIds.length !== (selected?.count ?? 0),
      },
      layoutPreview: undefined,
    });
  }

  /** 同时供弹窗、回执和 FIFO 实际发送前检查，防止目标变化后套用旧预演。 */
  layoutCurrent(target: LayoutTarget): boolean {
    const { branchId, revision, selectedIds, range } = target;
    const { summary, branches, syncing } = this.session.state;
    const lines = this.session.linesOf(branchId);
    const selected = this.state.lineIds ?? [];
    return !this.disposed && !target.expired && this.state.layoutTarget === target && !summary.isReadOnly && !syncing
      && this.state.status === 'ready' && this.state.branchId === branchId
      && (!branches || branches.some((b) => b.id === branchId))
      && target.rangeWarning === this.state.rangeWarning && !this.session.state.refreshFailed
      && target.projectSessionId === this.session.projectSessionId && revision === this.session.latestRevision
      && revision === summary.projectRevision && revision === this.state.revision
      && lines.length === target.lineCount && selected.length === selectedIds.length
      && selectedIds.every((id, i) => selected[i] === id)
      && (!selectedIds.length || (!!range && range.lineIds.every((id, i) => lines[range.first - 1 + i]?.id === id)));
  }

  /** 直接经客户端发送，只保留同一弹窗的最新一次。预演不修改工程或产生历史。 */
  async previewLayout(target: LayoutTarget, preset: LayoutPresetInfo, scope: LayoutScope): Promise<void> {
    if (!this.layoutCurrent(target) || this.state.busy || this.session.state.pendingCommands > 0) return;
    const { branchId, projectSessionId, revision } = target;
    const lineIds = scope === 'range' ? target.range?.lineIds : undefined;
    if (scope === 'range' && !lineIds?.length) return;
    const seq = ++this.previewSeq;
    const base = { target, preset, scope };
    this.patch({ layoutPreview: { ...base, status: 'loading' } });
    const current = () => seq === this.previewSeq && this.layoutCurrent(target);
    try {
      const response = await this.client.projects.command(projectSessionId, {
        type: 'orchestration.previewBasicLayout',
        ...basicLayoutFields(branchId, preset, lineIds),
      }, (expected) => expected === revision && current());
      if (!current()) return;
      const result = response.basicLayoutResult;
      if (response.projectSessionId !== projectSessionId || response.projectRevision !== revision || response.changed
        || !result || result.changed || result.branchId !== branchId || result.preset !== preset.preset || result.scope !== scope
        || result.affectedLines !== (lineIds?.length ?? target.lineCount)) {
        throw new Error('返回的预演与当前工程或范围不一致，请重新选择。');
      }
      this.patch({ layoutPreview: { ...base, status: 'ready', result } });
    } catch (error) {
      if (!current()) return;
      const text = error instanceof BackendError ? layoutFailureText(error.failureCode, error.message, preset.label) : `预演失败：${error instanceof Error ? error.message : String(error)}`;
      this.patch({ layoutPreview: { ...base, status: 'error', error: text } });
    }
  }

  /** 取消、切页或完成后，排队中的预演与应用同时失效。 */
  endLayoutPreview(): void {
    this.previewSeq++;
    if (this.state.layoutTarget) this.patch({ layoutTarget: undefined, layoutPreview: undefined });
  }

  /** 只应用确认过的预演。读到新修订后聚焦新的默认容器或实际套用范围。 */
  async applyLayout(preview: LayoutPreviewState): Promise<OrchestrationResult> {
    const { target, preset, scope } = preview;
    const current = () => preview === this.state.layoutPreview && this.layoutCurrent(target);
    if (preview.status !== 'ready' || this.state.busy || this.session.state.pendingCommands > 0 || !current()) return 'failed';
    if (preview.result.wouldChange === false) {
      this.endLayoutPreview();
      return 'unchanged';
    }
    const { branchId, revision } = target;
    const lineIds = scope === 'range' ? target.range?.lineIds : undefined;
    if (scope === 'range' && !lineIds?.length) return 'failed';
    this.patch({ busy: true });
    try {
      const response = await this.session.command(
        { type: 'orchestration.applyBasicLayout', ...basicLayoutFields(branchId, preset, lineIds) },
        { guard: (expected) => expected === revision && current(), failureText: (code) => layoutFailureCodeText(code, preset.label) },
      );
      if (!response) {
        if (preview === this.state.layoutPreview) this.patch({ layoutPreview: {
          target, preset, scope, status: 'error', error: this.session.state.notice?.message ?? '套用失败，请重新预演。',
        } });
        return 'failed';
      }
      if (this.disposed || target !== this.state.layoutTarget) return 'failed';
      this.endLayoutPreview();
      if (this.state.rangeWarning) this.patch({ rangeWarning: undefined });
      if (!response.changed) return 'unchanged';
      this.follow = { branchId, revision: response.projectRevision, ...(lineIds ? { lineIds } : {}) };
      this.followDefault(this.state.model);
      if (this.follow) this.sync();
      return 'applied';
    } finally {
      this.patch({ busy: undefined });
    }
  }

  /**
   * 新建片段（G19-B）：一条历史。成功后读到新修订时选中新片段和它的目标容器。
   * 失败时返回原因（已按片段的对照表说明），由对话框就地显示。
   */
  async createClip(branchId: string, clip: NewClip): Promise<{ result: 'applied' } | { result: 'failed'; error: string }> {
    const { revision, lineIds } = this.state;
    const current = () => !this.disposed && revision === this.session.latestRevision && this.state.branchId === branchId && this.state.lineIds === lineIds;
    if (this.state.busy || !current()) return { result: 'failed', error: '工程或选区已变化，请重新打开新建片段。' };
    const clipId = `clip/${this.randomId()}`;
    const name = clip.name?.trim();
    this.patch({ busy: true });
    try {
      const response = await this.session.command(
        { type: 'orchestration.createClip', branchId, clipId, lineIds: [...clip.lineIds], containerId: clip.containerId, ...(name ? { name } : {}) },
        { ...CLIP_OPTIONS, guard: (expected) => expected === revision && current() },
      );
      if (!response) return { result: 'failed', error: this.session.state.notice?.message ?? '新建片段没有成功。' };
      this.follow = { branchId, revision: response.projectRevision, clipId: response.clipResult?.clipId ?? clipId };
      this.followDefault(this.state.model);
      if (this.follow) this.sync();
      return { result: 'applied' };
    } finally {
      this.patch({ busy: undefined });
    }
  }

  /** 片段改名：一条历史；空白表示清除名称。与原名相同时后端是 no-op。 */
  renameClip(branchId: string, clipId: string, name: string): Promise<OrchestrationResult> {
    const trimmed = name.trim();
    return this.clipCommand({ type: 'orchestration.renameClip', branchId, clipId, name: trimmed || null });
  }

  /** 改片段的目标容器：一条历史；成功后结构树选中新的目标容器。 */
  async setClipContainer(branchId: string, clipId: string, containerId: string): Promise<OrchestrationResult> {
    const result = await this.clipCommand({ type: 'orchestration.setClipContainer', branchId, clipId, containerId });
    if (result === 'applied' && this.state.selectedClipId === clipId) this.patch({ selectedId: containerId });
    return result;
  }

  /** 删除片段：一条历史，几句回到默认容器。成功后取消片段选中，选中的句子保留，结构树选中默认容器。 */
  async deleteClip(branchId: string, clipId: string): Promise<OrchestrationResult> {
    const result = await this.clipCommand({ type: 'orchestration.deleteClip', branchId, clipId });
    if (result === 'applied' && this.state.selectedClipId === clipId) {
      const program = this.state.model?.programByBranch.get(branchId);
      this.patch({ selectedClipId: undefined, ...(program ? { selectedId: program.defaultContainerId } : {}) });
    }
    return result;
  }

  /**
   * 调整片段的句子（§15.3）：一条历史，片段的身份、名称、目标容器不变；与现在相同时后端是 no-op。
   * 成功后读到新修订时选中片段的新句子。失败时返回原因，由对话框就地显示。
   */
  setClipMembers(branchId: string, clipId: string, lineIds: readonly string[]): Promise<ClipMembersResult> {
    return this.clipMembersCommand({ type: 'orchestration.setClipMembers', branchId, clipId, lineIds: [...lineIds] }, clipId);
  }

  /** 拆分片段（§15.4）：一条历史，从 splitBeforeLineId 开始成为新片段。成功后读到新修订时选中新片段。 */
  splitClip(branchId: string, clipId: string, splitBeforeLineId: string): Promise<ClipMembersResult> {
    const newClipId = `clip/${this.randomId()}`;
    return this.clipMembersCommand({ type: 'orchestration.splitClip', branchId, clipId, splitBeforeLineId, newClipId }, newClipId);
  }

  /** 合并两个相邻片段（§15.5）：一条历史，保留 targetClipId 的身份、名称与目标容器，选中的仍是它。 */
  mergeClips(branchId: string, targetClipId: string, otherClipId: string): Promise<ClipMembersResult> {
    return this.clipMembersCommand({ type: 'orchestration.mergeClips', branchId, clipIds: [targetClipId, otherClipId], targetClipId }, targetClipId);
  }

  /**
   * 新建节点（G20-B）：一条历史。成功后读到新修订时选中新节点。失败时返回原因（结构的对照表），由对话框就地显示。
   */
  async createNode(node: NewNode): Promise<{ result: 'applied'; nodeId: string } | { result: 'failed'; error: string }> {
    const name = node.name.trim();
    const response = await this.structureCommand({
      type: 'orchestration.createNode',
      kind: node.kind,
      parentId: node.parentId,
      name: name || null,
      slotCount: node.kind === 'slotSequence' ? (node.slotCount ?? 2) : null,
    });
    const nodeId = response?.structureResult?.createdNodeIds?.[0] ?? response?.structureResult?.nodeId;
    if (!response || !nodeId) return { result: 'failed', error: this.session.state.notice?.message ?? '新建没有成功。' };
    this.selectAfter(response.projectRevision, nodeId);
    return { result: 'applied', nodeId };
  }

  /** 同父复制整棵子树（G20-B）：副本名称“原名 副本”。成功后选中副本。 */
  async copyNode(id: string): Promise<OrchestrationResult> {
    const node = this.state.model?.byId.get(id);
    if (!node || !this.state.model) return 'failed';
    const response = await this.structureCommand({ type: 'orchestration.copySubtree', nodeId: id, name: copyName(this.state.model, node) });
    const nodeId = response?.structureResult?.createdNodeIds?.[0];
    if (!response) return 'failed';
    if (nodeId) this.selectAfter(response.projectRevision, nodeId);
    return response.changed ? 'applied' : 'unchanged';
  }

  async setProgramLeadInStyle(branchId: string, style: LeadInStyleSpec<StaticMaterial>, done?: string): Promise<OrchestrationResult> {
    const result = this.outcome(await this.structureCommand(setProgramLeadInStyleCommand(branchId, style), LEAD_IN_OPTIONS));
    if (result === 'applied' && done) this.session.notify({ level: 'info', message: done });
    return result;
  }

  get canReadLeadInLyricAppearance(): boolean {
    return this.session.supports('project-sessions.style.read') || this.session.supports('project-sessions.resolved-style.read');
  }

  async readLeadInLyricAppearance(branchId: string, lineId: string | undefined, current: NonNullable<LeadInStyleSpec['appearance']['custom']>) {
    const revision = this.session.latestRevision;
    const sessionId = this.session.projectSessionId;
    const resolved = lineId && this.session.supports('project-sessions.resolved-style.read')
      ? await this.client.projects.resolvedStyle(sessionId, revision, { branchId, lineId }).catch(() => undefined)
      : undefined;
    const style = resolved?.definition ?? (this.session.supports('project-sessions.style.read')
      ? (await this.client.projects.style(sessionId, lineId ? { kind: 'line', branchId, lineId } : { kind: 'branch', branchId }, revision)).staticHierarchy
      : undefined);
    if (!style) throw new Error('无法读取当前歌词的配色。');
    if (revision !== this.session.latestRevision) throw new Error('工程已更新，请重新同步歌词配色。');
    return lyricStyleToLeadInAppearance(style, current);
  }

  /**
   * 添加前奏（G23，§14.4）：ID 是 lead-in/ 加随机 UUID，一条历史。成功后读到新修订时选中新前奏。
   * 失败时返回原因（前奏的对照表），由对话框就地显示。
   */
  async createLeadIn(branchId: string, leadIn: NewLeadIn): Promise<{ result: 'applied'; leadInId: string } | { result: 'failed'; error: string }> {
    const leadInId = `lead-in/${this.randomId()}`;
    const response = await this.structureCommand(createLeadInCommand(branchId, leadInId, leadIn), {
      ...LEAD_IN_OPTIONS,
      // 每次尝试都会分配新 ID。按同一轨、同一句关联失败和后续成功的尝试。
      retryKey: JSON.stringify(['orchestration.createLeadIn', branchId, leadIn.targetLineId]),
    });
    if (!response) return { result: 'failed', error: this.session.state.notice?.message ?? '添加前奏没有成功。' };
    const id = response.leadInResult?.leadInId ?? leadInId;
    this.whenRead(response.projectRevision, () => {
      if (this.state.branchId !== branchId) this.patch({ branchId, ...NO_LINES });
      this.selectLeadIn(id);
    });
    return { result: 'applied', leadInId: id };
  }

  /** 修改前奏（§14.3）：完整字段，只换改动的项；值没变时后端是 no-op。 */
  async updateLeadIn(branchId: string, leadIn: OrchestrationLeadIn, patch: LeadInPatch): Promise<OrchestrationResult> {
    return this.outcome(await this.structureCommand(updateLeadInCommand(branchId, leadIn, patch), {
      ...LEAD_IN_OPTIONS,
      retryKey: JSON.stringify(['orchestration.updateLeadIn', branchId, leadIn.id]),
    }));
  }

  /** 删除前奏；exclude 时目标句写进自动生成的排除列表。成功后取消前奏选中，选中的句子保留。 */
  async deleteLeadIn(branchId: string, leadInId: string, exclude = false): Promise<OrchestrationResult> {
    const type = exclude ? 'orchestration.deleteLeadInAndExclude' : 'orchestration.deleteLeadIn';
    const result = this.outcome(await this.structureCommand({ type, branchId, leadInId }, LEAD_IN_OPTIONS));
    if (result === 'applied' && this.state.selectedLeadInId === leadInId) this.patch({ selectedLeadInId: undefined });
    return result;
  }

  /**
   * 自动生成的预演（§14.5）：直接经客户端发送，不经过会话，不改工程、不产生历史。只保留最新一次。
   */
  async previewGeneration(branchId: string, settings: LeadInGenerationSettings): Promise<void> {
    const seq = ++this.generationSeq;
    const revision = this.session.latestRevision;
    const base = { branchId, settings, revision };
    this.patch({ generationPreview: { ...base, status: 'loading', ...(this.state.generationPreview?.result ? { result: this.state.generationPreview.result } : {}) } });
    try {
      const response = await this.client.projects.command(this.session.projectSessionId, { type: 'orchestration.previewLeadInGeneration', branchId, settings });
      if (seq !== this.generationSeq) return;
      if (!response.leadInGenerationResult) throw new Error('预演回执缺少 leadInGenerationResult');
      this.patch({ generationPreview: { ...base, status: 'ready', result: response.leadInGenerationResult } });
    } catch (error) {
      if (seq !== this.generationSeq) return;
      const reason = error instanceof BackendError ? (error.failureCode && leadInFailureText(error.failureCode)) || error.message : error instanceof Error ? error.message : String(error);
      this.patch({ generationPreview: { ...base, status: 'error', error: `预演失败：${reason}` } });
    }
  }

  /** 关闭自动生成对话框。 */
  endGenerationPreview(): void {
    this.generationSeq++;
    this.patch({ generationPreview: undefined });
  }

  /**
   * 应用自动生成（§14.5）：只应用 selectedLineIds 里的目标句，设置一并保存，一条历史。成功后展开前奏列表。
   * 失败时返回原因（前奏的对照表），由对话框就地显示。
   */
  async applyGeneration(
    branchId: string,
    settings: LeadInGenerationSettings,
    selectedLineIds: readonly string[],
  ): Promise<{ result: 'applied' | 'unchanged' } | { result: 'failed'; error: string }> {
    const response = await this.structureCommand(
      { type: 'orchestration.applyLeadInGeneration', branchId, settings, selectedLineIds: [...selectedLineIds] },
      LEAD_IN_OPTIONS,
    );
    if (!response) return { result: 'failed', error: this.session.state.notice?.message ?? '自动生成没有成功。' };
    if (!response.changed) return { result: 'unchanged' };
    this.patch({ panel: 'leadIns' });
    return { result: 'applied' };
  }

  /** 单句变换每次都写四项。重读期间留在界面上的上一份数据只能用来显示。 */
  lineReady(source: LinePresentationState | undefined): source is LinePresentationState & { status: 'ready' } {
    const { branchId, lineFocus, lineIds, linePresentation } = this.state;
    return !this.disposed && !!lineFocus && lineIds?.length === 1 && source?.status === 'ready'
      && source === linePresentation && source.lineId === lineIds[0] && source.branchId === branchId
      && source.revision === this.session.latestRevision && source.response?.projectRevision === source.revision;
  }

  retryPresentation(): void {
    if (this.state.linePresentation?.status === 'error') this.refreshPresentation(true);
  }

  async setLine(command: LineCommand, source: LinePresentationState | undefined): Promise<OrchestrationResult> {
    if (this.state.busy || !this.lineReady(source) || source.branchId !== command.branchId || source.lineId !== command.lineId) return 'failed';
    return this.outcome(await this.structureCommand(command, {
      ...LINE_OPTIONS,
      guard: expected => expected === source.revision && this.lineReady(source),
    }));
  }

  /** 本句微调（null 清除）。 */
  setLineTransform(branchId: string, lineId: string, transform: LineLocalTransform | null): Promise<OrchestrationResult> {
    return this.setLine({ type: 'orchestration.setLineLocalTransform', branchId, lineId, transform }, this.state.linePresentation);
  }

  /** 改名：空白表示清除名称；与原名相同时后端是 no-op。 */
  async renameNode(id: string, name: string): Promise<OrchestrationResult> {
    return this.outcome(await this.structureCommand({ type: 'orchestration.setNode', nodeId: id, name: name.trim() || null }));
  }

  /** 改父级：parentId 为 null 是画布根层；后端保持世界位置。选中保持不变。 */
  async moveNode(id: string, parentId: string | null): Promise<OrchestrationResult> {
    return this.outcome(await this.structureCommand({ type: 'orchestration.reparent', nodeId: id, parentId }));
  }

  /** 上移（-1）或下移（1）：槽位按轮换顺序，其他节点在同级里。不能移动时不发命令。 */
  async reorderNode(id: string, delta: -1 | 1): Promise<OrchestrationResult> {
    const plan = this.state.model ? reorderPlan(this.state.model, id, delta) : undefined;
    if (!plan || 'block' in plan) return 'failed';
    return this.outcome(await this.structureCommand(plan.command));
  }

  /** 拖动堆叠子项只写一次完整顺序，不能把拖动开始时的旧顺序覆盖到新修订。 */
  async reorderChildren(parentId: string, orderedIds: readonly string[], source: OrchestrationState): Promise<OrchestrationResult> {
    if (this.state.busy || !this.propertiesReady(source) || !source.model?.byId.get(parentId)?.layout?.stack) return 'failed';
    const children = source.model.children.get(parentId) ?? [];
    const ids = new Set(orderedIds);
    if (children.length !== orderedIds.length || ids.size !== children.length || children.some(child => !ids.has(child.id))) return 'failed';
    if (children.every((child, i) => child.id === orderedIds[i])) return 'unchanged';
    return this.outcome(await this.structureCommand({ type: 'orchestration.reorderChildren', parentId, orderedIds: [...orderedIds] }, {
      ...STRUCTURE_OPTIONS,
      guard: expected => expected === source.revision && this.propertiesReady(source),
    }));
  }

  /** 删除节点及子树：一条历史。成功后选中原来的父级（没有父级时选中分配条来源的默认容器）。 */
  async removeNode(id: string): Promise<OrchestrationResult> {
    const parentId = this.state.model?.byId.get(id)?.parentId ?? undefined;
    const result = this.outcome(await this.structureCommand({ type: 'orchestration.removeNode', nodeId: id }));
    if (result === 'applied' && this.state.selectedId === id) {
      const fallback = this.state.model?.programByBranch.get(this.state.branchId)?.defaultContainerId;
      this.patch({ selectedId: parentId ?? fallback });
    }
    return result;
  }

  /** 给轮换容器追加一个空槽位：ID 是 slot/ 加随机 UUID，不命名（显示为“槽位 N”）。 */
  async addSlot(containerId: string): Promise<OrchestrationResult> {
    return this.outcome(await this.structureCommand({ type: 'orchestration.addSlot', containerId, slotId: `slot/${this.randomId()}`, name: null }));
  }

  /**
   * 属性命令（G21，W4 设计 §13.2～§13.5，画布拖动 §13.7）：位置与参考框、布局类型、布局设置、默认位置、槽位动画、动画策略。
   * 一条历史；值没变时后端是 no-op。命令由 orchestration-properties 组装。
   */
  propertiesReady(source: OrchestrationState): boolean {
    // 纯计时变化可复用 model。按视图修订校验，避免把旧位置、参考框或布局随下一项一起写回。
    return !this.disposed && source.status === 'ready' && !!source.model && source.model === this.state.model
      && this.state.status === 'ready' && source.revision === this.state.revision && source.revision === this.session.latestRevision;
  }

  async setProperties(command: OrchestrationPropertiesCommand, source: OrchestrationState, selectId?: string): Promise<OrchestrationResult> {
    if (this.state.busy || !this.propertiesReady(source)) return 'failed';
    const response = await this.structureCommand(command, {
      ...PROPERTY_OPTIONS,
      guard: expected => expected === source.revision && this.propertiesReady(source),
    });
    if (response && selectId) {
      if (response.changed) this.selectAfter(response.projectRevision, selectId);
      else if (this.state.model?.byId.has(selectId)) this.select(selectId);
    }
    return this.outcome(response);
  }

  /** 读取失败后重试。 */
  reload(): void {
    this.patch({ revision: undefined });
    this.sync();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timingTimer);
    this.seq++;
    this.unsubscribe();
  }

  private async clipCommand(command: Parameters<EditorSession['command']>[0]): Promise<OrchestrationResult> {
    this.patch({ busy: true });
    try {
      const response = await this.session.command(command, CLIP_OPTIONS);
      if (!response) return 'failed';
      return response.changed ? 'applied' : 'unchanged';
    } finally {
      this.patch({ busy: undefined });
    }
  }

  private async clipMembersCommand(command: OrchestrationClipMembersCommand, selectClipId: string): Promise<ClipMembersResult> {
    this.patch({ busy: true });
    try {
      const operation = command.type.slice('orchestration.'.length) as ClipMembersOperation;
      const response = await this.session.command(command, { failureText: clipMembersFailureText(operation) });
      if (!response) return { result: 'failed', error: this.session.state.notice?.message ?? '片段没有修改成功。' };
      if (!response.changed) return { result: 'unchanged' };
      this.follow = { branchId: command.branchId, revision: response.projectRevision, clipId: selectClipId };
      this.followDefault(this.state.model);
      if (this.follow) this.sync();
      return { result: 'applied' };
    } finally {
      this.patch({ busy: undefined });
    }
  }

  private async structureCommand(command: ProjectCommand, options: CommandOptions = STRUCTURE_OPTIONS): Promise<ProjectCommandResponse | undefined> {
    this.patch({ busy: true });
    try {
      return await this.session.command(command, options);
    } finally {
      this.patch({ busy: undefined });
    }
  }

  private outcome(response: ProjectCommandResponse | undefined): OrchestrationResult {
    if (!response) return 'failed';
    return response.changed ? 'applied' : 'unchanged';
  }

  /** 读到 revision 时选中 nodeId；已经读到了就立即选中。 */
  private selectAfter(revision: Revision, nodeId: string): void {
    this.whenRead(revision, (model) => {
      if (model.byId.has(nodeId)) this.select(nodeId);
    });
  }

  /** 读到 revision 的读模型后执行 run（只留最近一个）；已经读到了就立即执行。 */
  private whenRead(revision: Revision, run: (model: OrchestrationModel) => void): void {
    this.afterRead = { revision, run };
    this.runAfterRead(this.state.model);
    if (this.afterRead) this.sync();
  }

  private runAfterRead(model: OrchestrationModel | undefined): void {
    const pending = this.afterRead;
    if (!pending || !model || isNewerRevision(pending.revision, model.revision)) return;
    this.afterRead = undefined;
    pending.run(model);
  }

  private leadIn(branchId: string, leadInId: string): OrchestrationLeadIn | undefined {
    return this.state.model?.programByBranch.get(branchId)?.leadIns?.find((l) => l.id === leadInId);
  }

  /**
   * 有句子焦点、只选了一句时，按（修订，来源，句子）读单句展示（§14.7）。修订变了重读时保留上一份；
   * 换了句子时先清空；409 时等下一个修订。没有焦点或后端没开放时清掉。
   */
  private refreshPresentation(retry = false): void {
    const { lineFocus, lineIds, branchId, linePresentation: current } = this.state;
    const lineId = lineFocus && lineIds?.length === 1 ? lineIds[0]! : undefined;
    if (lineId && this.session.state.syncing && this.session.state.linesRevision !== this.session.latestRevision) return;
    if (!lineId || this.state.status === 'unsupported' || !this.session.supports(LINE_PRESENTATION_READ)) {
      if (current) {
        this.presentationSeq++;
        this.patch({ linePresentation: undefined });
      }
      return;
    }
    const revision = this.session.latestRevision;
    const same = current?.branchId === branchId && current.lineId === lineId;
    if (same && current.revision === revision && !retry) return;
    if (same && !retry && current.status === 'ready' && current.response
        && this.session.hasOnlyBackgroundChanges(current.revision, revision)) {
      this.patch({ linePresentation: { ...current, revision, response: { ...current.response, projectRevision: revision } } });
      return;
    }
    void this.readPresentation(branchId, lineId, revision, same ? current.response : undefined);
  }

  private async readPresentation(branchId: string, lineId: string, revision: Revision, previous: ProjectLinePresentationResponse | undefined): Promise<void> {
    const seq = ++this.presentationSeq;
    const base = { branchId, lineId, revision };
    this.patch({ linePresentation: { ...base, status: 'loading', ...(previous ? { response: previous } : {}) } });
    try {
      const response = await this.client.projects.linePresentation(this.session.projectSessionId, revision, branchId, lineId);
      if (seq !== this.presentationSeq) return;
      if (response.projectSessionId !== this.session.projectSessionId || response.branchId !== branchId || response.lineId !== lineId || response.projectRevision !== revision) {
        throw new Error('返回的句子或修订与当前选择不一致。');
      }
      this.patch({ linePresentation: { ...base, status: 'ready', response } });
    } catch (error) {
      if (seq !== this.presentationSeq) return;
      // 修订已过期：工程刷新后按新修订重读。
      if (error instanceof BackendError && error.code === 'revisionConflict') return;
      const reason = error instanceof BackendError && error.failureCode === 'TargetStale' ? LINE_FAILURE_TEXT.TargetStale : error instanceof Error ? error.message : String(error);
      this.patch({ linePresentation: { ...base, status: 'error', ...(previous ? { response: previous } : {}), error: `读取这一句失败：${reason}` } });
    }
  }

  private sync(): void {
    if (this.disposed || this.state.status === 'unsupported') return;
    // 来源被删掉时回到当前来源。
    const branches = this.session.state.branches;
    if (branches && !branches.some((b) => b.id === this.state.branchId)) {
      this.patch({ branchId: this.session.state.branchId, ...NO_LINES, rangeWarning: '原歌词轨已不存在，请重新选择布局范围。' });
    }
    // 歌词改动后去掉已经不在的句子；一句也不剩时结束句子焦点。
    const { lineIds } = this.state;
    if (lineIds) {
      const kept = lineRange(this.session.linesOf(this.state.branchId), lineIds)?.lineIds;
      if (kept?.length !== lineIds.length) this.patch({
        lineIds: kept,
        lineAnchor: this.state.lineAnchor && kept?.includes(this.state.lineAnchor) ? this.state.lineAnchor : kept?.[0],
        ...(!kept ? { lineFocus: undefined } : {}),
        rangeWarning: kept ? `原选区只剩 ${kept.length} 句，请重新确认布局范围。` : '原选中的句子已不存在，请重新选择布局范围。',
      });
    }
    const revision = this.session.latestRevision;
    const { model, status } = this.state;
    const needsFollowUp = [this.follow, this.afterRead].some((pending) =>
      pending && !isNewerRevision(pending.revision, revision) && isNewerRevision(pending.revision, model?.revision));
    if (this.state.revision !== revision) {
      if (status === 'ready' && model && !this.state.trackTimesPending && !needsFollowUp
        && this.session.hasOnlyBackgroundChanges(model.revision, revision)) {
        // 仅底色或背景媒体变化，歌词、布局、文字预设和时段均未改变。
        this.patch({ revision, model: { ...model, revision } });
      } else if ((status === 'ready' || this.state.trackTimesPending) && model && !needsFollowUp && !this.textEditors
        && this.session.hasOnlyTimingChanges(model.revision, revision)) {
        // 连打期间仅保留最后一次时间读回。旧请求即使晚到，也不能把上一拍的时段发布给画布。
        this.seq++;
        clearTimeout(this.timingTimer);
        this.timingTimer = undefined;
        if (this.dynamicTrackTimes && this.trackReaders) {
          this.timingTimer = setTimeout(() => {
            this.timingTimer = undefined;
            if (this.disposed || !this.trackReaders) return;
            if (revision !== this.session.latestRevision) return this.sync();
            void this.read(revision, true);
          }, 400);
        }
        this.patch({ revision, status: 'ready', trackTimesPending: this.dynamicTrackTimes || undefined });
      } else {
        void this.read(revision);
      }
    } else if (status === 'ready' && needsFollowUp) {
      // 回执可能在计时修订已复用旧模型之后才登记聚焦回调。
      void this.read(revision);
    }
    this.refreshPresentation();
  }

  private async read(revision: Revision, timingOnly = false): Promise<void> {
    clearTimeout(this.timingTimer);
    this.timingTimer = undefined;
    const seq = ++this.seq;
    this.patch({ revision, status: 'loading', error: undefined, trackTimesPending: timingOnly || undefined });
    try {
      const response = await this.client.projects.orchestration(this.session.projectSessionId, revision);
      if (seq !== this.seq) return;
      if (revision !== this.session.latestRevision) return this.sync();
      if (response.projectSessionId !== this.session.projectSessionId || response.projectRevision !== revision) {
        throw new Error('返回的编排结构与当前工程或修订不一致。');
      }
      const model = buildOrchestration(response);
      this.dynamicTrackTimes = hasDynamicTrackTimes(model);
      const { selectedId, branchId, selectedClipId, selectedLeadInId } = this.state;
      // 片段成员、前奏目标也可能因撤销而变化。只高亮新修订内的实际成员。
      const keep = selectedId !== undefined && model.byId.has(selectedId);
      const program = model.programByBranch.get(branchId);
      const clip = program?.clips?.find(c => c.id === selectedClipId);
      const previous = this.missingLeadIn;
      this.missingLeadIn = undefined;
      const restore = previous && this.state.lineFocus && this.state.panel === 'leadIns'
        && this.state.lineIds === previous.lineIds
        ? program?.leadIns?.find(l => l.id === previous.id && l.targetLineId === previous.lineIds[0])
        : undefined;
      const leadIn = restore ?? program?.leadIns?.find(l => l.id === selectedLeadInId);
      const members = clip?.lineIds ?? (leadIn && [leadIn.targetLineId]);
      const ids = members && lineRange(this.session.linesOf(branchId), members)?.lineIds;
      const changed = members && (ids?.length !== this.state.lineIds?.length || ids?.some((id, i) => id !== this.state.lineIds?.[i]));
      this.patch({
        status: 'ready',
        trackTimesPending: undefined,
        model,
        selectedId: clip?.containerId ?? (keep && !selectedClipId ? selectedId : this.selectionOwner ? undefined : program?.defaultContainerId),
        selectedClipId: clip?.id,
        selectedLeadInId: leadIn?.id,
        ...(restore ? { lineFocus: undefined } : {}),
        ...(changed ? { lineIds: ids, lineAnchor: ids?.[0] } : {}),
      });
      this.followDefault(model);
      this.runAfterRead(model);
    } catch (error) {
      if (seq !== this.seq) return;
      // 修订已过期：工程刷新后按新修订重读。
      if (error instanceof BackendError && error.code === 'revisionConflict') return;
      this.patch({ status: 'error', trackTimesPending: undefined, error: `读取编排结构失败：${error instanceof Error ? error.message : String(error)}` });
    }
  }

  /** 读到新修订后，仅在片段与应用范围完全一致时选中它，跨片段时保留这几句。 */
  private followDefault(model: OrchestrationModel | undefined): void {
    const follow = this.follow;
    if (!follow || !model || isNewerRevision(follow.revision, model.revision)) return;
    this.follow = undefined;
    const program = model.programByBranch.get(follow.branchId);
    if (!program) return;
    if (follow.branchId !== this.state.branchId) this.patch({ branchId: follow.branchId, ...NO_LINES });
    const { clipId, lineIds } = follow;
    const clip = clipId
      ? program.clips?.find((c) => c.id === clipId)
      : lineIds && program.clips?.find((c) => c.lineIds.length === lineIds.length && c.lineIds.every((id, i) => lineIds[i] === id));
    if (clip) {
      this.selectClip(clip.id);
    } else if (lineIds) {
      const ids = lineRange(this.session.linesOf(follow.branchId), lineIds)?.lineIds;
      const range = this.session.navigationRange;
      const highlight = range?.branchId === follow.branchId ? this.lyricRange(range) : { lineIds: ids, lineAnchor: ids?.[0] };
      if (this.selectionOwner && highlight.lineIds) return this.selectionOwner({ kind: 'lines', ids: highlight.lineIds, anchor: highlight.lineAnchor });
      this.patch({ ...NO_LINES, ...highlight, lineFocus: highlight.lineIds?.length ? true : undefined });
    } else if (!clipId) {
      if (this.selectionOwner) this.selectionOwner({ kind: 'node', id: program.defaultContainerId });
      else this.patch({ ...NO_FOCUS, selectedId: program.defaultContainerId });
    }
  }

  private patch(partial: { [K in keyof OrchestrationState]?: OrchestrationState[K] | undefined }): void {
    if (this.disposed) return;
    // 撤销、删除或改选节点可以结束片段/前奏高亮。不能把高亮范围升级为用户选中的歌词。
    const range = this.session.navigationRange;
    const leaving = (this.state.selectedClipId && 'selectedClipId' in partial && !partial.selectedClipId)
      || (this.state.selectedLeadInId && 'selectedLeadInId' in partial && !partial.selectedLeadInId);
    if (leaving && !('lineIds' in partial)) {
      if (range?.branchId === this.state.branchId) {
        const original = this.lyricRange(range);
        partial = { lineFocus: !!original.lineIds, ...partial, ...original };
      } else if (this.state.selectedLeadInId && !('lineFocus' in partial) && this.state.lineIds?.length === 1) {
        this.missingLeadIn = { id: this.state.selectedLeadInId, lineIds: this.state.lineIds };
        partial = { ...partial, lineFocus: true };
      }
    }
    const next: Record<string, unknown> = { ...this.state$.get() };
    for (const [k, v] of Object.entries(partial)) {
      if (v === undefined) delete next[k];
      else next[k] = v;
    }
    const { layoutTarget, branchId, lineIds } = this.state;
    if (layoutTarget && !layoutTarget.expired && (next.branchId !== branchId || next.lineIds !== lineIds)) {
      // 即使切回同名来源或同一组选区，旧回执也不能重新生效。
      this.previewSeq++;
      next.layoutTarget = { ...layoutTarget, expired: true };
      delete next.layoutPreview;
    }
    this.state$.set(next as unknown as OrchestrationState);
    if ('lineFocus' in partial || 'lineIds' in partial || 'branchId' in partial) this.refreshPresentation();
  }
}
