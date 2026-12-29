import type { CanonicalStyle, ProjectColorsResponse, Revision, StyleColor, StyleGradient } from '../../protocol';
import { formatColor, parseColor } from './settings';
import { detectColorPreset, detectStopsPreset } from './style-expressions';
import { type AnyMaterial } from './style-text';

export interface Swatch { name: string; hex: string }

export function stylePalette(style: CanonicalStyle<AnyMaterial>): Swatch[] {
  const result: Swatch[] = [];
  const add = (name: string, color: StyleColor) => result.push({ name, hex: formatColor(color) });
  const fallback = (name: string, source: string, stops = false) => {
    const preset = stops ? detectStopsPreset(source) : detectColorPreset(source);
    if (preset.kind !== 'custom') add(name + ' · 回退色', preset.fallback);
  };
  function gradient(name: string, value: StyleGradient) {
    if (value.stopsExpression) fallback(name, value.stopsExpression, true);
    else value.stops?.forEach((stop, i) => add(`${name} · 色标 ${i + 1}`, stop.color));
  }
  function paint(name: string, material: AnyMaterial) {
    if (material.kind === 'solid') add(name, material.color);
    if (material.kind === 'expression') fallback(name, material.expression);
    if (material.kind === 'gradient') gradient(name, material.gradient);
  }
  function effect(name: string, value: { color: StyleColor; colorExpression?: string | null; gradient?: StyleGradient | null } | null) {
    if (!value) return;
    if (value.gradient) gradient(name, value.gradient);
    else if (value.colorExpression) fallback(name, value.colorExpression);
    else add(name, value.color);
  }
  const { unsung, sung, wipe } = style;
  for (const [name, side] of [['已唱', sung], ['未唱', unsung]] as const) {
    paint(name + '填充', side.fill);
    const strokes = Array.isArray(side.strokes) ? side.strokes : side.strokes.kind === 'set' ? side.strokes.value : unsung.strokes;
    strokes.forEach((layer, i) => paint(`${name}描边 ${i + 1}`, layer.material));
    const { shadow, glow } = side;
    effect(name + '阴影', shadow && 'kind' in shadow ? shadow.kind === 'set' ? shadow.value : unsung.shadow : shadow);
    effect(name + '辉光', glow && 'kind' in glow ? glow.kind === 'set' ? glow.value : unsung.glow : glow);
  }
  effect('扫字线高亮', wipe.highlight);
  return result;
}

/** 每个会话只保留一个修订的完整结果，不缓存失败或已经取消的读取。 */
export function projectPalette(sessionId: string, revision: Revision, read: (signal: AbortSignal) => Promise<ProjectColorsResponse>) {
  let cached: Swatch[] | undefined;
  return async (signal: AbortSignal) => {
    signal.throwIfAborted();
    if (cached) return cached;
    const result = await read(signal);
    signal.throwIfAborted();
    if (result.projectSessionId !== sessionId || result.projectRevision !== revision) throw new Error('工程已变化，请重新取色。');
    return cached = result.colors.map(entry => ({ name: entry.source, hex: formatColor(entry.color) }));
  };
}

export const RECENT_COLORS = 'mako.recentColors';
let memory: string[] | undefined;
function normalized(text: unknown) {
  const color = typeof text === 'string' && parseColor(text);
  return color && color.ok ? formatColor(color.value) : undefined;
}
export function recentColors(): string[] {
  if (memory) return memory;
  try {
    const values: unknown = JSON.parse(localStorage.getItem(RECENT_COLORS) ?? '[]');
    if (Array.isArray(values)) return [...new Set(values.map(normalized).filter((v): v is string => !!v))].slice(0, 16);
  } catch { /* 损坏或禁止存储时仍可编辑。 */ }
  return [];
}
function save(colors: string[]) {
  try {
    localStorage.setItem(RECENT_COLORS, JSON.stringify(colors));
    memory = undefined;
  } catch { memory = colors; }
}
export function clearRecentColors() { save([]); }

export function rememberColor(value: string) {
  const hex = normalized(value);
  if (hex) save([hex, ...recentColors().filter(c => c !== hex)].slice(0, 16));
}
