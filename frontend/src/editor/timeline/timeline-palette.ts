// 时间轴 M3 强类型调色板：
// 所有混色严格基于 Rgb 三元组（编译期杜绝把 CSS 变量名与已解析 rgb() 混传导致变灰的 Bug），
// 并提供「M3 舞台底色」与「深色频谱底色」两套高对比度覆盖胶囊配色。

import type { LyricBranchRole } from '../../protocol';

export type Rgb = readonly [number, number, number];

export interface TimelinePalette {
  fontFamily: string;
  isDarkSurface: boolean;
  spectrogramBackdrop: boolean;
  /** 主舞台底色（频谱/叠加模式下主声学区自绘深底，非频谱区域始终保持 M3 表面色） */
  surface: string;
  /** 始终遵循当前 M3 亮/暗主题的舞台表面、主文字与次文字（供多分支轨、编排片段轨等非频谱区域使用） */
  m3Surface: string;
  m3Text: string;
  m3Muted: string;
  /** 标尺与分隔线 */
  rulerBg: string;
  rulerText: string;
  outline: string;
  grid: string;
  gridSub: string;
  text: string;
  muted: string;
  /** 波形颜色（普通 / 已播 / RMS 能量芯 / 人声滤波 / 频谱叠加高对比双描边） */
  wavePeak: string;
  wavePeakPlayed: string;
  waveRms: string;
  waveRmsPlayed: string;
  waveVocal: string;
  waveVocalPlayed: string;
  waveOverlayScrim: string;
  waveOverlayHalo: string;
  waveOverlayStroke: string;
  waveOverlayStrokePlayed: string;
  waveOverlayFill: string;
  waveOverlayRmsFill: string;
  waveOverlayVocalStroke: string;
  waveOverlayVocalFill: string;
  waveOverlayVocalRmsFill: string;
  /** 声学辅助层：瞬态 Onset & F0 音高轮廓 */
  onsetHalo: string | undefined;
  onsetLine: string;
  onsetSnapLine: string;
  pitchStroke: string;
  pitchGlow: string;
  /** 覆盖式行顶条（22px 圆角胶囊） */
  lineBarFill: string;
  lineBarBorder: string;
  lineBarSelectedFill: string;
  lineBarSelectedBorder: string;
  lineBarText: string;
  lineBarSelectedText: string;
  /** 核心声学区全高轻透染色 + 贯穿切分线 + 悬停 Pill 抓手 */
  tokenTint: string;
  tokenSelectedTint: string;
  tokenCutLine: string;
  tokenCutLineHover: string;
  pillHandleFill: string;
  pillHandleStroke: string;
  /** 底部 Token 胶囊条（26px）与注音带（18px） */
  tokenCapsuleFill: string;
  tokenCapsuleBorder: string;
  tokenCapsuleEstimatedFill: string;
  tokenCapsuleSelectedFill: string;
  tokenCapsuleText: string;
  tokenCapsuleSelectedText: string;
  rubyCapsuleFill: string;
  rubyCapsuleBorder: string;
  rubyCapsuleSelectedFill: string;
  rubyCapsuleText: string;
  rubyCapsuleSelectedText: string;
  /** 播放头、循环区、框选、悬停准星与读数气泡 */
  playhead: string;
  playheadGlow: string;
  loopFill: string;
  loopBorder: string;
  selectionBoxFill: string;
  selectionBoxBorder: string;
  hoverCrosshair: string;
  tooltipBg: string;
  tooltipText: string;
  tooltipBorder: string;
  /** Minimap 配色 */
  minimapBg: string;
  minimapWave: string;
  minimapDim: string;
  minimapViewportFill: string;
  minimapViewportBorder: string;
  minimapHandle: string;
  /** 多分支轨角色色与片段/前奏轨色带（始终遵循 M3 明暗主题，不受频谱深底污染） */
  branchRoleAccent: Record<LyricBranchRole, string>;
  branchLineFill: string;
  branchLineBorder: string;
  branchTokenFill: string;
  branchRubyFill: string;
  branchRubyBorder: string;
  branchRubyText: string;
  bands: readonly string[];
}

const FALLBACK_RGB: Rgb = [128, 128, 128];

export function parseRgbTriplet(value: string, fallback: Rgb = FALLBACK_RGB): Rgb {
  const parts = value
    .split(',')
    .map((v) => Number(v.trim()));
  if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
    return [
      Math.min(255, Math.max(0, Math.round(parts[0]!))),
      Math.min(255, Math.max(0, Math.round(parts[1]!))),
      Math.min(255, Math.max(0, Math.round(parts[2]!))),
    ];
  }
  return fallback;
}

export function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const clamped = Math.min(1, Math.max(0, t));
  const inv = 1 - clamped;
  return [
    Math.round(a[0] * clamped + b[0] * inv),
    Math.round(a[1] * clamped + b[1] * inv),
    Math.round(a[2] * clamped + b[2] * inv),
  ];
}

export function rgbCss(rgb: Rgb, alpha = 1): string {
  if (alpha >= 1) return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${Math.max(0, alpha).toFixed(3)})`;
}

function channelLinear(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgb: Rgb): number {
  return 0.2126 * channelLinear(rgb[0]) + 0.7152 * channelLinear(rgb[1]) + 0.0722 * channelLinear(rgb[2]);
}

export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** 从 CSS 变量读取器构建强类型时间轴调色板（纯函数，便于单测验证明暗主题与任意种子色对比度）。 */
export function buildTimelinePalette(
  getVar: (cssVarName: string) => string,
  options: { spectrogramBackdrop: boolean },
): TimelinePalette {
  const { spectrogramBackdrop } = options;
  const role = (name: string, fallback: Rgb = FALLBACK_RGB): Rgb =>
    parseRgbTriplet(getVar(`--${name}-rgb`), fallback);

  const fontFamily = getVar('--font').trim() || 'system-ui, sans-serif';

  const stage = role('stage', [232, 232, 240]);
  const stageHigh = role('stage-high', [246, 246, 250]);
  const stageLine = role('stage-line', [210, 210, 222]);
  const stageInk2 = role('stage-ink2', [80, 82, 95]);
  const stageInk3 = role('stage-ink3', [128, 130, 142]);
  const primary = role('primary', [1, 155, 254]);
  const onPrimary = role('on-primary', [255, 255, 255]);
  const primaryContainer = role('primary-container', [200, 232, 255]);
  const onPrimaryContainer = role('on-primary-container', [0, 42, 74]);
  const secondary = role('secondary', [90, 110, 130]);
  const secondaryContainer = role('secondary-container', [218, 226, 236]);
  const tertiary = role('tertiary', [124, 92, 180]);
  const tertiaryContainer = role('tertiary-container', [236, 224, 255]);
  const onSurface = role('on-surface', [28, 29, 34]);
  const inverseSurface = role('inverse-surface', [38, 40, 48]);
  const inverseOnSurface = role('inverse-on-surface', [244, 245, 248]);
  const wave = role('wave', [155, 168, 190]);
  const waveOn = role('wave-on', [118, 92, 180]);
  const clip2 = role('clip2', [190, 225, 215]);
  const warn = role('warn', [210, 145, 35]);
  const ok = role('ok', [50, 165, 115]);

  const surfaceRgb = mixRgb(stageHigh, stage, 0.45);
  const isDarkSurface = relativeLuminance(surfaceRgb) < 0.25;

  const darkGlassBg: Rgb = [15, 17, 26];
  const darkGlassBright: Rgb = [244, 246, 255];
  const darkGlassMuted: Rgb = [196, 204, 224];

  const tokenBaseRgb = mixRgb(tertiary, stageHigh, isDarkSurface ? 0.34 : 0.22);
  const rubyBaseRgb = mixRgb(secondary, stageHigh, isDarkSurface ? 0.36 : 0.24);
  const lineBarBaseRgb = mixRgb(stageHigh, stage, isDarkSurface ? 0.85 : 0.72);
  const waveRmsRgb = mixRgb(primary, wave, 0.55);
  const waveRmsPlayedRgb = mixRgb(primary, waveOn, 0.7);
  const waveVocalRgb = mixRgb(ok, primary, 0.5);
  const waveVocalPlayedRgb = mixRgb(ok, tertiary, 0.4);

  return {
    fontFamily,
    isDarkSurface,
    spectrogramBackdrop,
    surface: spectrogramBackdrop ? rgbCss(darkGlassBg) : rgbCss(surfaceRgb),
    m3Surface: rgbCss(surfaceRgb),
    m3Text: rgbCss(onSurface),
    m3Muted: rgbCss(stageInk3),
    rulerBg: rgbCss(mixRgb(stage, stageHigh, 0.55)),
    rulerText: rgbCss(stageInk3),
    outline: rgbCss(stageLine),
    grid: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.14)' : rgbCss(stageLine, 0.65),
    gridSub: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.06)' : rgbCss(stageLine, 0.32),
    text: spectrogramBackdrop ? rgbCss(darkGlassBright) : rgbCss(onSurface),
    muted: spectrogramBackdrop ? rgbCss(darkGlassMuted) : rgbCss(stageInk3),

    wavePeak: rgbCss(wave, isDarkSurface ? 0.78 : 0.72),
    wavePeakPlayed: rgbCss(waveOn, isDarkSurface ? 0.82 : 0.78),
    waveRms: rgbCss(waveRmsRgb, isDarkSurface ? 0.92 : 0.86),
    waveRmsPlayed: rgbCss(waveRmsPlayedRgb, 0.95),
    waveVocal: rgbCss(waveVocalRgb, isDarkSurface ? 0.86 : 0.8),
    waveVocalPlayed: rgbCss(waveVocalPlayedRgb, 0.95),
    waveOverlayScrim: 'rgba(10, 12, 18, 0.42)',
    waveOverlayHalo: 'rgba(8, 10, 16, 0.86)',
    waveOverlayStroke: 'rgba(248, 252, 255, 0.96)',
    waveOverlayStrokePlayed: 'rgba(162, 224, 255, 0.98)',
    waveOverlayFill: 'rgba(244, 249, 255, 0.16)',
    waveOverlayRmsFill: 'rgba(128, 212, 255, 0.36)',
    waveOverlayVocalStroke: 'rgba(126, 255, 218, 0.98)',
    waveOverlayVocalFill: 'rgba(92, 246, 200, 0.18)',
    waveOverlayVocalRmsFill: 'rgba(80, 242, 192, 0.38)',

    onsetHalo: spectrogramBackdrop ? 'rgba(8, 10, 16, 0.72)' : undefined,
    onsetLine: spectrogramBackdrop ? 'rgba(255, 232, 122, 0.94)' : rgbCss(warn, 0.62),
    onsetSnapLine: spectrogramBackdrop ? 'rgba(255, 248, 170, 1)' : rgbCss(warn, 0.95),
    pitchStroke: spectrogramBackdrop ? 'rgba(176, 255, 236, 0.98)' : rgbCss(ok, 0.95),
    pitchGlow: spectrogramBackdrop ? 'rgba(8, 10, 16, 0.88)' : rgbCss(ok, 0.25),

    lineBarFill: spectrogramBackdrop ? rgbCss(darkGlassBg, 0.76) : rgbCss(lineBarBaseRgb, 0.94),
    lineBarBorder: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.24)' : rgbCss(stageLine, 0.95),
    lineBarSelectedFill: rgbCss(primaryContainer, spectrogramBackdrop ? 0.92 : 0.96),
    lineBarSelectedBorder: rgbCss(primary, 0.9),
    lineBarText: spectrogramBackdrop ? rgbCss(darkGlassBright, 0.96) : rgbCss(onSurface),
    lineBarSelectedText: rgbCss(onPrimaryContainer),

    tokenTint: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.05)' : rgbCss(tertiary, isDarkSurface ? 0.09 : 0.07),
    tokenSelectedTint: spectrogramBackdrop ? rgbCss(primary, 0.16) : rgbCss(primary, isDarkSurface ? 0.14 : 0.12),
    tokenCutLine: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.36)' : rgbCss(stageInk2, isDarkSurface ? 0.34 : 0.26),
    tokenCutLineHover: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.92)' : rgbCss(primary, 0.95),
    pillHandleFill: rgbCss(primary),
    pillHandleStroke: spectrogramBackdrop ? rgbCss(darkGlassBg, 0.9) : rgbCss(onPrimary, 0.95),

    tokenCapsuleFill: spectrogramBackdrop ? rgbCss(darkGlassBg, 0.8) : rgbCss(tokenBaseRgb, 0.92),
    tokenCapsuleBorder: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.26)' : rgbCss(stageLine, 0.95),
    tokenCapsuleEstimatedFill: spectrogramBackdrop ? 'rgba(42, 46, 62, 0.72)' : rgbCss(stageLine, 0.75),
    tokenCapsuleSelectedFill: rgbCss(primary, 0.96),
    tokenCapsuleText: spectrogramBackdrop ? rgbCss(darkGlassBright, 0.96) : rgbCss(onSurface),
    tokenCapsuleSelectedText: rgbCss(onPrimary),

    rubyCapsuleFill: spectrogramBackdrop ? rgbCss(darkGlassBg, 0.78) : rgbCss(rubyBaseRgb, 0.92),
    rubyCapsuleBorder: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.22)' : rgbCss(stageLine, 0.9),
    rubyCapsuleSelectedFill: rgbCss(primary, 0.95),
    rubyCapsuleText: spectrogramBackdrop ? rgbCss(darkGlassBright, 0.94) : rgbCss(onSurface),
    rubyCapsuleSelectedText: rgbCss(onPrimary),

    playhead: spectrogramBackdrop ? 'rgba(255, 118, 160, 0.98)' : rgbCss(tertiary),
    playheadGlow: spectrogramBackdrop ? 'rgba(255, 118, 160, 0.34)' : rgbCss(tertiary, 0.22),
    loopFill: spectrogramBackdrop ? rgbCss(primary, 0.16) : rgbCss(tertiary, 0.12),
    loopBorder: spectrogramBackdrop ? rgbCss(primary, 0.6) : rgbCss(tertiary, 0.45),
    selectionBoxFill: rgbCss(primary, 0.18),
    selectionBoxBorder: rgbCss(primary, 0.88),
    hoverCrosshair: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.45)' : rgbCss(stageInk2, 0.4),
    tooltipBg: rgbCss(inverseSurface, 0.94),
    tooltipText: rgbCss(inverseOnSurface),
    tooltipBorder: rgbCss(stageLine, 0.35),

    minimapBg: rgbCss(mixRgb(stage, stageHigh, 0.7)),
    minimapWave: rgbCss(wave, isDarkSurface ? 0.72 : 0.78),
    minimapDim: isDarkSurface ? 'rgba(0, 0, 0, 0.38)' : 'rgba(20, 24, 38, 0.12)',
    minimapViewportFill: rgbCss(primary, isDarkSurface ? 0.2 : 0.14),
    minimapViewportBorder: rgbCss(primary, 0.85),
    minimapHandle: rgbCss(primary),

    branchRoleAccent: {
      primary: rgbCss(primary),
      translation: rgbCss(tertiary),
      annotation: rgbCss(ok),
      custom: rgbCss(secondary),
    },
    branchLineFill: rgbCss(mixRgb(stageHigh, stage, 0.82), 0.96),
    branchLineBorder: rgbCss(stageLine, 0.95),
    branchTokenFill: rgbCss(tokenBaseRgb, 0.9),
    branchRubyFill: rgbCss(rubyBaseRgb, 0.92),
    branchRubyBorder: rgbCss(stageLine, 0.9),
    branchRubyText: rgbCss(onSurface),
    bands: [
      rgbCss(primaryContainer),
      rgbCss(clip2),
      rgbCss(tertiaryContainer),
      rgbCss(secondaryContainer),
    ],
  };
}

export function readTimelinePalette(spectrogramBackdrop: boolean): TimelinePalette {
  const style = getComputedStyle(document.documentElement);
  return buildTimelinePalette((name) => style.getPropertyValue(name), { spectrogramBackdrop });
}
