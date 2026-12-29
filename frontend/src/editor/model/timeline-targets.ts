import {
  clipTarget, lineTarget, pickTarget, rangeTargets, targetKey, tokenTarget, type AppearanceTarget,
} from './appearance-targets';
import type { EditorLine } from './lyrics';
import { clipsOf, type OrchestrationModel } from './orchestration';

interface TimelineSelection {
  targets: readonly AppearanceTarget[];
  anchor?: string | undefined;
}

/** 波形同时展示不同来源。修饰键不能把另一来源的选区带入一次样式修改。 */
export function pickTimelineTargets(
  current: TimelineSelection, target: AppearanceTarget, options: { additive: boolean; extend?: boolean },
  lines: readonly EditorLine[], model: OrchestrationModel | undefined, limit: number,
): TimelineSelection {
  const sameSource = 'branchId' in target && current.targets.every(t =>
    'branchId' in t && t.branchId === target.branchId && t.kind === target.kind);
  if (!options.extend || !sameSource) {
    return { targets: pickTarget(current.targets, target, options.additive && sameSource, limit) };
  }
  const siblings = target.kind === 'line' ? lines.map(lineTarget)
    : target.kind === 'clip' ? clipsOf(model?.programByBranch.get(target.branchId), lines).map(c => clipTarget(target.branchId, c.id))
    : target.kind === 'token' ? lines.flatMap(l => l.tokens.map(k => tokenTarget(l, k.id))) : [];
  const targets = rangeTargets<AppearanceTarget>(siblings, current.anchor, target, limit);
  return { targets, anchor: targets.some(t => targetKey(t) === current.anchor) ? current.anchor : undefined };
}

export function boxTimelineTargets(
  current: TimelineSelection, branchId: string, ids: readonly string[], additive: boolean, limit: number,
): TimelineSelection {
  const previous = additive ? current.targets.filter(t => t.kind === 'line' && t.branchId === branchId) : [];
  const keys = new Set(previous.map(targetKey));
  const extra = ids.map(lineId => ({ kind: 'line', branchId, lineId } as const)).filter(t => !keys.has(targetKey(t)));
  const targets = [...previous, ...extra].slice(0, limit);
  return { targets, anchor: current.anchor && keys.has(current.anchor) ? current.anchor : undefined };
}
