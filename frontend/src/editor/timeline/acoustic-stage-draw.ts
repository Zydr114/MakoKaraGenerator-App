// 覆盖式声学舞台 Canvas 绘制原语：
// - d3-shape 单调三次曲线双层波形（Peak 外层 + RMS 内芯）与高倍放大真实 PCM 曲线
// - 高清多尺度分块 STFT 频谱渲染（全曲概览 + 10s 高精 Tile）
// - 声学辅助层：瞬态 Onset 线、F0 人声音高轮廓
// - 边缘胶囊（22px 行顶条 / 18px 注音带 / 26px Token 胶囊）+ 全高轻透染色 + 贯穿切分线 + 悬停 Pill 抓手

import type { PerformerMarkers } from '../model/performers';
import { area, curveMonotoneX, line } from 'd3-shape';
import type { LyricBeatTarget } from '../../protocol';
import { freqToMelNorm, type WorldAlignedWaveform } from '../audio/audio-analysis-dsp';
import type { AudioAnalysisEngine } from '../audio/audio-analysis-engine';
import { PITCH_MAX_HZ, PITCH_MIN_HZ } from '../audio/audio-analysis-protocol';
import { isTimed, type EditorLine, type Selection } from '../model/lyrics';
import { getLineTimingPlan } from '../lyrics/stage-wipe-engine';
import type { PeakSource } from '../model/peaks';
import { rubyBandSelected, type RubyBand } from '../model/ruby-segments';
import { formatTime, frameDurationUs, type FrameRate } from '../model/time';
import { endUs, tickStepUs, ticks, xOf, type Viewport } from '../model/timeline';
import type { OverlayLyricRow, OverlayStageGeometry, VerticalBand } from '../model/timeline-overlay-layout';
import type { StageBand } from '../model/unified-tracks';
import { syncCanvasResolution } from './canvas-dpr';
import type { TimelineFont, TimelinePalette } from '../theme/timeline';
import type { TimelinePreferences } from './timeline-preferences';

export type { StageBand } from '../model/unified-tracks';

export interface StageClipTrack {
  id: string;
  empty: string;
  bands: readonly StageBand[];
}

export interface DragVisualState {
  mode: 'lineEdge' | 'lineShift' | 'tokenEdge' | 'rubyEdge' | 'scrub' | 'box' | 'pan';
  /** 正在拖动的边界时间或整行平移量（微秒）。 */
  currentUs: number;
  originUs: number;
  deltaUs: number;
  snappedTo: 'none' | 'frame' | 'onset';
  /** 整行平移时目标行 ID。 */
  shiftLineId?: string | undefined;
  /** 边界拖动时按 ID 覆写的临时时间范围。 */
  overrides: ReadonlyMap<string, { startUs: number; endUs: number }>;
  /** 只读框选的起止像素 X。 */
  boxStartX?: number | undefined;
  boxCurrentX?: number | undefined;
  /** 当前指针屏幕坐标（用于跟随读数气泡）。 */
  pointerX: number;
  pointerY: number;
}

export interface HoverVisualState {
  x: number;
  y: number;
  /** 若悬停在 Token/Line/Ruby 切分边界上，记录其时间与所在区域以绘 Pill 抓手。 */
  cutEdge?: {
    us: number;
    bandTop: number;
    bandBottom: number;
    inCore: boolean;
  } | undefined;
}

interface WaveEnvelopePoint {
  x: number;
  yTop: number;
  yBottom: number;
}

const PCM_ZOOM_THRESHOLD_SAMPLES_PER_PX = 2.5;

export function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const width = Math.max(0, w);
  const height = Math.max(0, h);
  const radius = Math.min(r, width / 2, height / 2);
  ctx.beginPath();
  if (radius <= 0.5) {
    ctx.rect(x, y, width, height);
    return;
  }
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawClippedLabel(
  ctx: CanvasRenderingContext2D,
  font: TimelineFont,
  text: string,
  x0: number,
  x1: number,
  area: VerticalBand,
  color: string,
): void {
  const px = Math.min(font.px, Math.floor(area.height));
  const centerY = area.top + area.height / 2;
  x0 = Math.max(0, x0);
  const avail = x1 - x0 - 8;
  if (avail < 8 || px < 7 || !text) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x0 + 4, area.top, avail, area.height);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.font = px === font.px ? font.css : font.css.replace(`${font.px}px`, `${px}px`);
  ctx.textBaseline = 'middle';
  // 水平 X 与外框共用连续浮点坐标防固定播放头滚屏时相对外框抖动；垂直 Y 取整保持字形锐利
  ctx.fillText(text, x0 + 5, Math.round(centerY));
  ctx.restore();
}

function drawSpectrogramRegion(
  ctx: CanvasRenderingContext2D,
  viewport: Viewport,
  top: number,
  height: number,
  analysis: AudioAnalysisEngine | undefined,
  prefs: TimelinePreferences,
  palette: TimelinePalette,
): void {
  const width = viewport.widthPx;
  ctx.save();
  ctx.fillStyle = palette.spectrogramSurface;
  ctx.fillRect(0, top, width, height);

  if (!analysis || height <= 2) {
    ctx.restore();
    return;
  }

  const vpEndUs = endUs(viewport);
  const { overview, tiles } = analysis.getSpectrogramRenderables(
    viewport.startUs,
    vpEndUs,
    prefs.colorMap,
    prefs.spectrogramMinDb,
    prefs.spectrogramMaxDb,
  );

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (overview && overview.endUs > overview.startUs) {
    const ox0 = xOf(viewport, overview.startUs);
    const ox1 = xOf(viewport, overview.endUs);
    if (ox1 > 0 && ox0 < width) {
      ctx.drawImage(overview.image, ox0, top, ox1 - ox0, height);
    }
  }

  for (const tile of tiles) {
    if (tile.endUs <= tile.startUs) continue;
    const tx0 = xOf(viewport, tile.startUs);
    const tx1 = xOf(viewport, tile.endUs);
    if (tx1 <= 0 || tx0 >= width) continue;
    ctx.drawImage(tile.image, tx0, top, tx1 - tx0, height);
  }

  ctx.restore();
}

function drawEnvelopeSegment(
  ctx: CanvasRenderingContext2D,
  points: readonly WaveEnvelopePoint[],
  fillStyle: string | CanvasGradient,
  strokeStyle?: string | CanvasGradient,
  haloStyle?: string,
): void {
  if (points.length === 0) return;
  const gen = area<WaveEnvelopePoint>()
    .x((d) => d.x)
    .y0((d) => d.yTop)
    .y1((d) => d.yBottom)
    .curve(curveMonotoneX)
    .context(ctx);

  ctx.beginPath();
  gen(points);
  ctx.fillStyle = fillStyle;
  ctx.fill();

  if (strokeStyle) {
    const topLine = line<WaveEnvelopePoint>()
      .x((d) => d.x)
      .y((d) => d.yTop)
      .curve(curveMonotoneX)
      .context(ctx);
    const bottomLine = line<WaveEnvelopePoint>()
      .x((d) => d.x)
      .y((d) => d.yBottom)
      .curve(curveMonotoneX)
      .context(ctx);

    ctx.save();
    ctx.lineJoin = 'round';
    if (haloStyle) {
      ctx.strokeStyle = haloStyle;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      topLine(points);
      ctx.stroke();
      ctx.beginPath();
      bottomLine(points);
      ctx.stroke();
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = haloStyle ? 1.5 : 1;
    ctx.beginPath();
    topLine(points);
    ctx.stroke();
    ctx.beginPath();
    bottomLine(points);
    ctx.stroke();
    ctx.restore();
  }
}

function drawWorldAlignedChannel(
  ctx: CanvasRenderingContext2D,
  wave: WorldAlignedWaveform,
  viewport: Viewport,
  centerY: number,
  halfAmp: number,
  peakFill: string | CanvasGradient,
  rmsFill: string | CanvasGradient | undefined,
  overlayStroke?: string | CanvasGradient,
  overlayHalo?: string,
): void {
  const len = wave.timesUs.length;
  if (len === 0) return;
  const peakSeg: WaveEnvelopePoint[] = [];
  const rmsSeg: WaveEnvelopePoint[] = [];

  for (let i = 0; i < len; i++) {
    const x = xOf(viewport, wave.timesUs[i]!);
    const lo = wave.min[i]!;
    const hi = wave.max[i]!;
    const yTop = Math.min(centerY - Math.min(1, Math.max(-1, hi)) * halfAmp, centerY - 0.5);
    const yBottom = Math.max(centerY - Math.max(-1, Math.min(1, lo)) * halfAmp, centerY + 0.5);
    peakSeg.push({ x, yTop, yBottom });

    if (rmsFill) {
      const r = Math.min(1, Math.max(0, wave.rms[i]!));
      rmsSeg.push({ x, yTop: centerY - r * halfAmp, yBottom: centerY + r * halfAmp });
    }
  }

  if (peakSeg.length >= 2) {
    drawEnvelopeSegment(ctx, peakSeg, peakFill, overlayStroke, overlayHalo);
  } else if (peakSeg.length === 1) {
    const p = peakSeg[0]!;
    ctx.fillStyle = peakFill;
    ctx.fillRect(p.x, p.yTop, 1.5, Math.max(1, p.yBottom - p.yTop));
  }
  if (rmsFill && rmsSeg.length >= 2) {
    drawEnvelopeSegment(ctx, rmsSeg, rmsFill);
  }
}

/** 降级 PeakSource 的世界时间对齐绘制：将查询网格锁在世界时间整数倍上，避免固定播放头平移时抖动。 */
function drawWorldAlignedFallbackPeaks(
  ctx: CanvasRenderingContext2D,
  peaks: PeakSource,
  viewport: Viewport,
  centerY: number,
  halfAmp: number,
  peakFill: string | CanvasGradient,
  overlayStroke?: string | CanvasGradient,
  overlayHalo?: string,
): void {
  const stepPx = 1.5;
  const rawStepUs = Math.max(1, viewport.usPerPx * stepPx);
  // 量化步长到 2 的幂次微秒，使世界网格在微调或滚动时保持绝对稳定
  const gridUs = Math.max(128, Math.pow(2, Math.floor(Math.log2(rawStepUs))));
  const firstBin = Math.floor(viewport.startUs / gridUs) - 2;
  const lastBin = Math.ceil(endUs(viewport) / gridUs) + 2;
  const count = Math.min(4096, Math.max(1, lastBin - firstBin + 1));
  const alignedStartUs = firstBin * gridUs;

  const cols = peaks.columns(alignedStartUs, gridUs, count);
  let peakSeg: WaveEnvelopePoint[] = [];

  const flush = () => {
    if (peakSeg.length >= 2) {
      drawEnvelopeSegment(ctx, peakSeg, peakFill, overlayStroke, overlayHalo);
    } else if (peakSeg.length === 1) {
      const p = peakSeg[0]!;
      ctx.fillStyle = peakFill;
      ctx.fillRect(p.x, p.yTop, 1.5, Math.max(1, p.yBottom - p.yTop));
    }
    peakSeg = [];
  };

  for (let i = 0; i < cols.min.length; i++) {
    const lo = cols.min[i]!;
    const hi = cols.max[i]!;
    if (Number.isNaN(lo) || Number.isNaN(hi)) {
      flush();
      continue;
    }
    const x = xOf(viewport, alignedStartUs + (i + 0.5) * gridUs);
    const yTop = Math.min(centerY - Math.min(1, Math.max(-1, hi)) * halfAmp, centerY - 0.5);
    const yBottom = Math.max(centerY - Math.max(-1, Math.min(1, lo)) * halfAmp, centerY + 0.5);
    peakSeg.push({ x, yTop, yBottom });
  }
  flush();
}

function drawPcmCurve(
  ctx: CanvasRenderingContext2D,
  samples: Float32Array,
  startSample: number,
  strideSamples: number,
  sampleRate: number,
  viewport: Viewport,
  centerY: number,
  halfAmp: number,
  stroke: string | CanvasGradient,
  showSampleDots: boolean,
  axisColor: string,
  haloStroke?: string,
): void {
  if (samples.length < 2 || sampleRate <= 0) return;
  const pts: Array<{ x: number; y: number }> = [];
  const usPerSample = 1_000_000 / sampleRate;

  for (let i = 0; i < samples.length; i++) {
    const sampleIdx = startSample + i * strideSamples;
    const x = xOf(viewport, sampleIdx * usPerSample);
    if (x < -12) continue;
    if (x > viewport.widthPx + 12) break;
    const v = Math.min(1, Math.max(-1, samples[i]!));
    pts.push({ x, y: centerY - v * halfAmp });
  }
  if (pts.length < 2) return;

  // 零轴参考细线
  ctx.save();
  ctx.strokeStyle = axisColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, centerY + 0.5);
  ctx.lineTo(viewport.widthPx, centerY + 0.5);
  ctx.stroke();

  const curve = line<{ x: number; y: number }>()
    .x((d) => d.x)
    .y((d) => d.y)
    .curve(curveMonotoneX)
    .context(ctx);

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (haloStroke) {
    ctx.strokeStyle = haloStroke;
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    curve(pts);
    ctx.stroke();
  }

  ctx.strokeStyle = stroke;
  ctx.lineWidth = haloStroke ? 1.8 : 1.6;
  ctx.beginPath();
  curve(pts);
  ctx.stroke();

  if (showSampleDots && pts.length <= 260) {
    ctx.fillStyle = stroke;
    for (const p of pts) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawWaveformRegion(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  viewport: Viewport,
  top: number,
  height: number,
  playheadUs: number,
  peaks: PeakSource | undefined,
  analysis: AudioAnalysisEngine | undefined,
  prefs: TimelinePreferences,
  palette: TimelinePalette,
  overSpectrogram: boolean,
): void {
  const width = Math.ceil(viewport.widthPx);
  if (height <= 4 || width <= 1) return;

  const splitRatio = Math.min(1, Math.max(0, xOf(viewport, playheadUs) / Math.max(1, width)));
  const makeGrad = (playedColor: string, unplayedColor: string): CanvasGradient => {
    const grad = ctx.createLinearGradient(0, 0, width, 0);
    grad.addColorStop(0, playedColor);
    grad.addColorStop(splitRatio, playedColor);
    grad.addColorStop(splitRatio, unplayedColor);
    grad.addColorStop(1, unplayedColor);
    return grad;
  };

  const isVocal = prefs.waveformSource === 'vocal';
  const peakFill = overSpectrogram
    ? isVocal
      ? palette.waveOverlayVocalFill
      : palette.waveOverlayFill
    : makeGrad(
        isVocal ? palette.waveVocalPlayed : palette.wavePeakPlayed,
        isVocal ? palette.waveVocal : palette.wavePeak,
      );
  const rmsFill = !prefs.showRms
    ? undefined
    : overSpectrogram
      ? isVocal
        ? palette.waveOverlayVocalRmsFill
        : palette.waveOverlayRmsFill
      : makeGrad(
          isVocal ? palette.waveVocalPlayed : palette.waveRmsPlayed,
          isVocal ? palette.waveVocal : palette.waveRms,
        );
  const overlayStroke = overSpectrogram
    ? isVocal
      ? palette.waveOverlayVocalStroke
      : makeGrad(palette.waveOverlayStrokePlayed, palette.waveOverlayStroke)
    : undefined;
  const overlayHalo = overSpectrogram ? palette.waveOverlayHalo : undefined;

  // 若高倍缩放且 Worker 就绪，无缝切换为原始 PCM 连续采样曲线
  const info = analysis?.audioInfo;
  const samplesPerPx = info && info.sampleRate > 0 ? (viewport.usPerPx * info.sampleRate) / 1_000_000 : Infinity;
  if (analysis && analysis.state === 'ready' && samplesPerPx <= PCM_ZOOM_THRESHOLD_SAMPLES_PER_PX) {
    const slice = analysis.queryPcmSlice(prefs.waveformSource, viewport.startUs, endUs(viewport), width);
    if (slice) {
      const stroke = overSpectrogram
        ? overlayStroke!
        : makeGrad(
            isVocal ? palette.waveVocalPlayed : palette.waveRmsPlayed,
            isVocal ? palette.waveVocal : palette.waveRms,
          );
      const axisColor = overSpectrogram ? palette.waveOverlayAxis : palette.waveAxis;
      const showDots = samplesPerPx < 0.25 && slice.strideSamples === 1;
      if (prefs.channelMode === 'stereo' && slice.left && slice.right) {
        const laneH = height / 2;
        drawPcmCurve(ctx, slice.left, slice.startSample, slice.strideSamples, slice.sampleRate, viewport, top + laneH * 0.5, laneH * 0.42, stroke, showDots, axisColor, overlayHalo);
        drawPcmCurve(ctx, slice.right, slice.startSample, slice.strideSamples, slice.sampleRate, viewport, top + laneH * 1.5, laneH * 0.42, stroke, showDots, axisColor, overlayHalo);
      } else {
        drawPcmCurve(ctx, slice.mono, slice.startSample, slice.strideSamples, slice.sampleRate, viewport, top + height * 0.5, height * 0.43, stroke, showDots, axisColor, overlayHalo);
      }
      return;
    }
  }

  // 优先使用 Web Worker 世界时间固定网格 Peak+RMS 金字塔（支持人声滤波、立体声与零抖动平滑滚屏）
  const analyzed =
    analysis && analysis.state !== 'unavailable'
      ? analysis.queryWorldAlignedWaveform(
          prefs.waveformSource,
          prefs.channelMode,
          viewport.startUs,
          endUs(viewport),
          viewport.usPerPx,
          1.5,
        )
      : undefined;

  if (analyzed) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, width, height);
    ctx.clip();
    if (prefs.channelMode === 'stereo' && analyzed.stereo) {
      const laneH = height / 2;
      drawWorldAlignedChannel(
        ctx,
        analyzed.stereo[0],
        viewport,
        top + laneH * 0.5,
        laneH * 0.42,
        peakFill,
        rmsFill,
        overlayStroke,
        overlayHalo,
      );
      drawWorldAlignedChannel(
        ctx,
        analyzed.stereo[1],
        viewport,
        top + laneH * 1.5,
        laneH * 0.42,
        peakFill,
        rmsFill,
        overlayStroke,
        overlayHalo,
      );
    } else {
      drawWorldAlignedChannel(
        ctx,
        analyzed.mono,
        viewport,
        top + height * 0.5,
        height * 0.43,
        peakFill,
        rmsFill,
        overlayStroke,
        overlayHalo,
      );
    }
    ctx.restore();
    // 若同时存在后端 peaks，保持 smoke test 兼容属性
    if (peaks && 'loadedChunks' in peaks) {
      canvas.dataset.waveformChunks = String((peaks as { loadedChunks: number }).loadedChunks);
    }
    return;
  }

  // 降级链路：使用现有后端分块或主线程解码峰值，同样采用世界时间对齐单调平滑曲线防抖动
  if (peaks) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, top, width, height);
    ctx.clip();
    drawWorldAlignedFallbackPeaks(
      ctx,
      peaks,
      viewport,
      top + height * 0.5,
      height * 0.43,
      peakFill,
      overlayStroke,
      overlayHalo,
    );
    ctx.restore();
    if ('loadedChunks' in peaks) {
      canvas.dataset.waveformChunks = String((peaks as { loadedChunks: number }).loadedChunks);
    }
  }
}

/** 在升序数值数组中二分查找首个 >= target 的索引；若全部小于 target 则返回 values.length。 */
export function lowerBound(values: ArrayLike<number>, target: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (values[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function drawOnsetMarkers(
  ctx: CanvasRenderingContext2D,
  viewport: Viewport,
  top: number,
  bottom: number,
  onsetsUs: Float64Array | undefined,
  palette: TimelinePalette,
  snappedUs?: number | undefined,
): void {
  if (!onsetsUs || onsetsUs.length === 0) return;
  const vpStart = viewport.startUs;
  const vpEnd = endUs(viewport);

  const visibleXs: number[] = [];
  for (let i = lowerBound(onsetsUs, vpStart); i < onsetsUs.length; i++) {
    const t = onsetsUs[i]!;
    if (t > vpEnd) break;
    visibleXs.push(Math.round(xOf(viewport, t)) + 0.5);
  }

  const hasVisible = visibleXs.length > 0;
  if (!hasVisible && snappedUs === undefined) return;

  ctx.save();
  if (hasVisible) {
    const buildPath = () => {
      ctx.beginPath();
      for (let i = 0; i < visibleXs.length; i++) {
        const x = visibleXs[i]!;
        ctx.moveTo(x, top);
        ctx.lineTo(x, bottom);
      }
    };

    if (palette.onsetHalo) {
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = palette.onsetHalo;
      ctx.lineWidth = 3;
      buildPath();
      ctx.stroke();
    }

    ctx.lineWidth = palette.onsetHalo ? 1.25 : 1;
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = palette.onsetLine;
    buildPath();
    ctx.stroke();
  }

  if (snappedUs !== undefined) {
    const sx = Math.round(xOf(viewport, snappedUs)) + 0.5;
    if (sx >= 0 && sx <= viewport.widthPx) {
      ctx.setLineDash([]);
      ctx.strokeStyle = palette.onsetSnapLine;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sx, top);
      ctx.lineTo(sx, bottom);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function drawPitchContour(
  ctx: CanvasRenderingContext2D,
  viewport: Viewport,
  top: number,
  height: number,
  analysis: AudioAnalysisEngine | undefined,
  palette: TimelinePalette,
): void {
  const contour = analysis?.getPitchContour();
  if (!contour || contour.timesUs.length === 0 || height <= 8) return;

  const vpStart = viewport.startUs;
  const vpEnd = endUs(viewport);
  const { timesUs, freqsHz, clarities } = contour;

  // 按时间缺口（>90ms）或音乐音程大跳（>5 半音）切分成连续乐句段，避免高音区线性 Hz 误断
  interface PitchPoint {
    x: number;
    y: number;
    conf: number;
  }
  const segments: PitchPoint[][] = [];
  let current: PitchPoint[] = [];
  let prevTime = -Infinity;
  let prevFreq = 0;

  const minTimeUs = vpStart - 90_000;
  const maxTimeUs = vpEnd + 90_000;
  for (let i = lowerBound(timesUs, minTimeUs); i < timesUs.length; i++) {
    const t = timesUs[i]!;
    if (t > maxTimeUs) break;
    const f = freqsHz[i]!;
    const conf = clarities[i] ?? 0.8;
    const x = xOf(viewport, t);
    const norm = freqToMelNorm(f, PITCH_MIN_HZ, PITCH_MAX_HZ);
    const y = top + (1 - norm) * (height - 8) + 4;
    const semitoneJump = prevFreq > 0 ? Math.abs(12 * Math.log2(f / prevFreq)) : 0;
    const gap = t - prevTime > 90_000 || semitoneJump > 5.0;
    if (gap && current.length > 0) {
      segments.push(current);
      current = [];
    }
    current.push({ x, y, conf });
    prevTime = t;
    prevFreq = f;
  }
  if (current.length > 0) segments.push(current);
  if (segments.length === 0) return;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const drawPass = (strokeStyle: string, lineWidth: number, baseAlpha: number) => {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    for (const seg of segments) {
      if (seg.length < 2) continue;
      let avgConf = 0;
      for (const pt of seg) avgConf += pt.conf;
      avgConf /= seg.length;
      ctx.globalAlpha = baseAlpha * Math.min(1, Math.max(0.42, 0.35 + 0.7 * avgConf));
      ctx.beginPath();
      ctx.moveTo(seg[0]!.x, seg[0]!.y);
      for (let i = 1; i < seg.length; i++) {
        ctx.lineTo(seg[i]!.x, seg[i]!.y);
      }
      ctx.stroke();
    }
  };

  drawPass(palette.pitchGlow, palette.spectrogramBackdrop ? 5.2 : 4.5, 1);
  drawPass(palette.pitchStroke, palette.spectrogramBackdrop ? 2.2 : 2.0, 1);
  ctx.restore();
}

export interface AcousticBackdropCache {
  backingWidth: number;
  backingHeight: number;
  cssWidth: number;
  cssHeight: number;
  geometry: OverlayStageGeometry;
  vpStartUs: number;
  vpUsPerPx: number;
  vpWidthPx: number;
  palette: TimelinePalette;
  prefs: TimelinePreferences;
  peaks: PeakSource | undefined;
  peaksVersion: number;
  peaksFallback: string | undefined;
  peaksError: string | undefined;
  analysis: AudioAnalysisEngine | undefined;
  analysisVersion: number;
  frameRate: FrameRate | undefined;
  loopStartUs: number | undefined;
  loopEndUs: number | undefined;
  activeSnapUs: number | undefined;
  unplayedCanvas: HTMLCanvasElement | null;
  playedCanvas: HTMLCanvasElement | null;
  unplayedValid: boolean;
  playedValid: boolean;
  waveformChunks: string | undefined;
}

export interface AcousticBackdropCacheSlot {
  current: AcousticBackdropCache | null;
}

export interface AcousticCapsulesCache {
  backingWidth: number;
  backingHeight: number;
  cssWidth: number;
  cssHeight: number;
  geometry: OverlayStageGeometry;
  vpStartUs: number;
  vpUsPerPx: number;
  vpWidthPx: number;
  palette: TimelinePalette;
  lines: readonly EditorLine[];
  rowByLine: ReadonlyMap<string, OverlayLyricRow> | undefined;
  rubyBands: readonly RubyBand[];
  selection: Selection | undefined;
  marked: ReadonlySet<string> | undefined;
  performerMarkers: PerformerMarkers | undefined;
  followSpans: ReadonlyMap<string, { startUs: number; endUs: number }> | undefined;
  tracks: readonly StageClipTrack[] | undefined;
  liveBeatTarget: LyricBeatTarget | null | undefined;
  drag: DragVisualState | null;
  canvas: HTMLCanvasElement;
}

export interface AcousticCapsulesCacheSlot {
  current: AcousticCapsulesCache | null;
}

export interface DrawBaseParams {
  canvas: HTMLCanvasElement;
  geometry: OverlayStageGeometry;
  viewport: Viewport;
  palette: TimelinePalette;
  prefs: TimelinePreferences;
  lines: readonly EditorLine[];
  rowByLine?: ReadonlyMap<string, OverlayLyricRow> | undefined;
  rubyBands: readonly RubyBand[];
  selection?: Selection | undefined;
  marked?: ReadonlySet<string> | undefined;
  performerMarkers?: PerformerMarkers | undefined;
  followSpans?: ReadonlyMap<string, { startUs: number; endUs: number }> | undefined;
  frameRate?: FrameRate | undefined;
  tracks?: readonly StageClipTrack[] | undefined;
  loop?: { startUs: number; endUs: number } | undefined;
  peaks?: PeakSource | undefined;
  peaksVersion?: number | undefined;
  peaksFallback?: string | undefined;
  peaksError?: string | undefined;
  analysis?: AudioAnalysisEngine | undefined;
  analysisVersion?: number | undefined;
  playheadUs: number;
  playing: boolean;
  liveBeatTarget?: LyricBeatTarget | null | undefined;
  drag: DragVisualState | null;
  backdropCache?: AcousticBackdropCacheSlot | undefined;
  capsulesCache?: AcousticCapsulesCacheSlot | undefined;
}

function paintBackdropLayer(
  ctx: CanvasRenderingContext2D,
  targetCanvas: HTMLCanvasElement,
  width: number,
  totalHeight: number,
  params: DrawBaseParams,
  backdropPlayheadUs: number,
): void {
  const { geometry, viewport, palette, prefs, frameRate, loop, peaks, peaksFallback, peaksError, analysis, drag } = params;

  // 1. 整体底色（非频谱区域保持主题表面色，频谱区自绘深色声学底）
  ctx.fillStyle = palette.trackSurface;
  ctx.fillRect(0, 0, width, totalHeight);

  // 2. 顶部标尺底色
  ctx.fillStyle = palette.rulerBg;
  ctx.fillRect(0, 0, width, geometry.ruler.height);

  // 3. 声学主背景（波形 / 频谱 / 叠加 / 分屏）
  const stageTop = geometry.stage.top;
  const stageH = geometry.stage.height;
  const acousticAreaTop = geometry.acousticCore.top;
  const acousticAreaBottom = geometry.acousticCore.bottom;
  const step = tickStepUs(viewport.usPerPx, 84);
  const frameUs = frameRate ? frameDurationUs(frameRate) : 0;
  const frameGrid = frameUs / viewport.usPerPx >= 8;

  // 细分线与标尺锁定同一时间原点。分屏只铺波形区，高倍缩放时让位给帧网格。
  if (palette.waveGrid && (prefs.viewMode === 'waveform' || prefs.viewMode === 'split')) {
    const bottom = prefs.viewMode === 'split' ? Math.round(stageTop + stageH / 2) : geometry.stage.bottom;
    ctx.strokeStyle = palette.waveGrid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (!frameGrid && step / viewport.usPerPx >= 64) {
      for (const t of ticks(viewport, step / 4)) {
        if (t % step === 0) continue;
        const x = Math.round(xOf(viewport, t)) + 0.5;
        ctx.moveTo(x, stageTop);
        ctx.lineTo(x, bottom);
      }
    }
    const divisions = (prefs.channelMode === 'stereo' ? 2 : 1) * 8;
    for (let i = 1; i < divisions; i++) {
      const y = Math.round(stageTop + (bottom - stageTop) * i / divisions) + 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    ctx.stroke();
  }

  if (prefs.viewMode === 'spectrogram') {
    drawSpectrogramRegion(ctx, viewport, stageTop, stageH, analysis, prefs, palette);
  } else if (prefs.viewMode === 'overlay') {
    drawSpectrogramRegion(ctx, viewport, stageTop, stageH, analysis, prefs, palette);
    // 叠加模式压暗纱层：保留频谱谐波纹理的同时大幅拉高波形、RMS、瞬态与 F0 图层对比度
    ctx.fillStyle = palette.waveOverlayScrim;
    ctx.fillRect(0, stageTop, width, stageH);
    drawWaveformRegion(ctx, targetCanvas, viewport, stageTop, stageH, backdropPlayheadUs, peaks, analysis, prefs, palette, true);
  } else if (prefs.viewMode === 'split') {
    const splitMid = Math.round(stageTop + stageH * 0.5);
    drawWaveformRegion(ctx, targetCanvas, viewport, stageTop, splitMid - stageTop, backdropPlayheadUs, peaks, analysis, prefs, palette, false);
    drawSpectrogramRegion(ctx, viewport, splitMid, stageTop + stageH - splitMid, analysis, prefs, palette);
    ctx.fillStyle = palette.outline;
    ctx.fillRect(0, splitMid, width, 1);
  } else {
    drawWaveformRegion(ctx, targetCanvas, viewport, stageTop, stageH, backdropPlayheadUs, peaks, analysis, prefs, palette, false);
  }

  // 无波形占位提示
  if (!peaks && (!analysis || analysis.state !== 'ready')) {
    ctx.fillStyle = palette.muted;
    ctx.font = palette.fonts.mediaHint.css;
    ctx.textBaseline = 'middle';
    const msg =
      peaksError ?? (peaksFallback === undefined ? '正在读取声学波形……' : '正在解码声学波形……');
    ctx.fillText(msg, 12, geometry.acousticCore.top + geometry.acousticCore.height / 2);
  }

  // 4. 帧网格（高倍放大时每帧 >= 8px 绘制淡网格）
  if (frameGrid) {
    ctx.strokeStyle = palette.gridSub;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const t of ticks(viewport, frameUs)) {
      const x = Math.round(xOf(viewport, t)) + 0.5;
      ctx.moveTo(x, stageTop);
      ctx.lineTo(x, geometry.stage.bottom);
    }
    ctx.stroke();
  }

  // 5. 标尺主刻度 + 垂直时间引导线
  ctx.strokeStyle = palette.gridSub;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const t of ticks(viewport, step)) {
    const x = Math.round(xOf(viewport, t)) + 0.5;
    ctx.moveTo(x, stageTop);
    ctx.lineTo(x, geometry.stage.bottom);
  }
  ctx.stroke();

  ctx.fillStyle = palette.rulerText;
  ctx.strokeStyle = palette.outline;
  ctx.font = palette.fonts.ruler.css;
  ctx.textBaseline = 'middle';
  ctx.beginPath();
  for (const t of ticks(viewport, step)) {
    const rawX = xOf(viewport, t);
    const x = Math.round(rawX) + 0.5;
    ctx.moveTo(x, geometry.ruler.height - 6);
    ctx.lineTo(x, geometry.ruler.height);
    if (t >= 0) {
      ctx.fillText(formatTime(t, { millis: step < 1_000_000 }), rawX + 4, Math.round(geometry.ruler.height / 2));
    }
  }
  ctx.moveTo(0, geometry.ruler.height - 0.5);
  ctx.lineTo(width, geometry.ruler.height - 0.5);
  ctx.stroke();

  // 6. 声学辅助层：Onset 瞬态竖线 & F0 音高轮廓
  if (prefs.showOnsets || prefs.snapMode === 'onset') {
    const onsets = analysis?.getOnsetsUs();
    const activeSnapUs = drag?.snappedTo === 'onset' ? drag.currentUs : undefined;
    drawOnsetMarkers(ctx, viewport, stageTop, geometry.stage.bottom, onsets, palette, activeSnapUs);
  }
  if (prefs.showPitch) {
    const pitchTop = prefs.viewMode === 'split' ? Math.round(stageTop + stageH * 0.5) : acousticAreaTop;
    const pitchH =
      prefs.viewMode === 'split'
        ? stageTop + stageH - pitchTop
        : Math.max(24, acousticAreaBottom - acousticAreaTop);
    drawPitchContour(ctx, viewport, pitchTop, pitchH, analysis, palette);
  }

  // 7. 循环区高亮
  if (loop) {
    const lx0 = xOf(viewport, loop.startUs);
    const lx1 = xOf(viewport, loop.endUs);
    if (lx1 > 0 && lx0 < width) {
      ctx.fillStyle = palette.loopFill;
      ctx.fillRect(lx0, 0, Math.max(1, lx1 - lx0), geometry.stage.bottom);
      ctx.strokeStyle = palette.loopBorder;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(lx0) + 0.5, 0);
      ctx.lineTo(Math.round(lx0) + 0.5, geometry.stage.bottom);
      ctx.moveTo(Math.round(lx1) + 0.5, 0);
      ctx.lineTo(Math.round(lx1) + 0.5, geometry.stage.bottom);
      ctx.stroke();
    }
  }
}

function paintOffscreenBackdrop(
  existing: HTMLCanvasElement | null,
  backingWidth: number,
  backingHeight: number,
  scaleX: number,
  scaleY: number,
  width: number,
  totalHeight: number,
  params: DrawBaseParams,
  backdropPlayheadUs: number,
): { canvas: HTMLCanvasElement; ok: boolean } {
  const offscreen = existing ?? document.createElement('canvas');
  if (offscreen.width !== backingWidth || offscreen.height !== backingHeight) {
    offscreen.width = backingWidth;
    offscreen.height = backingHeight;
  }
  const octx = offscreen.getContext('2d');
  if (!octx) return { canvas: offscreen, ok: false };
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, backingWidth, backingHeight);
  octx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
  delete offscreen.dataset.waveformChunks;
  paintBackdropLayer(octx, offscreen, width, totalHeight, params, backdropPlayheadUs);
  return { canvas: offscreen, ok: true };
}

/** 绘制静态/交互底层 Canvas：标尺、声学背景、辅助层、全高染色与切分线、行顶条/注音/Token 胶囊与底部片段轨。 */
export function drawAcousticBaseLayer(params: DrawBaseParams): void {
  const {
    canvas,
    geometry,
    viewport,
    palette,
    prefs,
    lines,
    rowByLine,
    rubyBands,
    selection,
    marked,
    followSpans,
    frameRate,
    tracks,
    loop,
    peaks,
    peaksVersion = 0,
    peaksFallback,
    peaksError,
    analysis,
    analysisVersion = 0,
    playheadUs,
    playing,
    liveBeatTarget,
    drag,
    backdropCache,
    capsulesCache,
  } = params;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const { cssWidth: width, cssHeight: totalHeight, backingWidth, backingHeight, scaleX, scaleY } = syncCanvasResolution(
    canvas,
    ctx,
    viewport.widthPx,
    geometry.totalHeight,
  );
  ctx.save();

  const activeSnapUs = drag?.snappedTo === 'onset' ? drag.currentUs : undefined;
  let drewFromCache = false;
  if (backdropCache && typeof document !== 'undefined') {
    const prev = backdropCache.current;
    const sameViewport =
      prev !== null &&
      prev.vpStartUs === viewport.startUs &&
      prev.vpUsPerPx === viewport.usPerPx &&
      prev.vpWidthPx === viewport.widthPx;

    if (!sameViewport) {
      // 视口发生变动（固定播放头跟随、滚轮缩放、缩略图平移、捏合缩放等）或首帧绘制：
      // 标记离屏快照失效但保留已有离屏画布实例以供后续静止视口复用，直接单次绘制底层背景。
      paintBackdropLayer(ctx, canvas, width, totalHeight, params, playheadUs);
      backdropCache.current = {
        backingWidth,
        backingHeight,
        cssWidth: width,
        cssHeight: totalHeight,
        geometry,
        vpStartUs: viewport.startUs,
        vpUsPerPx: viewport.usPerPx,
        vpWidthPx: viewport.widthPx,
        palette,
        prefs,
        peaks,
        peaksVersion,
        peaksFallback,
        peaksError,
        analysis,
        analysisVersion,
        frameRate,
        loopStartUs: loop?.startUs,
        loopEndUs: loop?.endUs,
        activeSnapUs,
        unplayedCanvas: prev?.unplayedCanvas ?? null,
        playedCanvas: prev?.playedCanvas ?? null,
        unplayedValid: false,
        playedValid: false,
        waveformChunks: canvas.dataset.waveformChunks,
      };
      drewFromCache = true;
    } else {
      // 连续两帧视口一致：启用静止视口离屏缓存，并在依赖变更时复用同尺寸后备存储按需填充。
      const cache = prev;
      const backdropInvalidated =
        cache.backingWidth !== backingWidth ||
        cache.backingHeight !== backingHeight ||
        cache.cssWidth !== width ||
        cache.cssHeight !== totalHeight ||
        cache.geometry !== geometry ||
        cache.palette !== palette ||
        cache.prefs !== prefs ||
        cache.peaks !== peaks ||
        cache.peaksVersion !== peaksVersion ||
        cache.peaksFallback !== peaksFallback ||
        cache.peaksError !== peaksError ||
        cache.analysis !== analysis ||
        cache.analysisVersion !== analysisVersion ||
        cache.frameRate !== frameRate ||
        cache.loopStartUs !== loop?.startUs ||
        cache.loopEndUs !== loop?.endUs ||
        cache.activeSnapUs !== activeSnapUs;

      if (backdropInvalidated) {
        cache.backingWidth = backingWidth;
        cache.backingHeight = backingHeight;
        cache.cssWidth = width;
        cache.cssHeight = totalHeight;
        cache.geometry = geometry;
        cache.palette = palette;
        cache.prefs = prefs;
        cache.peaks = peaks;
        cache.peaksVersion = peaksVersion;
        cache.peaksFallback = peaksFallback;
        cache.peaksError = peaksError;
        cache.analysis = analysis;
        cache.analysisVersion = analysisVersion;
        cache.frameRate = frameRate;
        cache.loopStartUs = loop?.startUs;
        cache.loopEndUs = loop?.endUs;
        cache.activeSnapUs = activeSnapUs;
        cache.unplayedValid = false;
        cache.playedValid = false;
        cache.waveformChunks = undefined;
      }

      const supportsSplitColor = prefs.viewMode !== 'spectrogram' && Boolean(peaks || analysis?.state === 'ready');
      const splitPx = supportsSplitColor
        ? Math.round(Math.min(width, Math.max(0, xOf(viewport, playheadUs))) * scaleX)
        : 0;
      const needUnplayed = !supportsSplitColor || splitPx < backingWidth;
      const needPlayed = supportsSplitColor && splitPx > 0;

      if (needUnplayed && !cache.unplayedValid) {
        const res = paintOffscreenBackdrop(
          cache.unplayedCanvas,
          backingWidth,
          backingHeight,
          scaleX,
          scaleY,
          width,
          totalHeight,
          params,
          -Infinity,
        );
        cache.unplayedCanvas = res.canvas;
        cache.unplayedValid = res.ok;
        if (res.ok) {
          cache.waveformChunks = res.canvas.dataset.waveformChunks;
        }
      }

      if (needPlayed && !cache.playedValid) {
        const res = paintOffscreenBackdrop(
          cache.playedCanvas,
          backingWidth,
          backingHeight,
          scaleX,
          scaleY,
          width,
          totalHeight,
          params,
          Infinity,
        );
        cache.playedCanvas = res.canvas;
        cache.playedValid = res.ok;
        if (res.ok && cache.waveformChunks === undefined) {
          cache.waveformChunks = res.canvas.dataset.waveformChunks;
        }
      }

      const canComposite =
        (!needUnplayed || (cache.unplayedValid && cache.unplayedCanvas !== null)) &&
        (!needPlayed || (cache.playedValid && cache.playedCanvas !== null));

      if (canComposite) {
        if (cache.waveformChunks !== undefined) {
          canvas.dataset.waveformChunks = cache.waveformChunks;
        }
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        if (!needPlayed) {
          ctx.drawImage(cache.unplayedCanvas!, 0, 0);
        } else if (!needUnplayed) {
          ctx.drawImage(cache.playedCanvas!, 0, 0);
        } else {
          ctx.drawImage(cache.playedCanvas!, 0, 0, splitPx, backingHeight, 0, 0, splitPx, backingHeight);
          const rest = backingWidth - splitPx;
          ctx.drawImage(cache.unplayedCanvas!, splitPx, 0, rest, backingHeight, splitPx, 0, rest, backingHeight);
        }
        ctx.restore();
        drewFromCache = true;
      }
    }
  }

  if (!drewFromCache) {
    paintBackdropLayer(ctx, canvas, width, totalHeight, params, playheadUs);
  }

  // 胶囊层离屏缓存（与 playheadUs 彻底解耦：播放头推进分色时 0 次 fillText/ctx.font/圆角路径，纯 GPU drawImage！）
  const paintCapsules = (targetCtx: CanvasRenderingContext2D) => {
    const vpStartUs = viewport.startUs;
    const vpEndUs = endUs(viewport);
    const visible = (s: number, e: number) => e >= vpStartUs && s <= vpEndUs;
    const isItemSelected = (id: string, fallback: boolean) => (marked ? marked.has(id) : fallback);
    const shiftOffsetOf = (lineId: string) =>
      drag?.mode === 'lineShift' && drag.shiftLineId === lineId ? drag.deltaUs : 0;
    const rowFor = (lineId: string) => rowByLine ? rowByLine.get(lineId) : geometry.lyricRows[0];
    const core = geometry.acousticCore;
    const drawRange = (x0: number, x1: number, selected: boolean) => {
      targetCtx.fillStyle = selected ? palette.tokenSelectedTint : palette.tokenTint;
      targetCtx.fillRect(x0, core.top, Math.max(1, x1 - x0), core.height);
      cutXs.add(Math.round(x0 * 10) / 10);
      cutXs.add(Math.round(x1 * 10) / 10);
    };

    // 8. 全高轻透染色与 1px 贯穿 Token 切分线（视觉中心保持通透；按行级时间包络 O(1) 跳过视口外与未计时行）
    const hasDragOverrides = !!drag && drag.overrides.size > 0;
    const cutXs = new Set<number>();
    for (const lineItem of lines) {
      const row = rowFor(lineItem.id);
      if (!row) continue;
      const shiftUs = shiftOffsetOf(lineItem.id);
      const isLiveLine = liveBeatTarget?.lineId === lineItem.id;
      if (geometry.compactOverlay && (!row.tokenBar.height || !getLineTimingPlan(lineItem).hasTiming)) {
        const range = drag?.overrides.get(`line:${lineItem.id}`) ?? followSpans?.get(lineItem.id)
          ?? (isTimed(lineItem) ? { startUs: lineItem.startUs + shiftUs, endUs: lineItem.endUs + shiftUs } : undefined);
        if (range && visible(range.startUs, range.endUs)) {
          drawRange(xOf(viewport, range.startUs), xOf(viewport, range.endUs), isItemSelected(lineItem.id, selection?.lineId === lineItem.id));
        }
        continue;
      }
      if (!hasDragOverrides && !isLiveLine) {
        const plan = getLineTimingPlan(lineItem);
        if (!plan.hasTiming || !visible(plan.minStartUs + shiftUs, plan.maxEndUs + shiftUs)) continue;
      }
      for (const token of lineItem.tokens) {
        const override = drag?.overrides.get(token.id);
        const baseTime = override ?? (isTimed(token) ? { startUs: token.startUs + shiftUs, endUs: token.endUs + shiftUs } : undefined);
        const isLiveToken =
          !liveBeatTarget?.segmentId && liveBeatTarget?.lineId === lineItem.id && liveBeatTarget.tokenId === token.id;
        if (!baseTime || !visible(baseTime.startUs, baseTime.endUs)) continue;

        const x0 = xOf(viewport, baseTime.startUs);
        const x1 = xOf(viewport, baseTime.endUs);
        const selected = isItemSelected(token.id, selection?.tokenId === token.id);
        drawRange(x0, x1, selected || isLiveToken);
      }
    }
    if (geometry.compactOverlay) {
      for (const { index } of geometry.clipRows) {
        for (const block of tracks?.[index]?.bands ?? []) {
          if (!visible(block.startUs, block.endUs)) continue;
          drawRange(xOf(viewport, block.startUs), xOf(viewport, block.endUs), block.selected);
        }
      }
    }

    if (cutXs.size > 0) {
      targetCtx.strokeStyle = palette.tokenCutLine;
      targetCtx.lineWidth = 1;
      targetCtx.beginPath();
      for (const cx of cutXs) {
        if (cx < 0 || cx > width) continue;
        targetCtx.moveTo(cx, geometry.compactOverlay ? geometry.stage.top : geometry.lineBar.bottom);
        targetCtx.lineTo(cx, geometry.compactOverlay ? geometry.stage.bottom : geometry.tokenBar.bottom);
      }
      targetCtx.stroke();
    }

    // 9. 按全曲分行结果绘制行块。
    for (const lineItem of lines) {
      const lineBar = rowFor(lineItem.id)?.lineBar;
      if (!lineBar?.height) continue;
      const followRange = followSpans?.get(lineItem.id);
      const shiftUs = shiftOffsetOf(lineItem.id);
      const override = drag?.overrides.get(`line:${lineItem.id}`);
      const range =
        override ??
        (followRange
          ? followRange
          : isTimed(lineItem)
            ? { startUs: lineItem.startUs + shiftUs, endUs: lineItem.endUs + shiftUs }
            : undefined);
      if (!range || !visible(range.startUs, range.endUs)) continue;

      const x0 = xOf(viewport, range.startUs);
      const x1 = xOf(viewport, range.endUs);
      const w = Math.max(1, x1 - x0 - 1);
      const selected = isItemSelected(lineItem.id, selection?.lineId === lineItem.id);

      targetCtx.save();
      roundedRectPath(targetCtx, x0 + 0.5, lineBar.top, w, lineBar.height, palette.radius.line);
      if (followRange) {
        targetCtx.fillStyle = palette.lineBarFill;
        targetCtx.globalAlpha = 0.72;
        targetCtx.fill();
        targetCtx.globalAlpha = 1;
        targetCtx.setLineDash([4, 3]);
        targetCtx.strokeStyle = selected ? palette.lineBarSelectedBorder : palette.lineBarBorder;
        targetCtx.lineWidth = selected ? 1.5 : 1;
        targetCtx.stroke();
      } else {
        targetCtx.fillStyle = selected ? palette.lineBarSelectedFill : palette.lineBarFill;
        targetCtx.fill();
        targetCtx.strokeStyle = selected ? palette.lineBarSelectedBorder : palette.lineBarBorder;
        targetCtx.lineWidth = selected ? 1.5 : 1;
        targetCtx.stroke();
      }
      const colors = params.performerMarkers?.lineColors.get(lineItem.id);
      if (colors?.length) {
        targetCtx.clip();
        const height = lineBar.height / colors.length;
        colors.forEach((color, i) => {
          targetCtx.fillStyle = color;
          targetCtx.fillRect(x0 + 1, lineBar.top + height * i, 3, height);
        });
      }
      targetCtx.restore();

      drawClippedLabel(
        targetCtx,
        selected ? palette.fonts.lineSelected : palette.fonts.line,
        lineItem.text,
        x0,
        x1,
        lineBar,
        selected ? palette.lineBarSelectedText : palette.lineBarText,
      );
    }

    // 10. 所有行共用注音带，允许重叠。
    if (geometry.showRuby && geometry.rubyBar.height > 0) {
      for (const band of rubyBands) {
        const rubyBar = rowFor(band.lineId)?.rubyBar;
        if (!rubyBar?.height) continue;
        const shiftUs = shiftOffsetOf(band.lineId);
        const override = drag?.overrides.get(`ruby:${band.id}`);
        const range = override ?? { startUs: band.startUs + shiftUs, endUs: band.endUs + shiftUs };
        const isLiveRuby =
          !!liveBeatTarget?.segmentId &&
          liveBeatTarget.lineId === band.lineId &&
          liveBeatTarget.tokenId === band.tokenId &&
          liveBeatTarget.segmentId === band.segmentId;
        if (!visible(range.startUs, range.endUs)) continue;

        const x0 = xOf(viewport, range.startUs);
        const x1 = xOf(viewport, range.endUs);
        const w = Math.max(1, x1 - x0 - 1);
        const selected = rubyBandSelected(band, selection);

        targetCtx.save();
        roundedRectPath(targetCtx, x0 + 0.5, rubyBar.top, w, rubyBar.height, palette.radius.ruby);
        if (band.follow && !isLiveRuby) {
          targetCtx.fillStyle = palette.rubyCapsuleFill;
          targetCtx.globalAlpha = 0.65;
          targetCtx.fill();
          targetCtx.globalAlpha = 1;
          targetCtx.setLineDash([3, 3]);
          targetCtx.strokeStyle = selected ? palette.rubyCapsuleSelectedFill : palette.rubyCapsuleBorder;
          targetCtx.lineWidth = selected ? 1.5 : 1;
          targetCtx.stroke();
        } else {
          targetCtx.fillStyle = selected || isLiveRuby ? palette.rubyCapsuleSelectedFill : palette.rubyCapsuleFill;
          targetCtx.fill();
          targetCtx.strokeStyle = isLiveRuby ? palette.playhead : palette.rubyCapsuleBorder;
          targetCtx.lineWidth = isLiveRuby ? 1.5 : 1;
          targetCtx.stroke();
        }
        targetCtx.restore();

        drawClippedLabel(
          targetCtx,
          selected ? palette.fonts.rubySelected : palette.fonts.ruby,
          band.text,
          x0,
          x1,
          rubyBar,
          selected || isLiveRuby ? palette.rubyCapsuleSelectedText : palette.rubyCapsuleText,
        );
      }
    }

    // 11. 所有行共用逐字带，与注音层序一致。
    for (const lineItem of lines) {
      const tokenBar = rowFor(lineItem.id)?.tokenBar;
      if (!tokenBar?.height) continue;
      const shiftUs = shiftOffsetOf(lineItem.id);
      const isLiveLine = liveBeatTarget?.lineId === lineItem.id;
      if (!hasDragOverrides && !isLiveLine) {
        const plan = getLineTimingPlan(lineItem);
        if (!plan.hasTiming || !visible(plan.minStartUs + shiftUs, plan.maxEndUs + shiftUs)) continue;
      }
      for (const token of lineItem.tokens) {
        const override = drag?.overrides.get(token.id);
        const range = override ?? (isTimed(token) ? { startUs: token.startUs + shiftUs, endUs: token.endUs + shiftUs } : undefined);
        const isLiveToken =
          !liveBeatTarget?.segmentId && liveBeatTarget?.lineId === lineItem.id && liveBeatTarget.tokenId === token.id;
        if (!range || !visible(range.startUs, range.endUs)) continue;

        const x0 = xOf(viewport, range.startUs);
        const x1 = xOf(viewport, range.endUs);
        const w = Math.max(1, x1 - x0 - 1.5);
        const selected = isItemSelected(token.id, selection?.tokenId === token.id);
        const isEstimated = token.status === 'estimated' || token.status === 'imported';

        targetCtx.save();
        roundedRectPath(targetCtx, x0 + 0.75, tokenBar.top, w, tokenBar.height, palette.radius.token);
        targetCtx.fillStyle =
          selected || isLiveToken
            ? palette.tokenCapsuleSelectedFill
            : isEstimated
              ? palette.tokenCapsuleEstimatedFill
              : palette.tokenCapsuleFill;
        targetCtx.fill();
        targetCtx.strokeStyle = isLiveToken
          ? palette.playhead
          : selected
            ? palette.tokenCapsuleSelectedFill
            : palette.tokenCapsuleBorder;
        targetCtx.lineWidth = isLiveToken ? 1.8 : 1;
        targetCtx.stroke();
        const colors = params.performerMarkers?.tokenColors.get(token.id);
        if (colors) {
          targetCtx.clip();
          if (colors.length) {
            const segmentWidth = w / colors.length;
            colors.forEach((color, i) => {
              targetCtx.fillStyle = color;
              targetCtx.fillRect(x0 + 0.75 + segmentWidth * i, tokenBar.top + 1, segmentWidth, 2);
            });
          } else {
            targetCtx.beginPath();
            targetCtx.setLineDash([3, 2]);
            targetCtx.lineWidth = 2;
            targetCtx.strokeStyle = palette.trackMuted;
            targetCtx.moveTo(x0 + 1, tokenBar.top + 2);
            targetCtx.lineTo(x0 + w, tokenBar.top + 2);
            targetCtx.stroke();
          }
        }
        targetCtx.restore();

        drawClippedLabel(
          targetCtx,
          selected || isLiveToken ? palette.fonts.tokenSelected : palette.fonts.token,
          token.text,
          x0,
          x1,
          tokenBar,
          selected || isLiveToken ? palette.tokenCapsuleSelectedText : palette.tokenCapsuleText,
        );
      }
    }

    // 12. 结构轨各行叠在波形与频谱上。
    if (tracks && tracks.length > 0) {
      for (const { index, area } of geometry.clipRows) {
        const track = tracks[index];
        if (!track) continue;
        const { top, height } = area;
        if (!geometry.compactOverlay) {
          targetCtx.fillStyle = palette.trackSurface;
          targetCtx.fillRect(0, top, width, height);
          targetCtx.fillStyle = palette.outline;
          targetCtx.fillRect(0, top, width, 1);
        }

        if (track.bands.length === 0) {
          targetCtx.fillStyle = palette.trackMuted;
          targetCtx.font = palette.fonts.trackHint.css;
          targetCtx.textBaseline = 'middle';
          targetCtx.fillText(track.empty, 10, Math.round(top + height / 2));
          continue;
        }

        for (const band of track.bands) {
          if (!visible(band.startUs, band.endUs)) continue;
          const x0 = xOf(viewport, band.startUs);
          const x1 = xOf(viewport, band.endUs);
          const w = Math.max(1, x1 - x0 - 1);
          targetCtx.save();
          targetCtx.globalAlpha = band.dim ? 0.42 : 1;
          const pad = geometry.compactOverlay ? 0 : 3;
          roundedRectPath(targetCtx, x0 + 0.5, top + pad, w, height - 2 * pad, palette.radius.band);
          if (geometry.compactOverlay) {
            targetCtx.fillStyle = palette.trackSurface;
            targetCtx.fill();
          }
          targetCtx.fillStyle = palette.bands[band.color % palette.bands.length]!;
          targetCtx.fill();
          if (band.selected) {
            targetCtx.strokeStyle = palette.tokenCapsuleSelectedFill;
            targetCtx.lineWidth = 1.8;
            targetCtx.stroke();
          }
          targetCtx.restore();
          drawClippedLabel(targetCtx, palette.fonts.band, band.label, x0, x1, area, palette.trackText);
        }
      }
    }
  };

  let drewCapsulesFromCache = false;
  if (capsulesCache && !drag && typeof document !== 'undefined') {
    let cCache = capsulesCache.current;
    const cMiss =
      !cCache ||
      cCache.backingWidth !== backingWidth ||
      cCache.backingHeight !== backingHeight ||
      cCache.cssWidth !== width ||
      cCache.cssHeight !== totalHeight ||
      cCache.geometry !== geometry ||
      cCache.vpStartUs !== viewport.startUs ||
      cCache.vpUsPerPx !== viewport.usPerPx ||
      cCache.vpWidthPx !== viewport.widthPx ||
      cCache.palette !== palette ||
      cCache.lines !== lines ||
      cCache.rowByLine !== rowByLine ||
      cCache.rubyBands !== rubyBands ||
      cCache.selection !== selection ||
      cCache.marked !== marked ||
      cCache.performerMarkers !== params.performerMarkers ||
      cCache.followSpans !== followSpans ||
      cCache.tracks !== tracks ||
      cCache.liveBeatTarget !== liveBeatTarget ||
      cCache.drag !== drag;

    if (cMiss) {
      const cCanvas = cCache?.canvas ?? document.createElement('canvas');
      if (cCanvas.width !== backingWidth || cCanvas.height !== backingHeight) {
        cCanvas.width = backingWidth;
        cCanvas.height = backingHeight;
      }
      const cctx = cCanvas.getContext('2d');
      if (cctx) {
        cctx.setTransform(1, 0, 0, 1, 0, 0);
        cctx.clearRect(0, 0, backingWidth, backingHeight);
        cctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
        paintCapsules(cctx);
        cCache = {
          backingWidth,
          backingHeight,
          cssWidth: width,
          cssHeight: totalHeight,
          geometry,
          vpStartUs: viewport.startUs,
          vpUsPerPx: viewport.usPerPx,
          vpWidthPx: viewport.widthPx,
          palette,
          lines,
          rowByLine,
          rubyBands,
          selection,
          marked,
          performerMarkers: params.performerMarkers,
          followSpans,
          tracks,
          liveBeatTarget,
          drag,
          canvas: cCanvas,
        };
        capsulesCache.current = cCache;
      }
    }

    if (cCache) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(cCache.canvas, 0, 0);
      ctx.restore();
      drewCapsulesFromCache = true;
    }
  }

  if (!drewCapsulesFromCache) {
    paintCapsules(ctx);
  }

  ctx.restore();
}

export interface LiveBeatOverlayRange {
  kind: 'token' | 'ruby';
  row?: OverlayLyricRow | undefined;
  startUs: number;
  endUs: number;
}

export interface DrawOverlayParams {
  canvas: HTMLCanvasElement;
  geometry: OverlayStageGeometry;
  viewport: Viewport;
  palette: TimelinePalette;
  playheadUs: number;
  playing?: boolean | undefined;
  liveBeatRange?: LiveBeatOverlayRange | null | undefined;
  hover: HoverVisualState | null;
  drag: DragVisualState | null;
}

/** 绘制高频 60fps 交互顶层 Canvas：正在录制的动态伸长条、播放头、悬停准星、切分线 Pill 抓手、拖拽气泡与框选框。 */
export function drawAcousticOverlayLayer(params: DrawOverlayParams): void {
  const { canvas, geometry, viewport, palette, playheadUs, playing, liveBeatRange, hover, drag } = params;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const { cssWidth: width, cssHeight: totalHeight } = syncCanvasResolution(
    canvas,
    ctx,
    viewport.widthPx,
    geometry.totalHeight,
  );

  ctx.save();
  ctx.clearRect(0, 0, width, totalHeight);

  // 0. 正在录制的 liveBeat 动态伸长高亮条（在 Overlay 顶层绘制，彻底避免连打期间每帧重绘 Base Canvas）
  if (playing && liveBeatRange && playheadUs > liveBeatRange.endUs) {
    const x0 = xOf(viewport, liveBeatRange.endUs);
    const x1 = xOf(viewport, playheadUs);
    if (x1 > 0 && x0 < width) {
      const clampedX0 = Math.max(0, x0);
      const clampedX1 = Math.min(width, x1);
      const extW = Math.max(1, clampedX1 - clampedX0);
      const { tokenBar, rubyBar } = liveBeatRange.row ?? geometry;
      if (liveBeatRange.kind === 'token' && tokenBar.height > 0) {
        ctx.fillStyle = palette.tokenSelectedTint;
        ctx.fillRect(clampedX0, geometry.acousticCore.top, extW, geometry.acousticCore.height);
        ctx.save();
        roundedRectPath(ctx, clampedX0, tokenBar.top, extW, tokenBar.height, palette.radius.token);
        ctx.fillStyle = palette.tokenCapsuleSelectedFill;
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = palette.playhead;
        ctx.lineWidth = 1.6;
        ctx.stroke();
        ctx.restore();
      } else if (liveBeatRange.kind === 'ruby' && rubyBar.height > 0) {
        ctx.save();
        roundedRectPath(ctx, clampedX0, rubyBar.top, extW, rubyBar.height, palette.radius.ruby);
        ctx.fillStyle = palette.rubyCapsuleSelectedFill;
        ctx.globalAlpha = 0.85;
        ctx.fill();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = palette.playhead;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // 1. 只读框选矩形
  if (drag?.mode === 'box' && drag.boxStartX !== undefined && drag.boxCurrentX !== undefined) {
    const bx0 = Math.min(drag.boxStartX, drag.boxCurrentX);
    const bx1 = Math.max(drag.boxStartX, drag.boxCurrentX);
    const bw = Math.max(2, bx1 - bx0);
    ctx.fillStyle = palette.selectionBoxFill;
    ctx.fillRect(bx0, geometry.stage.top, bw, geometry.stage.height);
    ctx.strokeStyle = palette.selectionBoxBorder;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(bx0 + 0.5, geometry.stage.top + 0.5, Math.max(1, bw - 1), geometry.stage.height - 1);
  }

  // 2. 悬停切分线高亮 + 圆角小竖条抓手（Pill Handle）
  if (hover?.cutEdge && !drag) {
    const cx = Math.round(xOf(viewport, hover.cutEdge.us)) + 0.5;
    if (cx >= 0 && cx <= width) {
      ctx.strokeStyle = palette.tokenCutLineHover;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, hover.cutEdge.bandTop);
      ctx.lineTo(cx, hover.cutEdge.bandBottom);
      ctx.stroke();

      const pillH = hover.cutEdge.inCore ? 24 : 16;
      const pillW = 5;
      const midY = hover.cutEdge.inCore
        ? geometry.acousticCore.top + geometry.acousticCore.height / 2
        : (hover.cutEdge.bandTop + hover.cutEdge.bandBottom) / 2;
      roundedRectPath(ctx, cx - pillW / 2, midY - pillH / 2, pillW, pillH, palette.radius.handle);
      ctx.fillStyle = palette.pillHandleFill;
      ctx.fill();
      ctx.strokeStyle = palette.pillHandleStroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  } else if (hover && !drag && hover.x >= 0 && hover.x <= width) {
    // 轻盈悬停时间准星
    const hx = Math.round(hover.x) + 0.5;
    ctx.save();
    ctx.strokeStyle = palette.hoverCrosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(hx, geometry.ruler.bottom);
    ctx.lineTo(hx, geometry.stage.bottom);
    ctx.stroke();
    ctx.restore();
  }

  // 3. 播放头（垂直亮线 + 发光晕 + 标尺顶部三角帽）
  const px = xOf(viewport, playheadUs);
  if (px >= -4 && px <= width + 4) {
    const rx = Math.round(px) + 0.5;
    // 柔光外晕
    ctx.fillStyle = palette.playheadGlow;
    ctx.fillRect(rx - 2.5, geometry.ruler.bottom, 5, totalHeight - geometry.ruler.bottom);

    // 核心细线
    ctx.strokeStyle = palette.playhead;
    ctx.lineWidth = 1.75;
    ctx.beginPath();
    ctx.moveTo(rx, geometry.ruler.bottom - 2);
    ctx.lineTo(rx, totalHeight);
    ctx.stroke();

    // 标尺顶部倒三角/盾形播放头帽
    ctx.fillStyle = palette.playhead;
    ctx.beginPath();
    ctx.moveTo(rx - 5.5, 2);
    ctx.lineTo(rx + 5.5, 2);
    ctx.lineTo(rx + 5.5, 11);
    ctx.lineTo(rx, 18);
    ctx.lineTo(rx - 5.5, 11);
    ctx.closePath();
    ctx.fill();
    if (palette.playheadOutline) {
      ctx.strokeStyle = palette.playheadOutline;
      ctx.stroke();
    }
  }

  // 4. 拖拽时间与 ±ms 读数气泡
  if (
    drag &&
    (drag.mode === 'tokenEdge' || drag.mode === 'lineEdge' || drag.mode === 'rubyEdge' || drag.mode === 'lineShift')
  ) {
    const deltaMs = Math.round(drag.deltaUs / 1000);
    const deltaText = `${deltaMs >= 0 ? '+' : ''}${deltaMs}ms`;
    const snapBadge = drag.snappedTo === 'onset' ? ' · 瞬态' : drag.snappedTo === 'frame' ? ' · 帧' : '';
    const mainText =
      drag.mode === 'lineShift'
        ? `整行平移 ${deltaText}${snapBadge}`
        : `${formatTime(drag.currentUs)} (${deltaText})${snapBadge}`;

    ctx.font = palette.fonts.tooltip.css;
    const textW = ctx.measureText(mainText).width;
    const padX = 8;
    const boxW = textW + padX * 2;
    const boxH = 22;
    const bx = Math.min(width - boxW - 6, Math.max(6, drag.pointerX - boxW / 2));
    const by = Math.max(4, Math.min(totalHeight - boxH - 4, drag.pointerY - boxH - 12));

    roundedRectPath(ctx, bx, by, boxW, boxH, palette.radius.tooltip);
    ctx.fillStyle = palette.tooltipBg;
    ctx.fill();
    ctx.strokeStyle = palette.tooltipBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.fillStyle = palette.tooltipText;
    ctx.textBaseline = 'middle';
    ctx.fillText(mainText, bx + padX, by + boxH / 2 + 0.5);
  }

  ctx.restore();
}
