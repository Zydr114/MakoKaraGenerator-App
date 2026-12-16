import type { CanonicalStyle, EffectPackageSchema, PackageMaterial, ProjectResolvedStyleResponse, ResolvedStyleContext, StyleChange, StyleMaterial } from '../../protocol';
import { PROJECT_TARGET, targetKey, type AppearanceTarget } from '../model/appearance-targets';
import { parseObjectEntries, sameJsonValue } from '../model/json-text';
import type { ApplicationIndex } from '../model/preset-applications';

type MaterialProperty = 'unsung.fill' | 'sung.fill' | 'unsung.strokes' | 'sung.strokes';

export interface MaterialSlot {
  property: MaterialProperty;
  material: PackageMaterial;
}

export function packageMaterialSlots(style: CanonicalStyle) {
  const slots: MaterialSlot[] = [];
  function add(property: MaterialProperty, material: StyleMaterial | undefined) {
    if (material?.kind === 'package') slots.push({ property, material });
  }
  add('unsung.fill', style.unsung.fill);
  add('sung.fill', style.sung.fill);
  add('unsung.strokes', style.unsung.strokes[0]?.material);
  const sung = style.sung.strokes;
  if (sung.kind === 'set') add('sung.strokes', sung.value[0]?.material);
  return { slots, sungFollows: sung.kind === 'follow' && style.unsung.strokes[0]?.material.kind === 'package' };
}

export function materialParameterChange({ definition }: Pick<ProjectResolvedStyleResponse, 'definition'>, slot: MaterialSlot, parametersJson: string): StyleChange {
  const { property } = slot;
  const material = { ...slot.material, parametersJson };
  if (property === 'unsung.fill' || property === 'sung.fill') return { property, value: material };
  const strokes = property === 'unsung.strokes' ? definition.unsung.strokes : definition.sung.strokes;
  if (!Array.isArray(strokes) && strokes.kind === 'follow') throw new Error('已唱描边跟随未唱。');
  const layers = Array.isArray(strokes) ? strokes : strokes.value;
  const value = [{ ...layers[0]!, material }, ...layers.slice(1)];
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
  const sources: AppearanceTarget[] = [];
  if (target.kind !== 'project') sources.push(PROJECT_TARGET);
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
