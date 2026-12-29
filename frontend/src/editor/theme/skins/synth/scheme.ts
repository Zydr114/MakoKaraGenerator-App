// 工业音频工作台（Braun × Teenage Engineering）：哑光铝/阳极黑机身配高辨识度硬件编码器强调色。
import { normalizeSeed, type ColorRoles, type SchemeInput, type SkinPalette } from '../../colors';
import { BLACK, WHITE, contrastRatio, hex, mixRgb, relativeLuminance, rgb, type Rgb } from '../../rgb';

/** 标志性博朗 / OP-1 Field 国际信号橙。 */
const SIGNAL_ORANGE = '#EA4E1B';

/** 沿色值到黑/白的线段收敛到目标相对亮度，保留色相并兼容纯黑/纯白等极端种子。 */
function tone(color: Rgb, target: number): Rgb {
  const lighten = relativeLuminance(color) < target;
  const end = lighten ? WHITE : BLACK;
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 10; step++) {
    const t = (lo + hi) / 2;
    const darker = relativeLuminance(mixRgb(end, color, t)) < target;
    if (darker === lighten) lo = t;
    else hi = t;
  }
  return mixRgb(end, color, hi);
}

/** 若色值在目标背景上不足最小对比度，则向指定极点微调至达标。 */
function readable(color: Rgb, background: Rgb, towards: Rgb, min = 4.5): Rgb {
  if (contrastRatio(color, background) >= min) return color;
  let lo = 0;
  let hi = 1;
  for (let step = 0; step < 10; step++) {
    const t = (lo + hi) / 2;
    if (contrastRatio(mixRgb(towards, color, t), background) >= min) hi = t;
    else lo = t;
  }
  return mixRgb(towards, color, hi);
}

function buildScheme({ seed, dark, vivid }: SchemeInput): ColorRoles {
  const source = rgb(normalizeSeed(seed) ?? SIGNAL_ORANGE);
  const mode = (light: string, night: string) => (dark ? night : light);
  const panelHex = mode('#f5f4ef', '#232327');
  const surfaceHighHex = mode('#e2e1db', '#2d2d32');
  const stageHex = mode('#e3e2dc', '#161618');
  const stageHighHex = mode('#f1f0ea', '#2c2c31');
  const inverseSurfaceHex = mode('#1d1d1f', '#ecebe5');
  const panelRgb = rgb(panelHex);
  const surfaceHighRgb = rgb(surfaceHighHex);
  const stageRgb = rgb(stageHex);
  const stageHighRgb = rgb(stageHighHex);
  const neutral = dark ? WHITE : BLACK;
  const inkEdge = dark ? WHITE : BLACK;
  const onAccent = mode('#ffffff', '#101012');

  // 柔和态轻微收敛彩度；鲜明态保留编码器全彩度。
  const tune = (color: Rgb, softWeight: number) => mixRgb(color, neutral, vivid ? 1 : softWeight);
  const accent = tune(source, 0.92);
  // 双编码器互补辅色：暖主色配示波青，冷主色配磁带琥珀，避免 sRGB 对半混色发灰。
  const partner = source[0] >= source[2] ? rgb('#008b94') : rgb('#d87a00');
  const companion = tune(mixRgb(accent, partner, 0.16), 0.9);

  const primary = readable(tone(accent, dark ? 0.38 : 0.124), surfaceHighRgb, inkEdge, 4.6);
  const secondary = readable(tone(mixRgb(accent, neutral, 0.62), dark ? 0.4 : 0.124), surfaceHighRgb, inkEdge, 4.6);
  const tertiary = readable(
    tone(companion, dark ? 0.41 : 0.124),
    dark ? stageHighRgb : surfaceHighRgb,
    inkEdge,
    4.6,
  );

  const primaryContainer = mixRgb(primary, panelRgb, vivid ? (dark ? 0.3 : 0.24) : (dark ? 0.2 : 0.16));
  const secondaryContainer = mixRgb(primary, panelRgb, vivid ? (dark ? 0.24 : 0.18) : (dark ? 0.16 : 0.12));
  const tertiaryContainer = mixRgb(tertiary, stageRgb, vivid ? (dark ? 0.28 : 0.22) : (dark ? 0.18 : 0.14));

  const onContainer = (base: Rgb, tintColor: Rgb) =>
    hex(readable(tone(tintColor, dark ? 0.78 : 0.045), base, inkEdge, 4.6));

  // 逻辑分析仪 / 示波器风格语法高亮色，保证 8 类角色互斥且在所有编辑表面 >= 4.5:1。
  const syntax = (color: string) =>
    hex(readable(tone(tune(rgb(color), 0.76), dark ? 0.48 : 0.108), surfaceHighRgb, inkEdge, 4.6));

  const frameSel = tone(source, 0.72);
  const frameSelInk = readable(tone(source, 0.03), frameSel, BLACK, 4.6);

  return {
    primary: hex(primary),
    'on-primary': onAccent,
    'primary-container': hex(primaryContainer),
    'on-primary-container': onContainer(primaryContainer, accent),
    secondary: hex(secondary),
    'on-secondary': onAccent,
    'secondary-container': hex(secondaryContainer),
    'on-secondary-container': onContainer(secondaryContainer, accent),
    tertiary: hex(tertiary),
    'on-tertiary': onAccent,
    'tertiary-container': hex(tertiaryContainer),
    'on-tertiary-container': onContainer(tertiaryContainer, companion),
    error: mode('#b41c24', '#ff8785'),
    'on-error': onAccent,
    'error-container': mode('#fde8e8', '#4f1e21'),
    'on-error-container': mode('#861219', '#ffc6c4'),

    surface: mode('#eae9e4', '#1e1e21'),
    'surface-low': mode('#e5e4de', '#19191c'),
    'surface-high': surfaceHighHex,
    'surface-highest': mode('#d4d3cc', '#37373d'),
    'on-surface': mode('#181816', '#f0efe9'),
    'on-surface-variant': mode('#494943', '#bfbeb6'),
    outline: mode('#717068', '#908f88'),
    'outline-variant': mode('#b8b6ad', '#47474e'),
    'inverse-surface': inverseSurfaceHex,
    'inverse-on-surface': mode('#f7f6f1', '#161618'),
    'inverse-primary': hex(readable(tone(accent, dark ? 0.12 : 0.56), rgb(inverseSurfaceHex), dark ? BLACK : WHITE, 4.6)),

    panel: panelHex,
    desk: mode('#d4d2cb', '#0f0f11'),
    field: mode('#fbfaf6', '#141416'),
    line: mode('#c7c5bd', '#313137'),
    dialog: mode('#f0efe9', '#26262b'),
    'dialog-field': mode('#faf9f5', '#18181b'),
    stage: stageHex,
    'stage-high': stageHighHex,
    'stage-line': mode('#c2c0b7', '#35353c'),
    'stage-ink2': mode('#45453f', '#cdccc4'),
    'stage-ink3': mode('#585852', '#a8a79f'),
    'ink-faint': mode('#5a5a54', '#a8a79f'),
    'control-border': mode('#6d6c64', '#8b8a83'),

    wave: mode('#87867e', '#74736c'),
    'wave-on': hex(tertiary),
    clip2: mode('#c2e7e5', '#1b4746'),
    'clip2-bar': mode('#006b66', '#67dbd3'),
    'frame-sel': hex(frameSel),
    'frame-sel-ink': hex(frameSelInk),
    ok: mode('#0f6632', '#63dc8c'),
    'ok-container': mode('#daf4e3', '#163f27'),
    warn: mode('#7d4600', '#ffc457'),
    'warn-container': mode('#feefd0', '#4c3410'),
    info: mode('#00589c', '#7bc4ff'),
    'info-container': mode('#dceeff', '#143a5a'),

    'code-keyword': syntax('#d4380d'),
    'code-string': syntax('#167a3e'),
    'code-comment': mode('#5a5a54', '#a8a79f'),
    'code-number': syntax('#2050d8'),
    'code-type': syntax('#007a7c'),
    'code-definition': syntax('#9638c4'),
    'code-meta': syntax('#b05a00'),
    'code-builtin': syntax('#c42264'),
  };
}

export const synthPalette: SkinPalette = {
  defaultSeed: SIGNAL_ORANGE,
  presets: [
    [SIGNAL_ORANGE, '信号橙'],
    ['#2E7CF6', '合成蓝'],
    ['#189B5B', '示波绿'],
    ['#D89600', '磁带黄'],
    ['#E1345B', '录音红'],
    ['#008B94', '示波青'],
    ['#686660', '阳极灰'],
  ],
  buildScheme,
};
