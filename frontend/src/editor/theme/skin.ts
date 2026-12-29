// 注册表是设置、首帧之后的运行时和样张的共同入口。每种风格必须显式提供配色和图标。
import type { SkinPalette } from './colors';
import type { IconSet } from './icons';
import type { SkinLayout } from './layout';
import { md3Icons } from './skins/md3/icons.generated';
import { md3Palette } from './skins/md3/scheme';
import { fluentPalette } from './skins/fluent/scheme';
import { fluentIcons } from './skins/fluent/icons';
import { fluentLayout } from './skins/fluent/layout';
import { adobePalette } from './skins/adobe/scheme';
import { adobeIcons } from './skins/adobe/icons';
import { adobeLayout } from './skins/adobe/layout';
import { macosPalette } from './skins/macos/scheme';
import { macosIcons } from './skins/macos/icons';
import { macosLayout } from './skins/macos/layout';
import { synthPalette } from './skins/synth/scheme';
import { synthIcons } from './skins/synth/icons';
import { synthLayout } from './skins/synth/layout';
import { popPalette } from './skins/pop/scheme';
import { popIcons } from './skins/pop/icons';
import { popLayout } from './skins/pop/layout';

interface Skin {
  name: string;
  palette: SkinPalette;
  icons: IconSet;
  logoSeed: boolean;
  layout?: SkinLayout;
}

export const SKINS = {
  md3: { name: 'MD3 Compact', palette: md3Palette, icons: md3Icons, logoSeed: true },
  fluent: { name: 'Fluent UI', palette: fluentPalette, icons: fluentIcons, logoSeed: false, layout: fluentLayout },
  adobe: { name: 'Adobe 紧凑', palette: adobePalette, icons: adobeIcons, logoSeed: true, layout: adobeLayout },
  macos: { name: 'macOS', palette: macosPalette, icons: macosIcons, logoSeed: false, layout: macosLayout },
  synth: { name: 'Synth 工业', palette: synthPalette, icons: synthIcons, logoSeed: false, layout: synthLayout },
  pop: { name: 'Mako POP', palette: popPalette, icons: popIcons, logoSeed: true, layout: popLayout },
} satisfies Record<string, Skin>;

export type SkinId = keyof typeof SKINS;
export const DEFAULT_SKIN = 'md3' satisfies SkinId;
export const SKIN_IDS = Object.keys(SKINS) as SkinId[];

export function skinLayout(id: SkinId): SkinLayout {
  const skin: Skin = SKINS[id];
  return skin.layout ?? {};
}

export function isSkinId(value: unknown): value is SkinId {
  return typeof value === 'string' && Object.hasOwn(SKINS, value);
}
