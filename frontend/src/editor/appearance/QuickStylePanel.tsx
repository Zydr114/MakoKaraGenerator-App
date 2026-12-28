import type { ReactNode } from 'react';
import type { StyleMaterial, StylePropertyPath } from '../../protocol';
import { RUBY_VALUE_MAX } from '../model/ruby-style';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, DEFAULT_SHADOW, DEFAULT_STROKE } from '../model/template-groups';
import { Button } from '../ui/Button';
import { ColorField } from '../ui/fields';
import { InspectorNumberField } from '../ui/InspectorNumberField';
import { Segmented } from '../ui/choices';
import { QuickDial } from './QuickDial';
import { Note } from '../workspace/panel';
import type { AppearanceStore } from './appearance-store';
import { groupsForTarget, type LinkedStylePanel } from './appearance-style';

const percent = (n: number) => Number((n * 100).toFixed(8));

/** 与完整检查器共用同一选区、可见范围和写入路径。复杂材质和混合值保留原有的确认流程。 */
export function QuickStylePanel({ store, linked, tab = 'basic' }: {
  store: AppearanceStore;
  linked?: LinkedStylePanel | undefined;
  tab?: 'basic' | 'material' | 'effect';
}) {
  const { styles, targets } = store.state;
  if (!styles?.selection || !targets[0]) return <Note>正在读取样式…</Note>;
  const { first, local, mixed, mixedModes } = styles.selection;
  const allowed = linked?.active.properties ?? groupsForTarget(targets[0].kind).flatMap(g => g.properties);
  const disabled = !store.canPatchStyles;
  const commit = (property: StylePropertyPath, value: unknown) => {
    if (store.hasFreshStyles(styles)) void store.patchStyles([{ property, value }]);
  };
  const field = (path: StylePropertyPath, label: string, control: ReactNode) => {
    if (!allowed.includes(path)) return null;
    return <div className="quick-property" data-quick={path} key={path}>
      <span className="quick-label">
        {local.has(path) && <i className="override-dot" aria-label="本层已覆写" />}{label}
      </span>
      {mixed.has(path) ? <span className="faint" title="请在详细参数中统一设置">混合值</span> : control}
    </div>;
  };
  const paint = (label: string, material: StyleMaterial, write: (next: StyleMaterial) => void) =>
    material.kind === 'solid'
      ? <ColorField label={label} labelPlacement="none" size="sm" value={material.color} disabled={disabled}
          onCommit={color => write({ kind: 'solid', color })} />
      : <span className="faint" title="请在详细参数中编辑材质">
          {material.kind === 'gradient' ? '渐变' : material.kind === 'expression' ? '表达式' : '效果包材质'}
        </span>;
  const type = first.typography;
  const fills = <>
    {field('sung.fill', '已唱色', paint('已唱色', first.sung.fill, v => commit('sung.fill', v)))}
    {field('unsung.fill', '未唱色', paint('未唱色', first.unsung.fill, v => commit('unsung.fill', v)))}
  </>;
  const weight = field('typography.fontWeight', '字重', <QuickDial label="字重" value={type.fontWeight} min={100} max={900}
    integer travel={[100, 900]} disabled={disabled} onCommit={v => commit('typography.fontWeight', v)} />);
  const ratio = (path: StylePropertyPath, label: string, value: number, max = 100) =>
    field(path, label, <QuickDial label={label} value={percent(value)} suffix="%" disabled={disabled}
      {...(path === 'wipe.highlight.widthRatio' ? { greaterThan: 0 } : { min: 0 })}
      max={max} travel={[path === 'wipe.highlight.widthRatio' ? 1 : 0, max]} onCommit={v => commit(path, v / 100)} />);
  const pixels = (path: StylePropertyPath, label: string, value: number) =>
    field(path, label, <QuickDial label={label} value={value} suffix="px" min={0} travel={[0, 64]} step={0.5}
      disabled={disabled} onCommit={v => commit(path, v)} />);
  const enable = (path: StylePropertyPath, label: string, value: unknown) =>
    field(path, label, <Button size="sm" variant="ghost" isDisabled={disabled} onPress={() => commit(path, value)}>
      {path.startsWith('ruby.') ? '自定义' : '开启'}
    </Button>);
  const controls = (id: string) => {
    switch (id) {
      case 'text': return <>
        {field('typography.fontSizePx', '字号', <QuickDial label="字号" value={type.fontSizePx} greaterThan={0}
          suffix="px" travel={[1, 192]} disabled={disabled} onCommit={v => commit('typography.fontSizePx', v)} />)}
        {weight}
        {field('scale', '样式缩放', <QuickDial label="样式缩放" value={percent(first.scale)} greaterThan={0}
          suffix="%" travel={[1, 300]} disabled={disabled} onCommit={v => commit('scale', v / 100)} />)}
      </>;
      case 'fill': return <>{fills}{ratio('opacity', '透明度', first.opacity)}</>;
      case 'strokes': {
        const [inner, ...rest] = first.unsung.strokes;
        if (!inner) return enable('unsung.strokes', '未唱描边', [DEFAULT_STROKE]);
        return field('unsung.strokes', '未唱描边 · 第 1 层', <div className="quick-stroke">
          {paint('描边颜色', inner.material, material => commit('unsung.strokes', [{ ...inner, material }, ...rest]))}
          <QuickDial label="描边宽度" value={inner.widthPx} greaterThan={0} suffix="px" step={0.5} travel={[0.5, 32]}
            disabled={disabled} onCommit={widthPx => commit('unsung.strokes', [{ ...inner, widthPx }, ...rest])} />
        </div>);
      }
      case 'shadow': {
        const shadow = first.unsung.shadow;
        if (!shadow || mixedModes.has('unsung.shadow')) return enable('unsung.shadow', '未唱阴影', DEFAULT_SHADOW);
        return <>
          {ratio('unsung.shadow.opacity', '未唱强度', shadow.opacity)}
          {pixels('unsung.shadow.distancePx', '距离', shadow.distancePx)}
          {pixels('unsung.shadow.blurRadiusPx', '模糊', shadow.blurRadiusPx)}
        </>;
      }
      case 'glow': {
        const glow = first.unsung.glow;
        if (!glow || mixedModes.has('unsung.glow')) return enable('unsung.glow', '未唱辉光', DEFAULT_GLOW);
        return <>
          {ratio('unsung.glow.opacity', '未唱强度', glow.opacity)}
          {pixels('unsung.glow.blurRadiusPx', '模糊', glow.blurRadiusPx)}
          {pixels('unsung.glow.spreadPx', '扩张', glow.spreadPx)}
        </>;
      }
      case 'wipe': {
        const { featherRatio, highlight } = first.wipe;
        return <>
          {ratio('wipe.featherRatio', '羽化', featherRatio, 200)}
          {!highlight || mixedModes.has('wipe.highlight') ? enable('wipe.highlight', '扫字线高亮', DEFAULT_HIGHLIGHT) : <>
            {ratio('wipe.highlight.widthRatio', '高亮宽度', highlight.widthRatio, 200)}
            {ratio('wipe.highlight.opacity', '高亮强度', highlight.opacity)}
          </>}
        </>;
      }
      case 'ruby': {
        const { relativeScale, gapPx } = first.ruby;
        return <>
          {relativeScale === null ? enable('ruby.relativeScale', '字号比例', 0.5)
            : field('ruby.relativeScale', '字号比例', <QuickDial label="字号比例" value={percent(relativeScale)}
              suffix="%" greaterThan={0} max={RUBY_VALUE_MAX * 100} travel={[1, 100]} disabled={disabled}
              onCommit={v => commit('ruby.relativeScale', v / 100)} />)}
          {gapPx === null ? enable('ruby.gapPx', '正文间距', 2)
            : field('ruby.gapPx', '正文间距', <QuickDial label="正文间距" value={gapPx} min={0} max={RUBY_VALUE_MAX}
              suffix="px" travel={[0, 32]} disabled={disabled} onCommit={v => commit('ruby.gapPx', v)} />)}
        </>;
      }
    }
  };
  if (linked) return <div className="linked-quick">
    <div className="quick-groups" onKeyDown={event => {
      if (event.key.startsWith('Arrow') || event.key === ' ') event.stopPropagation();
    }}>
      <Segmented stretch label="参数选择" value={tab === 'basic' ? linked.active.id : null}
        options={linked.groups.map(({ id, label }) => ({ value: id, label: id === 'wipe' ? '擦除' : label }))}
        onChange={linked.select} />
    </div>
    <div className="quick-style" key={(styles.dataKey ?? styles.key) + '/' + linked.active.id}>
      {tab === 'basic' ? controls(linked.active.id)
        : <Note>正在编辑{tab === 'material' ? '材质' : '效果'}参数。选择上方任一分组可返回基础样式。</Note>}
    </div>
  </div>;
  return <div className="quick-style" key={styles.dataKey ?? styles.key}>
    {allowed.includes('typography.fontSizePx') && <div className="quick-bank">
      {field('typography.fontSizePx', '字号', <InspectorNumberField label="字号" labelPlacement="none" size="sm"
        value={type.fontSizePx} greaterThan={0} suffix="px" disabled={disabled} onCommit={v => commit('typography.fontSizePx', v)} />)}
      {field('typography.letterSpacingPx', '字距', <InspectorNumberField label="字距" labelPlacement="none" size="sm"
        value={type.letterSpacingPx} suffix="px" disabled={disabled} onCommit={v => commit('typography.letterSpacingPx', v)} />)}
    </div>}
    <div className="quick-bank">{fills}</div>
    {weight}
    {ratio('opacity', '透明度', first.opacity)}
    {ratio('verticalCenterRatio', '垂直中心', first.verticalCenterRatio)}
  </div>;
}
