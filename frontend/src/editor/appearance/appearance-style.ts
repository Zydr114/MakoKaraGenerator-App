import {
  STYLE_PROPERTY_PATHS, STYLE_COLOR_EXPRESSION_PATHS, TOKEN_TEMPLATE_PROPERTIES, COMPOSITE_TEMPLATE_PROPERTIES,
  type CanonicalStyle, type ResolvedStyleQuery, type StyleChange, type StylePropertyPath, type StyleWirePropertyPath,
  type StyleMaterial, type StyleColor, type StyleColorExpressionPath, type StyleGlow, type StyleGradient, type StyleWipeHighlight, type StyleShadow, type StyleTarget, type TemplateKind, type TemplateEffectRecipe, type FullTemplateDefinition,
  type ProjectResolvedStyleResponse, type EffectPackageReference, type ProjectPresetRecipe,
} from '../../protocol';
import type { AppearanceTarget } from '../model/appearance-targets';
import { styleMaterials, referenceKey } from '../model/full-template';
import { deepEqual } from '../model/json-text';
import { materialCss, materialText, followValue } from '../model/style-text';
import { describeValue } from '../model/style-overrides';

export function styleTarget(target: AppearanceTarget): StyleTarget {
  return target.kind === 'node' ? { kind: 'node', nodeId: target.nodeId } : target;
}

export function resolvedQuery(target: StyleTarget): ResolvedStyleQuery {
  if (target.kind === 'line' || target.kind === 'token') {
    return { branchId: target.branchId, lineId: target.lineId, ...(target.kind === 'token' ? { tokenId: target.tokenId } : {}) };
  }
  switch (target.kind) {
    case 'project': return { targetKind: 'project' };
    case 'branch': return { targetKind: 'branch', branchId: target.branchId };
    case 'node': return { targetKind: 'node', nodeId: target.nodeId };
    case 'clip': return { targetKind: 'clip', branchId: target.branchId, clipId: target.clipId };
  }
}

export interface BasicGroup {
  id: string;
  label: string;
  properties: readonly StylePropertyPath[];
  summary: readonly StylePropertyPath[];
}

function group(id: string, label: string, roots: readonly string[], summary: StylePropertyPath[]): BasicGroup {
  return { id, label, summary, properties: STYLE_PROPERTY_PATHS.filter(p => roots.some(root => p === root || p.startsWith(root + '.'))) };
}

export const BASIC_GROUPS = [
  group('text', '文字', ['typography'], ['typography.fontFamilyName', 'typography.fontSizePx']),
  group('fill', '填充', ['unsung.fill', 'sung.fill'], ['unsung.fill', 'sung.fill']),
  group('strokes', '描边', ['unsung.strokes', 'sung.strokes'], ['unsung.strokes', 'sung.strokes']),
  group('shadow', '阴影', ['unsung.shadow', 'sung.shadow'], ['unsung.shadow', 'sung.shadow']),
  group('glow', '辉光', ['unsung.glow', 'sung.glow'], ['unsung.glow', 'sung.glow']),
  group('wipe', '擦除与高亮', ['wipe'], ['wipe.featherRatio', 'wipe.highlight']),
  group('ruby', '注音', ['ruby'], ['ruby.relativeScale', 'ruby.gapPx']),
  group('position', '位置与整体', ['opacity', 'scale', 'horizontalAlignment', 'verticalCenterRatio'], ['opacity', 'scale']),
];

export function groupsForTarget(kind: StyleTarget['kind']): BasicGroup[] {
  if (kind !== 'token') return BASIC_GROUPS;
  const allowed = (p: StylePropertyPath) => TOKEN_TEMPLATE_PROPERTIES.includes(p);
  return BASIC_GROUPS.map(g => ({ ...g, properties: g.properties.filter(allowed), summary: g.summary.filter(allowed) }))
    .filter(g => g.properties.length > 0);
}

export function propertyValue(style: CanonicalStyle, property: StyleWirePropertyPath): unknown {
  const keys = property.split('.');
  const [side, field, leaf] = keys;
  if (leaf && side === 'sung' && (field === 'shadow' || field === 'glow')) {
    const sung = style.sung[field];
    const value = sung.kind === 'follow' ? style.unsung[field] : sung.value;
    return (value as Record<string, unknown> | null)?.[leaf];
  }
  let value: unknown = style;
  for (const key of keys) value = (value as Record<string, unknown> | null)?.[key];
  return value;
}

export function colorExpressionPath(property: StyleWirePropertyPath): StyleColorExpressionPath | undefined {
  return STYLE_COLOR_EXPRESSION_PATHS.find(p => p === property + 'Expression');
}

function dynamicMaterial(material: StyleMaterial) {
  return material.kind === 'expression' || (material.kind === 'gradient' && material.gradient.stopsExpression != null);
}

/** 单行读取的静态继承树保留原式；渲染投影提供模板分配及实际槽位带来的其余值。 */
export function editableStyle(raw: CanonicalStyle, projection: ProjectResolvedStyleResponse, definitions: ReadonlyMap<string, CanonicalStyle | undefined>): CanonicalStyle {
  const resolved = projection.style;
  const sources = new Map(projection.sources.map(s => [s.property, s.sourcePath]));
  const definition = (property: StylePropertyPath) => {
    const path = sources.get(property);
    // 快照在库中已失效时保留后端给出的最终值，避免误取底层工程表达式。
    return path && definitions.has(path) ? definitions.get(path) ?? resolved : raw;
  };
  const fill = (side: 'unsung' | 'sung') => {
    const material = definition(`${side}.fill`)[side].fill;
    return dynamicMaterial(material) ? material : resolved[side].fill;
  };
  const layers = (side: 'unsung' | 'sung', final: CanonicalStyle['unsung']['strokes']) => {
    const style = definition(`${side}.strokes`);
    const original = side === 'unsung' ? style.unsung.strokes : followValue(style.sung.strokes, style.unsung.strokes);
    return original.some(l => dynamicMaterial(l.material)) ? original : final;
  };
  function color<T extends StyleGlow | StyleShadow | StyleWipeHighlight>(path: StylePropertyPath, final: T | null): T | null {
    const source = definition(path);
    const expressionPath = colorExpressionPath(path);
    const expression = expressionPath && propertyValue(source, expressionPath);
    return final && typeof expression === 'string'
      ? { ...final, color: propertyValue(source, path) as StyleColor, colorExpression: expression } : final;
  }
  const shadow = (side: 'unsung' | 'sung', final: StyleShadow | null) => {
    const path = `${side}.shadow.gradient` as const;
    const gradient = propertyValue(definition(path), path) as StyleGradient | null | undefined;
    if (final && gradient?.stopsExpression) {
      const colorPath = `${side}.shadow.color` as const;
      const baseColor = propertyValue(definition(colorPath), colorPath) as StyleColor | undefined;
      return { ...final, gradient, color: baseColor ?? final.color };
    }
    return color(`${side}.shadow.color`, final);
  };
  const { unsung, sung, wipe } = resolved;
  return { ...resolved,
    unsung: { fill: fill('unsung'), strokes: layers('unsung', unsung.strokes), shadow: shadow('unsung', unsung.shadow), glow: color('unsung.glow.color', unsung.glow) },
    sung: { fill: fill('sung'),
      strokes: sung.strokes.kind === 'set' ? { kind: 'set', value: layers('sung', sung.strokes.value) } : sung.strokes,
      shadow: sung.shadow.kind === 'set' ? { kind: 'set', value: shadow('sung', sung.shadow.value) } : sung.shadow,
      glow: sung.glow.kind === 'set' ? { kind: 'set', value: color('sung.glow.color', sung.glow.value) } : sung.glow },
    wipe: { ...wipe, highlight: color('wipe.highlight.color', wipe.highlight) } };
}

interface SummaryPaint {
  property: StylePropertyPath;
  label: string;
  material: StyleMaterial;
  layer?: number;
}

function groupPaints(style: CanonicalStyle, group: string): SummaryPaint[] {
  const effect = (value: StyleGlow | StyleShadow | StyleWipeHighlight | null,
    property: 'unsung.glow' | 'sung.glow' | 'unsung.shadow' | 'sung.shadow' | 'wipe.highlight', label: string): SummaryPaint[] => {
    if (!value) return [];
    if ('gradient' in value && value.gradient) return [{ property: property + '.gradient' as StylePropertyPath,
      label, material: { kind: 'gradient', gradient: value.gradient } }];
    return [{ property: `${property}.color`, label, material: value.colorExpression
      ? { kind: 'expression', expression: value.colorExpression } : { kind: 'solid', color: value.color } }];
  };
  switch (group) {
    case 'fill': return [{ property: 'unsung.fill', label: '未唱', material: style.unsung.fill }, { property: 'sung.fill', label: '已唱', material: style.sung.fill }];
    case 'strokes': return [
      ...style.unsung.strokes.map((s, layer) => ({ property: 'unsung.strokes' as const, label: '未唱', layer, material: s.material })),
      ...followValue(style.sung.strokes, style.unsung.strokes).map((s, layer) => ({ property: 'sung.strokes' as const, label: '已唱', layer, material: s.material })),
    ];
    case 'shadow': case 'glow': return [...effect(style.unsung[group], `unsung.${group}`, '未唱'),
      ...effect(followValue(style.sung[group], style.unsung[group]), `sung.${group}`, '已唱')];
    case 'wipe': return effect(style.wipe.highlight, 'wipe.highlight', '高亮');
    default: return [];
  }
}

export function expressionSwatches(group: string, raw: CanonicalStyle, resolved: ProjectResolvedStyleResponse) {
  const definitions = groupPaints(raw, group);
  return groupPaints(resolved.style, group).map(({ label, material, property, layer }) => {
    // 单色色标折叠后，阴影的求值槽从 gradient 变成 color；用效果根路径关联。
    const slot = (p: string) => p.replace(/\.shadow\.(color|gradient)$/, '.shadow');
    const original = definitions.find(p => slot(p.property) === slot(property) && p.layer === layer);
    const knownExpression = original && dynamicMaterial(original.material);
    return { label, expression: knownExpression ? materialText(original.material) : undefined, background: materialCss(material),
      title: [label, layer === undefined ? '' : `第 ${layer + 1} 层`, materialText(material)].filter(Boolean).join(' · ') };
  });
}

export interface StyleSelection {
  first: CanonicalStyle;
  /** 首个目标关闭效果时，保留选区中首个有值的分量，作为批量编辑的起点。 */
  leafSamples: ReadonlyMap<StylePropertyPath, unknown>;
  mixed: ReadonlySet<StyleWirePropertyPath>;
  local: ReadonlySet<StylePropertyPath>;
  /** 开关模式单独比较，例如模糊半径不同的两个阴影仍可共同显示“开”。 */
  mixedModes: ReadonlySet<StylePropertyPath>;
}

export function effectMode(value: unknown): 'follow' | 'off' | 'custom' {
  if (typeof value === 'object' && value && 'kind' in value) {
    if (value.kind === 'follow') return 'follow';
    if (value.kind === 'set' && 'value' in value) value = value.value;
  }
  return value == null ? 'off' : 'custom';
}

export function unwrapCustomEffect(value: unknown): unknown {
  if (value && typeof value === 'object' && 'kind' in value) {
    if (value.kind !== 'set' || !('value' in value)) return undefined;
    value = value.value;
  }
  return value ?? undefined;
}

export function summarizeStyles(entries: readonly { style: CanonicalStyle; local: StyleChange[] }[]): StyleSelection {
  const first = entries[0]!.style;
  const leafSamples = new Map<StylePropertyPath, unknown>();
  const mixed = new Set<StyleWirePropertyPath>();
  const mixedModes = new Set<StylePropertyPath>();
  // The existing restore action uses the persistent color path for either wire spelling.
  const local = new Set(entries.flatMap(e => e.local.map(({ property }) =>
    property.replace(/\.colorExpression$/, '.color') as StylePropertyPath)));
  for (const property of STYLE_COLOR_EXPRESSION_PATHS) {
    const value = propertyValue(first, property);
    if (entries.some(entry => !deepEqual(value ?? null, propertyValue(entry.style, property) ?? null))) {
      mixed.add(property);
      mixed.add(property.replace(/Expression$/, '') as StylePropertyPath);
    }
  }
  for (const property of STYLE_PROPERTY_PATHS) {
    const firstValue = propertyValue(first, property);
    for (let i = 1; i < entries.length; i++) {
      const value = propertyValue(entries[i]!.style, property);
      if (firstValue === undefined && value !== undefined && !leafSamples.has(property)) leafSamples.set(property, value);
      else if (effectMode(firstValue) !== 'custom' && effectMode(value) === 'custom' && !leafSamples.has(property)) leafSamples.set(property, value);
      if (!deepEqual(value, firstValue)) mixed.add(property);
      if (effectMode(value) !== effectMode(firstValue)) mixedModes.add(property);
    }
  }
  return { first, leafSamples, mixed, mixedModes, local };
}

function shortSummaryValue(property: StylePropertyPath, value: unknown): string {
  if (property === 'unsung.strokes' || property === 'sung.strokes') {
    if (value && typeof value === 'object' && 'kind' in value) {
      if ((value as { kind: string }).kind === 'follow') return '跟随未唱';
      value = 'value' in value ? value.value : [];
    }
    const layers = Array.isArray(value) ? value : [];
    if (layers.length === 0) return '关';
    if (layers.length === 1) return `${(layers[0] as { widthPx: number }).widthPx}px`;
    return `${layers.length} 层`;
  }
  if (property === 'unsung.shadow' || property === 'sung.shadow' || property === 'unsung.glow' || property === 'sung.glow') {
    const mode = effectMode(value);
    if (mode === 'follow') return '跟随未唱';
    if (mode === 'off') return '关';
    const spec = value && typeof value === 'object' && 'value' in value ? (value as { value: Record<string, unknown> | null }).value : value as Record<string, unknown> | null;
    if (spec && 'gradient' in spec && spec.gradient) return '渐变';
    return property.startsWith('sung.') ? '自定义' : '开';
  }
  if (property === 'wipe.highlight') {
    return value ? '高亮开' : '高亮关';
  }
  if (property === 'unsung.fill' || property === 'sung.fill') {
    const m = value as { kind?: string } | null;
    if (m?.kind === 'gradient') return '渐变';
    if (m?.kind === 'package') return '包材质';
  }
  return describeValue(property, value).text;
}

export function groupSummary(g: BasicGroup, selection: StyleSelection) {
  const count = g.properties.filter(p => selection.local.has(p)).length;
  const text = g.properties.some(p => selection.mixed.has(p)) ? '混合' : g.summary.map(p => {
    const prefix = p.startsWith('unsung.') ? '未唱 ' : p.startsWith('sung.') ? '已唱 ' : '';
    return prefix + shortSummaryValue(p, propertyValue(selection.first, p));
  }).join(' · ');
  return { text, count };
}

/** Whole shadow/glow/highlight resets also clear local leaves. The command rejects parent + leaf. */
export function wholeProperties(properties: readonly StylePropertyPath[]): StylePropertyPath[] {
  return [...new Set(properties)].filter(p => !properties.some(parent => p.startsWith(parent + '.')));
}

export function appearanceTemplate(
  name: string, kind: TemplateKind, resolved: ProjectResolvedStyleResponse, effectRecipes: TemplateEffectRecipe[],
): FullTemplateDefinition {
  const { projectSessionId, projectRevision, style } = resolved;
  const references = new Map<string, EffectPackageReference>();
  const add = (packageId: string, packageRevision: string) => {
    const reference = { kind: 'project' as const, projectSessionId, projectRevision, packageId, packageRevision };
    references.set(referenceKey(reference), reference);
  };
  for (const material of styleMaterials(style)) if (material.kind === 'package') add(material.packageId, material.revision);
  for (const recipe of effectRecipes) add(recipe.packageId, recipe.revision);
  const paths = kind === 'token' ? TOKEN_TEMPLATE_PROPERTIES : kind === 'composite' ? COMPOSITE_TEMPLATE_PROPERTIES : STYLE_PROPERTY_PATHS;
  return { name, kind, style, properties: wholeProperties(paths), effectRecipes, packages: [...references.values()] };
}


/** 完整配方来自同一模板快照，启停及参数取工程修订上的有效值。 */
export function effectiveRecipes(snapshot: readonly TemplateEffectRecipe[], project: readonly ProjectPresetRecipe[]): TemplateEffectRecipe[] {
  const effective = new Map(project.map(recipe => [recipe.recipeId, recipe]));
  if (snapshot.length !== project.length) throw new Error('工程配方数量与模板快照不一致。');
  return snapshot.map(recipe => {
    const item = effective.get(recipe.recipeId);
    if (!item || item.packageId !== recipe.packageId || item.revision !== recipe.revision || item.exportId !== recipe.exportId) {
      throw new Error('工程配方与模板快照不一致。');
    }
    return { ...recipe, enabled: item.effectiveEnabled, parametersJson: item.effectiveParametersJson };
  });
}
