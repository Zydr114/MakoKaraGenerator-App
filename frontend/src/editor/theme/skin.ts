// 注册表是设置、首帧之后的运行时和样张的共同入口。每种风格必须显式提供配色和图标。
import type { SkinPalette } from './colors';
import type { IconSet } from './icons';
import { md3Icons } from './skins/md3/icons.generated';
import { md3Palette } from './skins/md3/scheme';

interface Skin {
  name: string;
  palette: SkinPalette;
  icons: IconSet;
  logoSeed: boolean;
}

export const SKINS = {
  md3: { name: 'MD3 Compact', palette: md3Palette, icons: md3Icons, logoSeed: true },
} satisfies Record<string, Skin>;

export type SkinId = keyof typeof SKINS;
export const DEFAULT_SKIN = 'md3' satisfies SkinId;
export const SKIN_IDS = Object.keys(SKINS) as SkinId[];

export function isSkinId(value: unknown): value is SkinId {
  return typeof value === 'string' && Object.hasOwn(SKINS, value);
}
