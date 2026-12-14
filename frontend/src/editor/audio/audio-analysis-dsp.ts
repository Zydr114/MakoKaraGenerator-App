// 声学分析纯 DSP 核心：Peak+RMS 金字塔、人声聚焦带通滤波、Mel 分块 STFT、Spectral Flux 瞬态检测、
// McLeod Pitch Method 人声 F0 提取及声学感知色带 LUT 映射。
// 在 Web Worker 内执行，亦可被单元测试直接导入验证算法正确性。

import FFT from 'fft.js';
import {
  interpolateInferno,
  interpolateMagma,
  interpolateTurbo,
  interpolateViridis,
} from 'd3-scale-chromatic';
import type { SpectrogramColorMap } from '../timeline/timeline-preferences';
import {
  PITCH_MAX_HZ,
  PITCH_MIN_HZ,
  SPECTROGRAM_STORAGE_MAX_DB,
  SPECTROGRAM_STORAGE_MIN_DB,
  STFT_BAND_COUNT,
  STFT_FFT_SIZE,
  STFT_HOP_SIZE,
  STFT_MAX_HZ,
  STFT_MIN_HZ,
  type PitchContourData,
  type SpectrogramMatrix,
  type WaveformPyramidLevel,
} from './audio-analysis-protocol';

export const ANALYSIS_BASE_BUCKET = 64;

/** 将单声道或立体声混音为中置单声道（Mid = (L + R) * 0.5）。 */
export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  const first = channels[0];
  if (!first) return new Float32Array(0);
  if (channels.length === 1) return first.slice();
  const second = channels[1]!;
  const len = Math.max(first.length, second.length);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = ((first[i] ?? 0) + (second[i] ?? 0)) * 0.5;
  }
  return out;
}

interface BiquadCoefficients {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function butterworthHighPass(cutoffHz: number, sampleRate: number): BiquadCoefficients {
  const safeHz = Math.min(sampleRate * 0.45, Math.max(10, cutoffHz));
  const w0 = (2 * Math.PI * safeHz) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  return {
    b0: (1 + cos) / 2 / a0,
    b1: -(1 + cos) / a0,
    b2: (1 + cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

function butterworthLowPass(cutoffHz: number, sampleRate: number): BiquadCoefficients {
  const safeHz = Math.min(sampleRate * 0.45, Math.max(20, cutoffHz));
  const w0 = (2 * Math.PI * safeHz) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cos) / 2 / a0,
    b1: (1 - cos) / a0,
    b2: (1 - cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

function applyBiquad(input: Float32Array, coef: BiquadCoefficients): Float32Array {
  const out = new Float32Array(input.length);
  const { b0, b1, b2, a1, a2 } = coef;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const x0 = input[i]!;
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

/** 对单通道施加人声核心频段（250Hz–3800Hz）二阶 Butterworth 带通滤波。 */
export function applyVocalBandpass(channel: Float32Array, sampleRate: number): Float32Array {
  if (channel.length === 0 || sampleRate <= 0) return channel.slice();
  const hp = applyBiquad(channel, butterworthHighPass(250, sampleRate));
  return applyBiquad(hp, butterworthLowPass(3800, sampleRate));
}

/**
 * 人声聚焦滤波（单声道）：
 * 对立体声提取中置通道 Mid = (L + R) * 0.5，再级联二阶 Butterworth 高通（250Hz）+ 低通（3800Hz）带通滤波。
 */
export function computeVocalFocus(channels: readonly Float32Array[], sampleRate: number): Float32Array {
  return applyVocalBandpass(mixToMono(channels), sampleRate);
}

/**
 * 人声聚焦滤波（立体声）：
 * 对左右声道分别施加 250Hz–3800Hz 带通滤波，保留真实双声道人声声像，兼容「人声聚焦滤波 + 双声道波形」同时开启。
 */
export function computeVocalFocusStereo(
  channels: readonly Float32Array[],
  sampleRate: number,
): [Float32Array, Float32Array] | undefined {
  if (channels.length < 2) return undefined;
  return [
    applyVocalBandpass(channels[0]!, sampleRate),
    applyVocalBandpass(channels[1]!, sampleRate),
  ];
}

/** 构建单通道多级 Peak (min/max) + RMS 金字塔。 */
export function buildRmsPyramid(
  channel: Float32Array,
  baseBucket = ANALYSIS_BASE_BUCKET,
  minTopBuckets = 256,
): WaveformPyramidLevel[] {
  const sampleCount = channel.length;
  const baseCount = Math.ceil(sampleCount / baseBucket);
  const min = new Float32Array(baseCount);
  const max = new Float32Array(baseCount);
  const rms = new Float32Array(baseCount);

  for (let bucket = 0; bucket < baseCount; bucket++) {
    const from = bucket * baseBucket;
    const to = Math.min(sampleCount, from + baseBucket);
    let lo = Infinity;
    let hi = -Infinity;
    let sumSq = 0;
    for (let i = from; i < to; i++) {
      const v = channel[i]!;
      if (v < lo) lo = v;
      if (v > hi) hi = v;
      sumSq += v * v;
    }
    const count = Math.max(1, to - from);
    min[bucket] = lo === Infinity ? 0 : lo;
    max[bucket] = hi === -Infinity ? 0 : hi;
    rms[bucket] = Math.sqrt(sumSq / count);
  }

  const levels: WaveformPyramidLevel[] = [{ bucketSamples: baseBucket, min, max, rms }];
  for (let top = levels[0]!; top.min.length > minTopBuckets; top = levels[levels.length - 1]!) {
    const count = Math.ceil(top.min.length / 2);
    const nextMin = new Float32Array(count);
    const nextMax = new Float32Array(count);
    const nextRms = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const a = 2 * i;
      const b = Math.min(a + 1, top.min.length - 1);
      nextMin[i] = Math.min(top.min[a]!, top.min[b]!);
      nextMax[i] = Math.max(top.max[a]!, top.max[b]!);
      const ra = top.rms[a]!;
      const rb = top.rms[b]!;
      nextRms[i] = Math.sqrt((ra * ra + rb * rb) * 0.5);
    }
    levels.push({ bucketSamples: top.bucketSamples * 2, min: nextMin, max: nextMax, rms: nextRms });
  }
  return levels;
}

export interface ColumnWaveform {
  min: Float32Array;
  max: Float32Array;
  rms: Float32Array;
}

export interface WorldAlignedWaveform {
  /** 每个采样点对应的时间中心（微秒），严格锚定在世界时间桶网格上，滚屏时幅值 100% 不变、零抖动。 */
  timesUs: Float64Array;
  min: Float32Array;
  max: Float32Array;
  rms: Float32Array;
}

/**
 * 按世界时间桶网格查询 Peak+RMS 波形（防滚屏抖动核心）：
 * 每个采样点始终对应音频内固定不变的样本区间 [k * binSamples, (k + 1) * binSamples)，
 * 当固定播放头连续平移 startUs 时，曲线只做亚像素平移，绝不因屏幕列相位漂移而闪烁/抖动。
 */
export function queryWorldAlignedPyramid(
  levels: readonly WaveformPyramidLevel[],
  sampleRate: number,
  sampleCount: number,
  startUs: number,
  endUs: number,
  usPerPx: number,
  targetSpacingPx = 1.5,
): WorldAlignedWaveform {
  if (levels.length === 0 || sampleRate <= 0 || sampleCount <= 0 || endUs <= startUs || usPerPx <= 0) {
    return {
      timesUs: new Float64Array(0),
      min: new Float32Array(0),
      max: new Float32Array(0),
      rms: new Float32Array(0),
    };
  }

  const samplesPerUs = sampleRate / 1_000_000;
  const targetSamples = Math.max(1, usPerPx * targetSpacingPx * samplesPerUs);

  // 选择每桶样本数 <= targetSamples 的最粗层级
  let chosen = 0;
  for (let i = 0; i < levels.length; i++) {
    if (levels[i]!.bucketSamples <= targetSamples) chosen = i;
  }
  const level = levels[chosen]!;
  // 若目标步长仍大于最粗层级桶宽，按 2 的整数次幂聚合相邻桶，保证世界网格完全固定
  let strideBuckets = 1;
  while (level.bucketSamples * strideBuckets * 2 <= targetSamples) {
    strideBuckets *= 2;
  }

  const binSamples = level.bucketSamples * strideBuckets;
  const binUs = (binSamples / sampleRate) * 1_000_000;
  const totalBins = Math.ceil(level.min.length / strideBuckets);

  // 两端各多取 2 个桶，确保 curveMonotoneX 切线在视口左右边缘也连续无跳变
  const firstBin = Math.max(0, Math.floor(startUs / binUs) - 2);
  const lastBin = Math.min(totalBins - 1, Math.ceil(endUs / binUs) + 2);
  if (lastBin < firstBin) {
    return {
      timesUs: new Float64Array(0),
      min: new Float32Array(0),
      max: new Float32Array(0),
      rms: new Float32Array(0),
    };
  }

  const count = lastBin - firstBin + 1;
  const timesUs = new Float64Array(count);
  const min = new Float32Array(count);
  const max = new Float32Array(count);
  const rms = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    const bin = firstBin + i;
    const b0 = bin * strideBuckets;
    const b1 = Math.min(level.min.length, b0 + strideBuckets);
    let lo = Infinity;
    let hi = -Infinity;
    let rmsSqSum = 0;
    let n = 0;
    for (let b = b0; b < b1; b++) {
      const bMin = level.min[b]!;
      const bMax = level.max[b]!;
      const bRms = level.rms[b]!;
      if (bMin < lo) lo = bMin;
      if (bMax > hi) hi = bMax;
      rmsSqSum += bRms * bRms;
      n++;
    }
    timesUs[i] = (bin + 0.5) * binUs;
    min[i] = lo === Infinity ? 0 : lo;
    max[i] = hi === -Infinity ? 0 : hi;
    rms[i] = n > 0 ? Math.sqrt(rmsSqSum / n) : 0;
  }

  return { timesUs, min, max, rms };
}

/** 从 Peak+RMS 金字塔聚合视口每列的 min / max / rms（超出音频范围的列为 NaN）。 */
export function queryRmsPyramidColumns(
  levels: readonly WaveformPyramidLevel[],
  sampleRate: number,
  sampleCount: number,
  startUs: number,
  usPerPx: number,
  columns: number,
): ColumnWaveform {
  const min = new Float32Array(columns).fill(NaN);
  const max = new Float32Array(columns).fill(NaN);
  const rms = new Float32Array(columns).fill(NaN);
  if (levels.length === 0 || sampleRate <= 0 || sampleCount <= 0 || columns <= 0) {
    return { min, max, rms };
  }

  const samplesPerUs = sampleRate / 1_000_000;
  const samplesPerCol = usPerPx * samplesPerUs;
  let chosen = 0;
  for (let i = 0; i < levels.length; i++) {
    if (levels[i]!.bucketSamples <= samplesPerCol / 2) chosen = i;
  }
  const level = levels[chosen]!;
  const buckets = level.min.length;

  for (let c = 0; c < columns; c++) {
    const s0 = (startUs + c * usPerPx) * samplesPerUs;
    const s1 = (startUs + (c + 1) * usPerPx) * samplesPerUs;
    if (s1 <= 0 || s0 >= sampleCount) continue;
    const b0 = Math.max(0, Math.floor(s0 / level.bucketSamples));
    const b1 = Math.min(buckets, Math.max(b0 + 1, Math.ceil(s1 / level.bucketSamples)));
    let lo = Infinity;
    let hi = -Infinity;
    let rmsSqSum = 0;
    let count = 0;
    for (let b = b0; b < b1; b++) {
      const bMin = level.min[b]!;
      const bMax = level.max[b]!;
      const bRms = level.rms[b]!;
      if (bMin < lo) lo = bMin;
      if (bMax > hi) hi = bMax;
      rmsSqSum += bRms * bRms;
      count++;
    }
    if (count > 0 && lo !== Infinity) {
      min[c] = lo;
      max[c] = hi;
      rms[c] = Math.sqrt(rmsSqSum / count);
    }
  }
  return { min, max, rms };
}

export function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + Math.max(0, hz) / 700);
}

export function melToHz(mel: number): number {
  return 700 * (10 ** (mel / 2595) - 1);
}

/** 频率（Hz）归一化到频谱图 Mel 垂直轴位置 [0, 1]（0 = 低频底，1 = 高频顶）。 */
export function freqToMelNorm(hz: number, minHz = STFT_MIN_HZ, maxHz = STFT_MAX_HZ): number {
  const lo = hzToMel(minHz);
  const hi = hzToMel(maxHz);
  if (hi <= lo) return 0;
  return Math.min(1, Math.max(0, (hzToMel(hz) - lo) / (hi - lo)));
}

interface MelFilterBand {
  bins: Int32Array;
  weights: Float32Array;
  weightSum: number;
}

function createMelFilterbank(
  fftSize: number,
  sampleRate: number,
  bandCount: number,
  minHz: number,
  maxHz: number,
): MelFilterBand[] {
  const nyquist = sampleRate / 2;
  const clampedMax = Math.min(nyquist, Math.max(minHz + 10, maxHz));
  const melMin = hzToMel(minHz);
  const melMax = hzToMel(clampedMax);
  const halfBins = fftSize / 2;
  const edges = new Float64Array(bandCount + 2);
  for (let i = 0; i < edges.length; i++) {
    const mel = melMin + ((melMax - melMin) * i) / (bandCount + 1);
    const hz = melToHz(mel);
    edges[i] = (hz * fftSize) / sampleRate;
  }

  const bank: MelFilterBand[] = [];
  for (let b = 0; b < bandCount; b++) {
    const left = edges[b]!;
    const center = edges[b + 1]!;
    const right = edges[b + 2]!;
    const startBin = Math.max(1, Math.floor(left));
    const endBin = Math.min(halfBins - 1, Math.ceil(right));
    const bins: number[] = [];
    const weights: number[] = [];
    let weightSum = 0;
    for (let k = startBin; k <= endBin; k++) {
      let w = 0;
      if (k <= center && center > left) w = (k - left) / (center - left);
      else if (k > center && right > center) w = (right - k) / (right - center);
      if (w > 0) {
        bins.push(k);
        weights.push(w);
        weightSum += w;
      }
    }
    if (bins.length === 0) {
      const nearest = Math.min(halfBins - 1, Math.max(1, Math.round(center)));
      bins.push(nearest);
      weights.push(1);
      weightSum = 1;
    }
    bank.push({
      bins: Int32Array.from(bins),
      weights: Float32Array.from(weights),
      weightSum,
    });
  }
  return bank;
}

function computeHannWindow(size: number): Float32Array {
  const win = new Float32Array(size);
  const factor = (2 * Math.PI) / (size - 1);
  for (let i = 0; i < size; i++) {
    win[i] = 0.5 * (1 - Math.cos(factor * i));
  }
  return win;
}

/**
 * 计算区间 [startSample, endSample) 的 Mel 频谱矩阵。
 * 输出字节 0..255 对应固定存储区间 [-120 dB, 0 dB]，以便主线程随时零开销重映射色带与动态范围。
 */
export function computeStftSpectrogram(
  mono: Float32Array,
  sampleRate: number,
  options: {
    startSample: number;
    endSample: number;
    fftSize?: number | undefined;
    hopSize?: number | undefined;
    bandCount?: number | undefined;
    minHz?: number | undefined;
    maxHz?: number | undefined;
    maxColumns?: number | undefined;
  },
): SpectrogramMatrix {
  const fftSize = options.fftSize ?? STFT_FFT_SIZE;
  const bandCount = options.bandCount ?? STFT_BAND_COUNT;
  const minHz = options.minHz ?? STFT_MIN_HZ;
  const maxHz = options.maxHz ?? STFT_MAX_HZ;
  const startSample = Math.max(0, Math.floor(options.startSample));
  const endSample = Math.min(mono.length, Math.max(startSample, Math.floor(options.endSample)));
  const spanSamples = endSample - startSample;

  const startUs = Math.round((startSample / Math.max(1, sampleRate)) * 1_000_000);
  const endUs = Math.round((endSample / Math.max(1, sampleRate)) * 1_000_000);

  if (spanSamples <= 0 || sampleRate <= 0) {
    return { startUs, endUs, columns: 0, bands: bandCount, data: new Uint8Array(0) };
  }

  let hopSize = options.hopSize ?? STFT_HOP_SIZE;
  if (options.maxColumns && options.maxColumns > 0) {
    hopSize = Math.max(hopSize, Math.ceil(spanSamples / options.maxColumns));
  }
  const columns = Math.max(1, Math.ceil(spanSamples / hopSize));

  const fft = new FFT(fftSize);
  const spectrum = fft.createComplexArray() as number[];
  const frame = new Float32Array(fftSize);
  const window = computeHannWindow(fftSize);
  const filterbank = createMelFilterbank(fftSize, sampleRate, bandCount, minHz, maxHz);
  const halfBins = fftSize / 2;
  const power = new Float32Array(halfBins);
  const data = new Uint8Array(columns * bandCount);

  const halfFft = fftSize >> 1;
  const normScale = 2 / fftSize;
  const dbSpan = SPECTROGRAM_STORAGE_MAX_DB - SPECTROGRAM_STORAGE_MIN_DB;

  for (let col = 0; col < columns; col++) {
    const centerSample = startSample + Math.floor((col + 0.5) * hopSize);
    const frameStart = centerSample - halfFft;
    for (let i = 0; i < fftSize; i++) {
      const idx = frameStart + i;
      frame[i] = idx >= 0 && idx < mono.length ? mono[idx]! * window[i]! : 0;
    }

    fft.realTransform(spectrum, frame as unknown as number[]);
    for (let k = 0; k < halfBins; k++) {
      const re = spectrum[k * 2]! * normScale;
      const im = spectrum[k * 2 + 1]! * normScale;
      power[k] = re * re + im * im;
    }

    const colOffset = col * bandCount;
    for (let b = 0; b < bandCount; b++) {
      const filter = filterbank[b]!;
      let energy = 0;
      for (let j = 0; j < filter.bins.length; j++) {
        energy += power[filter.bins[j]!]! * filter.weights[j]!;
      }
      const avgPower = energy / filter.weightSum;
      const db = 10 * Math.log10(avgPower + 1e-12);
      const norm = Math.min(1, Math.max(0, (db - SPECTROGRAM_STORAGE_MIN_DB) / dbSpan));
      data[colOffset + b] = Math.round(norm * 255);
    }
  }

  return { startUs, endUs, columns, bands: bandCount, data };
}

/**
 * 瞬态起音（Onset）检测：
 * 半波整流对数频谱通量（Half-wave Rectified Log Spectral Flux）+ 局部自适应阈值峰值拾取。
 * 返回升序排列的微秒时间戳数组。
 */
export function computeOnsetsUs(mono: Float32Array, sampleRate: number): Float64Array {
  const fftSize = 1024;
  const hopSize = 256;
  if (mono.length < fftSize || sampleRate <= 0) return new Float64Array(0);

  const frameCount = Math.floor((mono.length - fftSize) / hopSize) + 1;
  const fft = new FFT(fftSize);
  const spectrum = fft.createComplexArray() as number[];
  const frame = new Float32Array(fftSize);
  const window = computeHannWindow(fftSize);
  const halfBins = fftSize / 2;
  const prevMag = new Float32Array(halfBins);
  const flux = new Float32Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    for (let i = 0; i < fftSize; i++) {
      frame[i] = mono[start + i]! * window[i]!;
    }
    fft.realTransform(spectrum, frame as unknown as number[]);
    let sum = 0;
    for (let k = 1; k < halfBins; k++) {
      const re = spectrum[k * 2]!;
      const im = spectrum[k * 2 + 1]!;
      const mag = Math.log1p(10 * Math.hypot(re, im));
      const diff = mag - prevMag[k]!;
      if (diff > 0) sum += diff;
      prevMag[k] = mag;
    }
    flux[f] = f === 0 ? 0 : sum / halfBins;
  }

  // 自适应移动均值 + 灵敏度偏移，最小起音间隔 65ms
  const winRadius = 6;
  const minGapFrames = Math.max(1, Math.round((0.065 * sampleRate) / hopSize));
  const multiplier = 1.45;
  const minAbsoluteFlux = 0.08;
  const peaks: number[] = [];
  let lastPeakFrame = -minGapFrames;

  for (let f = 1; f < frameCount - 1; f++) {
    const val = flux[f]!;
    if (val < minAbsoluteFlux || val < flux[f - 1]! || val <= flux[f + 1]!) continue;
    if (f - lastPeakFrame < minGapFrames) continue;

    const lo = Math.max(0, f - winRadius);
    const hi = Math.min(frameCount - 1, f + winRadius);
    let localSum = 0;
    for (let j = lo; j <= hi; j++) localSum += flux[j]!;
    const localMean = localSum / (hi - lo + 1);
    if (val >= localMean * multiplier + minAbsoluteFlux * 0.5) {
      const sampleIndex = f * hopSize + (fftSize >> 2);
      peaks.push(Math.round((sampleIndex / sampleRate) * 1_000_000));
      lastPeakFrame = f;
    }
  }

  return Float64Array.from(peaks);
}

/** 简易抗混叠 2x 降采样（3 抽头 [0.25, 0.5, 0.25] 低通 + 隔点抽取），将 44.1/48kHz 降至 ~22kHz 加速 F0 分析并倍增频率分辨率。 */
function decimate2x(input: Float32Array): Float32Array {
  const outLen = Math.floor(input.length / 2);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = i * 2;
    const prev = idx > 0 ? input[idx - 1]! : input[idx]!;
    const curr = input[idx]!;
    const next = idx + 1 < input.length ? input[idx + 1]! : curr;
    out[i] = 0.25 * prev + 0.5 * curr + 0.25 * next;
  }
  return out;
}

interface PitchPeakCandidate {
  bin: number;
  freqHz: number;
  salience: number;
  confidence: number;
}

/**
 * F0 人声音高轮廓提取（方案 B — 面向带伴奏混音的纯前端 DSP 主旋律追踪）：
 * 1. 若为立体声输入，先在 STFT 频域执行 Mid/Side 中置人声软掩蔽（压制声像展宽的吉他/弦乐/合成器与混响）；
 * 2. 做局部频谱均值抑制（去宽带鼓点/噪声底），保留人声谐波峰；
 * 3. 在 80Hz–1100Hz（每半音 5 档、20 音分步进）的对数音高网格上计算多谐波加权显著度 + 半谐波抑制（防八度误判）；
 * 4. 使用稀疏峰值 Viterbi 动态规划做全局时序最优追踪（带起止滞回与八度平滑惩罚），消除碎段与单帧跳变。
 */
export function computePitchContour(
  input: Float32Array | readonly Float32Array[],
  sampleRate: number,
): PitchContourData {
  const channels = input instanceof Float32Array ? [input] : input;
  const first = channels[0];
  if (!first || first.length === 0 || sampleRate <= 0) {
    return { timesUs: new Float64Array(0), freqsHz: new Float32Array(0), clarities: new Float32Array(0) };
  }

  // 构建 Mid 与 Side 通道
  const hasStereo = channels.length >= 2 && channels[1]!.length > 0;
  let midRaw: Float32Array;
  let sideRaw: Float32Array | undefined;
  if (hasStereo) {
    const left = channels[0]!;
    const right = channels[1]!;
    const len = Math.min(left.length, right.length);
    midRaw = new Float32Array(len);
    sideRaw = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const l = left[i]!;
      const r = right[i]!;
      midRaw[i] = (l + r) * 0.5;
      sideRaw[i] = (l - r) * 0.5;
    }
  } else {
    midRaw = first;
  }

  // 采样率 >= 32kHz 时降采样 2x：2048 点 FFT 即可获得 ~10.7Hz 高频谱分辨率且速度提升 2.5 倍以上
  let fs = sampleRate;
  let mid = midRaw;
  let side = sideRaw;
  if (sampleRate >= 32_000) {
    mid = decimate2x(midRaw);
    side = sideRaw ? decimate2x(sideRaw) : undefined;
    fs = sampleRate / 2;
  }

  const fftSize = 2048;
  const hopSize = 256; // ~11.6ms @ 22050Hz
  if (mid.length < fftSize) {
    return { timesUs: new Float64Array(0), freqsHz: new Float32Array(0), clarities: new Float32Array(0) };
  }

  const frameCount = Math.floor((mid.length - fftSize) / hopSize) + 1;
  const halfBins = fftSize >> 1;
  const binHz = fs / fftSize;

  // 预计算 20 音分步进（每半音 5 格）的对数音高网格与谐波查表
  const binsPerSemitone = 5;
  const semitoneSpan = 12 * Math.log2(PITCH_MAX_HZ / PITCH_MIN_HZ);
  const pitchBins = Math.floor(semitoneSpan * binsPerSemitone) + 1;
  const pitchFreqs = new Float32Array(pitchBins);
  const registerPrior = new Float32Array(pitchBins);

  const numHarmonics = 6;
  const harmonicWeights = [1.0, 0.82, 0.67, 0.54, 0.43, 0.34];
  const maxBinUsed = Math.min(halfBins - 2, Math.ceil(4800 / binHz));
  const minVocalBin = Math.max(1, Math.floor(PITCH_MIN_HZ / binHz));

  // 预计算每个音高候选格对应的谐波 FFT bin（整数位置 + 线性插值权重）
  const harmBinIdx = new Int32Array(pitchBins * numHarmonics);
  const harmBinFrac = new Float32Array(pitchBins * numHarmonics);
  const subMidIdx = new Int32Array(pitchBins * 3); // 1.5f, 2.5f, 3.5f 半谐波抑制位置

  for (let p = 0; p < pitchBins; p++) {
    const f0 = PITCH_MIN_HZ * Math.pow(2, p / (12 * binsPerSemitone));
    pitchFreqs[p] = f0;
    // 温和的人声舒适音域先验（中心 ~280Hz，避免极低频轰鸣与极高频泛音抢占）
    const octFromCenter = Math.log2(f0 / 280);
    registerPrior[p] = 0.86 + 0.14 * Math.exp(-0.35 * octFromCenter * octFromCenter);

    for (let h = 0; h < numHarmonics; h++) {
      const exactBin = (f0 * (h + 1)) / binHz;
      const idx = Math.floor(exactBin);
      const pos = p * numHarmonics + h;
      if (idx >= 1 && idx + 1 <= maxBinUsed) {
        harmBinIdx[pos] = idx;
        harmBinFrac[pos] = exactBin - idx;
      } else {
        harmBinIdx[pos] = -1;
      }
    }
    for (let s = 0; s < 3; s++) {
      const exactBin = (f0 * (s + 1.5)) / binHz;
      const idx = Math.round(exactBin);
      subMidIdx[p * 3 + s] = idx >= 1 && idx <= maxBinUsed ? idx : -1;
    }
  }

  const fft = new FFT(fftSize);
  const midSpec = fft.createComplexArray() as number[];
  const sideSpec = side ? (fft.createComplexArray() as number[]) : undefined;
  const frameMid = new Float32Array(fftSize);
  const frameSide = side ? new Float32Array(fftSize) : undefined;
  const window = computeHannWindow(fftSize);

  const mag = new Float32Array(maxBinUsed + 2);
  const enhanced = new Float32Array(maxBinUsed + 2);
  const prefix = new Float32Array(maxBinUsed + 3);
  const salience = new Float32Array(pitchBins);

  // 每帧保留 Top-K 局部显著峰供稀疏 Viterbi 追踪
  const MAX_PEAKS = 7;
  const framePeaks: PitchPeakCandidate[][] = new Array(frameCount);
  const frameTimesUs = new Float64Array(frameCount);

  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSize;
    frameTimesUs[f] = Math.round(((start + (fftSize >> 1)) / fs) * 1_000_000);

    // 帧能量门限：跳过接近静音的片段
    let energy = 0;
    for (let i = 0; i < fftSize; i++) {
      const sample = mid[start + i]!;
      energy += sample * sample;
      frameMid[i] = sample * window[i]!;
    }
    const rms = Math.sqrt(energy / fftSize);
    if (rms < 0.006) {
      framePeaks[f] = [];
      continue;
    }

    fft.realTransform(midSpec, frameMid as unknown as number[]);
    if (side && frameSide && sideSpec) {
      for (let i = 0; i < fftSize; i++) {
        frameSide[i] = side[start + i]! * window[i]!;
      }
      fft.realTransform(sideSpec, frameSide as unknown as number[]);
    }

    // 1. 频域中置软掩蔽（保留同相居中人声，压低立体声伴奏/混响）
    let maxVocalMag = 0;
    for (let k = minVocalBin; k <= maxBinUsed + 1; k++) {
      const mMag = Math.hypot(midSpec[k * 2]!, midSpec[k * 2 + 1]!);
      let vMag = mMag;
      if (sideSpec) {
        const sMag = Math.hypot(sideSpec[k * 2]!, sideSpec[k * 2 + 1]!);
        const mask = Math.max(0, 1 - (1.25 * sMag) / (mMag + 1e-9));
        vMag = mMag * Math.pow(mask, 1.35);
      }
      // 柔和的频段加权（衰减 < 85Hz 超低频与 > 4200Hz 齿音/镲片）
      const hz = k * binHz;
      if (hz < 95) vMag *= Math.max(0, (hz - 65) / 30);
      else if (hz > 3800) vMag *= Math.max(0.2, 1 - (hz - 3800) / 1500);
      // 压缩动态范围（类似 Melodia 对数/幂次压缩，让高次谐波不被单一低频主导）
      const compressed = Math.sqrt(vMag);
      mag[k] = compressed;
      if (compressed > maxVocalMag) maxVocalMag = compressed;
    }

    if (maxVocalMag < 1e-4) {
      framePeaks[f] = [];
      continue;
    }

    // 2. 局部频谱均值抑制（去宽带打击乐/伴奏噪底，突出尖锐谐波峰）
    prefix[0] = 0;
    for (let k = 0; k <= maxBinUsed + 1; k++) {
      prefix[k + 1] = prefix[k]! + mag[k]!;
    }
    const smoothRadius = 6;
    let totalEnhanced = 0;
    for (let k = minVocalBin; k <= maxBinUsed; k++) {
      const lo = Math.max(minVocalBin, k - smoothRadius);
      const hi = Math.min(maxBinUsed, k + smoothRadius);
      const localMean = (prefix[hi + 1]! - prefix[lo]!) / (hi - lo + 1);
      const eVal = Math.max(0, mag[k]! - 0.58 * localMean);
      enhanced[k] = eVal;
      totalEnhanced += eVal;
    }

    if (totalEnhanced < 1e-4) {
      framePeaks[f] = [];
      continue;
    }

    // 3. 计算对数音高网格上的多谐波显著度
    let frameMaxSalience = 0;
    let frameSalienceSum = 0;
    for (let p = 0; p < pitchBins; p++) {
      let sum = 0;
      let weightTotal = 0;
      let h1Energy = 0;
      let h2Energy = 0;
      for (let h = 0; h < numHarmonics; h++) {
        const pos = p * numHarmonics + h;
        const idx = harmBinIdx[pos]!;
        if (idx < 0) continue;
        const frac = harmBinFrac[pos]!;
        const val = enhanced[idx]! * (1 - frac) + enhanced[idx + 1]! * frac;
        const w = harmonicWeights[h]!;
        sum += val * w;
        weightTotal += w;
        if (h === 0) h1Energy = val;
        else if (h === 1) h2Energy = val;
      }

      // 基频与二次谐波不能同时接近零，避免高次泛音孤立造出假低八度
      if (h1Energy + 0.7 * h2Energy <= maxVocalMag * 0.04) {
        salience[p] = 0;
        continue;
      }

      // 半谐波惩罚（1.5f / 2.5f / 3.5f 能量高说明当前更可能是真实基频的八度误判）
      let midPenalty = 0;
      for (let s = 0; s < 3; s++) {
        const midIdx = subMidIdx[p * 3 + s]!;
        if (midIdx >= 0) midPenalty += enhanced[midIdx]!;
      }

      const rawSal = Math.max(0, sum - 0.28 * midPenalty) / Math.max(1, weightTotal);
      const weighted = rawSal * registerPrior[p]!;
      salience[p] = weighted;
      frameSalienceSum += weighted;
      if (weighted > frameMaxSalience) frameMaxSalience = weighted;
    }

    if (frameMaxSalience < 1e-5) {
      framePeaks[f] = [];
      continue;
    }

    const meanSalience = frameSalienceSum / pitchBins;
    // 相对突出度（区分有清晰旋律谐波 vs 纯宽带噪声/无调打击乐）
    const peakToMean = frameMaxSalience / (meanSalience + 1e-6);
    if (peakToMean < 2.2) {
      framePeaks[f] = [];
      continue;
    }

    // 拾取局部极大值（至少间隔 3 个音高格 = 60 音分），取 Top-K 并做抛物线精化
    const peaks: PitchPeakCandidate[] = [];
    for (let p = 1; p < pitchBins - 1; p++) {
      const cur = salience[p]!;
      if (cur < frameMaxSalience * 0.42) continue;
      if (cur < salience[p - 1]! || cur < salience[p + 1]!) continue;

      const leftVal = salience[p - 1]!;
      const rightVal = salience[p + 1]!;
      const denom = leftVal - 2 * cur + rightVal;
      const offset = Math.abs(denom) > 1e-9 ? Math.max(-0.5, Math.min(0.5, (0.5 * (leftVal - rightVal)) / denom)) : 0;
      const refinedBin = p + offset;
      const refinedHz = PITCH_MIN_HZ * Math.pow(2, refinedBin / (12 * binsPerSemitone));

      // 置信度结合帧内峰均比与峰相对强度，映射到 [0, 1]
      const peakSharpness = Math.min(1, Math.max(0, (peakToMean - 2.0) / 7.0));
      const relHeight = cur / frameMaxSalience;
      const confidence = Math.min(1, Math.max(0, (0.35 + 0.65 * peakSharpness) * relHeight));

      peaks.push({ bin: refinedBin, freqHz: refinedHz, salience: cur, confidence });
    }

    peaks.sort((a, b) => b.salience - a.salience);
    framePeaks[f] = peaks.slice(0, MAX_PEAKS);
  }

  // 4. 稀疏峰值 Viterbi 动态规划追踪（状态 0 = 无声/未发声，状态 1..k = 第 k 个音高候选峰）
  const prevChoice: Int8Array[] = new Array(frameCount);
  let prevScores = new Float64Array(1);
  prevScores[0] = 0;

  // 滞回参数：开启/关闭发声的切换代价与无声基线分
  const UNVOICED_BASE_SCORE = 0.44;
  const SWITCH_PENALTY = 0.18;

  for (let f = 0; f < frameCount; f++) {
    const curPeaks = framePeaks[f]!;
    const prevPeaks = f > 0 ? framePeaks[f - 1]! : [];
    const curStates = curPeaks.length + 1;
    const prevStates = prevPeaks.length + 1;
    const curScores = new Float64Array(curStates);
    const backPtr = new Int8Array(curStates);

    // 状态 0：无声
    let bestUnvoiced = -Infinity;
    let bestUnvoicedPrev = 0;
    for (let ps = 0; ps < prevStates; ps++) {
      const trans = ps === 0 ? 0 : -SWITCH_PENALTY;
      const score = prevScores[ps]! + trans + UNVOICED_BASE_SCORE;
      if (score > bestUnvoiced) {
        bestUnvoiced = score;
        bestUnvoicedPrev = ps;
      }
    }
    curScores[0] = bestUnvoiced;
    backPtr[0] = bestUnvoicedPrev;

    // 状态 1..K：发声候选音高
    for (let ci = 0; ci < curPeaks.length; ci++) {
      const cand = curPeaks[ci]!;
      const emit = cand.confidence;
      let bestScore = -Infinity;
      let bestPrev = 0;

      for (let ps = 0; ps < prevStates; ps++) {
        let trans = 0;
        if (ps === 0) {
          trans = -SWITCH_PENALTY;
        } else {
          const prevCand = prevPeaks[ps - 1]!;
          const semitoneDiff = Math.abs(cand.bin - prevCand.bin) / binsPerSemitone;
          if (semitoneDiff <= 1.2) {
            trans = -0.025 * semitoneDiff;
          } else if (semitoneDiff <= 4.0) {
            trans = -0.03 - 0.065 * (semitoneDiff - 1.2);
          } else {
            // 抑制八度误跳，同时允许跨音节的大音程真实跳进
            const nearOctave = Math.abs(semitoneDiff - 12) < 1.2;
            trans = -0.22 - Math.min(0.45, 0.045 * (semitoneDiff - 4.0)) - (nearOctave ? 0.25 : 0);
          }
        }
        const score = prevScores[ps]! + trans + emit;
        if (score > bestScore) {
          bestScore = score;
          bestPrev = ps;
        }
      }
      curScores[ci + 1] = bestScore;
      backPtr[ci + 1] = bestPrev;
    }

    // 防止长音频得分累加溢出：每帧减去最大值做相对归一化
    let maxScore = -Infinity;
    for (let s = 0; s < curStates; s++) {
      if (curScores[s]! > maxScore) maxScore = curScores[s]!;
    }
    for (let s = 0; s < curStates; s++) {
      curScores[s] = curScores[s]! - maxScore;
    }

    prevChoice[f] = backPtr;
    prevScores = curScores;
  }

  // 回溯最优路径
  const bestState = new Int8Array(frameCount);
  let lastBest = 0;
  let lastBestScore = -Infinity;
  for (let s = 0; s < prevScores.length; s++) {
    if (prevScores[s]! > lastBestScore) {
      lastBestScore = prevScores[s]!;
      lastBest = s;
    }
  }
  bestState[frameCount - 1] = lastBest;
  for (let f = frameCount - 1; f > 0; f--) {
    bestState[f - 1] = prevChoice[f]![bestState[f]!]!;
  }

  // 5. 提取原始轨迹并剔除过短孤立噪点（< 4 帧 ≈ 46ms）
  const rawFreqs = new Float32Array(frameCount);
  const rawConf = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const st = bestState[f]!;
    if (st > 0) {
      const peak = framePeaks[f]![st - 1]!;
      rawFreqs[f] = peak.freqHz;
      rawConf[f] = peak.confidence;
    }
  }

  const MIN_VOICED_FRAMES = 4;
  let runStart = -1;
  for (let f = 0; f <= frameCount; f++) {
    const voiced = f < frameCount && rawFreqs[f]! > 0;
    if (voiced && runStart < 0) {
      runStart = f;
    } else if (!voiced && runStart >= 0) {
      if (f - runStart < MIN_VOICED_FRAMES) {
        for (let k = runStart; k < f; k++) {
          rawFreqs[k] = 0;
          rawConf[k] = 0;
        }
      }
      runStart = -1;
    }
  }

  // 6. 对连续同音高段做温和的 3 点加权平滑（保留颤音，消除单帧微小毛刺）
  const times: number[] = [];
  const freqs: number[] = [];
  const clarities: number[] = [];
  for (let f = 0; f < frameCount; f++) {
    const cur = rawFreqs[f]!;
    if (cur <= 0) continue;
    let smoothed = cur;
    const prev = f > 0 ? rawFreqs[f - 1]! : 0;
    const next = f + 1 < frameCount ? rawFreqs[f + 1]! : 0;
    if (prev > 0 && next > 0) {
      const diffPrev = Math.abs(12 * Math.log2(cur / prev));
      const diffNext = Math.abs(12 * Math.log2(next / cur));
      if (diffPrev < 2.5 && diffNext < 2.5) {
        // 对数域加权平滑（音高视觉更自然）
        smoothed = Math.pow(prev, 0.22) * Math.pow(cur, 0.56) * Math.pow(next, 0.22);
      }
    }
    times.push(frameTimesUs[f]!);
    freqs.push(smoothed);
    clarities.push(rawConf[f]!);
  }

  return {
    timesUs: Float64Array.from(times),
    freqsHz: Float32Array.from(freqs),
    clarities: Float32Array.from(clarities),
  };
}

function parseCssColorToRgb(css: string): [number, number, number] {
  if (css.startsWith('#') && css.length === 7) {
    return [
      parseInt(css.slice(1, 3), 16),
      parseInt(css.slice(3, 5), 16),
      parseInt(css.slice(5, 7), 16),
    ];
  }
  const match = /rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/.exec(css);
  if (match) {
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  }
  return [0, 0, 0];
}

const COLOR_MAP_FN: Record<SpectrogramColorMap, (t: number) => string> = {
  inferno: interpolateInferno,
  magma: interpolateMagma,
  viridis: interpolateViridis,
  turbo: interpolateTurbo,
};

/**
 * 构建 256 级频谱 RGBA 查表（LUT）：
 * 将存储字节 0..255（对应 [-120, 0] dB）实时映射到用户当前 [minDb, maxDb] 与所选感知色带。
 */
export function buildSpectrogramLut(
  colorMap: SpectrogramColorMap,
  minDb: number,
  maxDb: number,
): Uint8ClampedArray {
  const lut = new Uint8ClampedArray(256 * 4);
  const interpolate = COLOR_MAP_FN[colorMap];
  const storageSpan = SPECTROGRAM_STORAGE_MAX_DB - SPECTROGRAM_STORAGE_MIN_DB;
  const userSpan = Math.max(1, maxDb - minDb);

  for (let i = 0; i < 256; i++) {
    const db = SPECTROGRAM_STORAGE_MIN_DB + (i / 255) * storageSpan;
    const t = Math.min(1, Math.max(0, (db - minDb) / userSpan));
    const [r, g, b] = parseCssColorToRgb(interpolate(t));
    const offset = i * 4;
    lut[offset] = r;
    lut[offset + 1] = g;
    lut[offset + 2] = b;
    lut[offset + 3] = 255;
  }
  return lut;
}

/** 将列主序频谱矩阵着色为横向 ImageData RGBA 像素（y=0 在顶，对应高频；y=bands-1 在底，对应低频）。 */
export function colorizeSpectrogramToRgba(
  matrix: SpectrogramMatrix,
  lutRgba: Uint8ClampedArray,
): Uint8ClampedArray {
  const { columns, bands, data } = matrix;
  const rgba = new Uint8ClampedArray(columns * bands * 4);
  for (let col = 0; col < columns; col++) {
    const colBase = col * bands;
    for (let band = 0; band < bands; band++) {
      const value = data[colBase + band]!;
      const lutOffset = value * 4;
      const y = bands - 1 - band;
      const pixelOffset = (y * columns + col) * 4;
      rgba[pixelOffset] = lutRgba[lutOffset]!;
      rgba[pixelOffset + 1] = lutRgba[lutOffset + 1]!;
      rgba[pixelOffset + 2] = lutRgba[lutOffset + 2]!;
      rgba[pixelOffset + 3] = lutRgba[lutOffset + 3]!;
    }
  }
  return rgba;
}
