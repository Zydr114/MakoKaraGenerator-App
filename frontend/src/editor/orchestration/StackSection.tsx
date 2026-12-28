import type { OrchestrationNode, StackLayoutSpec } from '../../protocol';
import { Segmented, Switch } from '../ui/choices';
import { NumberField, Select } from '../ui/fields';
import { Group, Note } from '../workspace/panel';
import type { PropertyActions } from './PropertySections';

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
  return <>
    {!rows && <Segmented label="排列方向" size="sm" disabled={disabled} value={layout.direction}
      options={[{ value: 'Vertical', label: '纵向' }, { value: 'Horizontal', label: '横向' }]}
      onChange={direction => onChange({ ...layout, direction })} />}
    <div className="g2">
      <Select {...field} label="水平" options={HORIZONTAL} value={layout[x]} onChange={v => onChange({ ...layout, [x]: v })} />
      <Select {...field} label="垂直" options={VERTICAL} value={layout[y]} onChange={v => onChange({ ...layout, [y]: v })} />
      <NumberField {...field} label={rows ? '行距' : '间距'} min={0} max={65536} suffix="px" value={layout.gapPx}
        onCommit={gapPx => onChange({ ...layout, gapPx })} />
      <NumberField {...field} label="内边距" min={0} max={65536} suffix="px" value={layout.paddingPx}
        onCommit={paddingPx => onChange({ ...layout, paddingPx })} />
    </div>
  </>;
}

export function StackSection({ node, actions }: { node: OrchestrationNode; actions: PropertyActions }) {
  const layout = node.layout?.stack;
  const disabled = !!actions.block || actions.busy || !actions.supportsStack;
  const set = (stack: StackLayoutSpec | null) => void actions.run(
    { type: 'orchestration.setStack', containerId: node.id, stack }, stack ? '已调整堆叠布局' : '已恢复普通组');
  return <Group title="堆叠布局" extra={
    <Switch label="启用堆叠布局" hideLabel disabled={disabled} checked={!!layout} onChange={enabled => set(enabled ? DEFAULT_STACK : null)} />
  }>
    {layout && <StackFields layout={layout} disabled={disabled} onChange={set} />}
    <Note>{layout
      ? '按结构树顺序排列子节点的参考框。调整子节点宽高或上移、下移即可改变排布。'
      : '启用后按顺序自动排列子节点，关闭后恢复各自的 X、Y。'}</Note>
  </Group>;
}
