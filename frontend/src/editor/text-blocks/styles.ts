import type { CanonicalStyle, StyleChange, StylePropertyPath } from '../../protocol';
import { deepEqual } from '../model/json-text';
import { EFFECT_BASIS } from '../model/template-groups';

/** 使用外观页的规范样式。文本块只使用单态属性，不引入演唱状态或布局字段。 */
export type TextBlockStyle = Pick<CanonicalStyle, 'typography' | 'unsung' | 'opacity'>;

/** 从读模型的真实基线逐层叠加块、行、片段的手动值。 */
export function resolveStyle(parent: TextBlockStyle, changes: readonly StyleChange[]): TextBlockStyle {
  const { typography, unsung, opacity } = parent;
  const result = { typography: { ...typography }, unsung: { ...unsung }, opacity };
  for (const { property, value } of changes) {
    const [root, key, leaf] = property.split('.');
    if (root === 'typography' && key) Object.assign(result.typography, { [key]: value });
    if (root === 'unsung' && key) {
      if (leaf && (key === 'shadow' || key === 'glow')) {
        const basis = result.unsung[key] ?? EFFECT_BASIS[key];
        Object.assign(result.unsung, { [key]: { ...basis, [leaf]: value } });
      } else Object.assign(result.unsung, { [key]: value });
    }
    if (root === 'opacity') result.opacity = Number(value);
  }
  return result;
}

/** 替换整项或显式关闭效果时，一并清理此前的叶属性。 */
export function mergeStyle(current: StyleChange[], patch: StyleChange[]): StyleChange[] {
  return current.filter(item => !patch.some(p => p.property === item.property || item.property.startsWith(p.property + '.'))).concat(patch);
}

/** 保留已显式设置的整项。微调继承的效果时只覆盖变化的叶，模板的其他参数仍可更新。 */
export function patchStyle(current: StyleChange[], before: TextBlockStyle, next: TextBlockStyle): StyleChange[] {
  const changes: StyleChange[] = [];
  const diff = (root: string, from: object, to: object) => {
    for (const [key, value] of Object.entries(to)) {
      if (!deepEqual(Reflect.get(from, key), value)) changes.push({ property: (root + '.' + key) as StylePropertyPath, value });
    }
  };
  diff('typography', before.typography, next.typography);
  for (const key of ['fill', 'strokes', 'shadow', 'glow'] as const) {
    const property = `unsung.${key}` as const;
    const from = before.unsung[key], to = next.unsung[key];
    if (deepEqual(from, to)) continue;
    if ((key === 'shadow' || key === 'glow') && from && to && !current.some(change => change.property === property)) {
      diff(property, from, to);
    } else changes.push({ property, value: to });
  }
  if (before.opacity !== next.opacity) changes.push({ property: 'opacity', value: next.opacity });
  return mergeStyle(current, changes);
}
