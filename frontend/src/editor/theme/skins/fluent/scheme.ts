// Fluent 的基底保持中性，强调色只用于操作、选择和画布标记。
import { normalizeSeed, type ColorRoles, type SchemeInput, type SkinPalette } from '../../colors';
import { contrastRatio, mixRgb, type Rgb } from '../../rgb';

const DEFAULT_SEED = '#0078D4';
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

function rgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return [value >> 16, (value >> 8) & 255, value & 255];
}

function hex(color: Rgb): string {
  return '#' + color.map(channel => channel.toString(16).padStart(2, '0')).join('');
}

// 在原色到黑/白的色阶上找满足对比度的最近一级。深色下额外保证强调色能在输入框上作为文字。
function accentFor(seed: string, dark: boolean): Rgb {
  if (dark && seed === DEFAULT_SEED) return rgb('#60cdff');
  const source = rgb(seed);
  const background = dark ? rgb('#424242') : WHITE;
  const target = dark ? WHITE : BLACK;
  for (let step = 0; step < 100; step++) {
    const candidate = mixRgb(target, source, step / 100);
    if (contrastRatio(candidate, background) >= 4.5) return candidate;
  }
  return target;
}

function buildScheme(input: SchemeInput): ColorRoles {
  const { dark, vivid } = input;
  const seed = normalizeSeed(input.seed) ?? DEFAULT_SEED;
  const tone = (light: string, night: string) => dark ? night : light;
  const panel = tone('#ffffff', '#2d2d2d');
  const ink = tone('#1a1a1a', '#ffffff');
  const base = rgb(panel);
  const accent = accentFor(seed, dark);
  const inverse = accentFor(seed, !dark);
  const onAccent = tone('#ffffff', '#000000');
  const emphasis = dark ? WHITE : BLACK;
  const tint = (amount: number) => hex(mixRgb(accent, base, amount));
  // 中性色阶和语义色不随强调色变化，鲜明模式增加选区、波形与舞台的着色比例。
  const secondary = hex(mixRgb(emphasis, accent, 0.22));
  const tertiary = hex(mixRgb(emphasis, accent, vivid ? 0.08 : 0.14));
  const frame = dark ? accent : inverse;
  return {
    primary: hex(accent),
    'on-primary': onAccent,
    'primary-container': tint(vivid ? 0.23 : 0.14),
    'on-primary-container': ink,
    secondary,
    'on-secondary': onAccent,
    'secondary-container': tint(vivid ? 0.16 : 0.08),
    'on-secondary-container': ink,
    tertiary,
    'on-tertiary': onAccent,
    'tertiary-container': tint(vivid ? 0.19 : 0.12),
    'on-tertiary-container': ink,

    surface: tone('#fafafa', '#272727'),
    'surface-low': tone('#f6f6f6', '#343434'),
    'surface-high': tone('#eeeeee', '#393939'),
    'surface-highest': tone('#e5e5e5', '#434343'),
    'on-surface': ink,
    'on-surface-variant': tone('#515151', '#d1d1d1'),
    outline: tone('#686868', '#b5b5b5'),
    'outline-variant': tone('#d1d1d1', '#545454'),
    'inverse-surface': tone('#202020', '#ffffff'),
    'inverse-on-surface': tone('#ffffff', '#1a1a1a'),
    'inverse-primary': hex(inverse),
    panel,
    desk: tone('#f3f3f3', '#202020'),
    field: tone('#fcfcfc', '#393939'),
    line: tone('#e5e5e5', '#454545'),
    dialog: tone('#ffffff', '#2b2b2b'),
    'dialog-field': tone('#fafafa', '#3a3a3a'),
    stage: tone('#f0f3f6', '#24272a'),
    'stage-high': tone('#fcfcfc', '#34383c'),
    'stage-line': tone('#d4d9df', '#50555b'),
    'stage-ink2': tone('#464c54', '#d9dde2'),
    'stage-ink3': tone('#626973', '#b9c1ca'),
    'ink-faint': tone('#686868', '#b8b8b8'),
    'control-border': tone('#868686', '#919191'),
    wave: tint(vivid ? 0.46 : 0.35),
    'wave-on': hex(accent),
    clip2: tone('#d9ede7', '#184943'),
    'clip2-bar': tone('#006858', '#70e8ce'),
    'frame-sel': hex(frame),
    'frame-sel-ink': '#101010',

    error: tone('#b10e1c', '#ff99a4'),
    'on-error': onAccent,
    'error-container': tone('#fde7e9', '#442726'),
    'on-error-container': tone('#820719', '#ffd7db'),
    ok: tone('#0f6c0f', '#6ccb5f'),
    'ok-container': tone('#dff6dd', '#18371c'),
    warn: tone('#805600', '#ffcf54'),
    'warn-container': tone('#fff4ce', '#433519'),
    info: tone('#005a9e', '#86d6ff'),
    'info-container': tone('#e3f1ff', '#173958'),

    'code-keyword': tone('#7c3194', '#df9cf0'),
    'code-string': tone('#a31515', '#f4b494'),
    'code-comment': tone('#176b24', '#98ce83'),
    'code-number': tone('#1a644a', '#c1dda4'),
    'code-type': tone('#096d76', '#75ddcf'),
    'code-definition': tone('#003c91', '#a6d8ff'),
    'code-meta': tone('#8a5300', '#ffdc83'),
    'code-builtin': tone('#4141a3', '#c5bafa'),
  };
}

export const fluentPalette: SkinPalette = {
  defaultSeed: DEFAULT_SEED,
  presets: [
    [DEFAULT_SEED, '微软蓝'],
    ['#5C2D91', '紫罗兰'],
    ['#008272', '青绿'],
    ['#C239B3', '兰花紫'],
    ['#FFB900', '金黄'],
    ['#107C10', '森林绿'],
    ['#D83B01', '锈橙'],
  ],
  buildScheme,
};
