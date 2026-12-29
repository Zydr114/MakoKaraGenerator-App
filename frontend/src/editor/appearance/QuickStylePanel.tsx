import type { ReactNode } from 'react';
import { ToggleButton } from 'react-aria-components';
import type { StyleGlow, StyleMaterial, StylePropertyPath, StyleShadow, StyleStroke, StyleWipeHighlight } from '../../protocol';
import { FontPickerButton } from '../library/FontFields';
import { RUBY_VALUE_MAX } from '../model/ruby-style';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, DEFAULT_SHADOW, DEFAULT_STROKE, STROKE_JOIN_OPTIONS } from '../model/template-groups';
import { Button } from '../ui/Button';
import { Segmented } from '../ui/choices';
import { ColorField, Select } from '../ui/fields';
import { InspectorNumberField } from '../ui/InspectorNumberField';
import { Note } from '../workspace/panel';
import type { AppearanceStore } from './appearance-store';
import { effectMaterial, groupsForTarget, type LinkedStylePanel } from './appearance-style';
import { FillPicker } from './FillPicker';
import { QuickDial } from './QuickDial';

const percent = (n: number) => Number((n * 100).toFixed(8));

/** 与完整检查器共用同一选区、可见范围和写入路径。复杂材质和混合值保留原有的确认流程。 */
export function QuickStylePanel({ fillsOnly = false, textBlock = false, store, linked, tab = 'basic' }: {
  fillsOnly?: boolean;
  textBlock?: boolean;
  store: AppearanceStore;
  linked?: LinkedStylePanel | undefined;
  tab?: 'basic' | 'material' | 'effect' | 'layout';
}) {
  const { styles, targets } = store.state;
  if (!styles?.selection || !targets[0]) return <Note>正在读取样式…</Note>;
  const { first, local, mixed, mixedModes } = styles.selection;
  const allowed = linked?.active.properties ?? groupsForTarget(textBlock ? 'textBlock' : targets[0].kind).flatMap(g => g.properties);
  const disabled = !store.canPatchStyles;
  const commit = (property: StylePropertyPath, value: unknown) => {
    if (store.hasFreshStyles(styles)) return store.patchStyles([{ property, value }]);
  };
  const field = (path: StylePropertyPath, label: string, control: ReactNode, placement: 'above' | 'button' = 'above') => {
    if (!allowed.includes(path)) return null;
    const shadowColor = path === 'unsung.shadow.color';
    const overridden = local.has(path) || (shadowColor && local.has('unsung.shadow.gradient'));
    const isMixed = mixed.has(path) || (shadowColor && mixed.has('unsung.shadow.gradient'));
    return <div className="quick-property" data-quick={path} key={path + '/' + label}>
      {(placement === 'above' || isMixed || overridden) && <span className="quick-label">
        {overridden && <i className="override-dot" aria-label="本层已覆写" />}
        {(placement === 'above' || isMixed) && label}
      </span>}
      {isMixed ? <span className="faint" title="请在详细参数中统一设置">混合值</span> : control}
    </div>;
  };
  const paint = (label: string, material: StyleMaterial, write: (next: Extract<StyleMaterial, { kind: 'solid' }>) => void) =>
    material.kind === 'solid'
      ? <ColorField label={label} labelPlacement="none" size="sm" value={material.color} disabled={disabled}
          onCommit={color => write({ kind: 'solid', color })} />
      : <span className="faint" title="请在详细参数中编辑材质">
          {material.kind === 'gradient' ? '渐变' : material.kind === 'expression' ? '表达式' : '效果包材质'}
        </span>;
  const effectColor = (path: 'unsung.shadow.color' | 'unsung.glow.color' | 'wipe.highlight.color',
    label: string, effect: StyleShadow | StyleGlow | StyleWipeHighlight) =>
    field(path, label, paint(label, effectMaterial(effect), next => commit(path, next.color)));
  const type = first.typography;
  const faceButton = (key: 'isBold' | 'isItalic', label: string) => {
    const path = `typography.${key}` as const;
    return field(path, label, <ToggleButton className="seg-btn" isSelected={type[key]} isDisabled={disabled}
      onChange={v => commit(path, v)}>{label}</ToggleButton>, 'button');
  };
  const fills = <>
    {field('sung.fill', '已唱色', <FillPicker store={store} styles={styles} path="sung.fill">{paint('已唱色', first.sung.fill, v => commit('sung.fill', v))}</FillPicker>)}
    {field('unsung.fill', '未唱色', <FillPicker store={store} styles={styles} path="unsung.fill">{paint('未唱色', first.unsung.fill, v => commit('unsung.fill', v))}</FillPicker>)}
  </>;
  if (fillsOnly) return <div className="picture-fills">{fills}</div>;
  const font = <FontPickerButton label="字体" placeholder="默认字体"
    value={type.fontFamilyName} disabled={disabled} onCommit={v => commit('typography.fontFamilyName', v)} />;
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
        <div className="quick-font">
          {field('typography.fontFamilyName', '字体', font, 'button')}
          {faceButton('isBold', '粗体')}
          {faceButton('isItalic', '斜体')}
        </div>
        {field('typography.fontSizePx', '字号', <QuickDial label="字号" value={type.fontSizePx} greaterThan={0}
          suffix="px" travel={[1, 192]} disabled={disabled} onCommit={v => commit('typography.fontSizePx', v)} />)}
        {field('scale', '样式缩放', <QuickDial label="样式缩放" value={percent(first.scale)} greaterThan={0}
          suffix="%" travel={[1, 300]} disabled={disabled} onCommit={v => commit('scale', v / 100)} />)}
        {weight}
        {field('typography.letterSpacingPx', '字距', <QuickDial label="字距" value={type.letterSpacingPx}
          suffix="px" travel={[-10, 32]} step={0.5} disabled={disabled} onCommit={v => commit('typography.letterSpacingPx', v)} />)}
      </>;
      case 'fill': return <>{fills}{ratio('opacity', '透明度', first.opacity)}</>;
      case 'strokes': {
        const [inner, ...rest] = first.unsung.strokes;
        if (!inner || mixed.has('unsung.strokes')) return enable('unsung.strokes', '未唱描边', [DEFAULT_STROKE]);
        const edit = (change: Partial<StyleStroke>) => commit('unsung.strokes', [{ ...inner, ...change }, ...rest]);
        return <>
          {field('unsung.strokes', '未唱色', paint('描边颜色', inner.material, material => edit({ material })))}
          {field('unsung.strokes', '第 1 层宽度', <QuickDial label="描边宽度" value={inner.widthPx} greaterThan={0}
            suffix="px" step={0.5} travel={[0.5, 32]} disabled={disabled} onCommit={widthPx => edit({ widthPx })} />)}
          {field('unsung.strokes', '转角', <Select label="描边转角" labelPlacement="none" size="sm" value={inner.join}
            options={STROKE_JOIN_OPTIONS} disabled={disabled} onChange={join => edit({ join })} />)}
        </>;
      }
      case 'shadow': {
        const shadow = first.unsung.shadow;
        if (!shadow || mixedModes.has('unsung.shadow')) return enable('unsung.shadow', '未唱阴影', DEFAULT_SHADOW);
        return <>
          {effectColor('unsung.shadow.color', '未唱颜色', shadow)}
          {ratio('unsung.shadow.opacity', '未唱强度', shadow.opacity)}
          {field('unsung.shadow.angleDegrees', '角度', <QuickDial label="角度" value={shadow.angleDegrees} suffix="°"
            travel={[0, 360]} disabled={disabled} onCommit={v => commit('unsung.shadow.angleDegrees', v)} />)}
          {pixels('unsung.shadow.distancePx', '距离', shadow.distancePx)}
          {pixels('unsung.shadow.blurRadiusPx', '模糊', shadow.blurRadiusPx)}
          {pixels('unsung.shadow.spreadPx', '扩张', shadow.spreadPx)}
        </>;
      }
      case 'glow': {
        const glow = first.unsung.glow;
        if (!glow || mixedModes.has('unsung.glow')) return enable('unsung.glow', '未唱辉光', DEFAULT_GLOW);
        return <>
          {effectColor('unsung.glow.color', '未唱颜色', glow)}
          {ratio('unsung.glow.opacity', '未唱强度', glow.opacity)}
          {pixels('unsung.glow.blurRadiusPx', '模糊', glow.blurRadiusPx)}
          {pixels('unsung.glow.spreadPx', '扩张', glow.spreadPx)}
        </>;
      }
      case 'wipe': {
        const { featherRatio, highlight } = first.wipe;
        const feather = ratio('wipe.featherRatio', '羽化', featherRatio, 200);
        if (!highlight || mixedModes.has('wipe.highlight')) return <>
          {feather}{enable('wipe.highlight', '扫字线高亮', DEFAULT_HIGHLIGHT)}
        </>;
        return <>
          {effectColor('wipe.highlight.color', '高亮颜色', highlight)}
          {feather}
          {ratio('wipe.highlight.widthRatio', '高亮宽度', highlight.widthRatio, 200)}
          {ratio('wipe.highlight.opacity', '高亮强度', highlight.opacity)}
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
    <Segmented stretch className="quick-groups" label="参数选择" value={tab === 'basic' ? linked.active.id : null}
      options={linked.groups.map(({ id, label }) => ({ value: id, label: id === 'wipe' ? '擦除' : label }))}
      onChange={linked.select} />
    <div className="quick-style" key={(styles.dataKey ?? styles.key) + '/' + linked.active.id}>
      {tab === 'basic' ? controls(linked.active.id)
        : <Note>正在编辑{tab === 'layout' ? '布局' : tab === 'material' ? '材质' : '效果'}参数。选择上方任一分组可返回基础样式。</Note>}
    </div>
  </div>;
  return <div className="quick-style" key={styles.dataKey ?? styles.key}>
    {allowed.includes('typography.fontSizePx') && <div className="quick-bank">
      {targets[0].kind === 'token' && field('typography.fontFamilyName', '字体', font)}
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
