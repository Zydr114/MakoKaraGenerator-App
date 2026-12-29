import { TOKEN_TEMPLATE_PROPERTIES, type PresetApplication, type ProjectPresetRecipe } from '../../protocol';
import type { CanonicalStyle, EffectPackageSchema, PackageMaterial, ProjectResolvedStyleResponse, ResolvedStyleContext, StyleChange, StyleMaterial } from '../../protocol';
import { PROJECT_TARGET, targetKey, type AppearanceTarget } from '../model/appearance-targets';
import { parseObjectEntries, sameJsonValue } from '../model/json-text';
import type { ApplicationIndex } from '../model/preset-applications';

type MaterialProperty = 'unsung.fill' | 'sung.fill' | 'unsung.strokes' | 'sung.strokes';

export interface MaterialSlot {
  property: MaterialProperty;
  material: PackageMaterial;
  layer?: number;
  label: string;
}

export function packageMaterialSlots(style: CanonicalStyle, textBlock = false) {
  const slots: MaterialSlot[] = [];
  function add(property: MaterialProperty, material: StyleMaterial | undefined, label: string, layer?: number) {
    if (material?.kind === 'package') slots.push({ property, material, label, ...(layer === undefined ? {} : { layer }) });
  }
  add('unsung.fill', style.unsung.fill, '未唱填充');
  if (!textBlock) add('sung.fill', style.sung.fill, '已唱填充');
  style.unsung.strokes.forEach((stroke, layer) => add('unsung.strokes', stroke.material, layer === 0 ? '未唱描边' : `未唱描边第 ${layer + 1} 层`, layer));
  if (textBlock) return { slots, sungFollows: false };
  const sung = style.sung.strokes;
  if (sung.kind === 'set') sung.value.forEach((stroke, layer) => add('sung.strokes', stroke.material, layer === 0 ? '已唱描边' : `已唱描边第 ${layer + 1} 层`, layer));
  return { slots, sungFollows: sung.kind === 'follow' && style.unsung.strokes.some(stroke => stroke.material.kind === 'package') };
}

export function materialParameterChange({ definition }: Pick<ProjectResolvedStyleResponse, 'definition'>, slot: MaterialSlot, parametersJson: string): StyleChange {
  const { property } = slot;
  const material = { ...slot.material, parametersJson };
  if (property === 'unsung.fill' || property === 'sung.fill') return { property, value: material };
  const strokes = property === 'unsung.strokes' ? definition.unsung.strokes : definition.sung.strokes;
  if (!Array.isArray(strokes) && strokes.kind === 'follow') throw new Error('已唱描边跟随未唱。');
  const layers = Array.isArray(strokes) ? strokes : strokes.value;
  const index = slot.layer ?? 0;
  if (!layers[index]) throw new Error(`描边层 ${index + 1} 已不存在。`);
  const value = layers.map((stroke, layer) => layer === index ? { ...stroke, material } : stroke);
  return { property, value: property === 'sung.strokes' ? { kind: 'set', value } : value };
}

export function recipeEffectiveSchema(pkg: EffectPackageSchema, snapshotParametersJson: string): EffectPackageSchema {
  const defaults = parseObjectEntries(snapshotParametersJson);
  return { ...pkg, parameters: pkg.parameters.map(parameter => {
    const raw = defaults.get(parameter.id);
    return raw === undefined ? parameter : { ...parameter, defaultValueJson: raw };
  }) };
}

/** ParameterFields 每次只提交一个键，数值保留 JSON 原文。 */
export function changedParameter(previous: string, next: string) {
  const before = parseObjectEntries(previous);
  const after = parseObjectEntries(next);
  for (const [id, raw] of after) {
    const old = before.get(id);
    if (old === undefined || !sameJsonValue(old, raw)) return { id, raw };
  }
  for (const id of before.keys()) if (!after.has(id)) return { id, raw: undefined };
  return undefined;
}

export function inheritedEffectApplications(target: AppearanceTarget, index: ApplicationIndex, context: ResolvedStyleContext) {
  if (target.kind === 'project') return [];
  const sources: AppearanceTarget[] = [PROJECT_TARGET];
  if (context.branchId && target.kind !== 'branch') sources.push({ kind: 'branch', branchId: context.branchId });
  for (const nodeId of context.nodePath) {
    if (nodeId !== context.textNodeId && !(target.kind === 'node' && nodeId === target.nodeId)) {
      sources.push({ kind: 'node', nodeId, includeDescendants: true });
    }
  }
  if (target.kind === 'line' || target.kind === 'token') {
    if (context.clipId) sources.push({ kind: 'clip', branchId: target.branchId, clipId: context.clipId });
    if (target.kind === 'token') sources.push({ kind: 'line', branchId: target.branchId, lineId: target.lineId });
  }
  return sources.flatMap(source => (index.byTarget.get(targetKey(source)) ?? [])
    .filter(app => app.snapshot.hasEffectRecipes && (source.kind !== 'node' || app.target.includeDescendants))
    .map(app => ({ source, app })));
}

/** 快照指定启用但后端没有为当前节点生成实例。过渡帧没有可见输出不影响此状态。 */
export function recipeUnavailable(app: PresetApplication, recipe: ProjectPresetRecipe) {
  return app.target.kind === 'node' && app.enabled && (recipe.overrideEnabled ?? recipe.snapshotEnabled) && !recipe.effectiveEnabled;
}

/** 整个分配优先，配方是否有效取后端计算结果。此处没有逐帧可见性数据。 */
export function recipeState(app: PresetApplication, recipe: ProjectPresetRecipe) {
  if (recipeUnavailable(app, recipe)) return '已保留，当前文本块不支持';
  if (!app.enabled && (recipe.overrideEnabled ?? recipe.snapshotEnabled)) return '随模板停用';
  if (recipe.effectiveEnabled) return recipe.overrideEnabled === true ? '单独启用' : '已启用';
  return recipe.overrideEnabled === false ? '单独停用' : '默认停用';
}

/** 复制的是完整分配。仅阻止从快照即可确定的不兼容，实际绑定成员仍由后端验证。 */
export function effectForkBlock(target: AppearanceTarget, app: PresetApplication, recipes: ProjectPresetRecipe[]) {
  if (target.kind !== 'token') return;
  if (recipes.some(recipe => recipe.target === 'line')) return '包含整行效果，不能复制到单个字词。';
  if (app.snapshot.properties.some(property => !TOKEN_TEMPLATE_PROPERTIES.includes(property))) {
    return '模板含有单个字词不支持的样式，不能复制到这里。';
  }
}
