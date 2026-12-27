// 专业工作台用无彩色灰阶校对画面，强调色只落在操作、选中项和时间轴上。
import { normalizeSeed, type ColorRoles, type SchemeInput, type SkinPalette } from '../../colors';
import { contrastRatio, mixRgb, type Rgb } from '../../rgb';

// assets/logo/logo-icon.png 的紫色实色区域。
const DEFAULT_SEED = '#873AFB';
const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

function rgb(hex: string): Rgb {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

function hex(color: Rgb): string {
  return '#' + color.map(channel => channel.toString(16).padStart(2, '0')).join('');
}

/** 只在对比不足时向黑或白移动，保留自选色。按最终的 8 位通道检验对比度。 */
function readable(color: Rgb, background: Rgb, towards: Rgb): Rgb {
  if (contrastRatio(color, background) >= 4.5) return color;
  let low = 0;
  let high = 255;
  while (high - low > 1) {
    const mid = Math.floor((high + low) / 2);
    if (contrastRatio(mixRgb(towards, color, mid / 255), background) >= 4.5) high = mid;
    else low = mid;
  }
  return mixRgb(towards, color, high / 255);
}

function buildScheme({ dark, vivid, seed }: SchemeInput): ColorRoles {
  const pair = (light: string, night: string) => dark ? night : light;
  const brand = rgb(normalizeSeed(seed) ?? DEFAULT_SEED);
  const panel = pair('#f5f5f5', '#323232');
  const ink = pair('#202020', '#eeeeee');
  const edge = dark ? WHITE : BLACK;
  // 强调文字需兼顾提高一档的面板，实心按钮则始终配白字。
  const primary = readable(brand, rgb(pair('#f0f0f0', '#404040')), edge);
  const solid = readable(brand, WHITE, BLACK);
  const stage = pair('#dedede', '#202020');
  const stageHigh = pair('#eeeeee', '#393939');
  const tertiary = readable(brand, rgb(dark ? stageHigh : stage), edge);
  const tint = (color: Rgb, base: string, weight: number) => hex(mixRgb(color, rgb(base), weight));
  const syntax = (light: string, night: string) => {
    const color = pair(light, night);
    return vivid ? color : tint(rgb(color), pair('#555555', '#bbbbbb'), 0.68);
  };

  return {
    primary: hex(primary),
    'on-primary': pair('#ffffff', '#101010'),
    'primary-container': tint(primary, panel, vivid ? 0.27 : 0.18),
    'on-primary-container': ink,
    secondary: hex(solid),
    'on-secondary': '#ffffff',
    'secondary-container': tint(primary, panel, vivid ? 0.24 : 0.14),
    'on-secondary-container': ink,
    tertiary: hex(tertiary),
    'on-tertiary': pair('#ffffff', '#101010'),
    'tertiary-container': tint(tertiary, stage, vivid ? 0.28 : 0.18),
    'on-tertiary-container': ink,
    error: pair('#b5122b', '#ff9797'),
    'on-error': pair('#ffffff', '#310808'),
    'error-container': pair('#ffe6e9', '#521c23'),
    'on-error-container': pair('#871126', '#ffb9bf'),

    surface: pair('#f2f2f2', '#2c2c2c'),
    'surface-low': pair('#ebebeb', '#292929'),
    'surface-high': pair('#e4e4e4', '#404040'),
    'surface-highest': pair('#d6d6d6', '#494949'),
    'on-surface': ink,
    'on-surface-variant': pair('#474747', '#cdcdcd'),
    outline: pair('#797979', '#a0a0a0'),
    'outline-variant': pair('#b7b7b7', '#606060'),
    'inverse-surface': pair('#262626', '#ededed'),
    'inverse-on-surface': pair('#f7f7f7', '#181818'),
    'inverse-primary': hex(readable(brand, rgb(pair('#262626', '#ededed')), dark ? BLACK : WHITE)),

    panel,
    desk: pair('#b6b6b6', '#131313'),
    field: pair('#ffffff', '#1e1e1e'),
    line: pair('#cecece', '#1b1b1b'),
    dialog: pair('#f3f3f3', '#363636'),
    'dialog-field': pair('#ffffff', '#252525'),
    stage,
    'stage-high': stageHigh,
    'stage-line': pair('#b4b4b4', '#121212'),
    'stage-ink2': pair('#393939', '#c9c9c9'),
    'stage-ink3': pair('#585858', '#aaaaaa'),
    'ink-faint': pair('#636363', '#ababab'),
    'control-border': pair('#787878', '#929292'),

    wave: pair('#888888', '#757575'),
    'wave-on': hex(tertiary),
    clip2: pair('#cae6e3', '#204e4e'),
    'clip2-bar': pair('#006963', '#73dccf'),
    'frame-sel': hex(mixRgb(WHITE, brand, 0.65)),
    'frame-sel-ink': hex(mixRgb(BLACK, brand, 0.8)),
    ok: pair('#146136', '#77dfac'),
    'ok-container': pair('#dbf4e4', '#193f31'),
    warn: pair('#794300', '#ffc469'),
    'warn-container': pair('#ffeed5', '#503512'),
    info: pair('#00579c', '#8accff'),
    'info-container': pair('#dcefff', '#163c5a'),

    'code-keyword': syntax('#7425ba', '#cf9bff'),
    'code-string': syntax('#196036', '#8ed79d'),
    'code-comment': syntax('#5c636b', '#a5adb6'),
    'code-number': syntax('#943900', '#ffa25d'),
    'code-type': syntax('#00538a', '#7acaff'),
    'code-definition': syntax('#2840b5', '#a6bcff'),
    'code-meta': syntax('#a51f51', '#ff94b9'),
    'code-builtin': syntax('#006260', '#6cdbd7'),
  };
}

export const adobePalette: SkinPalette = {
  defaultSeed: DEFAULT_SEED,
  presets: [
    [DEFAULT_SEED, '标志紫'],
    ['#057AD4', '钴蓝'],
    ['#0098A5', '湖青'],
    ['#2FA85C', '翠绿'],
    ['#E6A522', '琥珀'],
    ['#E85628', '橘红'],
    ['#D63C84', '玫红'],
  ],
  buildScheme,
};
