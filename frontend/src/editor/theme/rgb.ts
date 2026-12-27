// 风格和画布共用的 sRGB 转换、混色与对比度。种子色须先由 normalizeSeed 校验。
export type Rgb = readonly [number, number, number];

export const WHITE: Rgb = [255, 255, 255];
export const BLACK: Rgb = [0, 0, 0];

export function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

export function hex(color: Rgb): string {
  return '#' + color.map(channel => channel.toString(16).padStart(2, '0')).join('');
}

const FALLBACK_RGB: Rgb = [128, 128, 128];

export function parseRgbTriplet(value: string, fallback: Rgb = FALLBACK_RGB): Rgb {
  const parts = value
    .split(',')
    .map((v) => Number(v.trim()));
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return [
      Math.min(255, Math.max(0, Math.round(parts[0]!))),
      Math.min(255, Math.max(0, Math.round(parts[1]!))),
      Math.min(255, Math.max(0, Math.round(parts[2]!))),
    ];
  }
  return fallback;
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const clamped = Math.min(1, Math.max(0, t));
  const inv = 1 - clamped;
  return [
    Math.round(a[0] * clamped + b[0] * inv),
    Math.round(a[1] * clamped + b[1] * inv),
    Math.round(a[2] * clamped + b[2] * inv),
  ];
}

export function rgbCss(rgb: Rgb, alpha = 1): string {
  if (alpha >= 1) return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, alpha).toFixed(3)})`;
}

function channelLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: Rgb): number {
  return 0.2126 * channelLinear(rgb[0]) + 0.7152 * channelLinear(rgb[1]) + 0.0722 * channelLinear(rgb[2]);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}
