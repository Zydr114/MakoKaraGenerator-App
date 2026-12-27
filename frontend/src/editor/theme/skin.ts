// 当前只有一套风格。每个条目都要显式提供自己的配色，不按名称回退到其他风格。
import type { SkinPalette } from './colors';
import { md3Palette } from './skins/md3/scheme';

const skins = {
  md3: { palette: md3Palette },
} satisfies Record<string, { palette: SkinPalette }>;

export type SkinId = keyof typeof skins;
export const SKIN_ID: SkinId = 'md3';
export const { palette } = skins[SKIN_ID];
