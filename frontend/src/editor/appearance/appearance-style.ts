import {
  STYLE_PROPERTY_PATHS, STYLE_COLOR_EXPRESSION_PATHS, TOKEN_TEMPLATE_PROPERTIES, COMPOSITE_TEMPLATE_PROPERTIES,
  type CanonicalStyle, type ResolvedStyleQuery, type StyleChange, type StylePropertyPath, type StyleWirePropertyPath,
  type StyleTarget, type TemplateKind, type TemplateEffectRecipe, type FullTemplateDefinition,
  type ProjectResolvedStyleResponse, type EffectPackageReference, type ProjectPresetRecipe,
} from '../../protocol';
import type { AppearanceTarget } from '../model/appearance-targets';
import { styleMaterials, referenceKey } from '../model/full-template';
import { deepEqual } from '../model/json-text';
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
    if (entries.some(entry => !deepEqual(value, propertyValue(entry.style, property)))) mixed.add(property);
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
