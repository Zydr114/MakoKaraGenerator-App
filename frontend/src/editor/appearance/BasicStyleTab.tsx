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
import { cls } from '../ui/cls';
import { ColorField, NumberField, Select } from '../ui/fields';
import { Icon } from '../ui/Icon';
import { ProgressBar } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import { STYLE_SELECTION_LIMIT, type AppearanceStore } from './appearance-store';
import { effectMode, groupsForTarget, groupSummary, propertyValue, type StyleSelection } from './appearance-style';

type Path = StylePropertyPath;
type Writer = (value: unknown) => void;
type ValueEditor = (value: unknown, write: Writer) => ReactNode;

const SECONDARY_TEXT: readonly Path[] = ['typography.letterSpacingPx', 'typography.fallbackFamilyNames'];
const MODE_ROOTS: readonly Path[] = ['unsung.shadow', 'sung.shadow', 'unsung.glow', 'sung.glow', 'wipe.highlight'];
const OPTIONS = {
  horizontalAlignment: [['left', '居左'], ['center', '居中'], ['right', '居右']],
  'wipe.highlight.blend': [['normal', '普通'], ['screen', '滤色'], ['add', '相加']],
} as const;

export function BasicStyleTab({ store, onOpenMaterial }: { store: AppearanceStore; onOpenMaterial: () => void }) {
  const [open, setOpen] = useState<readonly string[]>(['text', 'fill']);
  const [textMoreOpen, setTextMoreOpen] = useState(false);
  const [onlyLocal, setOnlyLocal] = useState(false);
  const { styles, targets } = store.state;
  if (styles?.status === 'limited') return <Note className="appearance-pane-note">已选择 {targets.length} 个目标。请将选区缩小至 {STYLE_SELECTION_LIMIT} 个以内再编辑基础样式。</Note>;
  if (styles?.status === 'error') return <ReadError error={styles.error} onRetry={() => store.reloadStyles()} />;
  if (!styles?.selection) return styles?.status === 'loading' ? <ProgressBar label="正在读取目标样式" /> : <Note className="appearance-pane-note">当前连接无法读取完整的目标样式。</Note>;
  const selection = styles.selection;
  const groups = groupsForTarget(targets[0]!.kind);
  const fieldsKey = styles.dataKey ?? styles.key;
  return (
    <div className="basic-style">
      <div className="basic-toolbar">
        <Switch label="只看已覆写" checked={onlyLocal} onChange={setOnlyLocal} />
        <Button
          variant="text"
          size="sm"
          icon="settings_backup_restore"
          isDisabled={!selection.local.size || !store.canRestoreStyles}
          onPress={() => void store.restoreAllLocal()}
        >
          全部重置
        </Button>
      </div>
      {onlyLocal && !selection.local.size && <Note className="appearance-pane-note">本层没有已覆写的样式属性。</Note>}
      {groups.map(g => {
        const { text, count } = groupSummary(g, selection);
        if (onlyLocal && !count) return null;
        const expanded = open.includes(g.id);
        return (
          <section className={cls('basic-group', expanded && 'open')} key={g.id}>
            <button
              type="button"
              className="basic-heading"
              aria-expanded={expanded}
              onClick={() => setOpen(old => old.includes(g.id) ? old.filter(id => id !== g.id) : [...old, g.id])}
            >
              <Icon name="chevron_right" className="chev" />
              <span className="basic-group-title">{g.label}</span>
              <span className="basic-group-summary" title={text}>{text}</span>
              {count > 0 && <span className="basic-count" aria-label={`${count} 项已覆写`}>{count}</span>}
            </button>
            {expanded && (
              <div className="basic-fields" key={fieldsKey}>
                {g.properties.filter(p => onlyLocal ? selection.local.has(p) : !SECONDARY_TEXT.includes(p)).map(p => (
                  <PropertyField key={p} path={p} selection={selection} store={store} onOpenMaterial={onOpenMaterial} />
                ))}
                {g.id === 'text' && !onlyLocal && (
                  <div className="basic-subfold">
                    <button
                      type="button"
                      className={cls('basic-subfold-btn', textMoreOpen && 'open')}
                      aria-expanded={textMoreOpen}
                      onClick={() => setTextMoreOpen(v => !v)}
                    >
                      <Icon name="chevron_right" className="chev" />
                      <span>字距、回退字体与字体检查</span>
                    </button>
                    {textMoreOpen && (
                      <div className="basic-subfold-body">
                        {SECONDARY_TEXT.map(p => (
                          <PropertyField key={p} path={p} selection={selection} store={store} onOpenMaterial={onOpenMaterial} />
                        ))}
                        {!g.properties.some(p => selection.mixed.has(p)) && <FontCheck typography={selection.first.typography} />}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function PropertyField({ path, selection, store, onOpenMaterial }: {
  path: Path; selection: StyleSelection; store: AppearanceStore; onOpenMaterial: () => void;
}) {
  const label = STYLE_PROPERTY_TEXT[path];
  const value = selection.leafSamples.has(path) ? selection.leafSamples.get(path) : propertyValue(selection.first, path);
  const local = selection.local.has(path);
  const disabled = !store.canPatchStyles;
  const write: Writer = next => void store.patchStyles([{ property: path, value: next }]);
  const parent = MODE_ROOTS.find(p => path.startsWith(p + '.'));
  const editableLeaf = !parent || (selection.mixedModes.has(parent)
    ? value !== undefined : effectMode(propertyValue(selection.first, parent)) === 'custom');
  // 关闭或跟随的效果不展开子项编辑，但保留已存本层覆写的清理入口。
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
      return (
        <Select
          label={label}
          labelPlacement="none"
          size="sm"
          disabled={disabled}
          value={mode}
          options={options}
          onChange={next => {
            const custom = next === 'off' ? null : unsung ?? fallback;
            commit(sung ? (next === 'follow' ? { kind: 'follow' } : { kind: 'set', value: custom }) : custom);
          }}
        />
      );
    }
    if (path === 'typography.fontFamilyName') return <FontPicker label={label} value={v as string | null} placeholder="默认字体" onCommit={commit} disabled={disabled} />;
    if (path === 'typography.fallbackFamilyNames') return <FallbackFonts names={v as string[]} onChange={commit} disabled={disabled} />;
    if (path === 'typography.isBold' || path === 'typography.isItalic') {
      return <Switch label={label} hideLabel checked={v as boolean} onChange={commit} disabled={disabled} />;
    }
    if (path === 'unsung.fill' || path === 'sung.fill') {
      return <MaterialEditor label={label} material={v as StyleMaterial} write={commit} disabled={disabled} onOpenMaterial={onOpenMaterial} />;
    }
    if (path === 'unsung.strokes' || path === 'sung.strokes') {
      const sung = path === 'sung.strokes';
      const follow = sung ? v as StyleFollow<StyleStroke[]> : undefined;
      const layers = follow ? (follow.kind === 'set' ? follow.value : []) : v as StyleStroke[];
      return (
        <>
          {follow && (
            <Select
              label={label}
              labelPlacement="none"
              size="sm"
              value={follow.kind}
              options={[{ value: 'follow', label: '跟随未唱' }, { value: 'set', label: '自定义' }]}
              disabled={disabled}
              onChange={kind => commit(kind === 'follow' ? { kind } : { kind, value: selection.first.unsung.strokes })}
            />
          )}
          {follow?.kind !== 'follow' && (
            <StrokeLayerList
              label={label}
              layers={layers}
              onOpenMaterial={onOpenMaterial}
              onChange={next => commit(sung ? { kind: 'set', value: next } : next)}
              disabled={disabled}
            />
          )}
        </>
      );
    }
    if (path.endsWith('.color')) return <ColorField label={label} labelPlacement="none" size="sm" value={v as StyleColor} onCommit={commit} disabled={disabled} />;
    if (path.endsWith('.gradient')) {
      const gradient = v as StyleGradient | null;
      const colorPath = path.replace(/gradient$/, 'color') as Path;
      return (
        <>
          <Switch
            label="使用渐变"
            checked={!!gradient}
            disabled={disabled}
            onChange={on => {
              const material = gradientFrom((selection.leafSamples.get(colorPath) ?? propertyValue(selection.first, colorPath)) as StyleColor);
              commit(on && material.kind === 'gradient' ? material.gradient : null);
            }}
          />
          {gradient && <GradientFields gradient={gradient} onChange={commit} disabled={disabled} />}
        </>
      );
    }
    if (path === 'horizontalAlignment' || path === 'wipe.highlight.blend') {
      return (
        <Select
          label={label}
          labelPlacement="none"
          size="sm"
          value={v as string}
          options={OPTIONS[path].map(([value, text]) => ({ value, label: text }))}
          onChange={commit}
          disabled={disabled}
        />
      );
    }
    if (path === 'ruby.relativeScale' || path === 'ruby.gapPx') {
      const scale = path === 'ruby.relativeScale';
      return (
        <>
          <Select
            label={label + '模式'}
            labelPlacement="none"
            size="sm"
            value={v === null ? 'lyrics' : 'custom'}
            options={[{ value: 'lyrics', label: '跟随注音自身' }, { value: 'custom', label: '自定义' }]}
            disabled={disabled}
            onChange={mode => commit(mode === 'lyrics' ? null : scale ? 0.5 : 2)}
          />
          {v !== null && (
            <NumberField
              label={label}
              labelPlacement="none"
              size="sm"
              value={v as number}
              suffix={scale ? '倍' : 'px'}
              {...(scale ? { greaterThan: 0 } : { min: 0 })}
              max={RUBY_VALUE_MAX}
              onCommit={commit}
              disabled={disabled}
            />
          )}
        </>
      );
    }
    if (path === 'opacity' || path.endsWith('.opacity') || path === 'verticalCenterRatio') {
      return (
        <InlineSlider
          label={label}
          min={0}
          max={1}
          step={0.01}
          value={v as number}
          format={n => Math.round(n * 100) + '%'}
          onCommit={commit}
          disabled={disabled}
        />
      );
    }
    return <NumberField label={label} labelPlacement="none" size="sm" value={v as number} {...numericRange(path)} onCommit={commit} disabled={disabled} />;
  };

  return (
    <div className={cls('basic-property', local && 'overridden', parent && 'is-leaf')} data-property={path}>
      <span className="basic-label" title={label}>
        {local && <i className="override-dot" aria-label="本层已覆写" />}
        <span>{label}</span>
      </span>
      <div className="basic-control">
        {!editableLeaf ? (
          <span className="faint">{selection.mixed.has(path) ? '混合' : value == null ? '关' : describeValue(path, value).text}</span>
        ) : selection.mixed.has(path) && !modeField ? (
          <MixedField value={value} render={render} write={write} disabled={disabled} />
        ) : (
          render(value, write)
        )}
      </div>
      <div className="basic-reset">
        {local && (
          <IconButton
            size="sm"
            icon="settings_backup_restore"
            label={`恢复继承：${label}`}
            tooltip="恢复继承"
            isDisabled={!store.canRestoreStyles}
            onPress={() => void store.restoreStyles([path])}
          />
        )}
      </div>
    </div>
  );
}

function numericRange(path: Path) {
  if (path === 'typography.fontWeight') return { integer: true, min: 100, max: 900 };
  if (path === 'scale' || path === 'typography.fontSizePx') return { greaterThan: 0 };
  if (path === 'wipe.featherRatio') return { min: 0, max: 2, suffix: '×字号' };
  if (path === 'wipe.highlight.widthRatio') return { greaterThan: 0, max: 2 };
  if (path.endsWith('angleDegrees')) return { suffix: '°' };
  return { suffix: 'px', ...(path === 'typography.letterSpacingPx' ? {} : { min: 0 }) };
}

/** 混合态复合属性（如多层描边）按选区首个有效值作为草稿起点，确认后整批提交。 */
function MixedField(props: { value: unknown; render: ValueEditor; write: Writer; disabled: boolean }) {
  const [draft, setDraft] = useState<{ value: unknown } | null>(null);
  if (!draft) {
    return (
      <Button variant="ghost" size="sm" isDisabled={props.disabled} onPress={() => setDraft({ value: props.value })}>
        混合 · 统一设置…
      </Button>
    );
  }
  return (
    <div className="basic-mixed">
      <small className="faint">以选区内首个有效值开始编辑</small>
      {props.render(draft.value, value => setDraft({ value }))}
      <div className="btnrow">
        <Button variant="tonal" size="sm" isDisabled={props.disabled} onPress={() => { props.write(draft.value); setDraft(null); }}>
          应用到全部目标
        </Button>
        <Button variant="text" size="sm" onPress={() => setDraft(null)}>取消</Button>
      </div>
    </div>
  );
}

function MaterialEditor({ label, material, write, disabled, onOpenMaterial }: {
  label: string; material: StyleMaterial; write: Writer; disabled: boolean; onOpenMaterial: () => void;
}) {
  const [open, setOpen] = useState(false);
  const fallback = material.kind === 'package' ? DEFAULT_GLOW.color : material.kind === 'solid' ? material.color : material.gradient.stops[0]!.color;

  return (
    <div className={cls('basic-material', open && 'open')}>
      {material.kind === 'package' ? (
        <div className="basic-material-pkg">
          <button type="button" className="material-link" title={`在材质参数页签调节 ${material.exportId}`} onClick={onOpenMaterial}>
            <Icon name="texture" />
            <span>{material.exportId}</span>
            <Icon name="chevron_right" className="go" />
          </button>
          <IconButton
            size="sm"
            icon="swap_horiz"
            label={`替换${label}类型`}
            tooltip={open ? '收起类型切换' : '替换为纯色或渐变'}
            aria-expanded={open}
            isDisabled={disabled}
            onPress={() => setOpen(v => !v)}
          />
        </div>
      ) : (
        <button
          type="button"
          className="material-chip"
          aria-label={`编辑${label}`}
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >
          <i className="swatch" style={{ background: materialCss(material) }} />
          <span className="material-chip-text">{materialText(material)}</span>
          <Icon name="chevron_right" className="chev" />
        </button>
      )}
      {open && (
        <div className="basic-material-body">
          <Select
            label={label + '类型'}
            labelPlacement="none"
            size="sm"
            value={material.kind}
            disabled={disabled}
            options={[
              ...(material.kind === 'package' ? [{ value: 'package', label: '效果包材质', disabled: true }] : []),
              { value: 'solid', label: '纯色' },
              { value: 'gradient', label: '渐变' },
            ]}
            onChange={kind => write(kind === 'gradient' ? gradientFrom(fallback) : material.kind === 'package' ? { kind: 'solid', color: fallback } : solidFrom(material))}
          />
          {material.kind === 'package' ? (
            <div className="basic-material-pkg-foot">
              <Note>{material.packageId} / {material.exportId}</Note>
              <Button variant="text" size="sm" icon="tune" onPress={onOpenMaterial}>调节材质参数</Button>
            </div>
          ) : (
            <StaticMaterialValue label={label} material={material} onChange={write} disabled={disabled} />
          )}
        </div>
      )}
    </div>
  );
}
