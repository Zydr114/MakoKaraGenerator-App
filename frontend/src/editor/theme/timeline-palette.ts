// 仅消费当前风格已解析的色值与画笔。声学区铺频谱时使用深色覆层，参考轨始终跟随工作区。
import type { ColorRole } from './colors';
import { mixRgb, parseRgbTriplet, relativeLuminance, rgbCss, type Rgb } from './rgb';
import type { TimelinePalette, TimelineStyle } from './timeline';

/** 从 CSS 变量读取器构建强类型时间轴调色板（纯函数，便于单测验证明暗主题与任意种子色对比度）。 */
export function resolveTimelinePalette(
  getVar: (name: string) => string,
  spectrogramBackdrop: boolean,
  { radius, fontScale = 1, labelSize, tokenSize, detailSize, weight, waveform }: TimelineStyle,
): TimelinePalette {
  const role = (name: ColorRole, fallback: Rgb): Rgb =>
    parseRgbTriplet(getVar(`--${name}-rgb`), fallback);

  const fontFamily = getVar('--font').trim() || 'system-ui, sans-serif';
  const font = (size: number, fontWeight = weight) => {
    const px = fontScale === 1 ? size : Math.round(size * fontScale * 100) / 100;
    return { px, css: `${fontWeight} ${px}px ${fontFamily}` };
  };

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
  const {
    trackSurface = rgbCss(surfaceRgb),
    rulerBg = rgbCss(mixRgb(stage, stageHigh, 0.55)),
    minimapBg = rgbCss(mixRgb(stage, stageHigh, 0.7)),
    minimapWave = rgbCss(wave, isDarkSurface ? 0.72 : 0.78),
    ...waveInks
  } = waveform?.[isDarkSurface ? 'dark' : 'light'] ?? {};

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
    fonts: {
      mediaHint: font(labelSize, 400),
      ruler: font(detailSize),
      line: font(labelSize),
      lineSelected: font(labelSize, 600),
      ruby: font(detailSize),
      rubySelected: font(detailSize, 600),
      token: font(tokenSize),
      tokenSelected: font(tokenSize, 600),
      trackHint: font(11, 400),
      band: font(11),
      branchLine: font(11),
      branchToken: font(detailSize),
      branchRuby: font(9.5),
      tooltip: font(11),
    },
    radius: { ...radius },
    isDarkSurface,
    spectrogramBackdrop,
    surface: spectrogramBackdrop ? rgbCss(darkGlassBg) : trackSurface,
    spectrogramSurface: 'rgb(14, 12, 20)',
    trackSurface,
    trackText: rgbCss(onSurface),
    trackMuted: rgbCss(stageInk3),
    rulerBg,
    rulerText: rgbCss(stageInk3),
    outline: rgbCss(stageLine),
    grid: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.14)' : rgbCss(stageLine, 0.65),
    gridSub: spectrogramBackdrop ? 'rgba(255, 255, 255, 0.06)' : rgbCss(stageLine, 0.32),
    text: spectrogramBackdrop ? rgbCss(darkGlassBright) : rgbCss(onSurface),
    muted: spectrogramBackdrop ? rgbCss(darkGlassMuted) : rgbCss(stageInk3),

    waveAxis: 'rgba(128, 136, 152, 0.22)',
    waveOverlayAxis: 'rgba(255, 255, 255, 0.25)',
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

    minimapBg,
    minimapWave,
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
    ...(!spectrogramBackdrop && waveInks),
  };
}
