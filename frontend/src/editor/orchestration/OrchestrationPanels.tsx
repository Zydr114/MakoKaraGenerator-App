import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import type {
  LyricBranchSummary,
  OrchestrationClip,
  OrchestrationNode,
  OrchestrationProgram,
  ProjectCommandType,
} from '../../protocol';
import type { AudioController } from '../audio/audio-controller';
import { LazyDialogBoundary, retryableLazy } from '../shell/LazyBoundary';
import { compressNumbers } from '../model/appearance-targets';
import { isTimed, type EditorLine } from '../model/lyrics';
import {
  clipEditBlock,
  clipName,
  clipsOf,
  clipTimeSpan,
  containersOf,
  defaultFor,
  isPlainGroup,
  isProgramRoot,
  lineRange,
  lineRangeText,
  NODE_KIND_TEXT,
  nodeName,
  nodePath,
  programOfNode,
  quickLayoutBlock,
  roleText,
  structureSections,
  subtreeIds,
  type OrchestrationModel,
} from '../model/orchestration';
import { clipLabel, mergedRangeText, splitParts } from '../model/orchestration-clip-members';
import { appliedText, leadInEditBlock, leadInOfLine, leadInPreviewTime, leadInsOf, lineNumberText } from '../model/orchestration-lead-ins';
import { slotSequenceBlock } from '../model/orchestration-properties';
import type { ApplicationIndex } from '../model/preset-applications';
import { formatTime } from '../model/time';
import type { EditorSession } from '../session/editor-session';
import { AddTextMenu } from '../text-blocks/AddTextMenu';
import type { BlockPreset } from '../text-blocks/draft';
import { Button } from '../ui/Button';
import { ContextMenu, Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import { undoAfter } from '../session/undo-action';
import { toast } from '../ui/feedback';
import { CommitField, Select } from '../ui/fields';
import { useObservable } from '../ui/hooks';
import { Group, InspectorHead, Note, Row, ToolButton } from '../workspace/panel';
import type { OrchestrationState, OrchestrationStore } from './orchestration-store';
import { clipColors, textBlockBand } from './clip-bands';
import { ClipMemberButtons, ClipMemberMenuItems, ClipMembersDialog, runClipMemberAction, SplitClipDialog, type ClipMemberActions } from './ClipMemberViews';
import { AddLeadInDialog, GenerateLeadInsDialog, LeadInInspector, LeadInMenu, ProgramLeadInInspector, type LeadInActions } from './LeadInViews';
import { LineInspector, LinePosition, LinesSummary, type LineActions } from './LineInspector';
import { NewClipDialog } from './NewClipDialog';
import { QuickLayoutDialog } from './QuickLayoutDialog';
import {
  AnimationPolicyField,
  GeometrySection,
  LayoutSection,
  ParagraphFields,
  PlacementSection,
  ReferenceSection,
  SlotAnimationSection,
  type PropertyActions,
} from './PropertySections';
import { StackSection } from './StackSection';
import { TextBlockSection } from './TextBlockSection';
import type { SceneCanvas, FocusedLine } from './SceneCanvas';
import { MoveNodeDialog, NewNodeDialog } from './StructureDialogs';
import {
  ALL_BLOCKED,
  AssignmentSection,
  nodeBlocks,
  StructurePane,
  type AssignmentSelection,
  type ClipActions,
  type StructureActions,
} from './StructurePane';
import { NO_PROGRAM } from './parts';
import '../theme/orchestration.css';
import '../theme/picture-layout.css';

const LazyTextBlocksDialog = retryableLazy(() => import('../text-blocks/TextBlocksDialog').then(m => ({ default: m.TextBlocksDialog })));

const CLIP_COMMANDS = ['orchestration.createClip', 'orchestration.renameClip', 'orchestration.setClipContainer', 'orchestration.deleteClip'] as const;
const CLIP_MEMBER_COMMANDS = ['orchestration.setClipMembers', 'orchestration.splitClip', 'orchestration.mergeClips'] as const;
const STRUCTURE_COMMANDS = [
  'orchestration.createNode',
  'orchestration.copySubtree',
  'orchestration.setNode',
  'orchestration.reparent',
  'orchestration.reorderChildren',
  'orchestration.reorderSlots',
  'orchestration.addSlot',
  'orchestration.removeNode',
] as const;
const PROPERTY_COMMANDS = [
  'orchestration.setNodeGeometry',
  'orchestration.setLayoutKind',
  'orchestration.setLayoutSettings',
  'orchestration.setLayoutDefaultPlacement',
  'orchestration.setSlotAnimation',
  'orchestration.setProgramAnimationPolicy',
] as const;
const GENERATION_COMMANDS = ['orchestration.setLeadInGeneration', 'orchestration.previewLeadInGeneration', 'orchestration.applyLeadInGeneration'] as const;
const LINE_COMMANDS = ['orchestration.setLineLocalTransform'] as const;

export interface OrchestrationPageProps {
  session: EditorSession;
  store: OrchestrationStore;
  onOpenBlockAppearance: (id: string) => void;
  audio: AudioController | null;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
}

export interface PictureOrchestrationOptions extends AssignmentSelection {
  onManageLeadIns?: () => void;
  onRevealNode?: (id: string) => void;
  layoutRestriction?: string | undefined;
  onSelectNode: (id: string) => void;
  onSelectLeadInStyle: () => void;
  onSelectClipLines: (clip: OrchestrationClip) => void;
  applications: ApplicationIndex | undefined;
}

/** 画面页自行管理主目标、快捷键和播放，只复用编排的面板、动作与对话框。 */
export function usePictureOrchestration(props: OrchestrationPageProps, options: PictureOrchestrationOptions) {
  return useOrchestrationParts(props, options);
}

export function useOrchestrationParts(props: OrchestrationPageProps, picture?: PictureOrchestrationOptions) {
  const { session, store, audio } = props;
  const state = useObservable(session.state$);
  const view = useObservable(store.state$);
  const onSelectNode = picture?.onSelectNode ?? ((id: string) => store.select(id));
  const revealSideRef = useRef<((side: 'left' | 'right') => void) | null>(null);
  const onSelectLeadIn = picture?.onSelectLeadIn ?? ((id: string) => {
    store.selectLeadIn(id);
    revealSideRef.current?.('right');
  });
  const branches = useMemo(
    (): LyricBranchSummary[] => state.branches ?? [{ id: state.branchId, name: '歌词', role: 'primary', timingMode: 'independent', lineCount: state.lines.length }],
    [state.branches, state.branchId, state.lines.length],
  );
  const sections = useMemo(() => (view.model ? structureSections(view.model, branches) : []), [view.model, branches]);
  const candidates = useMemo(() => sections.flatMap((s) => s.rows.map((r) => r.node)), [sections]);
  const branchNameOf = useCallback((id: string) => branches.find((b) => b.id === id)?.name || undefined, [branches]);

  const lines = useMemo(() => state.linesByBranch[view.branchId] ?? [], [state.linesByBranch, view.branchId]);
  const program = view.model?.programByBranch.get(view.branchId);
  const clips = useMemo(() => clipsOf(program, lines), [program, lines]);
  const clipIds = useMemo(() => new Set(picture?.selectedClipIds ?? (view.selectedClipId ? [view.selectedClipId] : [])), [picture?.selectedClipIds, view.selectedClipId]);
  const selectedLines = useMemo(() => clipIds.size > 1
    ? clips.flatMap(clip => clipIds.has(clip.id) ? clip.lineIds : [])
    : view.lineIds, [clips, clipIds, view.lineIds]);
  const range = useMemo(() => selectedLines ? lineRange(lines, selectedLines) : undefined, [lines, selectedLines]);
  const marked = useMemo(() => new Set(selectedLines), [selectedLines]);
  const anchor = useMemo(() => (view.lineAnchor ? { lineId: view.lineAnchor } : undefined), [view.lineAnchor]);
  const colors = useMemo(() => (view.model && program ? clipColors(view.model, program) : new Map<string, number>()), [view.model, program]);
  const leadIns = useMemo(() => leadInsOf(program, lines), [program, lines]);
  const textBand = useMemo(() => view.selectedId && !view.lineFocus && !view.selectedLeadInId && !view.leadInStyleFocus && !view.selectedClipId
    ? textBlockBand(view.model?.byId.get(view.selectedId)) : undefined,
  [view.model, view.selectedId, view.lineFocus, view.selectedLeadInId, view.leadInStyleFocus, view.selectedClipId]);
  const selectedBands = useMemo(() => {
    if (clipIds.size) return { trackId: 'clip:' + view.branchId, ids: [...clipIds] };
    if (view.selectedLeadInId) return { trackId: 'prelude:' + view.branchId, ids: [view.selectedLeadInId] };
    if (textBand) return { trackId: 'textBlock', ids: [textBand.id] };
  }, [clipIds, view.branchId, view.selectedLeadInId, textBand]);
  const loopSpan = useMemo(() => timedSpan(lines, marked), [lines, marked]);
  const [newClipOpen, setNewClipOpen] = useState<'selection' | 'manual' | false>(false);

  // 片段编辑（G19-B）：工程只读、后端没开放、来源不支持时不可用，写明原因。
  const branch = branches.find((b) => b.id === view.branchId);
  const branchName = branch?.name || view.branchId;
  const [adjustClipId, setAdjustClipId] = useState<string | undefined>();
  const [split, setSplit] = useState<{ clipId: string; playheadUs: number | undefined } | undefined>();
  const adjustClip = clips.find((c) => c.id === adjustClipId);
  const splitClip = clips.find((c) => c.id === split?.clipId);
  // 结构编辑（G20）：工程只读、后端没开放时不可用，写明原因。
  const [newNodeOpen, setNewNodeOpen] = useState(false);
  const [moveId, setMoveId] = useState<string | undefined>();
  const undo = () => undoAfter(session, state.summary.projectRevision);
  const label = (id: string) => {
    const node = view.model?.byId.get(id);
    return node && view.model ? nodeName(view.model, node) : id;
  };
  const structure: StructureActions = {
    block: state.summary.isReadOnly
      ? '工程只读，不能编辑画面结构。'
      : !STRUCTURE_COMMANDS.every((type) => session.supportsCommand(type))
        ? '后端没有开放结构编辑。'
        : undefined,
    busy: !!view.busy,
    blocks: (id) => (view.model ? nodeBlocks(view.model, id, candidates, branchNameOf) : ALL_BLOCKED),
    onNew: () => setNewNodeOpen(true),
    onCopy: async (id) => {
      const text = label(id);
      if ((await store.copyNode(id)) === 'applied') toast(`已复制“${text}”`, undo());
    },
    onReorder: async (id, delta) => {
      const text = label(id);
      const slot = view.model?.slotOf.has(id);
      if ((await store.reorderNode(id, delta)) === 'applied') toast(slot ? '已调整槽位顺序' : `已${delta < 0 ? '上移' : '下移'}“${text}”`, undo());
    },
    onMove: (id) => setMoveId(id),
    onRemove: async (id) => {
      const model = view.model;
      const node = model?.byId.get(id);
      if (!model || !node) return;
      const slot = model.slotOf.get(id);
      const inside = subtreeIds(model, id).length - 1;
      const text = slot && !node.name ? `已删除槽位 ${slot.index}` : `已删除“${nodeName(model, node)}”${inside > 0 ? `及其中 ${inside} 个节点` : ''}`;
      if ((await store.removeNode(id)) === 'applied') toast(text, undo());
    },
    onRename: async (id, name) => {
      if ((await store.renameNode(id, name)) === 'applied') toast(name.trim() ? `已改名为“${name.trim()}”` : '已清除名称', undo());
    },
    onAddSlot: async (containerId) => {
      if ((await store.addSlot(containerId)) === 'applied') toast('已加槽位', undo());
    },
  };
  // 属性编辑（G21）：工程只读、后端没开放时不可用，写明原因。
  const properties: PropertyActions = {
    supportsStack: session.supportsCommand('orchestration.setStack'),
    supportsParagraphs: session.supportsCommand('orchestration.setParagraphs'),
    block: state.summary.isReadOnly
      ? '工程只读，不能编辑属性。'
      : !PROPERTY_COMMANDS.every((type) => session.supportsCommand(type))
        ? '后端没有开放属性编辑。'
        : undefined,
    busy: !!view.busy || !store.propertiesReady(view) || state.pendingCommands > 0,
    run: async (command, done) => {
      const result = await store.setProperties(command, view);
      if (result === 'applied') toast(done, undo());
      return result;
    },
  };
  const readOnly = state.summary.isReadOnly;
  // 弹窗草稿固定在打开时的修订。其他窗口、撤销或后台刷新改变修订后，拒绝覆盖新数据。
  const [textEditor, setTextEditor] = useState<{
    source: OrchestrationState; initialNodeId?: string; initialPreset?: BlockPreset; initialParentId?: string;
  }>();
  const canEditText = !readOnly && session.supportsCommand('orchestration.setTextBlocks');
  const openText = canEditText && !properties.busy && view.model && view.model.revision === view.revision
    ? (id?: string, preset?: BlockPreset, parentId?: string) => {
      audio?.pause();
      setTextEditor({ source: view, ...(id && { initialNodeId: id }), ...(preset && { initialPreset: preset }),
        ...(parentId && { initialParentId: parentId }) });
    } : undefined;
  const [addLeadIn, setAddLeadIn] = useState<{ lineId?: string } | undefined>();
  const [generateOpen, setGenerateOpen] = useState(false);
  useEffect(() => {
    if (picture) return;
    const request = store.takeLineLeadIn();
    if (!request) return;
    if (request.block) return void toast(request.block);
    if (request.existing) {
      store.selectLeadIn(request.existing.id);
      revealSideRef.current?.('right');
    } else if (request.lineId) setAddLeadIn({ lineId: request.lineId });
  }, [picture, store]);
  useEffect(() => store.watchTextBlockTimes(), [store]);
  const leadInBranchBlock = !program ? NO_PROGRAM : leadInEditBlock(branch, program);
  const leadInReadOnly = readOnly ? '工程只读，不能编辑前奏。' : undefined;
  const leadInBusy = !!view.busy || view.status !== 'ready' || state.pendingCommands > 0;
  const leadInDialogBlock = view.status === 'error'
    ? view.error ?? '无法读取编排结构。'
    : leadInBusy && !view.busy ? '正在更新编排结构…' : undefined;
  const leadInBlock = (type: ProjectCommandType, unavailable: string) =>
    leadInReadOnly ?? leadInBranchBlock ?? (session.supportsCommand(type) ? undefined : unavailable);
  const timePreviewRef = useRef<(() => void) | null>(null);
  const previewLeadIn = useCallback((branchId: string, id: string, seek: (us: number) => void) => {
    const current = store.state;
    if (!audio || audio.state.status !== 'ready' || session.state.syncing ||
      current.status !== 'ready' || current.revision !== session.latestRevision || current.trackTimesPending) return;
    const leadIn = current.model?.programByBranch.get(branchId)?.leadIns?.find(item => item.id === id);
    const time = leadIn && leadInPreviewTime(leadIn, audio.state.durationUs);
    if (time === undefined) return;
    timePreviewRef.current?.();
    seek(time);
  }, [audio, session, store]);

  const [lineMenu, setLineMenu] = useState<{ branchId: string; id: string; at: { x: number; y: number } }>();
  const openLineMenu = useCallback((branchId: string, id: string, at: { x: number; y: number }) => {
    store.focusLine(branchId, id);
    setLineMenu({ branchId, id, at });
  }, [store]);
  const leadInActions: LeadInActions = {
    createBlock: leadInBlock('orchestration.createLeadIn', '后端没有开放前奏创建。'),
    updateBlock: leadInBlock('orchestration.updateLeadIn', '后端没有开放前奏修改。'),
    deleteBlock: leadInBlock('orchestration.deleteLeadIn', '后端没有开放前奏删除。'),
    excludeBlock: leadInBlock('orchestration.deleteLeadInAndExclude', '后端没有开放删除并排除。'),
    generationBlock: leadInReadOnly ?? leadInBranchBlock ?? (GENERATION_COMMANDS.every((type) => session.supportsCommand(type)) ? undefined : '后端没有开放自动生成。'),
    styleBlock: leadInReadOnly ?? (!program ? NO_PROGRAM : session.supportsCommand('orchestration.setProgramLeadInStyle') ? undefined : '后端没有开放前奏样式编辑。'),
    busy: leadInBusy,
    ...(!picture && audio && {
      onPreview: (id: string) => {
        store.selectLeadIn(id);
        previewLeadIn(view.branchId, id, us => audio.seek(us));
      },
    }),
    onAdd: (lineId) => setAddLeadIn(lineId ? { lineId } : {}),
    onGenerate: () => setGenerateOpen(true),
    onShowStyle: picture?.onSelectLeadInStyle ?? (() => {
      store.selectLeadInStyle();
      revealSideRef.current?.('right');
    }),
    onUpdate: async (leadIn, patch, done) => {
      const result = await store.updateLeadIn(view.branchId, leadIn, patch);
      if (result === 'applied') toast(done, undo());
    },
    onDelete: async (leadIn, exclude) => {
      const text = lineNumberText(lines, leadIn.targetLineId);
      if ((await store.deleteLeadIn(view.branchId, leadIn.id, exclude)) === 'applied') {
        toast(exclude ? `已删除并排除${text}的前奏` : `已删除${text}的前奏`, undo());
      }
    },
  };
  const previewGeneration = useCallback((settings: Parameters<OrchestrationStore['previewGeneration']>[1]) => void store.previewGeneration(view.branchId, settings), [store, view.branchId, view.revision]);
  const closeGenerate = () => {
    setGenerateOpen(false);
    store.endGenerationPreview();
  };
  const selectedLeadIn = view.selectedLeadInId ? program?.leadIns?.find((l) => l.id === view.selectedLeadInId) : undefined;
  const syncLineId = selectedLeadIn?.targetLineId
    ?? (state.branchId === view.branchId ? state.selection?.lineId : undefined)
    ?? lines.find(isTimed)?.id
    ?? lines[0]?.id;
  const readLyricAppearance = store.canReadLeadInLyricAppearance
    ? (current: Parameters<OrchestrationStore['readLeadInLyricAppearance']>[2]) => store.readLeadInLyricAppearance(view.branchId, syncLineId, current)
    : undefined;

  // 句子（G24）：本句微调与进入动画。有句子焦点、只选了一句时属性区显示这一句，画布上可以拖动它。
  const focusedId = view.lineFocus && view.lineIds?.length === 1 ? view.lineIds[0] : undefined;
  const focused = focusedId ? lines.find((l) => l.id === focusedId) : undefined;
  const focusedLeadIn = program && focused ? leadInOfLine(program, focused.id) : undefined;
  // 同类对象间连续微调保留滚动，切换属性种类从标题和主要参数开始。
  const inspectorKind = view.leadInStyleFocus ? 'leadInStyle' : selectedLeadIn ? 'leadIn' : view.selectedClipId ? 'clip'
    : focused ? 'line' : view.lineFocus && range && range.count > 1 ? 'lines' : 'node';
  const presentation = view.linePresentation;
  const shown = focused && presentation?.branchId === view.branchId && presentation.lineId === focused.id ? presentation : undefined;
  const lineReady = store.lineReady(shown);
  const lineActions: LineActions = {
    block: readOnly ? '工程只读，不能调整句子。' : !LINE_COMMANDS.every((type) => session.supportsCommand(type)) ? '后端没有开放本句微调与进入动画。' : undefined,
    busy: !!view.busy || !lineReady || state.pendingCommands > 0,
    run: async (command, done) => {
      const result = await store.setLine(command, shown);
      if (result === 'applied') toast(done, undo());
      return result;
    },
  };
  const canvasLine: FocusedLine | undefined = focused && {
    branchId: view.branchId,
    lineId: focused.id,
    transform: shown?.response?.localTransform ?? null,
    ready: lineReady,
    label: lineNumberText(lines, focused.id),
  };

  // 画面页只允许操作主目标。片段关联的容器等仍可在树中高亮。
  const nodeId = picture && (inspectorKind !== 'node' || clipIds.size || view.lineFocus || view.selectedLeadInId) ? undefined : view.selectedId;

  // Delete 键等同于工具栏的“删除”；不能删时在状态栏写明原因。
  const deleteSelected = () => {
    const id = nodeId;
    if (!id || structure.busy) return;
    const reason = structure.block ?? structure.blocks(id).remove;
    if (reason) session.notify({ level: 'warning', message: `不能删除：${reason}` });
    else void structure.onRemove(id);
  };

  // 歌词分配：改默认容器；快速布局（画布工具栏）。
  const canSetDefault = session.supportsCommand('orchestration.setDefaultContainer') && !readOnly;
  const changeDefault = async (containerId: string) => {
    const target = view.model?.byId.get(containerId);
    const result = await store.setDefaultContainer(view.branchId, containerId);
    if (result === 'applied') toast(`默认容器已改为“${target && view.model ? nodeName(view.model, target) : containerId}”`, undo());
  };
  useEffect(() => () => store.endLayoutPreview(), [store]);
  const canLayout = session.supportsCommand('orchestration.previewBasicLayout') && session.supportsCommand('orchestration.applyBasicLayout') && !readOnly;
  const layoutBlock = !program ? NO_PROGRAM : picture?.layoutRestriction ?? quickLayoutBlock(branch, program)
    ?? (canLayout ? undefined : readOnly ? '工程只读，不能快速布局。' : '后端没有开放快速布局。');
  const layoutBusy = !!view.busy || state.pendingCommands > 0 || state.syncing || view.status !== 'ready';
  const layoutTarget = view.layoutTarget;

  // 右键菜单可能指向未选中的另一来源。按所指来源检查能力并捕获命令目标。
  function clipControls(branchId: string) {
    const program = view.model?.programByBranch.get(branchId);
    const branch = branches.find(b => b.id === branchId);
    const lines = state.linesByBranch[branchId] ?? [];
    const clipBlock = !program
      ? NO_PROGRAM
      : state.summary.isReadOnly
        ? '工程只读，不能编辑片段。'
        : !CLIP_COMMANDS.every((type) => session.supportsCommand(type))
          ? '后端没有开放片段编辑。'
          : clipEditBlock(branch, program);
    // 调整句子、拆分与合并（§15）：判断与片段编辑相同，命令单独检查。
    const memberBlock = !program
      ? NO_PROGRAM
      : state.summary.isReadOnly
        ? '工程只读，不能编辑片段。'
        : !CLIP_MEMBER_COMMANDS.every((type) => session.supportsCommand(type))
          ? '后端没有开放片段的调整句子、拆分与合并。'
          : clipEditBlock(branch, program);
    const clipActions: ClipActions = {
      block: clipBlock,
      busy: !!view.busy,
      onNew: () => setNewClipOpen('selection'),
      onRename: async (clip, name) => {
        const result = await store.renameClip(branchId, clip.id, name);
        if (result === 'applied') toast(name.trim() ? `片段已改名为“${name.trim()}”` : '已清除片段名称', undo());
      },
      onMove: async (clip, label, containerId) => {
        const target = view.model?.byId.get(containerId);
        const result = await store.setClipContainer(branchId, clip.id, containerId);
        if (result === 'applied') toast(`片段“${label}”已改到“${target && view.model ? nodeName(view.model, target) : containerId}”`, undo());
      },
      onDelete: async (clip, label) => {
        const clipRange = lineRange(lines, clip.lineIds);
        const result = await store.deleteClip(branchId, clip.id);
        if (result === 'applied') toast(`已删除片段“${label}”，${clipRange ? lineRangeText(clipRange) : '这几句'}回到默认容器`, undo());
      },
    };
    const memberActions: ClipMemberActions = {
      block: memberBlock,
      busy: !!view.busy,
      onAdjust: (clip) => setAdjustClipId(clip.id),
      onSplit: (clip) => setSplit({ clipId: clip.id, playheadUs: audio?.playheadUs() }),
      // 合并不用确认框；失败由会话写在状态栏。
      onMerge: async (clip, label, other, otherLabel) => {
        const merged = mergedRangeText(lines, clip, other);
        const outcome = await store.mergeClips(branchId, clip.id, other.id);
        if (outcome.result === 'applied') toast(`已把片段“${otherLabel}”合并进“${label}”${merged ? `（${merged}）` : ''}`, undo());
      },
    };

    return { actions: clipActions, members: memberActions };
  }
  const { actions: clipActions, members: memberActions } = clipControls(view.branchId);

  const assignment = (
    <AssignmentSection
      view={view}
      store={store}
      selection={picture}
      applications={picture?.applications}
      branches={branches}
      lines={lines}
      range={range}
      clips={clips}
      colors={colors}
      leadIns={leadIns}
      canSetDefault={canSetDefault}
      clipActions={clipActions}
      leadInActions={leadInActions}
      onDefaultContainer={(id) => void changeDefault(id)}
    />
  );
  const tree = (
    <StructurePane
      picture={!!picture}
      revision={session.latestRevision}
      view={view}
      actionNodeId={nodeId}
      applications={picture?.applications}
      sections={sections}
      branches={branches}
      actions={structure}
      onSelect={onSelectNode}
      onRetry={() => store.reload()}
      songInfoAction={<AddTextMenu onOpen={openText && (preset => openText(undefined, preset))} />}
      assignment={picture ? null : assignment}
    />
  );
  const canvasProps: ComponentProps<typeof SceneCanvas> = {
    session,
    leadIn: selectedLeadIn, timePreviewRef,
    textBlockUs: textBand && !textBand.dim ? textBand.startUs : undefined,
    onEditBlock: openText,
    audio,
    view,
    properties,
    line: canvasLine,
    lineActions,
    onSelect: onSelectNode,
    onFocusLine: line => store.focusLine(line.branchId, line.lineId),
    tools: (
      <>
        <LeadInMenu
          actions={leadInActions}
          branchName={branchName}
          count={leadIns.length}
          branchBlock={leadInBranchBlock}
          target={focused && {
            id: focused.id, label: lineNumberText(lines, focused.id), timed: isTimed(focused),
            existingId: focusedLeadIn?.id,
          }}
          onManage={() => {
            store.showPanel('leadIns', !!picture);
            if (picture) picture.onManageLeadIns?.();
            else revealSideRef.current?.('left');
          }}
          onSelect={onSelectLeadIn}
        />
        <span className="tool-wrap" {...(view.model && layoutBlock ? { title: `快速布局：${layoutBlock}` } : {})}>
          <Button size="sm" icon="wand_stars" isDisabled={!!layoutBlock || layoutBusy} onPress={() => store.openLayout()}>
            快速布局…
          </Button>
        </span>
      </>
    ),
  };

  const node = nodeId && view.model?.byId.get(nodeId);
  const position = picture && focused && view.model ? (
    <LinePosition embedded branchId={view.branchId} line={focused} presentation={shown} onRetry={() => store.retryPresentation()} actions={lineActions} />
  ) : picture && node && view.model ? (
    <PlacementSection embedded key={node.id} model={view.model} node={node} actions={properties} />
  ) : null;
  const inspector = view.leadInStyleFocus && program ? (
    <ProgramLeadInInspector
      embedded={!!picture}
      key={program.branchId}
      program={program}
      branchName={branchName}
      block={leadInActions.styleBlock}
      busy={leadInActions.busy}
      readLyricAppearance={readLyricAppearance}
      onChange={async (style) => {
        const result = await store.setProgramLeadInStyle(program.branchId, style);
        if (result === 'applied') toast('已修改默认前奏样式', undo());
      }}
    />
  ) : selectedLeadIn && program ? (
    <LeadInInspector
      embedded={!!picture}
      key={selectedLeadIn.id}
      program={program}
      leadIn={selectedLeadIn}
      lines={lines}
      branchName={branchName}
      actions={leadInActions}
      readLyricAppearance={readLyricAppearance}
    />
  ) : clipIds.size > 1 ? null : view.selectedClipId && view.model && program && clips.some((c) => c.id === view.selectedClipId) ? (
    <ClipInspector
      embedded={!!picture}
      model={view.model}
      program={program}
      clips={clips}
      clipId={view.selectedClipId}
      lines={lines}
      branchName={branchName}
      actions={clipActions}
      members={memberActions}
      canSelectLines={store.propertiesReady(view) && !view.busy}
      lyricIds={state.branchId === view.branchId
        ? session.navigationRange?.lineIds ?? (session.navigationCursor ? [session.navigationCursor.lineId] : undefined)
        : undefined}
      onSelectLines={picture?.onSelectClipLines ?? (clip => store.selectClipLines(clip))}
      onSelectNode={picture?.onRevealNode ?? onSelectNode}
    />
  ) : focused && view.model ? (
    <LineInspector
      embedded={!!picture}
      model={view.model}
      program={program}
      branchId={view.branchId}
      branchName={branchName}
      line={focused}
      lines={lines}
      presentation={shown}
      onRetry={() => store.retryPresentation()}
      session={session}
      actions={lineActions}
      leadIns={
        program && !leadInEditBlock(branch, program)
          ? { block: leadInActions.createBlock, busy: leadInActions.busy, onAdd: (lineId) => leadInActions.onAdd(lineId), onSelect: (leadIn) => onSelectLeadIn(leadIn.id) }
          : undefined
      }
      onSeek={(us) => audio?.seek(us)}
    />
  ) : view.lineFocus && range && range.count > 1 && view.model ? (
    <LinesSummary
      embedded={!!picture}
      branchName={branchName}
      range={range}
      actions={lineActions}
      layout={{ block: layoutBlock, busy: layoutBusy, onOpen: () => store.openLayout() }}
      clip={{ block: clipActions.block, busy: clipActions.busy, onNew: clipActions.onNew }}
    />
  ) : picture && !nodeId ? null : (
    <NodeInspector
      embedded={!!picture}
      view={view}
      branches={branches}
      actions={structure}
      properties={properties}
      onEditBlock={openText}
      onOpenBlockAppearance={props.onOpenBlockAppearance}
      onAddText={openText && (parentId => openText(undefined, 'blank', parentId))}
      canvasSize={state.settings ? { width: state.settings.canvasWidth, height: state.settings.canvasHeight } : undefined}
      onMoveHere={async (id, parentId) => {
        if (!store.propertiesReady(view) || structure.block || structure.busy) return;
        if (await store.moveNode(id, parentId) === 'applied') toast(`已把“${label(id)}”移到“${label(parentId)}”`, undo());
      }}
      onReorderChildren={async (parentId, orderedIds) => {
        if (structure.block || structure.busy) return;
        if (await store.reorderChildren(parentId, orderedIds, view) === 'applied') toast('已调整组内顺序', undo());
      }}
      onSelect={onSelectNode}
    />
  );
  const layout = !picture
    ? <div className="orch-insp" key={inspectorKind}>{inspector}</div>
    : inspector;
  const dialogs = (
    <>
      {textEditor?.source.model && (
        <LazyDialogBoundary label="歌曲信息与字幕" onClose={() => setTextEditor(undefined)} onRetry={LazyTextBlocksDialog.reload}>
          <LazyTextBlocksDialog.Component
            session={session}
            presetStyles={textEditor.source.model.textBlockPresetStyles}
            nodes={[...textEditor.source.model.byId.values()]}
            songFields={textEditor.source.model.songFields}
            timingDefaults={textEditor.source.model.textBlockTimingDefaults}
            initialNodeId={textEditor.initialNodeId}
            initialPreset={textEditor.initialPreset}
            initialParentId={textEditor.initialParentId}
            onClose={() => setTextEditor(undefined)}
            onSave={async (songFields, blocks, selectedId) => {
              const source = textEditor.source;
              if (!store.propertiesReady(source)) throw new Error('工程已变化，请重新打开歌曲信息与字幕。');
              const result = await store.setProperties({ type: 'orchestration.setTextBlocks', songFields, blocks }, source, selectedId);
              if (result === 'failed') throw new Error(session.state.notice?.message ?? '未能保存歌曲信息与字幕，请重新读取工程后再试。');
              if (result === 'applied') toast('已更新歌曲信息与字幕', undo());
              return true;
            }}
          />
        </LazyDialogBoundary>
      )}
      {layoutTarget && (
        <QuickLayoutDialog
          target={layoutTarget}
          program={program}
          hasTimeline={!!audio}
          preview={view.layoutPreview}
          stale={!store.layoutCurrent(layoutTarget) || !!layoutBlock || state.pendingCommands > 0}
          busy={!!view.busy}
          onPreview={(preset, scope) => void store.previewLayout(layoutTarget, preset, scope)}
          onApply={async (preview) => {
            const target = preview.scope === 'range' && layoutTarget.range ? lineRangeText(layoutTarget.range) : layoutTarget.branchName;
            const result = await store.applyLayout(preview);
            if (result === 'applied') toast(`已套用“${preview.preset.label}”到${target}`, undo());
            else if (result === 'unchanged') toast('已经是这个布局，没有变化');
          }}
          onClose={() => store.endLayoutPreview()}
          onReselect={() => {
            store.endLayoutPreview();
            toast(audio ? '在时间轴上点选第一句，再按住 Shift 点选最后一句。' : '添加音频后，可在时间轴上选连续几句。');
          }}
        />
      )}
      {!picture && lineMenu && lineMenu.branchId === view.branchId && lineMenu.id === focused?.id && (
        <ContextMenu label="歌词行操作" at={lineMenu.at} onClose={() => setLineMenu(undefined)}
          onAction={() => {
            setLineMenu(undefined);
            if (focusedLeadIn) onSelectLeadIn(focusedLeadIn.id);
            else leadInActions.onAdd(lineMenu.id);
          }}>
          {focusedLeadIn
            ? <MenuItem id="view" icon="schedule">查看前奏提示</MenuItem>
            : <MenuItem id="add" icon="schedule" disabled={leadInBusy || !!leadInActions.createBlock || !isTimed(focused)}
                description={leadInActions.createBlock ?? (!isTimed(focused) && '这一句没有时间。')}>添加前奏提示…</MenuItem>}
        </ContextMenu>
      )}
      <AddLeadInDialog
        open={!!addLeadIn}
        program={program}
        lines={lines}
        selected={addLeadIn?.lineId ? [addLeadIn.lineId] : view.lineIds}
        busy={!!view.busy}
        block={leadInActions.createBlock ?? leadInDialogBlock}
        onCreate={async (leadIn) => {
          const outcome = await store.createLeadIn(view.branchId, leadIn);
          if (outcome.result === 'failed') return outcome.error;
          setAddLeadIn(undefined);
          toast(`已为${lineNumberText(lines, leadIn.targetLineId)}添加前奏`, undo());
          return undefined;
        }}
        onClose={() => setAddLeadIn(undefined)}
      />
      <GenerateLeadInsDialog
        open={generateOpen}
        program={program}
        lines={lines}
        preview={view.generationPreview?.branchId === view.branchId && view.generationPreview.revision === view.revision ? view.generationPreview : undefined}
        busy={!!view.busy}
        block={leadInActions.generationBlock ?? leadInDialogBlock}
        onPreview={previewGeneration}
        onApply={async (settings, selected, result) => {
          const outcome = await store.applyGeneration(view.branchId, settings, selected);
          if (outcome.result === 'failed') return outcome.error;
          closeGenerate();
          if (outcome.result === 'applied') toast(appliedText(result.candidates, selected), undo());
          else toast('没有变化');
          return undefined;
        }}
        onClose={closeGenerate}
      />
      <NewClipDialog
        picture={!!picture}
        open={!!newClipOpen}
        revision={state.summary.projectRevision}
        branchName={branchName}
        model={view.model}
        program={program}
        lines={lines}
        range={newClipOpen === 'selection' && (!picture || view.lineFocus) ? range : undefined}
        busy={!!view.busy}
        onCreate={async (clip, { first, last }) => {
          const outcome = await store.createClip(view.branchId, clip);
          if (outcome.result === 'failed') return outcome.error;
          setNewClipOpen(false);
          const text = first === last ? `第 ${first} 句` : `第 ${first}～${last} 句`;
          toast(`已为${text}新建片段${clip.name?.trim() ? `“${clip.name.trim()}”` : ''}`, undo());
          return undefined;
        }}
        onClose={() => setNewClipOpen(false)}
      />
      <ClipMembersDialog
        clip={adjustClip}
        label={adjustClip && program ? clipLabel(program, lines, adjustClip) : ''}
        program={program}
        lines={lines}
        busy={!!view.busy}
        onApply={async (clip, lineIds, rangeText) => {
          const label = program ? clipLabel(program, lines, clip) : clip.id;
          const outcome = await store.setClipMembers(view.branchId, clip.id, lineIds);
          if (outcome.result === 'failed') return outcome.error;
          setAdjustClipId(undefined);
          if (outcome.result === 'applied') toast(`片段“${label}”改为${rangeText}`, undo());
          else toast('没有变化');
          return undefined;
        }}
        onClose={() => setAdjustClipId(undefined)}
      />
      <SplitClipDialog
        clip={splitClip}
        label={splitClip && program ? clipLabel(program, lines, splitClip) : ''}
        lines={lines}
        playheadUs={split?.playheadUs}
        busy={!!view.busy}
        onSplit={async (clip, splitLineId) => {
          const label = program ? clipLabel(program, lines, clip) : clip.id;
          const parts = splitParts(clip, lines, splitLineId);
          const outcome = await store.splitClip(view.branchId, clip.id, splitLineId);
          if (outcome.result === 'failed') return outcome.error;
          setSplit(undefined);
          if (outcome.result === 'applied') toast(parts ? `已把片段“${label}”拆成${parts.left}和${parts.right}` : `已拆分片段“${label}”`, undo());
          return undefined;
        }}
        onClose={() => setSplit(undefined)}
      />
      <NewNodeDialog
        open={newNodeOpen}
        supportsStack={!!properties.supportsStack}
        model={view.model}
        candidates={candidates}
        program={program}
        selectedId={view.selectedId}
        branchName={branchNameOf}
        busy={!!view.busy}
        onCreate={async (node) => {
          const outcome = await store.createNode(node);
          if (outcome.result === 'failed') return outcome.error;
          setNewNodeOpen(false);
          const name = node.name.trim();
          toast(`已新建${NODE_KIND_TEXT[node.kind]}${name ? `“${name}”` : ''}${node.kind === 'slotSequence' ? `（${node.slotCount ?? 2} 个槽位）` : ''}`, undo());
          return undefined;
        }}
        onClose={() => setNewNodeOpen(false)}
      />
      <MoveNodeDialog
        nodeId={moveId}
        model={view.model}
        candidates={candidates}
        branchName={branchNameOf}
        busy={!!view.busy}
        onMove={async (parentId) => {
          const id = moveId!;
          const text = label(id);
          const target = parentId ? label(parentId) : undefined;
          const result = await store.moveNode(id, parentId);
          if (result === 'failed') return session.state.notice?.message ?? '移动没有成功。';
          setMoveId(undefined);
          if (result === 'applied') toast(target ? `已把“${text}”移到“${target}”` : `已把“${text}”移到画布根层`, undo());
          return undefined;
        }}
        onClose={() => setMoveId(undefined)}
      />
    </>
  );

  return {
    structure: tree, revealSideRef, openLineMenu, previewLeadIn,
    clipControls, clips, leadInActions, layoutBlock, layoutBusy, newManualClip: () => setNewClipOpen('manual'),
    assignment: picture ? <div className="orch-left picture-assignment">{assignment}</div> : null,
    position, layout, dialogs, canvasProps, loopSpan, onDelete: deleteSelected,
    state, lines, anchor, marked, sections, view, selectedBands,
  };
}

// ── 属性 ──

/** 节点的属性（W4 设计 §12、§13、§14.6）：名称、位置与变换、参考框、内部布局与槽位、调度与动画、来源。 */
function NodeInspector(props: {
  embedded: boolean;
  view: OrchestrationState;
  branches: LyricBranchSummary[];
  actions: StructureActions;
  properties: PropertyActions;
  onEditBlock: ((id: string) => void) | undefined;
  onOpenBlockAppearance: (id: string) => void;
  onAddText: ((parentId: string) => void) | undefined;
  canvasSize: { width: number; height: number } | undefined;
  onMoveHere: (id: string, parentId: string) => void;
  onReorderChildren: (parentId: string, orderedIds: string[]) => void;
  onSelect: (id: string) => void;
}) {
  const { view, actions, properties } = props;
  const model = view.model;
  const node = model && view.selectedId ? model.byId.get(view.selectedId) : undefined;
  if (!model || !node) {
    const text = view.status === 'unsupported' ? '后端没有开放编排读模型。' : !model ? '正在读取编排结构…' : '在左侧选择一个节点。';
    return (
      <div className="insp">
        <Note className="insp-empty">{text}</Note>
      </div>
    );
  }

  const branchName = (id: string) => props.branches.find((b) => b.id === id)?.name;
  const sourceName = (id: string) => branchName(id) ?? id;
  const isPrimary = (id: string) => props.branches.find((b) => b.id === id)?.role === 'primary';
  const program = programOfNode(model, node.id);
  const slot = model.slotOf.get(node.id);
  const slotContainer = slot && model.byId.get(slot.containerId);
  const defaults = defaultFor(model, node.id);
  const layout = node.layout;
  const programDefault = program && model.byId.get(program.defaultContainerId);
  const disabled = !!actions.block || actions.busy;
  const unnamed = nodeName(model, { ...node, name: null });
  const path = nodePath(model, node.id, branchName);

  const nameAndRole = (
    <Group title="节点">
      <CommitField
        key={node.id}
        label="名称"
        labelPlacement="inside"
        value={node.name ?? ''}
        placeholder={unnamed}
        helper={`清空表示不命名，显示为“${unnamed}”。`}
        disabled={disabled}
        onCommit={(value) => void actions.onRename(node.id, value)}
      />
      {defaults.length > 0 && <Note>{defaults.map((p) => sourceName(p.branchId)).join('、')}的默认容器：没有单独分配的歌词放在这里。</Note>}
      {slotContainer && (
        <Note>
          “{nodeName(model, slotContainer)}”轮换的第 {slot.index} 个槽位。
        </Note>
      )}
      {!props.embedded && properties.block && <Note className="property-block">{properties.block}</Note>}
    </Group>
  );
  const scheduling = (
    <>
      {layout?.slotAnimation && <SlotAnimationSection key={`slots-${node.id}`} node={node} animation={layout.slotAnimation} actions={properties} />}
      {program && !node.textBlock && (
        <Group title="来源">
          <dl className="dl info-list">
            <Row label="来源" value={sourceName(program.branchId)} />
            <Row label="默认容器" value={programDefault ? nodeName(model, programDefault) : `${program.defaultContainerId}（不存在）`} />
          </dl>
          <AnimationPolicyField key={`policy-${program.id}`} model={model} program={program} primary={isPrimary(program.branchId)} actions={properties} />
          <ParagraphFields key={`paragraphs-${program.id}`} program={program} actions={properties} />
        </Group>
      )}
    </>
  );
  return (
    <div className="insp">
      {!props.embedded && <InspectorHead crumbs={path.slice(0, -1)} title={path.at(-1) ?? nodeName(model, node)} kind={layout && !slot ? `容器 · ${roleText(model, node)}` : roleText(model, node)} id={node.id} />}
      {!props.embedded && nameAndRole}
      {node.textBlock && <TextBlockSection key={`text-${node.id}`} model={model} node={node} actions={properties}
        onEdit={props.onEditBlock} onOpenAppearance={props.onOpenBlockAppearance} />}
      {layout?.kind === 'Stack' && (
        <StackSection key={`stack-${node.id}`} node={node} actions={properties} model={model} structure={actions}
          canvasSize={props.canvasSize} onSelect={props.onSelect}
          onAddText={props.onAddText && (() => props.onAddText?.(node.id))}
          onMoveHere={id => props.onMoveHere(id, node.id)}
          onReorderChildren={ids => props.onReorderChildren(node.id, ids)} />
      )}
      {props.embedded
        ? <ReferenceSection key={`reference-${node.id}`} model={model} node={node} actions={properties} />
        : <GeometrySection key={`geometry-${node.id}`} model={model} node={node} actions={properties} />}
      {properties.supportsStack && isPlainGroup(model, node) && !isProgramRoot(model, node.id) && (
        <StackSection key={`stack-${node.id}`} node={node} actions={properties} />
      )}
      {layout && layout.kind !== 'Stack' && (
        <LayoutSection
          key={`layout-${node.id}`}
          model={model}
          node={node}
          kindBlock={slotSequenceBlock(model, node.id, isPrimary)}
          actions={properties}
          slots={
            (layout.kind === 'SlotSequence' || layout.slotIds.length > 0) && <SlotList model={model} container={node} actions={actions} disabled={disabled} onSelect={props.onSelect} />
          }
        />
      )}
      {props.embedded ? (
        <details className="picture-section" key={node.id}>
          <summary>{layout?.slotAnimation ? '名称、调度与来源' : program && !node.textBlock ? '名称与来源' : '名称'}</summary>
          {nameAndRole}
          {scheduling}
        </details>
      ) : scheduling}
    </div>
  );
}

/** 轮换的槽位（W4 设计 §12.5）：放在“内部布局”里，按轮换顺序，每行可上移、下移、删除；下方加槽位。 */
function SlotList(props: { model: OrchestrationModel; container: OrchestrationNode; actions: StructureActions; disabled: boolean; onSelect: (id: string) => void }) {
  const { model, container, actions } = props;
  const slotIds = container.layout?.slotIds ?? [];
  return (
    <div className="slot-block">
      <div className="sub">槽位 · {slotIds.length} 个</div>
      <div className="slots" role="list" aria-label="槽位">
        {slotIds.map((id, i) => {
          const slot = model.byId.get(id);
          const blocks = slot ? actions.blocks(id) : ALL_BLOCKED;
          const own = (reason: string | undefined) => actions.block ?? (slot ? reason : '这个槽位不存在。');
          return (
            <div key={id} role="listitem" className="slot" data-slot-id={id}>
              <b className="slot-n">{i + 1}</b>
              <button type="button" className="slot-name" disabled={!slot} onClick={() => props.onSelect(id)} title="在结构树里选中">
                {slot ? nodeName(model, slot) : `${id}（不存在）`}
              </button>
              <ToolButton icon="arrow_upward" label={`上移槽位 ${i + 1}`} reason={own(blocks.up)} disabled={props.disabled} onPress={() => void actions.onReorder(id, -1)} />
              <ToolButton icon="arrow_downward" label={`下移槽位 ${i + 1}`} reason={own(blocks.down)} disabled={props.disabled} onPress={() => void actions.onReorder(id, 1)} />
              <ToolButton icon="delete" label={`删除槽位 ${i + 1}`} reason={own(blocks.remove)} disabled={props.disabled} onPress={() => void actions.onRemove(id)} />
            </div>
          );
        })}
      </div>
      <div className="row-actions">
        <Button variant="text" size="sm" icon="add" isDisabled={props.disabled} onPress={() => void actions.onAddSlot(container.id)}>
          加槽位
        </Button>
      </div>
      <Note>槽位数变了，“同时最多显示”不会跟着变，在下面的“调度”里调整。</Note>
    </div>
  );
}

/** 片段的属性（W4 设计 §10.5、§11.3～§11.5、§15.2）：名称、句子、时间、目标容器、调度上下文；改名、调整句子、拆分、合并、改目标容器、删除。 */
function ClipInspector(props: {
  embedded: boolean;
  model: OrchestrationModel;
  program: OrchestrationProgram;
  clips: readonly OrchestrationClip[];
  clipId: string;
  lines: readonly EditorLine[];
  branchName: string;
  actions: ClipActions;
  members: ClipMemberActions;
  canSelectLines: boolean;
  lyricIds: readonly string[] | undefined;
  onSelectLines: (clip: OrchestrationClip) => void;
  onSelectNode: (id: string) => void;
}) {
  const { actions } = props;
  const disabled = !!actions.block || actions.busy;
  const { model, lines } = props;
  const index = props.clips.findIndex((c) => c.id === props.clipId);
  const clip = props.clips[index]!;
  const name = clipName(clip, index + 1);
  const range = lineRange(lines, clip.lineIds);
  const span = clipTimeSpan(clip, lines);
  const container = model.byId.get(clip.containerId);
  const context = clip.scheduleContext;
  const contextRange = context ? lineRange(lines, context.lineIds) : undefined;
  const lineNumber = (id: string | null | undefined) => {
    if (!id) return '无';
    const i = lines.findIndex((l) => l.id === id);
    return i < 0 ? `${id}（不在来源里）` : `第 ${i + 1} 句`;
  };
  const missing = clip.lineIds.length - (range?.count ?? 0);
  const selection = useMemo(() => {
    if (!props.lyricIds?.length) return;
    const ids = new Set(props.lyricIds);
    if (ids.size === clip.lineIds.length && clip.lineIds.every(id => ids.has(id))) return;
    const numbers = lines.flatMap((line, i) => ids.has(line.id) ? [i + 1] : []);
    if (numbers.length !== ids.size) return '部分句子已不存在，请重新选择';
    return numbers.length > 8 ? `另选了 ${numbers.length} 句` : `第 ${compressNumbers(numbers)} 句`;
  }, [props.lyricIds, lines, clip]);
  const containers = containersOf(model, props.program);
  // 目标容器不在来源根下时（结构异常）也列出来，免得下拉框显示空白。
  const options = container && !containers.includes(container) ? [container, ...containers] : containers;

  const rename = (
    <CommitField
      key={clip.id}
      label="名称"
      labelPlacement="inside"
      value={clip.name ?? ''}
      placeholder={`片段 ${index + 1}`}
      {...(!props.embedded && { helper: '清空表示不命名，列表里显示“片段 N”。' })}
      disabled={disabled}
      onCommit={(value) => void actions.onRename(clip, value)}
    />
  );
  const defaultLabel = props.embedded ? '（默认）' : '（默认容器）';
  const layout = (
    <Select
      label={props.embedded ? '当前布局' : '目标容器'}
      labelPlacement={props.embedded ? 'inside' : 'none'}
      value={clip.containerId}
      options={[
        ...options.map((n) => ({
          value: n.id, label: `${nodeName(model, n)} · ${roleText(model, n)}${n.id === props.program.defaultContainerId ? defaultLabel : ''}`,
        })),
        ...(container ? [] : [{ value: clip.containerId, label: `${clip.containerId}（不存在）`, disabled: true }]),
      ]}
      disabled={disabled || options.length < 2}
      onChange={(id) => void actions.onMove(clip, name, id)}
    />
  );
  const scheduling = context && (
    <Group title="调度上下文">
      <dl className="dl info-list">
        <Row label="原段" value={contextRange ? lineRangeText(contextRange) : '句子都不在来源里'} />
        <Row label="默认段" value={context.isDefaultSegment ? '是（原来在默认容器里）' : '否'} />
        <Row label="前一句" value={lineNumber(context.previousLineId)} />
        <Row label="后一句" value={lineNumber(context.nextLineId)} />
      </dl>
      <Note>从原来的一段拆出，保持原来的槽位和显示时钟。</Note>
    </Group>
  );
  if (props.embedded) {
    const menu = { model, program: props.program, lines, clip, label: name, actions, members: props.members };
    const reason = actions.block ?? props.members.block;
    return (
      <section className="picture-clip" aria-label="歌词片段">
        {rename}
        <div className="picture-clip-layout">
          {layout}
          {container && <Button variant="text" size="sm" onPress={() => props.onSelectNode(container.id)}>查看布局</Button>}
        </div>
        <div className="row-actions">
          <Button size="sm" variant="tonal" isDisabled={!!props.members.block || props.members.busy}
            onPress={() => props.members.onAdjust(clip)}>调整范围…</Button>
          <Button size="sm" isDisabled={!props.canSelectLines || !range || !!missing} onPress={() => props.onSelectLines(clip)}>
            选中成员
          </Button>
          <MenuTrigger key={JSON.stringify([model.revision, clip.id])}>
            <Button variant="text" size="sm" aria-label="更多片段操作" trailingIcon="arrow_drop_down">更多</Button>
            <Menu label="更多片段操作" placement="bottom end" onAction={id => runClipMemberAction(menu, id)}>
              <ClipMemberMenuItems {...menu} />
            </Menu>
          </MenuTrigger>
        </div>
        {reason && <Note>{reason}</Note>}
        {!!missing && <Note error>有 {missing} 句已不在来源里，无法选中全部成员。</Note>}
        <details className="picture-section" key={`info-${clip.id}`}>
          <summary>片段详情<span>{span ? `${formatTime(span.startUs)}～${formatTime(span.endUs)}` : '没有时间'}</span></summary>
          <dl className="dl info-list">
            <Row label="范围" value={range ? lineRangeText(range) : '成员都不在来源里'} />
            {selection && <Row label="歌词选区" value={selection} />}
          </dl>
          {scheduling}
        </details>
      </section>
    );
  }
  return (
    <div className="insp clip-inspector">
      <InspectorHead crumbs={[props.branchName, '片段']} title={name} kind="片段" id={clip.id} />
      <Group title="片段">{rename}</Group>
      <Group title="句子">
        <dl className="dl info-list">
          <Row label="范围" value={range ? `${lineRangeText(range)}${range.count > 1 ? `（${range.count} 句）` : ''}` : '句子都不在来源里'} />
          {missing > 0 && <Row label="不在来源里" value={`${missing} 句`} />}
          <Row label="时间" value={span ? `${formatTime(span.startUs)}～${formatTime(span.endUs)}` : '没有时间'} />
          {selection && <Row label="歌词选区" value={selection} />}
        </dl>
        {range && !missing && (
          <Button size="sm" variant={selection ? 'tonal' : 'outlined'} isDisabled={!props.canSelectLines} onPress={() => props.onSelectLines(clip)}>
            {range.count > 1 ? `在歌词和外观选中这 ${range.count} 句` : '在歌词和外观选中这句'}
          </Button>
        )}
        <ClipMemberButtons model={model} program={props.program} lines={lines} clip={clip} label={name} actions={props.members} />
      </Group>
      <Group
        title="目标容器"
        extra={
          container && (
            <Button variant="text" size="sm" onPress={() => props.onSelectNode(container.id)}>
              在结构树里查看
            </Button>
          )
        }
      >
        {layout}
      </Group>
      {scheduling}
      <footer className="insp-foot">
        <div className="insp-actions">
          <Button danger size="sm" icon="delete" isDisabled={disabled} onPress={() => void actions.onDelete(clip, name)}>
            删除片段
          </Button>
        </div>
        <Note>{actions.block ?? '删除后这几句回到默认容器。改动都可以撤销。'}</Note>
      </footer>
    </div>
  );
}

// ── 时间轴 ──

/** 选中句子的时间范围（循环选中用）；都没有时间时返回 undefined。 */
export function timedSpan(lines: readonly EditorLine[], ids: ReadonlySet<string>): { startUs: number; endUs: number } | undefined {
  let startUs = Infinity;
  let endUs = -Infinity;
  for (const line of lines) {
    if (!ids.has(line.id) || !isTimed(line)) continue;
    startUs = Math.min(startUs, line.startUs);
    endUs = Math.max(endUs, line.endUs);
  }
  return startUs < endUs ? { startUs, endUs } : undefined;
}
