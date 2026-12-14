// 声学分析纯 DSP 核心：Peak+RMS 金字塔、人声聚焦带通滤波、Mel 分块 STFT、Spectral Flux 瞬态检测、
// McLeod Pitch Method 人声 F0 提取及声学感知色带 LUT 映射。
// 在 Web Worker 内执行，亦可被单元测试直接导入验证算法正确性。

import FFT from 'fft.js';
import { PitchDetector } from 'pitchy';
import {
  interpolateInferno,
  interpolateMagma,
  interpolateTurbo,
  interpolateViridis,
} from 'd3-scale-chromatic';
import type { SpectrogramColorMap } from '../timeline/timeline-preferences';
import {
  PITCH_FRAME_SIZE,
  PITCH_HOP_SIZE,
  PITCH_MAX_HZ,
  PITCH_MIN_CLARITY,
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

/**
 * F0 人声音高轮廓提取（McLeod Pitch Method / pitchy）：
 * 在人声滤波后的单声道上滑窗提取 (timeUs, freqHz, clarity)，过滤低置信度与超范围帧。
 */
export function computePitchContour(vocalMono: Float32Array, sampleRate: number): PitchContourData {
  if (vocalMono.length < PITCH_FRAME_SIZE || sampleRate <= 0) {
    return { timesUs: new Float64Array(0), freqsHz: new Float32Array(0), clarities: new Float32Array(0) };
  }

  const detector = PitchDetector.forFloat32Array(PITCH_FRAME_SIZE);
  detector.minVolumeDecibels = -42;

  const times: number[] = [];
  const freqs: number[] = [];
  const clarities: number[] = [];
  const frame = new Float32Array(PITCH_FRAME_SIZE);

  for (let start = 0; start + PITCH_FRAME_SIZE <= vocalMono.length; start += PITCH_HOP_SIZE) {
    frame.set(vocalMono.subarray(start, start + PITCH_FRAME_SIZE));
    const [pitchHz, clarity] = detector.findPitch(frame, sampleRate);
    if (clarity >= PITCH_MIN_CLARITY && pitchHz >= PITCH_MIN_HZ && pitchHz <= PITCH_MAX_HZ) {
      const centerSample = start + (PITCH_FRAME_SIZE >> 1);
      times.push(Math.round((centerSample / sampleRate) * 1_000_000));
      freqs.push(pitchHz);
      clarities.push(clarity);
    }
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
