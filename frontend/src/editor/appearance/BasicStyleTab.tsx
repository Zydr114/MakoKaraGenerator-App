import type { MakoClient } from '../../client';
import type { PerformerDto } from '../../protocol';
import { ExpressionColorField, ExpressionFieldsProvider } from '../library/ExpressionFields';
import { useState, type ReactNode } from 'react';
import type { StaticMaterial, StyleColor, StyleFollow, StyleGradient, StyleMaterial, StylePropertyPath, StyleStroke } from '../../protocol';
import { FontCheck, FontPicker, FallbackFonts } from '../library/FontFields';
import { GradientFields, InlineSlider, StaticMaterialValue, StrokeLayerList } from '../library/TemplateEditor';
import { RUBY_VALUE_MAX } from '../model/ruby-style';
import { STYLE_PROPERTY_TEXT, describeValue } from '../model/style-overrides';
import { DEFAULT_GLOW, DEFAULT_HIGHLIGHT, DEFAULT_SHADOW, gradientFrom, solidFrom } from '../model/template-groups';
import { orderCommonGroups } from '../theme/layout';
import { useSkin } from '../theme/SkinProvider';
import { Button, IconButton } from '../ui/Button';
import { Switch } from '../ui/choices';
import { cls } from '../ui/cls';
import { Select } from '../ui/fields';
import { CommitDraftGroup } from '../ui/commit-drafts';
import { InspectorNumberField as NumberField } from '../ui/InspectorNumberField';
import { Icon, type IconName } from '../ui/Icon';
import { ProgressBar } from '../ui/indicators';
import { Note, ReadError } from '../workspace/panel';
import { FillPicker } from './FillPicker';
import { QuickStylePanel } from './QuickStylePanel';
import { StyleDrafts, useMixedStyleDraft } from './StyleDrafts';
import { PropertyOrigin } from './PropertyOrigin';
import { STYLE_SELECTION_LIMIT, type AppearanceStore, type SelectionStyleState } from './appearance-store';
import { colorExpressionPath, expressionSwatches, effectMode, groupsForTarget, groupSummary, propertyValue, unwrapCustomEffect, type LinkedStylePanel } from './appearance-style';

type Path = StylePropertyPath;
type Writer = (value: unknown) => void;
interface ControlParts {
  ctl: ReactNode;
  sub?: ReactNode;
}
type ValueEditor = (value: unknown, write: Writer) => ControlParts;

const TEXT_ORDER: readonly Path[] = [
  'typography.fontFamilyName', 'typography.fontSizePx', 'scale', 'typography.fontWeight', 'typography.letterSpacingPx',
  'typography.isBold', 'typography.isItalic', 'typography.fallbackFamilyNames',
  'horizontalAlignment', 'verticalCenterRatio',
];
const ADVANCED = new Set(['shadow', 'glow', 'wipe']);
const GROUP_ICONS: Record<string, IconName> = {
  text: 'text_fields', fill: 'palette', strokes: 'layers', ruby: 'translate', position: 'center_focus_strong',
  shadow: 'contrast', glow: 'light_mode', wipe: 'gradient',
};
const MODE_ROOTS: readonly Path[] = ['unsung.shadow', 'sung.shadow', 'unsung.glow', 'sung.glow', 'wipe.highlight'];
const SHADOW_GRADIENT_OF: Partial<Record<Path, Path>> = {
  'unsung.shadow.color': 'unsung.shadow.gradient',
  'sung.shadow.color': 'sung.shadow.gradient',
};
const MERGED_SHADOW_GRADIENTS: readonly Path[] = ['unsung.shadow.gradient', 'sung.shadow.gradient'];
const OPTIONS = {
  horizontalAlignment: [['left', '居左'], ['center', '居中'], ['right', '居右']],
  'wipe.highlight.blend': [['normal', '普通'], ['screen', '滤色'], ['add', '相加']],
} as const;
const STATIC_MATERIAL_KINDS = [
  { value: 'solid', label: '纯色' },
  { value: 'gradient', label: '渐变' },
] as const;

/** 分组内简洁可读标签（避免在“阴影 / 辉光 / 擦除”组内重复前缀），可访问名称仍使用完整的 STYLE_PROPERTY_TEXT。 */
const SHORT_LABEL: Partial<Record<Path, string>> = {
  'typography.fontFamilyName': '字体',
  'typography.fallbackFamilyNames': '回退字体',
  'typography.fontSizePx': '字号',
  'typography.fontWeight': '字重',
  'typography.isBold': '粗体',
  'typography.isItalic': '斜体',
  'typography.letterSpacingPx': '字距',
  'ruby.relativeScale': '字号比例',
  'ruby.gapPx': '与正文间距',
  'unsung.fill': '未唱色',
  'sung.fill': '已唱色',
  'unsung.strokes': '未唱描边',
  'sung.strokes': '已唱描边',
  'unsung.shadow': '未唱阴影',
  'unsung.shadow.color': '颜色',
  'unsung.shadow.gradient': '渐变',
  'unsung.shadow.opacity': '不透明度',
  'unsung.shadow.angleDegrees': '角度',
  'unsung.shadow.distancePx': '距离',
  'unsung.shadow.blurRadiusPx': '模糊半径',
  'unsung.shadow.spreadPx': '扩张',
  'sung.shadow': '已唱阴影',
  'sung.shadow.color': '颜色',
  'sung.shadow.gradient': '渐变',
  'sung.shadow.opacity': '不透明度',
  'sung.shadow.angleDegrees': '角度',
  'sung.shadow.distancePx': '距离',
  'sung.shadow.blurRadiusPx': '模糊半径',
  'sung.shadow.spreadPx': '扩张',
  'unsung.glow': '未唱辉光',
  'unsung.glow.color': '颜色',
  'unsung.glow.opacity': '不透明度',
  'unsung.glow.blurRadiusPx': '模糊半径',
  'unsung.glow.spreadPx': '扩张',
  'sung.glow': '已唱辉光',
  'sung.glow.color': '颜色',
  'sung.glow.opacity': '不透明度',
  'sung.glow.blurRadiusPx': '模糊半径',
  'sung.glow.spreadPx': '扩张',
  'wipe.featherRatio': '羽化宽度',
  'wipe.highlight': '扫字线高亮',
  'wipe.highlight.color': '颜色',
  'wipe.highlight.widthRatio': '宽度比例',
  'wipe.highlight.opacity': '不透明度',
  'wipe.highlight.blend': '混合模式',
  verticalCenterRatio: '垂直中心',
  horizontalAlignment: '水平对齐',
  opacity: '透明度',
  scale: '缩放',
};

const COMMON_FIELDS: readonly Path[] = ['typography.fontFamilyName', 'typography.fontSizePx', 'sung.fill', 'unsung.fill'];

/** 画面页将常用属性放在位置旁。颜色可原地展开成完整材质字段，保留混合值确认、来源、表达式与恢复继承。 */
export function PictureStyleFields({ textBlock, store, performers, onOpenMaterial }: {
  textBlock: boolean;
  store: AppearanceStore;
  performers: readonly PerformerDto[] | undefined;
  onOpenMaterial: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const { styles, targets } = store.state;
  if (!styles?.selection || styles.status === 'limited' || styles.status === 'error' || !targets[0]) return null;
  const groups = groupsForTarget(textBlock ? 'textBlock' : targets[0].kind);
  const visible = COMMON_FIELDS.filter(path => groups.some(g => g.properties.includes(path)));
  const mixedFill = visible.some(p => p.endsWith('.fill') && styles.selection!.mixed.has(p));
  const field = (path: Path) => <CommitDraftGroup key={path} name={path}>
    <PropertyField path={path} store={store} styles={styles} scalePercent={false} onOpenMaterial={onOpenMaterial} />
  </CommitDraftGroup>;
  return <ExpressionFieldsProvider client={store.client} performers={performers}><StyleDrafts store={store} styles={styles}>
    <section aria-label="常用样式" className="basic-style picture-common">
      <div className="basic-fields" key={styles.dataKey ?? styles.key}>
        {visible.filter(p => p.startsWith('typography.')).map(field)}
        {expanded || mixedFill
          ? visible.filter(p => p.endsWith('.fill')).map(field)
          : <QuickStylePanel store={store} textBlock={textBlock} fillsOnly />}
        {!mixedFill && <Button variant="text" size="sm" aria-expanded={expanded}
          onPress={() => setExpanded(!expanded)}>{expanded ? '收起填充详情' : '填充详情'}</Button>}
      </div>
    </section>
  </StyleDrafts></ExpressionFieldsProvider>;
}

export function BasicStyleTab({ picture = false, textBlock = false, store, client = store.client, performers, onOpenMaterial, linked }: {
  picture?: boolean;
  client?: MakoClient;
  performers?: readonly PerformerDto[] | undefined;
  textBlock?: boolean;
  store: AppearanceStore;
  onOpenMaterial: () => void;
  linked?: LinkedStylePanel | undefined;
}) {
  const { layout } = useSkin();
  const groupStyle = layout.inspector?.groupStyle ?? 'list';
  const [open, setOpen] = useState<readonly string[]>(picture ? [] : ['text', 'fill']);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [onlyLocal, setOnlyLocal] = useState(false);
  const { styles, targets } = store.state;
  if (styles?.status === 'limited') return <Note className="appearance-pane-note">已选择 {targets.length} 个目标。请将选区缩小至 {STYLE_SELECTION_LIMIT} 个以内再编辑基础样式。</Note>;
  if (styles?.status === 'error') return <ReadError error={styles.error} onRetry={() => store.reloadStyles()} />;
  if (!styles?.selection) return styles?.status === 'loading' ? <ProgressBar label="正在读取目标样式" /> : <Note className="appearance-pane-note">当前连接无法读取完整的目标样式。</Note>;
  const selection = styles.selection;
  const allowed = groupsForTarget(textBlock ? 'textBlock' : targets[0]!.kind);
  const groups = picture ? allowed.map(g => ({
    ...g, properties: g.properties.filter(p => !COMMON_FIELDS.includes(p)),
    label: g.id === 'position' ? '对齐与整体' : g.id === 'text' ? '字形与字距' : g.label,
  })).filter(g => g.properties.length) : allowed;
  const commonGroups = orderCommonGroups(layout, groups.filter(g => !ADVANCED.has(g.id)));
  const advancedGroups = groups.filter(g => ADVANCED.has(g.id));
  const advancedCount = advancedGroups.reduce((sum, group) => sum + groupSummary(group, selection).count, 0);
  const visibleCommon = commonGroups.filter(group => !onlyLocal || groupSummary(group, selection).count);
  const expandedAdvanced = onlyLocal || advancedOpen;
  const fieldsKey = styles.dataKey ?? styles.key;
  const renderFields = (g: typeof groups[number]) => {
    const properties = g.id === 'text'
      ? [...g.properties].sort((a, b) => TEXT_ORDER.indexOf(a) - TEXT_ORDER.indexOf(b))
      : g.id === 'fill' && !linked ? [...g.properties].reverse() : g.properties;
    const pairSwitches = groupStyle !== 'table' && g.id === 'text' && properties.includes('typography.isBold')
      && !selection.mixed.has('typography.isBold') && !selection.mixed.has('typography.isItalic')
      && (!onlyLocal || (selection.local.has('typography.isBold') && selection.local.has('typography.isItalic')));
    const visible = properties.filter(p => {
      if (picture && COMMON_FIELDS.includes(p)) return false;
      if (MERGED_SHADOW_GRADIENTS.includes(p)) return false;
      const paired = SHADOW_GRADIENT_OF[p];
      return !onlyLocal || selection.local.has(p) || (paired !== undefined && selection.local.has(paired));
    });
    const position: Path[] = linked && g.id === 'text' ? visible.filter(p => p === 'horizontalAlignment' || p === 'verticalCenterRatio') : [];
    const field = (path: Path) => {
      const scalePercent = (picture || !!linked) && path === 'scale';
      return <CommitDraftGroup key={path} name={scalePercent ? 'scale/percent' : path}>
        <PropertyField path={path} styles={styles} store={store} scalePercent={scalePercent} onOpenMaterial={onOpenMaterial} />
      </CommitDraftGroup>;
    };
    return (
      <div className={cls('basic-fields', pairSwitches && 'paired-switches')} key={fieldsKey}>
        {visible.filter(p => !position.includes(p)).map(field)}
        {position.length > 0 && <div className="linked-subheading">排版</div>}
        {position.map(field)}
        {g.id === 'text' && !onlyLocal && !g.properties.some(p => selection.mixed.has(p)) && (
          <FontCheck typography={selection.first.typography} />
        )}
      </div>
    );
  };
  if (linked) {
    const { active, groups, select } = linked;
    const local = active.properties.filter(path => selection.local.has(path));
    return <ExpressionFieldsProvider client={client} performers={performers}><StyleDrafts store={store} styles={styles}>
      <div className="basic-style linked-style" data-groups={groupStyle}>
        <div className="basic-toolbar">
          <span className="basic-group-title">{String(groups.indexOf(active) + 1).padStart(2, '0')}　{active.label}</span>
          <Select className="linked-fallback" label="参数选择" size="sm" labelPlacement="none" value={active.id}
            options={groups.map(g => ({ value: g.id, label: g.label }))} onChange={select} />
          <Switch label="只看已覆写" checked={onlyLocal} onChange={setOnlyLocal} />
          <Button variant="text" size="sm" isDisabled={!local.length || !store.canRestoreStyles}
            onPress={() => { if (store.hasFreshStyles(styles)) void store.restoreStyles(local); }}>
            重置本组
          </Button>
        </div>
        {onlyLocal && !local.length ? <Note className="appearance-pane-note">本组没有已覆写的样式属性。</Note>
          : <section className="basic-group open" aria-label={active.label} key={active.id}>{renderFields(active)}</section>}
      </div>
    </StyleDrafts></ExpressionFieldsProvider>;
  }
  const renderGroup = (g: typeof groups[number]) => {
    const { text, count } = groupSummary(g, selection);
    if (onlyLocal && !count) return null;
    const swatches = styles.resolved?.hasExpressions ? expressionSwatches(g.id, styles.resolved, textBlock) : [];
    const expanded = open.includes(g.id);
    return (
      <section className={cls('basic-group', expanded && 'open')} key={g.id}>
        <button
          type="button"
          className="basic-heading"
          aria-expanded={expanded}
          onClick={() => setOpen(old => old.includes(g.id) ? old.filter(id => id !== g.id) : [...old, g.id])}
        >
          {groupStyle === 'cards' && <Icon name={GROUP_ICONS[g.id] ?? 'tune'} className="group-symbol" />}
          <Icon name="chevron_right" className="chev" />
          <span className="basic-group-title">{g.label}</span>
          <span className="basic-group-summary">{swatches.some(s => s.expression) ? swatches.map((s, i) =>
            <span key={i} className="basic-expression-swatch" title={s.title}><i style={{ background: s.background }} />{s.label} {s.expression}</span>)
            : <>{swatches.map((s, i) => <span key={i} className="basic-expression-swatch" title={s.title}><i style={{ background: s.background }} /></span>)} {text}</>}</span>
          {count > 0 && <span className="basic-count" aria-label={`${count} 项已覆写`}>{count}</span>}
        </button>
        {expanded && renderFields(g)}
      </section>
    );
  };
  return (
    <ExpressionFieldsProvider client={client} performers={performers}><StyleDrafts store={store} styles={styles}><div className="basic-style" data-groups={groupStyle}>
      {(!picture || selection.local.size > 0 || onlyLocal) && <div className="basic-toolbar">
        <Switch label={picture ? '只看改过的参数' : '只看已覆写'} checked={onlyLocal} onChange={setOnlyLocal} />
        <Button
          variant="text"
          size="sm"
          icon="settings_backup_restore"
          isDisabled={!selection.local.size || !store.canRestoreStyles}
          onPress={() => { if (store.hasFreshStyles(styles)) void store.restoreAllLocal(); }}
        >
          {picture ? '重置本级样式' : '全部重置'}
        </Button>
      </div>}
      {onlyLocal && !selection.local.size && <Note className="appearance-pane-note">本层没有已覆写的样式属性。</Note>}
      {visibleCommon.length > 0 && <section className="basic-category" aria-label={picture ? '详细样式' : '常用样式'}>
        {!picture && <div className="basic-category-heading">
          <span>常用样式</span>
          <small>{selection.mixed.size ? '所选目标的值不同' : selection.local.size ? '圆点表示本层覆写' : '沿用上层或默认样式'}</small>
        </div>}
        {visibleCommon.map(renderGroup)}
      </section>}
      {(!onlyLocal || advancedCount > 0) && (
        <section className={cls('basic-category', 'basic-advanced', expandedAdvanced && 'open')}>
          {onlyLocal ? <div className="basic-category-heading">高级样式</div> :
          <button type="button" className="basic-category-heading basic-category-toggle" aria-label="高级样式"
            aria-expanded={expandedAdvanced} onClick={() => setAdvancedOpen(value => !value)}>
            <Icon name="chevron_right" className="chev" />
            <span>高级样式</span>
            <small>阴影、辉光与扫字</small>
            {advancedCount > 0 && <span className="basic-count" aria-label={`${advancedCount} 项已覆写`}>{advancedCount}</span>}
          </button>}
          {expandedAdvanced && <div className="basic-category-groups">{advancedGroups.map(renderGroup)}</div>}
        </section>
      )}
    </div></StyleDrafts></ExpressionFieldsProvider>
  );
}

function PropertyField({ path, styles, store, onOpenMaterial, scalePercent }: {
  path: Path; styles: SelectionStyleState; store: AppearanceStore; onOpenMaterial: () => void; scalePercent: boolean;
}) {
  const selection = styles.selection!;
  const scrub = useSkin().layout.inspector?.numberControl === 'scrub';
  const [pkgReplaceOpen, setPkgReplaceOpen] = useState(false);
  const fullLabel = scalePercent ? '样式缩放' : STYLE_PROPERTY_TEXT[path];
  const displayLabel = scalePercent ? fullLabel : SHORT_LABEL[path] ?? fullLabel;
  const pairedGradient = SHADOW_GRADIENT_OF[path];
  const value = selection.leafSamples.has(path) ? selection.leafSamples.get(path) : propertyValue(selection.first, path);
  const gradientValue = pairedGradient
    ? (selection.leafSamples.has(pairedGradient) ? selection.leafSamples.get(pairedGradient) : propertyValue(selection.first, pairedGradient)) as StyleGradient | null | undefined
    : undefined;
  const local = selection.local.has(path) || (pairedGradient !== undefined && selection.local.has(pairedGradient));
  const mixed = selection.mixed.has(path) || (pairedGradient !== undefined && selection.mixed.has(pairedGradient));
  const disabled = !store.canPatchStyles;
  const expressionPath = colorExpressionPath(path);
  const expression = expressionPath ? propertyValue(selection.first, expressionPath) as string | undefined : undefined;
  const write: Writer = next => {
    if (!store.hasFreshStyles(styles)) return;
    if (expressionPath && !pairedGradient) {
      const material = next as StaticMaterial;
      if (material.kind === 'expression') return store.patchStyles([{ property: expressionPath, value: material.expression }]);
      if (material.kind === 'solid') return store.patchStyles([{ property: path, value: material.color }]);
      return;
    }
    if (pairedGradient) {
      const material = next as StaticMaterial;
      if (material.kind === 'solid') {
        return store.patchStyles([{ property: path, value: material.color }, { property: pairedGradient, value: null }]);
      } else if (material.kind === 'expression' && expressionPath) {
        return store.patchStyles([{ property: expressionPath, value: material.expression }, { property: pairedGradient, value: null }]);
      } else if (material.kind === 'gradient') {
        const fallbackColor = (value as StyleColor | undefined) ?? DEFAULT_SHADOW.color;
        return store.patchStyles([
          { property: path, value: material.gradient.stops?.[0]?.color ?? fallbackColor },
          { property: pairedGradient, value: material.gradient },
        ]);
      }
      return;
    }
    return store.patchStyles([{ property: path, value: next }]);
  };
  const restorePaths: Path[] = pairedGradient
    ? [path, pairedGradient].filter(p => selection.local.has(p))
    : [path];
  const parent = MODE_ROOTS.find(p => path.startsWith(p + '.'));
  // 多选目标的效果开关本身不一致（混合态）时收起子属性，避免对关闭的目标单写叶属性产生全 0 幽灵效果。
  const editableLeaf = !parent || (!selection.mixedModes.has(parent) && effectMode(propertyValue(selection.first, parent)) === 'custom');
  // 关闭、跟随或开关混合的效果不展开子项编辑，但保留已存本层覆写的清理入口。
  if (!editableLeaf && !local) return null;
  const modeField = MODE_ROOTS.includes(path);
  const effectiveValue = gradientValue ? { kind: 'gradient', gradient: gradientValue }
    : expression ? { kind: 'expression', expression }
    : expressionPath ? { kind: 'solid', color: (value as StyleColor | undefined) ?? DEFAULT_SHADOW.color } : value;

  const render: ValueEditor = (v, commit): ControlParts => {
    if (modeField) {
      const sung = path.startsWith('sung.');
      const fallback = path.endsWith('shadow') ? DEFAULT_SHADOW : path.endsWith('glow') ? DEFAULT_GLOW : DEFAULT_HIGHLIGHT;
      const existing = unwrapCustomEffect(v) ?? unwrapCustomEffect(selection.leafSamples.get(path));
      const unsung = sung ? propertyValue(selection.first, path.replace('sung.', 'unsung.') as Path) : null;
      const mode = selection.mixedModes.has(path) ? 'mixed' : effectMode(v);
      const options = [...(mode === 'mixed' ? [{ value: 'mixed', label: '混合', disabled: true }] : []),
        ...(sung ? [{ value: 'follow', label: '跟随未唱' }] : []), { value: 'off', label: '关' }, { value: 'custom', label: sung ? '自定义' : '开' }];
      return {
        ctl: (
          <Select
            label={fullLabel}
            labelPlacement="none"
            size="sm"
            disabled={disabled}
            value={mode}
            options={options}
            onChange={next => {
              const custom = next === 'off' ? null : existing ?? unsung ?? fallback;
              commit(sung ? (next === 'follow' ? { kind: 'follow' } : { kind: 'set', value: custom }) : custom);
            }}
          />
        ),
        ...(mode === 'mixed' ? {
          sub: <Note>所选目标的该效果开关不一致，请先统一设为“{sung ? '自定义' : '开'}”后再调节详细参数。</Note>,
        } : {}),
      };
    }
    if (path === 'typography.fontFamilyName') {
      return { ctl: <FontPicker label={fullLabel} value={v as string | null} placeholder="默认字体" onCommit={commit} disabled={disabled} /> };
    }
    if (path === 'typography.fallbackFamilyNames') {
      return { ctl: <FallbackFonts names={v as string[]} onChange={commit} disabled={disabled} /> };
    }
    if (path === 'typography.isBold' || path === 'typography.isItalic') {
      return { ctl: <Switch label={fullLabel} hideLabel checked={v as boolean} onChange={commit} disabled={disabled} /> };
    }
    if (path === 'unsung.fill' || path === 'sung.fill') {
      const material = v as StyleMaterial;
      if (material.kind === 'package') {
        const fallback = DEFAULT_GLOW.color;
        return {
          ctl: (
            <div className="basic-material-pkg">
              <button type="button" className="material-link" title={`调节 ${material.exportId} 的材质参数`} onClick={onOpenMaterial}>
                <Icon name="texture" />
                <span>{material.exportId}</span>
                <Icon name="chevron_right" className="go" />
              </button>
              <IconButton
                size="sm"
                icon="swap_horiz"
                label={`替换${fullLabel}类型`}
                tooltip={pkgReplaceOpen ? '收起替换' : '替换为纯色或渐变'}
                aria-expanded={pkgReplaceOpen}
                isDisabled={disabled}
                onPress={() => setPkgReplaceOpen(open => !open)}
              />
            </div>
          ),
          ...(pkgReplaceOpen ? {
            sub: (
              <div className="basic-material-replace">
                <Note>当前使用效果包材质：{material.packageId} / {material.exportId}</Note>
                <div className="btnrow">
                  <Button variant="tonal" size="sm" isDisabled={disabled} onPress={() => { commit({ kind: 'solid', color: fallback }); setPkgReplaceOpen(false); }}>
                    改为纯色
                  </Button>
                  <Button variant="tonal" size="sm" isDisabled={disabled} onPress={() => { commit(gradientFrom(fallback)); setPkgReplaceOpen(false); }}>
                    改为渐变
                  </Button>
                  <Button variant="text" size="sm" icon="tune" onPress={onOpenMaterial}>调节材质参数</Button>
                </div>
              </div>
            ),
          } : {}),
        };
      }
      // 类型与渐变条固定在首行，编辑控件使用整宽次行。
      const fields = staticMaterialParts(fullLabel, material, commit, disabled);
      return { ...fields, sub: <FillPicker store={store} styles={styles} path={path}>{fields.sub}</FillPicker> };
    }
    if (path === 'unsung.strokes' || path === 'sung.strokes') {
      const sung = path === 'sung.strokes';
      const follow = sung ? v as StyleFollow<StyleStroke[]> : undefined;
      const layers = follow ? (follow.kind === 'set' ? follow.value : []) : v as StyleStroke[];
      return {
        ctl: follow ? (
          <Select
            label={fullLabel}
            labelPlacement="none"
            size="sm"
            value={follow.kind}
            options={[{ value: 'follow', label: '跟随未唱' }, { value: 'set', label: '自定义' }]}
            disabled={disabled}
            onChange={kind => commit(kind === 'follow' ? { kind } : { kind, value: selection.first.unsung.strokes })}
          />
        ) : (
          <span className="faint">{layers.length === 0 ? '无描边' : `共 ${layers.length} 层，由内到外`}</span>
        ),
        ...(follow?.kind !== 'follow' ? {
          sub: (
            <StrokeLayerList
              label={fullLabel}
              layers={layers}
              onOpenMaterial={onOpenMaterial}
              onChange={next => commit(sung ? { kind: 'set', value: next } : next)}
              disabled={disabled}
            />
          ),
        } : {}),
      };
    }
    if (pairedGradient) {
      return staticMaterialParts(fullLabel, v as StaticMaterial, commit, disabled);
    }
    if (path.endsWith('.color')) {
      const material = v as StaticMaterial;
      return { ctl: <ExpressionColorField label={fullLabel} compact disabled={disabled}
        color={material.kind === 'solid' ? material.color : value as StyleColor} expression={material.kind === 'expression' ? material.expression : null}
        onColor={color => commit({ kind: 'solid', color })} onExpression={source => commit({ kind: 'expression', expression: source })} /> };
    }
    if (path === 'horizontalAlignment' || path === 'wipe.highlight.blend') {
      return {
        ctl: (
          <Select
            label={fullLabel}
            labelPlacement="none"
            size="sm"
            value={v as string}
            options={OPTIONS[path].map(([opt, text]) => ({ value: opt, label: text }))}
            onChange={commit}
            disabled={disabled}
          />
        ),
      };
    }
    if (path === 'ruby.relativeScale' || path === 'ruby.gapPx') {
      const scale = path === 'ruby.relativeScale';
      return {
        ctl: (
          <Select
            label={fullLabel + '模式'}
            labelPlacement="none"
            size="sm"
            value={v === null ? 'lyrics' : 'custom'}
            options={[{ value: 'lyrics', label: '跟随注音自身' }, { value: 'custom', label: '自定义' }]}
            disabled={disabled}
            onChange={mode => commit(mode === 'lyrics' ? null : scale ? 0.5 : 2)}
          />
        ),
        ...(v !== null ? {
          sub: (
            <NumberField
              label={fullLabel}
              labelPlacement="none"
              size="sm"
              value={v as number}
              step={scale ? 0.01 : 1}
              suffix={scale ? '倍' : 'px'}
              {...(scale ? { greaterThan: 0 } : { min: 0 })}
              max={RUBY_VALUE_MAX}
              onCommit={commit}
              disabled={disabled}
            />
          ),
        } : {}),
      };
    }
    if (scalePercent) return {
      ctl: <NumberField label={fullLabel} labelPlacement="none" size="sm" suffix="%"
        value={Number(((v as number) * 100).toFixed(8))} greaterThan={0}
        onCommit={percent => commit(percent / 100)} disabled={disabled} />,
    };
    if (path === 'opacity' || path.endsWith('.opacity') || path === 'verticalCenterRatio') {
      if (scrub) return {
        ctl: <NumberField label={fullLabel} labelPlacement="none" size="sm" suffix="%"
          value={Number(((v as number) * 100).toFixed(8))} min={0} max={100}
          onCommit={percent => commit(percent / 100)} disabled={disabled} />,
      };
      return {
        ctl: (
          <InlineSlider
            label={fullLabel}
            min={0}
            max={1}
            step={0.01}
            value={v as number}
            format={n => Math.round(n * 100) + '%'}
            onCommit={commit}
            disabled={disabled}
          />
        ),
      };
    }
    return {
      ctl: <NumberField label={fullLabel} labelPlacement="none" size="sm" value={v as number} {...numericRange(path)} onCommit={commit} disabled={disabled} />,
    };
  };

  let parts: ControlParts;
  if (!editableLeaf) {
    const summaryText = mixed ? '混合'
      : pairedGradient && gradientValue ? describeValue(pairedGradient, gradientValue).text
      : value == null ? '关' : describeValue(path, value).text;
    parts = { ctl: <span className="faint">{summaryText}</span> };
  } else if (mixed && !modeField) {
    parts = { ctl: <MixedField value={effectiveValue} render={render} write={write} disabled={disabled} /> };
  } else {
    parts = render(effectiveValue, write);
  }

  return (
    <div className={cls('basic-property', local && 'overridden', parent && 'is-leaf')} data-property={path} tabIndex={-1}>
      <span className="basic-label" title={fullLabel + ' · ' + (mixed ? '所选目标的值不同' : local ? '本层有覆写' : '继承或默认值')}>
        {local && <i className="override-dot" aria-label="本层已覆写" />}
        <span>{displayLabel}</span>
      </span>
      <div className="basic-control">{parts.ctl}</div>
      <div className="basic-reset">
        {local && (
          <IconButton
            size="sm"
            icon="settings_backup_restore"
            label={`恢复继承：${fullLabel}`}
            tooltip={`移除本层的${fullLabel}设置`}
            isDisabled={!store.canRestoreStyles}
            onPress={() => { if (store.hasFreshStyles(styles)) void store.restoreStyles(restorePaths); }}
          />
        )}
      </div>
      {parts.sub && <div className="basic-sub">{parts.sub}</div>}
      {['sung.fill', 'unsung.fill', 'typography.fontSizePx', 'sung.strokes', 'unsung.strokes', 'wipe.featherRatio'].includes(path) &&
        <PropertyOrigin key={styles.revision} store={store} styles={styles} path={path} />}
    </div>
  );
}

function staticMaterialParts(label: string, material: StaticMaterial, commit: Writer, disabled: boolean): ControlParts {
  return {
    ctl: (
      <div className="basic-material-row">
        <Select
          label={`${label}类型`}
          labelPlacement="none"
          size="sm"
          className="basic-material-kind"
          value={material.kind === 'expression' ? 'solid' : material.kind}
          disabled={disabled}
          options={STATIC_MATERIAL_KINDS}
          onChange={kind => commit(kind === 'gradient' ? gradientFrom(solidFrom(material).color) : solidFrom(material))}
        />
        {material.kind === 'gradient' && <StaticMaterialValue label={label} material={material} onChange={commit} disabled={disabled} compact />}
      </div>
    ),
    sub: material.kind === 'gradient'
      ? <GradientFields gradient={material.gradient} onChange={gradient => commit({ kind: 'gradient', gradient })} disabled={disabled} />
      : <StaticMaterialValue label={label} material={material} onChange={commit} disabled={disabled} compact />,
  };
}

function numericRange(path: Path) {
  if (path === 'typography.fontWeight') return { integer: true, min: 100, max: 900 };
  if (path === 'scale') return { greaterThan: 0, step: 0.01 };
  if (path === 'typography.fontSizePx') return { greaterThan: 0 };
  if (path === 'wipe.featherRatio') return { min: 0, max: 2, step: 0.01, suffix: '×字号' };
  if (path === 'wipe.highlight.widthRatio') return { greaterThan: 0, max: 2, step: 0.01 };
  if (path.endsWith('angleDegrees')) return { suffix: '°' };
  return { suffix: 'px', ...(path === 'typography.letterSpacingPx' ? {} : { min: 0 }) };
}

/** 混合态复合属性（如多层描边）按选区首个有效值作为草稿起点，确认后整批提交。 */
function MixedField(props: { value: unknown; render: ValueEditor; write: Writer; disabled: boolean }) {
  const [draft, setDraft] = useMixedStyleDraft();
  if (!draft) {
    return (
      <Button variant="ghost" size="sm" isDisabled={props.disabled} onPress={() => setDraft({ value: props.value })}>
        混合 · 统一设置…
      </Button>
    );
  }
  const rendered = props.render(draft.value, value => setDraft({ value }));
  return (
    <div className="basic-mixed">
      <small className="faint">以选区内首个有效值开始编辑</small>
      {rendered.ctl}
      {rendered.sub}
      <div className="btnrow">
        <Button variant="tonal" size="sm" isDisabled={props.disabled} onPress={() => { props.write(draft.value); setDraft(null); }}>
          应用到全部目标
        </Button>
        <Button variant="text" size="sm" onPress={() => setDraft(null)}>取消</Button>
      </div>
    </div>
  );
}
