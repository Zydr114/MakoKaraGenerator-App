import { useMemo } from 'react';
import type { OrchestrationNode, StackLayoutSpec } from '../../protocol';
import { ancestors, moveTargets, nodeName, roleText, type OrchestrationModel } from '../model/orchestration';
import { toPercent } from '../model/orchestration-properties';
import { Button } from '../ui/Button';
import { Segmented, Switch } from '../ui/choices';
import { List, type Key } from '../ui/collections';
import { Select } from '../ui/fields';
import { InspectorNumberField as NumberField } from '../ui/InspectorNumberField';
import { Menu, MenuItem, MenuTrigger } from '../ui/Menu';
import { Group, Note, ToolButton } from '../workspace/panel';
import { AlignmentGrid } from './AlignmentGrid';
import type { PropertyActions } from './PropertySections';
import type { StructureActions } from './StructurePane';

const DEFAULT_STACK: StackLayoutSpec = { direction: 'Vertical', mainAlign: 'Center', crossAlign: 'Center', gapPx: 12, paddingPx: 0 };
const HORIZONTAL = [{ value: 'Start', label: '左对齐' }, { value: 'Center', label: '居中' }, { value: 'End', label: '右对齐' }] as const;
const VERTICAL = [{ value: 'Start', label: '顶部' }, { value: 'Center', label: '居中' }, { value: 'End', label: '底部' }] as const;

export function StackFields({ layout, disabled, rows, onChange }: {
  layout: StackLayoutSpec;
  disabled: boolean;
  rows?: boolean;
  onChange: (layout: StackLayoutSpec) => void;
}) {
  const vertical = layout.direction === 'Vertical';
  const x = vertical ? 'crossAlign' : 'mainAlign';
  const y = vertical ? 'mainAlign' : 'crossAlign';
  const field = { labelPlacement: 'inside', disabled } as const;
  const spacing = <>
    <NumberField {...field} label={rows ? '行距' : '间距'} min={0} max={65536} suffix="px" value={layout.gapPx}
      onCommit={gapPx => onChange({ ...layout, gapPx })} />
    <NumberField {...field} label="内边距" min={0} max={65536} suffix="px" value={layout.paddingPx}
      onCommit={paddingPx => onChange({ ...layout, paddingPx })} />
  </>;
  if (rows) return <div className="g2">
    <Select {...field} label="水平" options={HORIZONTAL} value={layout[x]} onChange={v => onChange({ ...layout, [x]: v })} />
    <Select {...field} label="垂直" options={VERTICAL} value={layout[y]} onChange={v => onChange({ ...layout, [y]: v })} />
    {spacing}
  </div>;
  return <>
    <Segmented label="排列方向" size="sm" stretch disabled={disabled} value={layout.direction}
      options={[{ value: 'Vertical', label: '纵向' }, { value: 'Horizontal', label: '横向' }]}
      onChange={direction => onChange({ ...layout, direction, mainAlign: layout.crossAlign, crossAlign: layout.mainAlign })} />
    <div className="stack-controls">
      <AlignmentGrid label="组内对齐" horizontal={layout[x]} vertical={layout[y]} disabled={disabled}
        onChange={(horizontal, vertical) => onChange({ ...layout, [x]: horizontal, [y]: vertical })} />
      <div className="stack-spacing">{spacing}</div>
    </div>
    {layout.mainAlign === 'Center' && layout.crossAlign === 'Center' && layout.paddingPx > 0 &&
      <Note>正中对齐时，内边距不会改变位置。</Note>}
  </>;
}

interface StackProps {
  node: OrchestrationNode;
  actions: PropertyActions;
  model?: OrchestrationModel;
  structure?: StructureActions;
  canvasSize?: { width: number; height: number } | undefined;
  onSelect?: (id: string) => void;
  onAddText?: (() => void) | undefined;
  onMoveHere?: ((id: string) => void) | undefined;
  onReorderChildren?: ((orderedIds: string[]) => void) | undefined;
}

export function StackSection(props: StackProps) {
  const { node, actions, model } = props;
  const layout = node.layout?.stack;
  const disabled = !!actions.block || actions.busy || !actions.supportsStack;
  const set = (stack: StackLayoutSpec | null) => void actions.run(
    { type: 'orchestration.setStack', containerId: node.id, stack }, stack ? '已调整堆叠布局' : '已恢复普通组');
  return <>
    <Group title="堆叠布局" extra={
      <Switch label="启用堆叠布局" hideLabel disabled={disabled} checked={!!layout} onChange={enabled => set(enabled ? DEFAULT_STACK : null)} />
    }>
      {layout ? <StackFields layout={layout} disabled={disabled} onChange={set} /> :
        <Note>启用后按顺序自动排列，关闭后恢复各自的位置。</Note>}
    </Group>
    {layout && model && <StackChildren {...props} model={model} layout={layout} />}
  </>;
}

/** 与 SceneTreeGeometryResolver.Arrange 一致，旋转和缩放后的外接框占位，居中的轴忽略内边距。 */
function overflows(model: OrchestrationModel, id: string, layout: StackLayoutSpec,
  children: readonly OrchestrationNode[], canvas: StackProps['canvasSize']): boolean {
  if (!canvas || !children.length) return false;
  let { width, height } = canvas;
  for (const { referenceRect } of ancestors(model, id)) {
    width *= referenceRect.widthRatio;
    height *= referenceRect.heightRatio;
  }
  const vertical = layout.direction === 'Vertical';
  let main = (children.length - 1) * layout.gapPx;
  let cross = 0;
  for (const { referenceRect, placement } of children) {
    const radians = placement.rotationDegrees * Math.PI / 180;
    const cos = Math.abs(Math.cos(radians)), sin = Math.abs(Math.sin(radians));
    const w = width * referenceRect.widthRatio * placement.scale;
    const h = height * referenceRect.heightRatio * placement.scale;
    const x = w * cos + h * sin, y = h * cos + w * sin;
    main += vertical ? y : x;
    cross = Math.max(cross, vertical ? x : y);
  }
  if (layout.mainAlign !== 'Center') main += layout.paddingPx;
  if (layout.crossAlign !== 'Center') cross += layout.paddingPx;
  return main > (vertical ? height : width) + 1e-6 || cross > (vertical ? width : height) + 1e-6;
}

/** 拖放只提交一次完整的同级顺序。忽略原位投放和已经失效的目标。 */
export function stackDropOrder(children: readonly OrchestrationNode[], keys: Key[], target: Key, position: 'before' | 'after') {
  const ids = children.map(child => child.id);
  const dragged = new Set(keys);
  const moved = ids.filter(id => dragged.has(id));
  const next = ids.filter(id => !dragged.has(id));
  const index = next.findIndex(id => id === target);
  if (index < 0 || moved.length !== dragged.size) return;
  next.splice(index + (position === 'after' ? 1 : 0), 0, ...moved);
  return next.some((id, i) => ids[i] !== id) ? next : undefined;
}

function StackChildren({ model, node, layout, canvasSize, actions, structure, onSelect, onAddText, onMoveHere, onReorderChildren }:
  StackProps & { model: OrchestrationModel; layout: StackLayoutSpec }) {
  const children = model.children.get(node.id) ?? [];
  const busy = actions.busy || !!structure?.busy;
  const locked = !!actions.block || !structure || !!structure.block;
  const drag = !locked && children.length > 1 && !!onReorderChildren;
  const reorder = (keys: Key[], target: Key, position: 'before' | 'after') => {
    if (busy || !drag) return;
    const next = stackDropOrder(children, keys, target, position);
    if (next) onReorderChildren(next);
  };
  const canMove = !!onMoveHere && !locked;
  const movable = useMemo(() => canMove ? [...model.byId.values()].filter(item =>
    moveTargets(model, item.id, [node]).groups.length > 0) : [], [model, node, canMove]);
  // React Aria 按对象缓存行内容。提交过程中读模型可能未变，仍要同步禁用行内按钮。
  const entries = useMemo(() => children.map(item => ({ id: item.id, item, disabled: busy || locked })), [children, busy, locked]);
  const warning = overflows(model, node.id, layout, children, canvasSize);
  return <Group title="组内顺序" hint={children.length + ' 项'}>
    {children.length > 0 && <List key={drag ? 'drag' : 'fixed'} label="组内顺序" className="stack-list"
      items={entries} selectionMode="none" textValue={({ item }) => nodeName(model, item)}
      {...(busy ? { disabledKeys: children.map(item => item.id) } : {})}
      {...(drag ? { onReorder: reorder } : {})}
      {...(onSelect ? { onAction: key => onSelect(String(key)) } : {})}>
      {({ item, disabled }) => {
        const name = nodeName(model, item);
        const { widthRatio, heightRatio } = item.referenceRect;
        const hidden = item.textBlock && (!item.textBlock.enabled ? '已隐藏' : item.textBlockRange?.warning ? '无时段' : '');
        const blocked = structure?.blocks(item.id);
        return <>
          <span className="stack-entry" title={name}>
            <span className="stack-name">{name}</span>
            <span className="stack-size">{toPercent(widthRatio)}% × {toPercent(heightRatio)}%{hidden && ' · ' + hidden + '，仍占位'}</span>
          </span>
          <ToolButton icon="arrow_upward" label={'上移' + name} reason={blocked?.up} disabled={disabled}
            onPress={() => void structure?.onReorder(item.id, -1)} />
          <ToolButton icon="arrow_downward" label={'下移' + name} reason={blocked?.down} disabled={disabled}
            onPress={() => void structure?.onReorder(item.id, 1)} />
        </>;
      }}
    </List>}
    <div className="stack-add">
      <Button size="sm" variant="tonal" icon="add" isDisabled={busy || !!actions.block || !onAddText}
        onPress={() => onAddText?.()}>添加文字</Button>
      <MenuTrigger>
        <Button size="sm" variant="text" trailingIcon="arrow_drop_down"
          isDisabled={busy || !movable.length}>移入已有对象</Button>
        <Menu label="移入已有对象" placement="bottom end" onAction={id => {
          if (!busy && movable.some(item => item.id === id)) onMoveHere?.(String(id));
        }}>
          {movable.map(item => <MenuItem key={item.id} id={item.id} description={[
            roleText(model, item), ...ancestors(model, item.id).slice(1).reverse().map(parent => nodeName(model, parent)),
          ].join(' / ')}>{nodeName(model, item)}</MenuItem>)}
        </Menu>
      </MenuTrigger>
    </div>
    {warning && <Note error>子项的占位超出组框。可缩小参考框或减小间距和内边距。</Note>}
    <Note>{children.length < 2 ? '添加第二项后间距生效。' : '间距按参考框计算，隐藏的子项仍占位。'}关闭堆叠可恢复自由位置。</Note>
  </Group>;
}
