// 设置中预设与自定义色样使用所选风格的实际调色器。
import type { CSSProperties } from 'react';
import type { SchemeInput } from './colors';
import { SKINS, type SkinId } from './skin';

export function schemeSwatches({ skin, seed, dark, vivid }: SchemeInput & { skin: SkinId }): Map<string, CSSProperties> {
  const palette = SKINS[skin].palette;
  const seeds = new Set(palette.presets.map(([hex]) => hex));
  seeds.add(seed);
  const swatches = new Map<string, CSSProperties>();
  for (const hex of seeds) {
    const roles = palette.buildScheme({ seed: hex, dark, vivid });
    swatches.set(hex, { '--a': roles.primary, '--b': roles['secondary-container'], '--c': roles.tertiary } as CSSProperties);
  }
  return swatches;
}
