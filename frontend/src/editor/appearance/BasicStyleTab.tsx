import { useState, type ReactNode } from 'react';
import type { StyleColor, StyleFollow, StyleGradient, StyleMaterial, StylePropertyPath, StyleStroke } from '../../protocol';
import { FontCheck, FontPicker, FallbackFonts } from '../library/FontFields';
import { GradientFields, InlineSlider, StaticMaterialValue, StrokeLayerList } from '../library/TemplateEditor';
import { RUBY_VALUE_MAX } from '../model/ruby-style';
import { STYLE_PROPERTY_TEXT, describeValue } from '../model/style-overrides';
import { materialCss, materialText } from '../model/style-text';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, DEFAULT_SHADOW, gradientFrom, solidFrom } from '../model/template-groups';
import { Button, IconButton } from '../ui/Button';
import { Switch } from '../ui/choices';
import { ColorField, NumberField, Select } from '../ui/fields';
import { ProgressBar } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import { STYLE_SELECTION_LIMIT, type AppearanceStore } from './appearance-store';
import { effectMode, groupsForTarget, groupSummary, propertyValue, type StyleSelection } from './appearance-style';

type Path = StylePropertyPath;
type Writer = (value: unknown) => void;
type ValueEditor = (value: unknown, write: Writer) => ReactNode;

export function BasicStyleTab({ store, onOpenMaterial }: { store: AppearanceStore; onOpenMaterial: () => void }) {
  const [open, setOpen] = useState<readonly string[]>(['text', 'fill']);
  const [onlyLocal, setOnlyLocal] = useState(false);
  const { styles, targets } = store.state;
  if (styles?.status === 'limited') return <Note>已选择 {targets.length} 个目标。请将选区缩小至 {STYLE_SELECTION_LIMIT} 个以内再编辑基础样式。</Note>;
  if (styles?.status === 'error') return <ReadError error={styles.error} onRetry={() => store.reloadStyles()} />;
  if (!styles?.selection) return styles?.status === 'loading' ? <ProgressBar label="正在读取目标样式" /> : <Note>当前连接无法读取完整的目标样式。</Note>;
  const selection = styles.selection;
  const groups = groupsForTarget(targets[0]!.kind);
  return <div className="basic-style">
    <div className="basic-toolbar">
      <Switch label="只看已覆写" checked={onlyLocal} onChange={setOnlyLocal} />
      <Button variant="text" size="sm" isDisabled={!selection.local.size || !store.canRestoreStyles} onPress={() => void store.restoreAllLocal()}>全部重置本层覆写</Button>
    </div>
    {onlyLocal && !selection.local.size && <Note>本层没有覆写。</Note>}
    {groups.map(g => {
      const { text, count } = groupSummary(g, selection);
      if (onlyLocal && !count) return null;
      const expanded = open.includes(g.id);
      return <section className="basic-group" key={g.id}>
        <button type="button" className="basic-heading" aria-expanded={expanded}
          onClick={() => setOpen(old => old.includes(g.id) ? old.filter(id => id !== g.id) : [...old, g.id])}>
          <span>{expanded ? '▾' : '▸'} {g.label}</span>
          <small title={text}>{text}</small>
          {count > 0 && <b aria-label={`${count} 项已覆写`}>{count}</b>}
        </button>
        {expanded && <div className="basic-fields" key={styles.key}>
          {g.properties.filter(p => onlyLocal ? selection.local.has(p) : !SECONDARY_TEXT.includes(p)).map(p =>
            <PropertyField key={p} path={p} selection={selection} store={store} onOpenMaterial={onOpenMaterial} />)}
          {g.id === 'text' && !onlyLocal && <details className="basic-text-more">
            <summary>字距、回退字体与字体检查</summary>
            {SECONDARY_TEXT.map(p => <PropertyField key={p} path={p} selection={selection} store={store} onOpenMaterial={onOpenMaterial} />)}
            {!g.properties.some(p => selection.mixed.has(p)) && <FontCheck typography={selection.first.typography} />}
          </details>}
        </div>}
      </section>;
    })}
  </div>;
}

const SECONDARY_TEXT: readonly Path[] = ['typography.letterSpacingPx', 'typography.fallbackFamilyNames'];
const MODE_ROOTS: readonly Path[] = ['unsung.shadow', 'sung.shadow', 'unsung.glow', 'sung.glow', 'wipe.highlight'];
const OPTIONS = {
  horizontalAlignment: [['left', '左'], ['center', '居中'], ['right', '右']],
  'wipe.highlight.blend': [['normal', '正常'], ['screen', '滤色'], ['add', '叠加']],
} as const;

function PropertyField({ path, selection, store, onOpenMaterial }: { path: Path; selection: StyleSelection; store: AppearanceStore; onOpenMaterial: () => void }) {
  const label = STYLE_PROPERTY_TEXT[path];
  const value = selection.leafSamples.has(path) ? selection.leafSamples.get(path) : propertyValue(selection.first, path);
  const local = selection.local.has(path);
  const disabled = !store.canPatchStyles;
  const write: Writer = next => void store.patchStyles([{ property: path, value: next }]);
  const parent = MODE_ROOTS.find(p => path.startsWith(p + '.'));
  const editableLeaf = !parent || (selection.mixedModes.has(parent)
    ? value !== undefined : effectMode(propertyValue(selection.first, parent)) === 'custom');
  // Disabled/following effects have no independently editable leaves, but a stored override can still be cleared.
  if (!editableLeaf && !local) return null;
  const modeField = MODE_ROOTS.includes(path);
  const render: ValueEditor = (v, commit) => {
    if (modeField) {
      const sung = path.startsWith('sung.');
      const fallback = path.endsWith('shadow') ? DEFAULT_SHADOW : path.endsWith('glow') ? DEFAULT_GLOW : DEFAULT_HIGHLIGHT;
      const unsung = sung ? propertyValue(selection.first, path.replace('sung.', 'unsung.') as Path) : null;
      const mode = selection.mixedModes.has(path) ? 'mixed' : effectMode(v);
      const options = [...(mode === 'mixed' ? [{ value: 'mixed', label: '混合', disabled: true }] : []),
        ...(sung ? [{ value: 'follow', label: '跟随未唱' }] : []), { value: 'off', label: '关' }, { value: 'custom', label: sung ? '自定义' : '开' }];
      return <Select label={label} labelPlacement="none" size="sm" disabled={disabled} value={mode} options={options}
        onChange={next => {
          const custom = next === 'off' ? null : unsung ?? fallback;
          commit(sung ? (next === 'follow' ? { kind: 'follow' } : { kind: 'set', value: custom }) : custom);
        }} />;
    }
    if (path === 'typography.fontFamilyName') return <FontPicker label={label} value={v as string | null} placeholder="默认字体" onCommit={commit} disabled={disabled} />;
    if (path === 'typography.fallbackFamilyNames') return <FallbackFonts names={v as string[]} onChange={commit} disabled={disabled} />;
    if (path === 'typography.isBold' || path === 'typography.isItalic') return <Switch label={label} checked={v as boolean} onChange={commit} disabled={disabled} />;
    if (path === 'unsung.fill' || path === 'sung.fill') return <MaterialEditor onOpenMaterial={onOpenMaterial} label={label} material={v as StyleMaterial} write={commit} disabled={disabled} />;
    if (path === 'unsung.strokes' || path === 'sung.strokes') {
      const sung = path === 'sung.strokes';
      const follow = sung ? v as StyleFollow<StyleStroke[]> : undefined;
      const layers = follow ? (follow.kind === 'set' ? follow.value : []) : v as StyleStroke[];
      return <>
        {follow && <Select label={label} labelPlacement="none" size="sm" value={follow.kind}
          options={[{ value: 'follow', label: '跟随未唱' }, { value: 'set', label: '自定义' }]}
          disabled={disabled} onChange={kind => commit(kind === 'follow' ? { kind } : { kind, value: selection.first.unsung.strokes })} />}
        {follow?.kind !== 'follow' && <StrokeLayerList label={label} layers={layers} onOpenMaterial={onOpenMaterial}
          onChange={next => commit(sung ? { kind: 'set', value: next } : next)} disabled={disabled} />}
      </>;
    }
    if (path.endsWith('.color')) return <ColorField label={label} labelPlacement="none" size="sm" value={v as StyleColor} onCommit={commit} disabled={disabled} />;
    if (path.endsWith('.gradient')) {
      const gradient = v as StyleGradient | null;
      const colorPath = path.replace(/gradient$/, 'color') as Path;
      return <>
        <Switch label="使用渐变" checked={!!gradient} disabled={disabled} onChange={on => {
          const material = gradientFrom((selection.leafSamples.get(colorPath) ?? propertyValue(selection.first, colorPath)) as StyleColor);
          commit(on && material.kind === 'gradient' ? material.gradient : null);
        }} />
        {gradient && <GradientFields gradient={gradient} onChange={commit} disabled={disabled} />}
      </>;
    }
    if (path === 'horizontalAlignment' || path === 'wipe.highlight.blend') return <Select label={label} labelPlacement="none" size="sm"
      value={v as string} options={OPTIONS[path].map(([value, label]) => ({ value, label }))} onChange={commit} disabled={disabled} />;
    if (path === 'ruby.relativeScale' || path === 'ruby.gapPx') {
      const scale = path === 'ruby.relativeScale';
      return <>
        <Select label={label + '模式'} labelPlacement="none" size="sm" value={v === null ? 'lyrics' : 'custom'}
          options={[{ value: 'lyrics', label: '跟随注音自身' }, { value: 'custom', label: '自定义' }]} disabled={disabled}
          onChange={mode => commit(mode === 'lyrics' ? null : scale ? 0.5 : 2)} />
        {v !== null && <NumberField label={label} labelPlacement="none" size="sm" value={v as number} suffix={scale ? '倍' : 'px'}
          {...(scale ? { greaterThan: 0 } : { min: 0 })} max={RUBY_VALUE_MAX} onCommit={commit} disabled={disabled} />}
      </>;
    }
    if (path === 'opacity' || path.endsWith('.opacity') || path === 'verticalCenterRatio') return <InlineSlider label={label} min={0} max={1} step={0.01}
      value={v as number} format={n => Math.round(n * 100) + '%'} onCommit={commit} disabled={disabled} />;
    return <NumberField label={label} labelPlacement="none" size="sm" value={v as number}
      {...numericRange(path)} onCommit={commit} disabled={disabled} />;
  };
  return <div className="basic-property" data-property={path}>
    <div className="basic-label">
      {local && <i aria-label="本层已覆写" />}
      <span>{label}</span>
      {local && <IconButton size="sm" icon="undo" label={`恢复继承：${label}`} isDisabled={!store.canRestoreStyles} onPress={() => void store.restoreStyles([path])} />}
    </div>
    <div className="basic-control">
      {!editableLeaf ? <span className="faint">{selection.mixed.has(path) ? '混合' : value == null ? '关' : describeValue(path, value).text}</span>
        : selection.mixed.has(path) && !modeField
          ? <MixedField value={value} render={render} write={write} disabled={disabled} />
          : render(value, write)}
    </div>
  </div>;
}

function numericRange(path: Path) {
  if (path === 'typography.fontWeight') return { integer: true, min: 100, max: 900 };
  if (path === 'scale' || path === 'typography.fontSizePx') return { greaterThan: 0 };
  if (path === 'wipe.featherRatio') return { min: 0, max: 2, suffix: '×字号' };
  if (path === 'wipe.highlight.widthRatio') return { greaterThan: 0, max: 2 };
  if (path.endsWith('angleDegrees')) return { suffix: '°' };
  return { suffix: 'px', ...(path === 'typography.letterSpacingPx' ? {} : { min: 0 }) };
}

/** Mixed compound values cannot be patched component-by-component (e.g. a stroke array).
 * Draft from the first target only after an explicit edit, then apply to the whole selection once. */
function MixedField(props: { value: unknown; render: ValueEditor; write: Writer; disabled: boolean }) {
  const [draft, setDraft] = useState<{ value: unknown } | null>(null);
  if (!draft) return <Button variant="text" size="sm" isDisabled={props.disabled}
    onPress={() => setDraft({ value: props.value })}>混合 · 统一设置…</Button>;
  return <>
    <small>以选区内首个有效值开始编辑</small>
    {props.render(draft.value, value => setDraft({ value }))}
    <div className="btnrow">
      <Button variant="tonal" size="sm" isDisabled={props.disabled} onPress={() => { props.write(draft.value); setDraft(null); }}>应用到全部目标</Button>
      <Button variant="text" size="sm" onPress={() => setDraft(null)}>取消</Button>
    </div>
  </>;
}

function MaterialEditor({ label, material, write, disabled, onOpenMaterial }: { onOpenMaterial: () => void; label: string; material: StyleMaterial; write: Writer; disabled: boolean }) {
  const fallback = material.kind === 'package' ? DEFAULT_GLOW.color : material.kind === 'solid' ? material.color : material.gradient.stops[0]!.color;
  return <details className="basic-material">
    <summary aria-label={`编辑${label}`}>
      <i className="swatch" style={{ background: materialCss(material) }} />
      {material.kind === 'package' ? `包材质 · ${material.exportId}` : materialText(material)}
    </summary>
    <Select label={label + '类型'} labelPlacement="inside" size="sm" value={material.kind} disabled={disabled}
      options={[...(material.kind === 'package' ? [{ value: 'package', label: '包材质', disabled: true }] : []),
        { value: 'solid', label: '纯色' }, { value: 'gradient', label: '渐变' }]}
      onChange={kind => write(kind === 'gradient' ? gradientFrom(fallback) : material.kind === 'package' ? { kind: 'solid', color: fallback } : solidFrom(material))} />
    {material.kind === 'package' ? <>
      <Note>{material.packageId} / {material.exportId}</Note>
      <Button variant="text" size="sm" onPress={onOpenMaterial}>调节材质参数</Button>
    </> :
      <StaticMaterialValue label={label} material={material} onChange={write} disabled={disabled} />}
  </details>;
}
