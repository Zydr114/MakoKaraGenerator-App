// Canvas 只消费已解析的颜色、字体和圆角。风格适配器随时间轴加载，不进入首屏。
import type { LyricBranchRole } from '../../protocol';
import { DEFAULT_SKIN, isSkinId, type SkinId } from './skin';
import { resolveTimelinePalette } from './timeline-palette';
import { md3Timeline } from './skins/md3/timeline';
import { fluentTimeline } from './skins/fluent/timeline';
import { adobeTimeline } from './skins/adobe/timeline';
import { macosTimeline } from './skins/macos/timeline';
import { synthTimeline } from './skins/synth/timeline';
import { popTimeline } from './skins/pop/timeline';

export interface TimelineFont {
  /** 字号同时用于限定文字裁剪区域。 */
  px: number;
  css: string;
}

export interface TimelinePalette {
  fonts: {
    mediaHint: TimelineFont;
    ruler: TimelineFont;
    line: TimelineFont;
    lineSelected: TimelineFont;
    ruby: TimelineFont;
    rubySelected: TimelineFont;
    token: TimelineFont;
    tokenSelected: TimelineFont;
    trackHint: TimelineFont;
    band: TimelineFont;
    branchLine: TimelineFont;
    branchToken: TimelineFont;
    branchRuby: TimelineFont;
    tooltip: TimelineFont;
  };
  radius: {
    line: number;
    token: number;
    ruby: number;
    band: number;
    branchLine: number;
    branchDetail: number;
    handle: number;
    tooltip: number;
  };
  isDarkSurface: boolean;
  spectrogramBackdrop: boolean;
  /** 主舞台底色（频谱/叠加模式下主声学区自绘深底，非频谱区域始终保持主题表面色） */
  surface: string;
  /** 频谱瓦片下方底色，分屏模式仅用于频谱一半。 */
  spectrogramSurface: string;
  /** 始终遵循当前亮/暗主题的舞台表面、主文字与次文字（供多分支轨、编排片段轨等非频谱区域使用） */
  trackSurface: string;
  trackText: string;
  trackMuted: string;
  /** 标尺与分隔线 */
  rulerBg: string;
  rulerText: string;
  outline: string;
  grid: string;
  gridSub: string;
  /** 有颜色时在波形后绘制幅度与时间细分网格。 */
  waveGrid?: string;
  text: string;
  muted: string;
  /** 波形颜色（普通 / 已播 / RMS 能量芯 / 人声滤波 / 频谱叠加高对比双描边） */
  waveAxis: string;
  waveOverlayAxis: string;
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
  /** 可选的播放头帽轮廓色。 */
  playheadOutline?: string;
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
  /** 多分支轨角色色与片段/前奏轨色带（始终遵循明暗主题，不受频谱深底污染） */
  branchRoleAccent: Record<LyricBranchRole, string>;
  branchLineFill: string;
  branchLineBorder: string;
  branchTokenFill: string;
  branchRubyFill: string;
  branchRubyBorder: string;
  branchRubyText: string;
  bands: readonly string[];
}

/** 独立波形配色。频谱及其文字、选区保留原有的高对比度画笔。 */
type WaveformColors = Partial<Pick<TimelinePalette,
  'trackSurface' | 'rulerBg' | 'gridSub' | 'waveGrid' | 'waveAxis' |
  'wavePeak' | 'wavePeakPlayed' | 'waveRms' | 'waveRmsPlayed' | 'waveVocal' | 'waveVocalPlayed' |
  'lineBarFill' | 'lineBarBorder' | 'tokenCapsuleFill' | 'tokenCapsuleBorder' | 'rubyCapsuleFill' | 'rubyCapsuleBorder' |
  'pitchStroke' | 'pitchGlow' | 'playhead' | 'playheadGlow' | 'playheadOutline' | 'minimapBg' | 'minimapWave'
>>;

export interface TimelineStyle {
  radius: TimelinePalette['radius'];
  /** 按主题整体调节画布文字，包括标尺、参考轨与提示。 */
  fontScale?: number;
  labelSize: number;
  tokenSize: number;
  detailSize: number;
  weight: number;
  waveform?: { light: WaveformColors; dark: WaveformColors };
}

const styles = {
  md3: md3Timeline,
  fluent: fluentTimeline,
  adobe: adobeTimeline,
  macos: macosTimeline,
  synth: synthTimeline,
  pop: popTimeline,
} satisfies Record<SkinId, TimelineStyle>;

export function buildTimelinePalette(
  getVar: (name: string) => string,
  { spectrogramBackdrop, skin = DEFAULT_SKIN }: { spectrogramBackdrop: boolean; skin?: SkinId },
): TimelinePalette {
  return resolveTimelinePalette(getVar, spectrogramBackdrop, styles[skin]);
}

export function readTimelinePalette(spectrogramBackdrop: boolean): TimelinePalette {
  const style = getComputedStyle(document.documentElement);
  const skin = document.documentElement.dataset.skin;
  return buildTimelinePalette((name) => style.getPropertyValue(name), {
    spectrogramBackdrop,
    skin: isSkinId(skin) ? skin : DEFAULT_SKIN,
  });
}

/** 主题、明暗、字体变化都会使画布的离屏缓存失效。 */
export function observeTimelinePalette(spectrogramBackdrop: boolean, onChange: (palette: TimelinePalette) => void): () => void {
  let active = true;
  const refresh = () => {
    if (active) onChange(readTimelinePalette(spectrogramBackdrop));
  };
  refresh();
  const observer = new MutationObserver(refresh);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-mode', 'data-skin'] });
  const fontSet = document.fonts;
  fontSet?.addEventListener?.('loadingdone', refresh);
  void fontSet?.ready?.then(refresh);
  return () => {
    active = false;
    observer.disconnect();
    fontSet?.removeEventListener?.('loadingdone', refresh);
  };
}
