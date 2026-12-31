// 编排页左栏（界面改版稿件 #orchestration）：上面是画面结构树，下面是歌词片段与前奏提示。

import { createContext, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { LyricBranchSummary, OrchestrationClip, OrchestrationLeadIn, OrchestrationNode, Revision } from '../../protocol';
import { BRANCH_ROLE_TEXT } from '../model/branches';
import type { EditorLine } from '../model/lyrics';
import {
  clipName,
  containersOf,
  copyBlock,
  currentLayoutText,
  defaultFor,
  lineRange,
  lineRangeText,
  moveBlock,
  moveTargets,
  nodeName,
  nodeRole,
  quickLayoutBlock,
  removeBlock,
  reorderPlan,
  roleText,
  subtreeIds,
  unassignedCount,
  type LineRange,
  type OrchestrationModel,
  type StructureSection,
} from '../model/orchestration';
import { defaultContainerBlock, SLOT_DEFAULT_NEEDS_KARAOKE } from '../model/orchestration-properties';
import { applicationNames, type ApplicationIndex } from '../model/preset-applications';
import { Button, IconButton } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { List, Tree, type Key } from '../ui/collections';
import { Dialog } from '../ui/Dialog';
import { toast } from '../ui/feedback';
import { Select } from '../ui/fields';
import { isEditing } from '../ui/is-editing';
import { Icon, type IconName } from '../ui/Icon';
import { ProgressBar, Tag } from '../ui/indicators';
import { ContextMenu, Menu, MenuItem, MenuSection, MenuSeparator, MenuTrigger } from '../ui/Menu';
import { Note, ReadError } from '../workspace/panel';
import { BAND_COLORS } from './clip-bands';
import { LeadInList, type LeadInActions } from './LeadInViews';
import type { OrchestrationState, OrchestrationStore } from './orchestration-store';
import { NO_PROGRAM } from './parts';
import '../theme/picture-structure.css';

const NO_NODE = '先在结构树里选择一个节点。';

// ── 画面结构 ──

/** 选中节点上每个结构操作不能做的原因（W4 设计 §12.4）；undefined 表示可以做。 */
export interface NodeBlocks {
  copy: string | undefined;
  up: string | undefined;
  down: string | undefined;
  move: string | undefined;
  remove: string | undefined;
}

export const ALL_BLOCKED: NodeBlocks = { copy: NO_NODE, up: NO_NODE, down: NO_NODE, move: NO_NODE, remove: NO_NODE };

export function nodeBlocks(model: OrchestrationModel, id: string, candidates: readonly OrchestrationNode[], branchName: (id: string) => string | undefined): NodeBlocks {
  if (!model.byId.has(id)) return ALL_BLOCKED;
  const reorder = (delta: -1 | 1) => {
    const plan = reorderPlan(model, id, delta);
    return 'block' in plan ? plan.block : undefined;
  };
  const targets = moveTargets(model, id, candidates);
  return {
    copy: copyBlock(model, id),
    up: reorder(-1),
    down: reorder(1),
    move: moveBlock(model, id) ?? (targets.groups.length === 0 && !targets.canvas ? '没有可以移到的组或堆叠容器。子树里有被来源引用的节点时，只能留在那个来源的根下。' : undefined),
    remove: removeBlock(model, id, branchName),
  };
}

/** 结构编辑（G20）：block 是整体不可用的原因（只读、后端没开放），blocks 给出选中节点上各操作的原因。 */
export interface StructureActions {
  block: string | undefined;
  busy: boolean;
  blocks: (id: string) => NodeBlocks;
  onNew: () => void;
  onCopy: (id: string) => Promise<void>;
  onReorder: (id: string, delta: -1 | 1) => Promise<void>;
  onMove: (id: string) => void;
  onRemove: (id: string) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onAddSlot: (containerId: string) => Promise<void>;
}

/** 结构树里的一个节点，子节点按树的顺序。 */
interface TreeNode {
  id: string;
  node: OrchestrationNode;
  children?: TreeNode[];
}

/** 一节的行（先序，带深度）还原成树。 */
function nest(rows: StructureSection['rows']): TreeNode[] {
  const roots: TreeNode[] = [];
  const stack: { depth: number; item: TreeNode }[] = [];
  for (const { node, depth } of rows) {
    const item: TreeNode = { id: node.id, node };
    while (stack.length > 0 && stack.at(-1)!.depth >= depth) stack.pop();
    const parent = stack.at(-1)?.item;
    if (parent) (parent.children ??= []).push(item);
    else roots.push(item);
    stack.push({ depth, item });
  }
  return roots;
}

/** 节点图标：组、自动布局、轮换、槽位（稿件的结构树）。 */
export function nodeIcon(model: OrchestrationModel, node: OrchestrationNode): IconName {
  switch (nodeRole(model, node)) {
    case 'textBlock':
      return 'text_fields';
    case 'slot':
      return 'crop_16_9';
    case 'container':
      if (node.layout?.kind === 'Stack') return 'layers';
      return node.layout?.kind === 'SlotSequence' ? 'autorenew' : 'crop_free';
    case 'group':
      return 'layers';
  }
}

// React Aria 按节点缓存树行。通过上下文传递菜单高亮，保留树的焦点与展开状态。
const MenuTarget = createContext<string | undefined>(undefined);

interface StructureMenu {
  /** 确认删除时保留打开菜单的目标，收起弹出菜单。 */
  at: HTMLElement | { x: number; y: number } | null;
  id: string | undefined;
  revision: Revision | undefined;
  branchId: string;
  actionNodeId: string | undefined;
  model: OrchestrationModel;
}

export function StructurePane(props: {
  picture?: boolean;
  revision?: Revision;
  view: OrchestrationState;
  /** 行高亮可以是片段的关联容器，工具栏只操作允许直接编辑的节点。 */
  actionNodeId: string | undefined;
  applications: ApplicationIndex | undefined;
  sections: StructureSection[];
  branches: LyricBranchSummary[];
  actions: StructureActions;
  onSelect: (id: string) => void;
  onRetry: () => void;
  songInfoAction: ReactNode;
  /** 下面的歌词分配。 */
  assignment: ReactNode;
}) {
  const { view, actions, picture, actionNodeId } = props;
  const model = view.model;
  const revision = props.revision ?? view.revision ?? model?.revision;
  const [menu, setMenu] = useState<StructureMenu | null>(null);
  const stale = !!menu && (menu.revision !== revision || menu.model !== model ||
    menu.branchId !== view.branchId || menu.actionNodeId !== actionNodeId);
  useEffect(() => {
    if (!stale) return;
    setMenu(null);
    toast('画面结构或选区已变化，请重新选择。');
  }, [stale]);

  // 右键和键盘锁定触发行。「更多」只用明确选中的节点，不能把片段的关联容器当成主目标。
  const open = (at: NonNullable<StructureMenu['at']>, id: string | undefined) => {
    if (model) setMenu({ at, id, revision, branchId: view.branchId, actionNodeId, model });
  };
  const onContext = (event: MouseEvent<HTMLDivElement> | KeyboardEvent<HTMLDivElement>) => {
    if (!model || isEditing(event.nativeEvent) || !(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>('.tree-row');
    event.preventDefault();
    event.stopPropagation();
    row?.focus({ preventScroll: true });
    open('clientX' in event ? { x: event.clientX, y: event.clientY } : row ?? event.currentTarget,
      row?.querySelector<HTMLElement>('[data-node-id]')?.dataset.nodeId);
  };
  const id = picture ? menu?.id : actionNodeId;
  const node = id && model?.byId.get(id);
  const name = model && node ? nodeName(model, node) : '';
  const blocks = id ? actions.blocks(id) : ALL_BLOCKED;
  const pending = picture && (view.status !== 'ready' || (view.revision ?? model?.revision) !== revision);
  const blocked = actions.block ?? (pending ? '请等待画面结构刷新后再操作。' : undefined);
  const reason = (own: string | undefined) => blocked ?? own;
  const run = (key: Key) => {
    if (actions.busy || stale || blocked) return;
    if (key === 'new') return actions.onNew();
    if (!id || !node || blocks[key as keyof NodeBlocks]) return;
    if (key === 'copy') void actions.onCopy(id);
    else if (key === 'up') void actions.onReorder(id, -1);
    else if (key === 'down') void actions.onReorder(id, 1);
    else if (key === 'move') actions.onMove(id);
    else if (key === 'remove') {
      if (menu?.at) return setMenu({ ...menu, at: null });
      setMenu(null);
      void actions.onRemove(id);
    }
  };
  const item = (key: keyof NodeBlocks, label: string, icon: IconName, danger?: boolean) => {
    const why = reason(blocks[key]);
    return (
      <MenuItem id={key} icon={icon} disabled={!!why || actions.busy} {...(why ? { description: why } : {})} {...(danger ? { danger } : {})}>
        {label}
      </MenuItem>
    );
  };

  const commands = <>
    {item('copy', '复制', 'content_copy')}
    {item('up', '上移', 'arrow_upward')}
    {item('down', '下移', 'arrow_downward')}
    {item('move', '移到…', 'drive_file_move')}
    <MenuSeparator />
    {item('remove', picture ? `删除「${name}」…` : '删除', 'delete', true)}
  </>;
  return (
    <div className="orch-left">
      {picture ? (
        <header className="picture-structure-tools">
          {model && <Button icon="add" size="sm" variant="ghost" isDisabled={!!blocked || actions.busy}
            onPress={actions.onNew}>新建…</Button>}
          {props.songInfoAction}
          <span className="spacer" />
          {view.status === 'loading' && model && <span className="faint">刷新中…</span>}
          {model && <IconButton icon="more_horiz" size="sm" label="更多结构操作" aria-haspopup="menu"
            onPress={event => open(event.target as HTMLElement, actionNodeId)} />}
        </header>
      ) : (
        <>
          <header className="pane-head">
            <h3>画面结构</h3>
            {view.status === 'loading' && model && <span className="faint">刷新中…</span>}
            <span className="spacer" />
            {model && (
              <>
                <IconButton icon="add" size="sm" label="新建…" isDisabled={!!actions.block || actions.busy} onPress={actions.onNew} />
                <IconButton icon="content_copy" size="sm" label="复制" isDisabled={!!reason(blocks.copy) || actions.busy} onPress={() => run('copy')} />
                <MenuTrigger>
                  <IconButton icon="more_vert" size="sm" label="结构操作" />
                  <Menu onAction={run} placement="bottom end">{commands}</Menu>
                </MenuTrigger>
              </>
            )}
          </header>
          {props.songInfoAction}
        </>
      )}
      {model && actions.block && <Note className="pane-note">{actions.block}</Note>}
      {view.status === 'error' && <ReadError error={view.error} onRetry={props.onRetry} />}
      <div className="structure-scroll" onContextMenu={picture ? onContext : undefined} aria-keyshortcuts={picture ? 'Shift+F10' : undefined}
        onKeyDownCapture={picture ? event => {
          if (!event.repeat && (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) onContext(event);
          // Esc 回到右键所指的行，主选区可能仍是别处。阻止全局 Delete 误删先前选中的节点。
          if (event.key === 'Delete' && actionNodeId && event.target instanceof Element && !isEditing(event.nativeEvent)) {
            const focused = event.target.closest('.tree-row')?.querySelector<HTMLElement>('[data-node-id]')?.dataset.nodeId;
            if (focused !== actionNodeId) {
              event.preventDefault();
              if (!event.repeat) toast('请先选中要删除的节点。');
            }
          }
        } : undefined}>
        {view.status === 'unsupported' ? (
          <Note className="pane-note">后端没有开放编排读模型。</Note>
        ) : !model ? (
          view.status !== 'error' && <ProgressBar label="正在读取编排结构" className="pane-progress" />
        ) : (
          <MenuTarget value={menu?.id}>
            <StructureTree picture={!!picture} model={model} view={view} applications={props.applications}
              sections={props.sections} branches={props.branches} onSelect={props.onSelect} />
          </MenuTarget>
        )}
      </div>
      {menu?.at && !stale && (
        <ContextMenu at={menu.at} label={id ? `结构操作 · ${name}` : '画面结构操作'}
          onClose={() => setMenu(current => current?.at ? null : current)} onAction={run}>
          {id ? <MenuSection title={name}>{commands}</MenuSection> : (
            <MenuItem id="new" icon="add" disabled={!!blocked || actions.busy}
              description={blocked}>新建…</MenuItem>
          )}
        </ContextMenu>
      )}
      {menu?.at === null && !stale && id && (
        <Dialog open alert className="ask" title={`删除「${name}」？`} onClose={() => setMenu(null)}
          description={reason(blocks.remove) ?? `将删除该节点及其子节点，共 ${subtreeIds(menu.model, id).length} 个节点。可通过撤销恢复。`}
          actions={<>
            <Button variant="text" onPress={() => setMenu(null)}>取消</Button>
            <Button variant="filled" danger isDisabled={!!reason(blocks.remove) || actions.busy}
              onPress={() => run('remove')}>删除</Button>
          </>} />
      )}
      {props.assignment}
    </div>
  );
}

function StructureTree(props: {
  picture: boolean;
  model: OrchestrationModel;
  view: OrchestrationState;
  applications: ApplicationIndex | undefined;
  sections: StructureSection[];
  branches: LyricBranchSummary[];
  onSelect: (id: string) => void;
}) {
  const { model, view } = props;
  const items = useMemo(() => props.sections.map((s) => ({ section: s, items: nest(s.rows) })), [props.sections]);
  // 收起的节点；选中的节点（↑↓、画布点选、换来源时）所在的分支自动展开。
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const parents = useMemo(() => {
    const ids: string[] = [];
    const walk = (nodes: readonly TreeNode[]) => nodes.forEach((n) => n.children && (ids.push(n.id), walk(n.children)));
    items.forEach((s) => walk(s.items));
    return ids;
  }, [items]);
  const selectedId = view.selectedId;
  useEffect(() => {
    if (!selectedId) return;
    const up: string[] = [];
    for (let parent = model.byId.get(selectedId)?.parentId; parent; parent = model.byId.get(parent)?.parentId) up.push(parent);
    setCollapsed((current) => (up.some((p) => current.has(p)) ? new Set([...current].filter((c) => !up.includes(c))) : current));
  }, [model, selectedId]);

  // 选中的节点滚进视野。
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selectedId) return;
    requestAnimationFrame(() => box.current?.querySelector(`[data-node-id="${CSS.escape(selectedId)}"]`)?.scrollIntoView({ block: 'nearest' }));
  }, [selectedId]);

  // 选中片段、前奏或句子时，结构树高亮的是相关的节点；再点这一行回到节点本身。选择没变时 React Aria 不发事件，这里自己接。
  const related = !!(view.selectedClipId || view.selectedLeadInId || view.leadInStyleFocus || view.lineFocus);
  const reselect = (target: EventTarget) => {
    const el = target as HTMLElement;
    if (!related || el.closest('.caret')) return;
    const id = el.closest('.tree-row')?.querySelector<HTMLElement>('.node')?.dataset.nodeId;
    if (id && id === selectedId) props.onSelect(id);
  };

  const meta = (section: StructureSection) => {
    if (section.kind === 'orphans') return undefined;
    if (section.kind === 'unlisted') return '来源列表里没有';
    const role = props.branches.find((b) => b.id === section.branchId)?.role;
    // 主来源通常就叫“主歌词”，与角色相同时不重复。
    return role && BRANCH_ROLE_TEXT[role] !== section.title ? BRANCH_ROLE_TEXT[role] : undefined;
  };

  return (
    <div ref={box} className="structure-tree" onClickCapture={(e) => reselect(e.target)} onKeyDownCapture={(e) => e.key === 'Enter' && reselect(e.target)}>
      <Tree<TreeNode>
        label="画面结构"
        sections={items.map(({ section, items: nodes }) => ({
          id: section.key,
          items: nodes,
          header: (
            <>
              <b className="sec-title">{section.title}</b>
              {meta(section) && <span>{meta(section)}</span>}
              {section.program && <span className="sec-layout">{props.picture && '默认'}{currentLayoutText(model, section.program)}</span>}
              {section.kind === 'branch' && !section.program && <span className="sec-empty">{NO_PROGRAM}</span>}
            </>
          ),
        }))}
        textValue={(item) => nodeName(model, item.node)}
        selectedKeys={selectedId ? [selectedId] : []}
        onSelectionChange={(keys) => {
          const [key] = keys;
          if (key !== undefined && key !== selectedId) props.onSelect(String(key));
        }}
        expandedKeys={parents.filter((p) => !collapsed.has(p))}
        onExpandedChange={(keys) => setCollapsed(new Set(parents.filter((p) => !keys.has(p))))}
      >
        {(item) => <NodeLabel model={model} node={item.node} applications={props.applications} />}
      </Tree>
    </div>
  );
}

function TemplateMark(props: { applications: ApplicationIndex | undefined; target: string }) {
  const apps = props.applications?.byTarget.get(props.target);
  const names = applicationNames(apps);
  if (!names) return null;
  const label = `模板：${names}`;
  return (
    <span className="picture-template-mark" title={label} data-disabled={apps?.every(app => !app.enabled) || undefined}>
      <Icon name="palette" label={label} />
    </span>
  );
}

function NodeLabel(props: { model: OrchestrationModel; node: OrchestrationNode; applications: ApplicationIndex | undefined }) {
  const { model, node } = props;
  const target = useContext(MenuTarget);
  const isDefault = defaultFor(model, node.id).length > 0;
  const clipCount = model.programs.reduce((n, p) => n + (p.clips ?? []).filter((c) => c.containerId === node.id).length, 0);
  return (
    <span className="node" data-node-id={node.id} data-menu-target={target === node.id || undefined}>
      <Icon name={nodeIcon(model, node)} />
      <span className="node-name">{nodeName(model, node)}</span>
      <TemplateMark applications={props.applications} target={`node:${node.id}`} />
      {node.textBlock && (!node.textBlock.enabled ? <span className="node-badge">已隐藏</span>
        : node.textBlockRange?.warning && <span className="node-badge" title={node.textBlockRange.warning}>无时段</span>)}
      {isDefault && (
        <span className="node-badge" title="没有单独分配的歌词放在这里">
          默认
        </span>
      )}
      {clipCount > 0 && (
        <span className="node-badge" title={`${clipCount} 个片段以它为目标容器`}>
          片段 {clipCount}
        </span>
      )}
      <span className="role">{roleText(model, node)}</span>
    </span>
  );
}

// ── 歌词分配 ──

/** 片段的增删改（G19-B）：不可用时 block 是原因。 */
export interface ClipActions {
  block: string | undefined;
  busy: boolean;
  onNew: () => void;
  onRename: (clip: OrchestrationClip, name: string) => Promise<void>;
  onMove: (clip: OrchestrationClip, label: string, containerId: string) => Promise<void>;
  onDelete: (clip: OrchestrationClip, label: string) => Promise<void>;
}

/** 画面页的主目标由工作区统一维护，编排页沿用自己的单选。 */
export interface AssignmentSelection {
  selectedClipIds: readonly string[];
  onSelectClips: (ids: string[]) => void;
  onSelectBranch: (branchId: string) => void;
  onSelectLeadIn: (id: string) => void;
  onClearLines: () => void;
}

/**
 * 歌词分配（稿件左栏下部）：来源、默认容器、当前布局与未单独分配的句数；选了句子时可以为它们新建片段；
 * 下面是片段或前奏列表（与时间轴的片段轨、前奏轨是同一份数据，联动选中）。
 */
export function AssignmentSection(props: {
  view: OrchestrationState;
  store: OrchestrationStore;
  selection: AssignmentSelection | undefined;
  applications: ApplicationIndex | undefined;
  branches: LyricBranchSummary[];
  /** 分配条来源的行。 */
  lines: readonly EditorLine[];
  range: LineRange | undefined;
  clips: readonly OrchestrationClip[];
  colors: ReadonlyMap<string, number>;
  leadIns: readonly OrchestrationLeadIn[];
  canSetDefault: boolean;
  clipActions: ClipActions;
  leadInActions: LeadInActions;
  onDefaultContainer: (containerId: string) => void;
}) {
  const { view, store, clipActions, selection } = props;
  const model = view.model;
  const program = model?.programByBranch.get(view.branchId);
  const branch = props.branches.find((b) => b.id === view.branchId);
  const containers = model && program ? containersOf(model, program) : [];
  // 当前默认容器不在来源根下时（结构异常）也列出来，免得下拉框显示空白。
  const current = model && program ? model.byId.get(program.defaultContainerId) : undefined;
  const options = current && !containers.includes(current) ? [current, ...containers] : containers;
  const blocked = program ? quickLayoutBlock(branch, program) : undefined;
  const primary = branch?.role === 'primary';
  const slotDefaultBlocked = !!program && options.some((n) => n.id !== program.defaultContainerId && !!defaultContainerBlock(program, n, primary));
  const panel = view.panel ?? 'clips';
  const selectedClipIds = selection?.selectedClipIds ?? (view.selectedClipId ? [view.selectedClipId] : []);
  const hasClips = selectedClipIds.length > 0;
  const onClear = selection?.onClearLines ?? (() => store.clearLines());

  const picture = !!selection;
  const listRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (picture) return;
    const selected = listRef.current?.querySelector('.assign-list .row[aria-selected=true]');
    selected?.scrollIntoView({ block: 'nearest' });
  }, [picture, panel, view.selectedClipId, view.selectedLeadInId]);
  const showClips = panel === 'clips';
  const remaining = model && program && (picture || showClips) ? unassignedCount(program, props.lines) : 0;
  const containerHelp = '没有加入片段的歌词显示在默认容器里。';
  const pictureHint = blocked ?? (options.length < 2
    ? '只有一个歌词容器。可用“快速布局…”调整。'
    : '没有单独分配的歌词放在默认容器里。' + (slotDefaultBlocked ? SLOT_DEFAULT_NEEDS_KARAOKE : ''));
  const hint = !model ? undefined : !program ? NO_PROGRAM : picture ? pictureHint
    : showClips && slotDefaultBlocked ? SLOT_DEFAULT_NEEDS_KARAOKE : undefined;

  const range = props.range && (
    <div className="assign-range">
      <Tag tone="accent">{selectedClipIds.length > 1 ? `${selectedClipIds.length} 个片段 · ` : hasClips ? '片段范围 · ' : view.selectedLeadInId ? '前奏目标 · ' : '已选'}
        {props.range.contiguous ? lineRangeText(props.range) : ` ${props.range.count} 句（不连续）`}</Tag>
      {!picture && !hasClips && !view.selectedLeadInId && (
        <Button variant="text" size="sm" isDisabled={!!clipActions.block || clipActions.busy} onPress={clipActions.onNew}>
          将选中歌词创建为片段
        </Button>
      )}
      <span className="spacer" />
      {!picture && hasClips && <IconButton size="sm" icon="add" label="新建片段"
        isDisabled={!!clipActions.block || clipActions.busy} onPress={clipActions.onNew} />}
      <IconButton icon="close" size="sm"
        label={hasClips ? '取消选中片段' : view.selectedLeadInId ? '取消选中前奏' : '取消选中的句子'}
        onPress={onClear} />
    </div>
  );

  return (
    <section ref={listRef} className={picture ? 'sect assign' : 'sect assign arrangement-lists'} aria-label={picture ? '歌词分配' : '歌词片段与前奏提示'}>
      <header>
        {picture && <><h4>歌词分配</h4><span className="spacer" /></>}
        <Segmented
          label={picture ? '歌词分配下面的列表' : '编排列表'}
          stretch={!picture}
          size="sm"
          value={panel}
          disabled={!program}
          options={[
            { value: 'clips', label: (picture ? '片段' : '歌词片段') + (program ? ` ${props.clips.length}` : '') },
            { value: 'leadIns', label: (picture ? '前奏' : '前奏提示') + (program ? ` ${props.leadIns.length}` : '') },
          ]}
          onChange={(next) => store.showPanel(next, !!selection)}
          className="assign-panels"
        />
      </header>
      <div className="kv">
        {!picture && props.branches.length === 1 && branch ? (
          <span className="assign-source" title="歌词来源">{branch.name || branch.id}</span>
        ) : (
          <Select
            label={picture ? '来源' : '歌词来源'}
            labelPlacement="side"
            size="sm"
            value={view.branchId}
            options={props.branches.map((b) => ({ value: b.id, label: b.name || b.id }))}
            onChange={selection?.onSelectBranch ?? (id => store.setBranch(id))}
          />
        )}
        {!picture && !showClips && view.selectedLeadInId && (
          <IconButton icon="close" size="sm" label="取消选中前奏" onPress={onClear} />
        )}
        {(picture || (showClips && program)) && (
          !picture && options.length === 1 && model && current ? (
            <div className="assign-default" title={containerHelp}>
              <span>默认容器</span>
              <span>{nodeName(model, current)} · {roleText(model, current)}</span>
            </div>
          ) : (
            <div title={picture ? undefined : containerHelp}>
              <Select
                label="默认容器"
                {...(!picture && { title: containerHelp })}
                labelPlacement="side"
                size="sm"
                value={program?.defaultContainerId ?? ''}
                options={
                  model && program
                    ? options.map((n) => ({ value: n.id, label: `${nodeName(model, n)} · ${roleText(model, n)}`, disabled: n.id !== program.defaultContainerId && !!defaultContainerBlock(program, n, primary) }))
                    : []
                }
                disabled={!props.canSetDefault || !program || !!view.busy || options.length < 2}
                onChange={props.onDefaultContainer}
              />
            </div>
          )
        )}
      </div>
      {!picture && range && !view.selectedLeadInId && remaining > 0 && <p className="assign-meta">
        <span className="assign-unassigned">{remaining} 句使用默认布局</span>
      </p>}
      {picture && model && program && (
        <p className="assign-meta">
          <span className="assign-layout">默认{currentLayoutText(model, program)}</span>
          <span className="assign-unassigned">未单独分配 {remaining} 句</span>
        </p>
      )}
      {hint && <Note className="assign-hint">{hint}</Note>}
      {(picture || showClips) && view.rangeWarning && <Note className="assign-hint">{view.rangeWarning}</Note>}
      {picture && range}
      {model && program && panel === 'clips' && (
        <ClipList
          model={model}
          clips={props.clips}
          lines={props.lines}
          colors={props.colors}
          applications={props.applications}
          selectedIds={selectedClipIds}
          multiple={picture}
          range={picture || view.selectedLeadInId ? null : range}
          remaining={picture ? 0 : remaining}
          actions={clipActions}
          onSelect={ids => {
            if (selection) {
              if (ids.length) selection.onSelectClips(ids);
              else onClear();
            } else if (ids[0] && ids[0] !== view.selectedClipId) store.selectClip(ids[0]);
          }}
        />
      )}
      {model && program && panel === 'leadIns' && <LeadInList picture={picture} leadIns={props.leadIns} lines={props.lines} selectedId={view.selectedLeadInId} styleFocused={!!view.leadInStyleFocus} actions={props.leadInActions} onSelect={selection?.onSelectLeadIn ?? (id => store.selectLeadIn(id))} />}
    </section>
  );
}

/** 片段列表（W4 设计 §10.3、§11.2）：与片段轨显示同一份数据，联动选中；上面可以新建片段。 */
function ClipList(props: {
  model: OrchestrationModel;
  clips: readonly OrchestrationClip[];
  lines: readonly EditorLine[];
  colors: ReadonlyMap<string, number>;
  applications: ApplicationIndex | undefined;
  selectedIds: readonly string[];
  multiple: boolean;
  range: ReactNode;
  remaining: number;
  actions: ClipActions;
  onSelect: (ids: string[]) => void;
}) {
  const { model, actions } = props;
  const items = props.clips.map((clip, i) => ({ id: clip.id, clip, name: clipName(clip, i + 1) }));
  return (
    <div className="assign-list clip-list">
      {props.range}
      {!props.multiple && !props.range && (
        <div className="assign-tools">
          <Button variant="text" size="sm" icon="add" isDisabled={!!actions.block || actions.busy} onPress={actions.onNew}>
            新建片段
          </Button>
          {props.remaining > 0 && <span className="assign-unassigned">{props.remaining} 句使用默认布局</span>}
        </div>
      )}
      {actions.block && <Note>{actions.block}</Note>}
      <List
        label="片段列表"
        items={items}
        textValue={(item) => item.name}
        selectionMode={props.multiple ? 'multiple' : 'single'}
        selectedKeys={props.selectedIds}
        onSelectionChange={keys => props.onSelect(Array.from(keys, String))}
        emptyText={props.multiple ? '这个来源还没有片段。在歌词列表右键选中的句子，新建歌词片段，或给这几句套快速布局。' : (
          <>
            <strong>还没有歌词片段</strong>
            在时间轴选连续几句创建片段，为副歌等段落单独设置布局和外观。
          </>
        )}
      >
        {({ clip, name }) => {
          const range = lineRange(props.lines, clip.lineIds);
          const container = model.byId.get(clip.containerId);
          return (
            <span className="clip" data-clip-id={clip.id}>
              <i className={`swatch band-${(props.colors.get(clip.containerId) ?? 0) % BAND_COLORS}`} aria-hidden />
              <span className="clip-text">
                <span className="clip-name">{name}</span>
                <span className="faint">
                  → {container ? nodeName(model, container) : `${clip.containerId}（不存在）`}
                  {clip.scheduleContext && <span title="从原来的一段拆出，保持原来的槽位和显示时钟"> · 保留原调度</span>}
                </span>
              </span>
              <TemplateMark applications={props.applications} target={`clip:${clip.id}`} />
              <span className="faint tnum">{range ? lineRangeText(range) : '句子不在来源里'}</span>
            </span>
          );
        }}
      </List>
    </div>
  );
}
