import type { ReactNode } from 'react';
import type { StyleMaterial, StylePropertyPath } from '../../protocol';
import { ColorField } from '../ui/fields';
import { InspectorNumberField } from '../ui/InspectorNumberField';
import { QuickDial } from './QuickDial';
import { Note } from '../workspace/panel';
import type { AppearanceStore } from './appearance-store';
import { groupsForTarget } from './appearance-style';

const percent = (n: number) => Number((n * 100).toFixed(8));

/** 与完整检查器共用同一选区、可见范围和写入路径。复杂材质和混合值保留原有的确认流程。 */
export function QuickStylePanel({ store }: { store: AppearanceStore }) {
  const { styles, targets } = store.state;
  if (!styles?.selection || !targets[0]) return <Note>正在读取样式…</Note>;
  const { first, local, mixed } = styles.selection;
  const allowed = groupsForTarget(targets[0].kind).flatMap(g => g.properties);
  const disabled = !store.canPatchStyles;
  const commit = (property: StylePropertyPath, value: unknown) => {
    if (store.hasFreshStyles(styles)) void store.patchStyles([{ property, value }]);
  };
  const field = (path: StylePropertyPath, label: string, control: ReactNode) => {
    if (!allowed.includes(path)) return null;
    return <div className="quick-property" data-quick={path}>
      <span className="quick-label">
        {local.has(path) && <i className="override-dot" aria-label="本层已覆写" />}{label}
      </span>
      {mixed.has(path) ? <span className="faint" title="请在详细参数中统一设置">混合值</span> : control}
    </div>;
  };
  const fill = (path: 'sung.fill' | 'unsung.fill', label: string, material: StyleMaterial) =>
    field(path, label, material.kind === 'solid'
      ? <ColorField label={label} labelPlacement="none" size="sm" value={material.color} disabled={disabled}
          onCommit={color => commit(path, { kind: 'solid', color })} />
      : <span className="faint" title="请在详细参数中编辑材质">
          {material.kind === 'gradient' ? '渐变' : material.kind === 'expression' ? '表达式' : '效果包材质'}
        </span>);
  const type = first.typography;
  return <div className="quick-style" key={styles.dataKey ?? styles.key}>
    {allowed.includes('typography.fontSizePx') && <div className="quick-bank">
      {field('typography.fontSizePx', '字号', <InspectorNumberField label="字号" labelPlacement="none" size="sm"
        value={type.fontSizePx} greaterThan={0} suffix="px" disabled={disabled} onCommit={v => commit('typography.fontSizePx', v)} />)}
      {field('typography.letterSpacingPx', '字距', <InspectorNumberField label="字距" labelPlacement="none" size="sm"
        value={type.letterSpacingPx} suffix="px" disabled={disabled} onCommit={v => commit('typography.letterSpacingPx', v)} />)}
    </div>}
    <div className="quick-bank">
      {fill('sung.fill', '已唱色', first.sung.fill)}
      {fill('unsung.fill', '未唱色', first.unsung.fill)}
    </div>
    {field('typography.fontWeight', '字重', <QuickDial label="字重" value={type.fontWeight} min={100} max={900}
      integer travel={[100, 900]} disabled={disabled} onCommit={v => commit('typography.fontWeight', v)} />)}
    {field('opacity', '透明度', <QuickDial label="透明度" value={percent(first.opacity)} min={0} max={100}
      suffix="%" travel={[0, 100]} disabled={disabled} onCommit={v => commit('opacity', v / 100)} />)}
    {field('verticalCenterRatio', '垂直中心', <QuickDial label="垂直中心" value={percent(first.verticalCenterRatio)} min={0} max={100}
      suffix="%" travel={[0, 100]} disabled={disabled} onCommit={v => commit('verticalCenterRatio', v / 100)} />)}
  </div>;
}
