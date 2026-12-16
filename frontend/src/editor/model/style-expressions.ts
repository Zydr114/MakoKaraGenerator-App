import type { PerformerDto, StyleColor } from '../../protocol';
import { formatColor, parseColor } from './settings';

export const DEFAULT_PERFORMER_COLORS: readonly StyleColor[] = [
  { red: 255, green: 102, blue: 170, alpha: 255 },
  { red: 76, green: 141, blue: 255, alpha: 255 },
  { red: 61, green: 220, blue: 151, alpha: 255 },
];

type Preset<K extends string> = { kind: K; fallback: StyleColor } | { kind: 'custom' };

function fallback(hex?: string): StyleColor | undefined {
  if (!hex) return undefined;
  const parsed = parseColor(hex.length === 4 ? [...hex].map(c => c + c).join('') : hex);
  return parsed.ok ? parsed.value : undefined;
}

export function detectColorPreset(expression: string): Preset<'performer'> {
  const color = fallback(/^\s*performer\.color\s*\?\?\s*#([\da-fA-F]+)\s*$/.exec(expression)?.[1]);
  return color ? { kind: 'performer', fallback: color } : { kind: 'custom' };
}

function rgbaLiteral(color: StyleColor): string {
  return (formatColor(color) + (color.alpha === 255 ? 'ff' : '')).toUpperCase();
}

export function buildPerformerColorExpression(color: StyleColor): string {
  return 'performer.color ?? ' + rgbaLiteral(color);
}

export function detectStopsPreset(expression: string): Preset<'hard' | 'soft'> {
  const match = /^\s*(hard|soft)Stops\s*\(\s*performer\.colors\s*\?\?\s*\[\s*#([\da-fA-F]+)\s*\]\s*\)\s*$/.exec(expression);
  const color = fallback(match?.[2]);
  return color ? { kind: match![1] === 'hard' ? 'hard' : 'soft', fallback: color } : { kind: 'custom' };
}

export function buildPerformerStopsExpression(kind: 'hard' | 'soft', color: StyleColor): string {
  return kind + 'Stops(performer.colors ?? [' + rgbaLiteral(color) + '])';
}

export interface ExpressionPreviewScenario {
  label: string;
  colors: StyleColor[];
}

export function buildExpressionPreviewScenarios(performers?: readonly PerformerDto[]): ExpressionPreviewScenario[] {
  const colors = (performers ?? []).slice(0, 3).map(p => p.color);
  const used = new Set(colors.map(formatColor));
  while (colors.length < 3) {
    const preferred = DEFAULT_PERFORMER_COLORS[colors.length]!;
    const color = used.has(formatColor(preferred)) ? DEFAULT_PERFORMER_COLORS.find(c => !used.has(formatColor(c)))! : preferred;
    colors.push(color);
    used.add(formatColor(color));
  }
  return ['无标注', performers?.[0]?.name ?? '1人', '2人合唱', '3人合唱'].map((label, i) => ({ label, colors: colors.slice(0, i) }));
}

export const DEFAULT_EXPRESSION_SCENARIOS = buildExpressionPreviewScenarios();

const signatures = [
  ['performer.colors', 'Color[]', '当前目标的演唱者颜色列表'],
  ['performer.color', 'Color?', '第一位演唱者颜色，可用 ?? 提供回退色'],
  ['performer.count', 'Number', '当前目标的演唱者人数'],
  ['hardStops', '(colors) → Stop[]', '生成硬边分段色标'],
  ['softStops', '(colors) → Stop[]', '生成柔和过渡色标'],
  ['bandStops', '(colors, feather) → Stop[]', '生成带羽化边缘的分段色标'],
  ['stops', '(offset, color, …) → Stop[]', '按位置和颜色成对构造色标'],
  ['hueShift', '(color, degrees)', '旋转色相'],
  ['lighten', '(color, amount)', '提高明度'],
  ['darken', '(color, amount)', '降低明度'],
  ['setLightness', '(color, lightness)', '设置明度'],
  ['saturate', '(color, amount)', '提高彩度'],
  ['desaturate', '(color, amount)', '降低彩度'],
  ['alpha', '(color, opacity)', '设置不透明度'],
  ['scaleAlpha', '(color, factor)', '按比例缩放不透明度'],
  ['mix', '(a, b, t)', '按比例混合两种颜色'],
  ['mixAll', '(colors)', '混合列表中的全部颜色'],
  ['contrastColor', '(color, dark, light)', '选择对比度较高的候选色'],
  ['luminance', '(color) → Number', '计算相对亮度'],
  ['first', '(colors)', '取首个颜色'],
  ['last', '(colors)', '取末尾颜色'],
  ['at', '(colors, index) → Color?', '取指定下标处的颜色'],
  ['reverse', '(colors)', '反转颜色顺序'],
  ['take', '(colors, count) → Color[]', '取列表开头的指定数量颜色'],
  ['concat', '(a, b)', '连接两个颜色列表'],
  ['clamp', '(x, min, max) → Number', '将数值限制在区间内'],
  ['lerp', '(a, b, t) → Number', '在两个数值之间线性插值'],
] as const;

export const MSE_SYMBOLS = signatures.map(([name, signature, description]) => ({ name, signature, description }));
