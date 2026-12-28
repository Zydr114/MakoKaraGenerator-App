import type { FullTemplateDefinition, FullTemplateMaterial, StaticMaterial, StyleChange, StylePropertyPath } from '../../protocol';
import type { StaticTextStyle } from '../appearance/CountdownAppearanceEditor';
import { DEFAULT_SCENE_TEXT_APPEARANCE } from '../model/style-overrides';
import { DEFAULT_GLOW, DEFAULT_SHADOW } from '../model/template-groups';

/** 与 Core LyricStyle.Default 一致。新建块另有自己的亮色覆写。 */
export const SYSTEM_STYLE: StaticTextStyle = {
  typography: { ...DEFAULT_SCENE_TEXT_APPEARANCE.typography, fontSizePx: 72 },
  pending: { ...DEFAULT_SCENE_TEXT_APPEARANCE.pending, fill: { kind: 'solid', color: { red: 74, green: 80, blue: 96, alpha: 255 } } },
  opacity: 1,
};

export function resolveStyle(parent: StaticTextStyle, changes: readonly StyleChange[]): StaticTextStyle {
  const result = { typography: { ...parent.typography }, pending: { ...parent.pending }, opacity: parent.opacity };
  for (const { property, value } of changes) {
    if (property.startsWith('typography.')) Object.assign(result.typography, { [property.slice(11)]: value });
    if (property.startsWith('unsung.')) Object.assign(result.pending, { [property.slice(7)]: value });
    if (property === 'opacity') result.opacity = Number(value);
  }
  return result;
}

function entries(style: StaticTextStyle): StyleChange[] {
  return [
    ...Object.entries(style.typography).map(([key, value]) => ({ property: ('typography.' + key) as StylePropertyPath, value })),
    ...Object.entries(style.pending).map(([key, value]) => ({ property: ('unsung.' + key) as StylePropertyPath, value })),
    { property: 'opacity', value: style.opacity },
  ];
}

/** 只替换触及的属性。调整字重时不冻结从上层继承的字体、字号或填充。 */
export function mergeStyle(current: StyleChange[], patch: StyleChange[]): StyleChange[] {
  const touched = new Set(patch.map(change => change.property));
  return current.filter(change => !touched.has(change.property)).concat(patch);
}

export function patchStyle(current: StyleChange[], before: StaticTextStyle, next: StaticTextStyle): StyleChange[] {
  const prior = new Map(entries(before).map(({ property, value }) => [property, value]));
  return mergeStyle(current, entries(next).filter(({ property, value }) => !Object.is(prior.get(property), value)));
}

function isStatic(material: FullTemplateMaterial): material is StaticMaterial {
  return material.kind === 'solid' || (material.kind === 'gradient' && material.gradient.stopsExpression == null);
}

/** 仅复制模板勾选的静态属性。局部阴影/辉光在当前外观上合成，不引入包和表达式。 */
export function templateStyle(template: FullTemplateDefinition, base: StaticTextStyle): StyleChange[] {
  const { style, properties } = template;
  const { fill, strokes, shadow, glow } = style.unsung;
  const changes = entries({ typography: style.typography, pending: base.pending, opacity: style.opacity })
    .filter(item => !item.property.startsWith('unsung.') && properties.some(property => property === item.property));
  if (properties.includes('unsung.fill') && isStatic(fill)) changes.push({ property: 'unsung.fill', value: fill });
  if (properties.includes('unsung.strokes') && strokes.every(stroke => isStatic(stroke.material))) {
    changes.push({ property: 'unsung.strokes', value: strokes });
  }
  for (const key of ['shadow', 'glow'] as const) {
    const property = ('unsung.' + key) as 'unsung.shadow' | 'unsung.glow';
    const source = key === 'shadow' ? shadow : glow;
    if (properties.includes(property)) {
      if (source?.colorExpression == null && (key !== 'shadow' || shadow?.gradient?.stopsExpression == null)) {
        changes.push({ property, value: source });
      }
    } else if (source) {
      const patch = Object.entries(source).filter(([leaf]) =>
        properties.some(p => p === property + '.' + leaf)
        && !(leaf === 'color' && source.colorExpression != null)
        && !(leaf === 'gradient' && shadow?.gradient?.stopsExpression != null));
      if (patch.length) changes.push({
        property,
        value: { ...(base.pending[key] ?? (key === 'shadow' ? DEFAULT_SHADOW : DEFAULT_GLOW)), ...Object.fromEntries(patch) },
      });
    }
  }
  return changes;
}
