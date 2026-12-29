// 标志蓝随用户取色，葡萄紫和糖果粉分别标识选择与舞台。文字和色块分开取色阶。
import { BLACK, WHITE, hex, mixRgb, relativeLuminance, rgb, type Rgb } from '../../rgb';
import { normalizeSeed, type ColorRoles, type SchemeInput, type SkinPalette } from '../../colors';

const BLUE = '#019BFE';

// 在种子色和黑/白之间按亮度取色，避免柠檬黄等高亮种子在白纸上失去对比度。
function tone(seed: Rgb, target: number): string {
  const lighter = relativeLuminance(seed) < target;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 10; i++) {
    const mid = (lo + hi) / 2;
    const value = relativeLuminance(mixRgb(lighter ? WHITE : BLACK, seed, mid));
    if ((value < target) === lighter) lo = mid;
    else hi = mid;
  }
  return hex(mixRgb(lighter ? WHITE : BLACK, seed, hi));
}

function buildScheme({ seed, dark, vivid }: SchemeInput): ColorRoles {
  const base = rgb(normalizeSeed(seed) ?? BLUE);
  const primary = tone(base, dark ? 0.61 : 0.1);
  const ink = dark ? '#fcfaff' : '#201948';
  const paper = dark ? '#181433' : '#ffffff';
  const grape = dark ? '#d7baff' : '#6934bb';
  const pink = dark ? '#ffa8d9' : '#b01670';
  const lilac = dark ? (vivid ? '#583794' : '#493671') : (vivid ? '#d9c1ff' : '#ebe1ff');
  const bubblegum = dark ? (vivid ? '#72265f' : '#5b2953') : (vivid ? '#ffbde1' : '#ffdaee');
  const sky = tone(base, dark ? (vivid ? 0.085 : 0.05) : (vivid ? 0.6 : 0.78));
  const faint = dark ? '#c3bde2' : '#615881';
  const line = dark ? '#534974' : '#d6cfee';

  return {
    primary, 'on-primary': paper, 'primary-container': sky, 'on-primary-container': ink,
    secondary: grape, 'on-secondary': paper, 'secondary-container': lilac, 'on-secondary-container': ink,
    tertiary: pink, 'on-tertiary': paper, 'tertiary-container': bubblegum, 'on-tertiary-container': ink,
    error: dark ? '#ffacaf' : '#ad183a', 'on-error': paper,
    'error-container': dark ? '#571832' : '#ffe1e5', 'on-error-container': ink,
    surface: dark ? '#201b40' : '#faf8ff', 'surface-low': dark ? '#1b1636' : '#f5f2ff',
    'surface-high': dark ? '#332c59' : '#f0ebff', 'surface-highest': dark ? '#423864' : '#e2dafa',
    'on-surface': ink, 'on-surface-variant': dark ? '#ded7ff' : '#48406b',
    outline: dark ? '#a59dcc' : '#79709a', 'outline-variant': line,
    'inverse-surface': ink, 'inverse-on-surface': paper, 'inverse-primary': tone(base, dark ? 0.1 : 0.61),
    panel: dark ? '#262049' : '#ffffff', desk: dark ? '#130f2f' : '#e4e5ff',
    field: dark ? '#191535' : '#f5f3ff', line, dialog: dark ? '#28214a' : '#faf8ff',
    'dialog-field': paper, 'ink-faint': faint, 'control-border': dark ? '#a094c6' : '#776d9a',
    stage: dark ? '#1d183d' : '#eeedff', 'stage-high': dark ? '#322955' : '#fcfbff',
    'stage-line': dark ? '#716299' : '#b4abda', 'stage-ink2': ink, 'stage-ink3': faint,
    wave: dark ? '#bb8bff' : '#8962d9', 'wave-on': tone(base, dark ? 0.49 : 0.29),
    clip2: lilac, 'clip2-bar': grape, 'frame-sel': sky, 'frame-sel-ink': ink,
    ok: dark ? '#6af2ce' : '#006653', 'ok-container': dark ? '#123f43' : '#ccfaed',
    warn: dark ? '#ffdf61' : '#814500', 'warn-container': dark ? '#513320' : '#fff2ae',
    info: dark ? '#74deff' : '#005a9c', 'info-container': dark ? '#19375f' : '#d9f4ff',
    'code-keyword': grape, 'code-string': dark ? '#6cebc7' : '#00674a', 'code-comment': faint,
    'code-number': dark ? '#ffc67d' : '#973900', 'code-type': dark ? '#64def0' : '#006074',
    'code-definition': dark ? '#90c5ff' : '#2149bd', 'code-meta': pink,
    'code-builtin': dark ? '#f2acff' : '#902992',
  };
}

export const popPalette: SkinPalette = {
  defaultSeed: BLUE,
  presets: [
    [BLUE, '天空蓝'], ['#9D41FF', '葡萄紫'], ['#F03FA8', '糖果粉'], ['#FFE347', '柠檬黄'],
    ['#02C8E8', '苏打青'], ['#26C99F', '薄荷绿'], ['#FF714A', '蜜橘橙'],
  ],
  buildScheme,
};
