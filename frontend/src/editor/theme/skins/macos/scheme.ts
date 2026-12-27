// macOS 将强调色用于选区、按钮和焦点。窗口、面板和编辑区始终使用中性灰。
import { normalizeSeed, type ColorRoles, type SchemeInput, type SkinPalette } from '../../colors';
import { mixRgb, relativeLuminance, type Rgb } from '../../rgb';

const SYSTEM_BLUE = '#007AFF';
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

function hex(color: Rgb): string {
  return '#' + color.map(c => c.toString(16).padStart(2, '0')).join('');
}

/** 沿 sRGB 色值到黑/白的线段定位目标亮度，保留色相并覆盖纯黑、纯白等极端种子。 */
function tone(color: Rgb, target: number): Rgb {
  const lighten = relativeLuminance(color) < target;
  const end = lighten ? WHITE : BLACK;
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 9; step++) {
    const t = (lo + hi) / 2;
    const darker = relativeLuminance(mixRgb(end, color, t)) < target;
    if (darker === lighten) lo = t;
    else hi = t;
  }
  return mixRgb(end, color, hi);
}

function buildScheme({ seed, dark, vivid }: SchemeInput): ColorRoles {
  const source = rgb(normalizeSeed(seed) ?? SYSTEM_BLUE);
  const mode = (light: string, night: string) => dark ? night : light;
  const paper = dark ? rgb('#242426') : WHITE;
  const neutral = dark ? WHITE : BLACK;
  const soft = (color: Rgb, amount: number) => mixRgb(color, neutral, vivid ? 1 : amount);
  const accent = soft(source, 0.95);
  const indigo = mixRgb(accent, rgb('#5856d6'), 0.65);
  const primary = tone(accent, dark ? 0.42 : 0.13);
  const tertiary = tone(indigo, dark ? 0.45 : 0.13);
  const onAccent = mode('#ffffff', '#111113');
  const fill = (color: Rgb, amount: number) => hex(mixRgb(color, paper, amount));
  const label = (color: Rgb) => hex(tone(color, dark ? 0.76 : 0.042));
  const syntax = (color: string) => hex(tone(soft(rgb(color), 0.72), dark ? 0.51 : 0.115));

  return {
    primary: hex(primary),
    'on-primary': onAccent,
    'primary-container': fill(primary, vivid ? 0.32 : 0.23),
    'on-primary-container': label(accent),
    secondary: hex(tone(mixRgb(accent, neutral, 0.52), dark ? 0.44 : 0.12)),
    'on-secondary': onAccent,
    'secondary-container': fill(primary, vivid ? 0.23 : 0.14),
    'on-secondary-container': label(accent),
    tertiary: hex(tertiary),
    'on-tertiary': onAccent,
    'tertiary-container': fill(tertiary, vivid ? 0.26 : 0.16),
    'on-tertiary-container': label(indigo),
    error: mode('#b42320', '#ff928d'),
    'on-error': onAccent,
    'error-container': mode('#ffebe9', '#512523'),
    'on-error-container': mode('#8c1614', '#ffc7c3'),

    surface: mode('#f5f5f7', '#222224'),
    'surface-low': mode('#f3f3f6', '#303033'),
    'surface-high': mode('#eaeaec', '#3a3a3d'),
    'surface-highest': mode('#e0e0e4', '#464649'),
    'on-surface': mode('#1d1d1f', '#f5f5f7'),
    'on-surface-variant': mode('#55555b', '#c7c7ce'),
    outline: mode('#818186', '#98989e'),
    'outline-variant': mode('#c7c7cc', '#535358'),
    'inverse-surface': mode('#303033', '#f3f3f6'),
    'inverse-on-surface': mode('#ffffff', '#1d1d1f'),
    'inverse-primary': hex(tone(accent, dark ? 0.12 : 0.55)),
    panel: mode('#ffffff', '#29292c'),
    desk: mode('#ececf0', '#1c1c1e'),
    field: mode('#ffffff', '#363639'),
    line: mode('#dddddf', '#434346'),
    dialog: mode('#f6f6f8', '#2d2d30'),
    'dialog-field': mode('#ffffff', '#39393c'),
    stage: mode('#eeeef2', '#202023'),
    'stage-high': mode('#fafafc', '#323235'),
    'stage-line': mode('#d1d1d6', '#45454a'),
    'stage-ink2': mode('#4d4d54', '#d1d1d6'),
    'stage-ink3': mode('#65656b', '#adadb4'),
    'ink-faint': mode('#68686e', '#b1b1b7'),
    'control-border': mode('#828287', '#909096'),

    wave: mode('#969daa', '#717786'),
    'wave-on': hex(tertiary),
    clip2: mode('#c4eeeb', '#204442'),
    'clip2-bar': mode('#06746f', '#64d8d0'),
    'frame-sel': hex(tone(source, 0.7)),
    'frame-sel-ink': hex(tone(source, 0.026)),
    ok: mode('#13692c', '#62d77c'),
    'ok-container': mode('#def6e5', '#1c4028'),
    warn: mode('#884600', '#ffc258'),
    'warn-container': mode('#fff0d3', '#4b3415'),
    info: mode('#005baa', '#81c2ff'),
    'info-container': mode('#e1efff', '#153b5e'),

    'code-keyword': syntax('#c5269a'),
    'code-string': syntax('#df3834'),
    'code-comment': mode('#696973', '#a6a6b0'),
    'code-number': syntax('#3539df'),
    'code-type': syntax('#078581'),
    'code-definition': syntax('#007aff'),
    'code-meta': syntax('#bb6600'),
    'code-builtin': syntax('#8d45be'),
  };
}

export const macosPalette: SkinPalette = {
  defaultSeed: SYSTEM_BLUE,
  presets: [
    [SYSTEM_BLUE, '系统蓝'],
    ['#AF52DE', '紫色'],
    ['#FF2D55', '粉色'],
    ['#FF3B30', '红色'],
    ['#FF9500', '橙色'],
    ['#34C759', '绿色'],
    ['#8E8E93', '石墨色'],
  ],
  buildScheme,
};
