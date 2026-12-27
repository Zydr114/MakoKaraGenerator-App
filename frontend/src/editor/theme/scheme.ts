// 运行时和应用设置共用当前风格的调色器，预设与自定义色样走同一条路径。
import type { CSSProperties } from 'react';
import type { SchemeInput } from './colors';
import { palette } from './skin';

export const buildScheme = palette.buildScheme;

export function schemeSwatches({ seed, dark, vivid }: SchemeInput): Map<string, CSSProperties> {
  const seeds = new Set(palette.presets.map(([hex]) => hex));
  seeds.add(seed);
  const swatches = new Map<string, CSSProperties>();
  for (const hex of seeds) {
    const roles = buildScheme({ seed: hex, dark, vivid });
    swatches.set(hex, { '--a': roles.primary, '--b': roles['secondary-container'], '--c': roles.tertiary } as CSSProperties);
  }
  return swatches;
}
