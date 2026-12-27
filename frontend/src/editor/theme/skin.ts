// 当前只有一套风格。每个条目都要显式提供自己的配色与图标，不按名称回退到其他风格。
import { SKIN_ID } from './active-skin';
import type { SkinPalette } from './colors';
import type { IconSet } from './icons';
import { md3Icons } from './skins/md3/icons.generated';
import { md3Palette } from './skins/md3/scheme';

const skins = {
  md3: { palette: md3Palette, icons: md3Icons },
} satisfies Record<string, { palette: SkinPalette; icons: IconSet }>;

export type SkinId = keyof typeof skins;
export { SKIN_ID };
export const { palette, icons } = skins[SKIN_ID];
