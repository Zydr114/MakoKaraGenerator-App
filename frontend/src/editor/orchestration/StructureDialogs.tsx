import { useState } from 'react';
import type { CreateNodeKind, OrchestrationNode, OrchestrationProgram } from '../../protocol';
import { acceptsChildren, insertionParent, moveTargets, NODE_KIND_NAME, NODE_KIND_TEXT, nodeName, nodePath, type OrchestrationModel } from '../model/orchestration';
import { Select, TextField } from '../ui/fields';
import { FormDialog } from '../ui/FormDialog';
import { Note } from '../workspace/panel';
import type { NewNode } from './orchestration-store';

/** 下拉框里的“画布根层”：选项的值不能是 null，用一个不会是节点 ID 的值代替。 */
const CANVAS = '::canvas';
const CANVAS_LABEL = '画布根层（不属于任何来源）';
type BranchName = (branchId: string) => string | undefined;

const pathOf = (model: OrchestrationModel, node: OrchestrationNode, branchName: BranchName) => nodePath(model, node.id, branchName).join(' / ');

/**
 * 新建节点（G20-B，W4 设计 §12.3）：种类、选择父级（或画布根层）、名称、轮换的槽位数。
 * 后端拒绝时原因写在对话框里，对话框不关闭。
 */
export function NewNodeDialog(props: {
  open: boolean;
  supportsStack: boolean;
  model: OrchestrationModel | undefined;
  /** 结构树顺序的全部节点：“放在”列出可用父级。 */
  candidates: readonly OrchestrationNode[];
  /** 分配条来源的程序：没有选中节点时预填它的根。 */
  program: OrchestrationProgram | undefined;
  selectedId: string | undefined;
  branchName: BranchName;
  busy: boolean;
  /** 返回后端拒绝的原因；成功时返回 undefined，由调用方关闭对话框。 */
  onCreate: (node: NewNode) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { model } = props;
  const [kind, setKind] = useState<CreateNodeKind>('group');
  const [parent, setParent] = useState(CANVAS);
  const [name, setName] = useState('');
  const [slots, setSlots] = useState('2');
  const [error, setError] = useState<string | undefined>();
  // 每次打开时重置并预填父级。在渲染时调整，不留一帧旧状态。
  const [opened, setOpened] = useState(false);
  if (props.open !== opened) {
    setOpened(props.open);
    if (props.open) {
      setKind('group');
      setParent((model && insertionParent(model, props.selectedId, props.program)) ?? CANVAS);
      setName(NODE_KIND_NAME.group);
      setSlots('2');
      setError(undefined);
    }
  }

  const groups = model ? props.candidates.filter((n) => acceptsChildren(model, n)) : [];
  const slotCount = /^\s*\d+\s*$/.test(slots) ? Number(slots) : NaN;
  const slotError = kind === 'slotSequence' && !(slotCount >= 1 && slotCount <= 64) ? '槽位数是 1～64 的整数。' : undefined;
  const fieldError = slotError;

  // 改了输入就去掉上一次后端拒绝的原因。
  const edit =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setError(undefined);
    };
  // 名称还是上一个种类的预填值时，换种类跟着换。
  const changeKind = (next: CreateNodeKind) => {
    if (name === NODE_KIND_NAME[kind]) setName(NODE_KIND_NAME[next]);
    edit(setKind)(next);
  };

  const submit = async () => {
    if (!model || fieldError || props.busy) return;
    setError(undefined);
    const node: NewNode = { kind, parentId: parent === CANVAS ? null : parent, name };
    if (kind === 'slotSequence') node.slotCount = slotCount;
    const failure = await props.onCreate(node);
    if (failure) setError(failure);
  };

  return (
    <FormDialog
      open={props.open}
      headline="新建"
      submitText="新建"
      submitDisabled={!model || !!fieldError}
      busy={props.busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="orch-dialog new-node"
    >
      <Select
        label="种类"
        value={kind}
        options={(['group', 'stack', 'auto', 'slotSequence'] as const).filter(k => k !== 'stack' || props.supportsStack).map((k) => ({ value: k, label: NODE_KIND_TEXT[k] }))}
        onChange={changeKind}
      />
      <Select
        label="放在"
        value={parent}
        options={[
          ...(model ? groups.map((n) => ({ value: n.id, label: pathOf(model, n, props.branchName) })) : []),
          { value: CANVAS, label: CANVAS_LABEL },
        ]}
        onChange={edit(setParent)}
      />
      <TextField label="名称" value={name} onChange={edit(setName)} placeholder="清空表示不命名" onEnter={() => void submit()} />
      {kind === 'slotSequence' && (
        <TextField
          label="槽位数"
          value={slots}
          onChange={edit(setSlots)}
          error={slotError}
          {...(slotError ? {} : { helper: `同时最多显示 ${Math.min(2, slotCount || 2)} 句，之后可调。` })}
          onEnter={() => void submit()}
        />
      )}
      <Note>
        {kind === 'stack' && '按结构树顺序排列子节点。可在属性区切换横向和纵向、设置间距与对齐。'}
        {(kind === 'auto' || kind === 'slotSequence') && '歌词容器放在某个来源的根下，才能被选为那个来源的默认容器或片段的目标。'}
        {model?.byId.get(parent)?.layout?.kind === 'Stack'
          ? '父级按参考框自动排布，请在属性区按需缩小新节点的宽高。'
          : '新节点默认铺满父级，可在属性区调整参考框。'}
      </Note>
      {error && (
        <Note error className="structure-dialog-error">
          {error}
        </Note>
      )}
    </FormDialog>
  );
}

/** 切换父级（G20，W4 设计 §12.4）。 */
export function MoveNodeDialog(props: {
  /** 要移动的节点；undefined 时对话框关闭。 */
  nodeId: string | undefined;
  model: OrchestrationModel | undefined;
  candidates: readonly OrchestrationNode[];
  branchName: BranchName;
  busy: boolean;
  /** 返回失败的原因；成功时返回 undefined，由调用方关闭对话框。 */
  onMove: (parentId: string | null) => Promise<string | undefined>;
  onClose: () => void;
}) {
  const { model, nodeId } = props;
  const node = model && nodeId ? model.byId.get(nodeId) : undefined;
  const targets = model && nodeId ? moveTargets(model, nodeId, props.candidates) : { groups: [], canvas: false };
  const options = [
    ...(model ? targets.groups.map((n) => ({ value: n.id, label: pathOf(model, n, props.branchName) })) : []),
    ...(targets.canvas ? [{ value: CANVAS, label: CANVAS_LABEL }] : []),
  ];
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [opened, setOpened] = useState<string | undefined>();
  if (nodeId !== opened) {
    setOpened(nodeId);
    if (nodeId) {
      setTarget(options[0]?.value ?? '');
      setError(undefined);
    }
  }
  const chosen = options.find((o) => o.value === target);

  const submit = async () => {
    if (!chosen || props.busy) return;
    setError(undefined);
    const failure = await props.onMove(chosen.value === CANVAS ? null : chosen.value);
    if (failure) setError(failure);
  };

  return (
    <FormDialog
      open={!!nodeId}
      headline={`移动“${node && model ? nodeName(model, node) : (nodeId ?? '')}”`}
      submitText="移动"
      submitDisabled={!chosen}
      busy={props.busy}
      onSubmit={() => void submit()}
      onClose={props.onClose}
      className="orch-dialog move-node"
    >
      {options.length > 0 ? (
        <Select
          label="移到"
          value={target}
          options={options}
          onChange={(value) => {
            setTarget(value);
            setError(undefined);
          }}
        />
      ) : (
        <Note error>没有可以移到的组或堆叠容器。子树里有某个来源的默认容器、片段目标或前奏提示容器时，只能留在那个来源的根下。</Note>
      )}
      <Note>移动到堆叠容器时按顺序自动排布，移动到普通组或画布根层时保留画面位置。</Note>
      {error && (
        <Note error className="structure-dialog-error">
          {error}
        </Note>
      )}
    </FormDialog>
  );
}
