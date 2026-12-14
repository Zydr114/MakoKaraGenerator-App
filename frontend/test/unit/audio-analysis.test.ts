import { describe, expect, it, vi } from 'vitest';
import {
  buildRmsPyramid,
  buildSpectrogramLut,
  colorizeSpectrogramToRgba,
  computeOnsetsUs,
  computePitchContour,
  computeStftSpectrogram,
  computeVocalFocus,
  computeVocalFocusStereo,
  freqToMelNorm,
  queryRmsPyramidColumns,
  queryWorldAlignedPyramid,
} from '../../src/editor/audio/audio-analysis-dsp';
import { AudioAnalysisEngine, type AnalysisWorkerLike } from '../../src/editor/audio/audio-analysis-engine';
import type { AudioAnalysisRequest, AudioAnalysisResponse } from '../../src/editor/audio/audio-analysis-protocol';

function sineWave(freqHz: number, durationSec: number, sampleRate: number, amplitude = 0.8): Float32Array {
  const len = Math.round(durationSec * sampleRate);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

function rmsOf(samples: Float32Array, start = 0): number {
  let sum = 0;
  const count = Math.max(1, samples.length - start);
  for (let i = start; i < samples.length; i++) {
    const v = samples[i]!;
    sum += v * v;
  }
  return Math.sqrt(sum / count);
}

describe('声学分析 DSP 核心算法', () => {
  const sampleRate = 44_100;

  it('Peak+RMS 金字塔准确计算正弦波包络与均方根', () => {
    const wave = sineWave(440, 0.5, sampleRate, 0.8);
    const levels = buildRmsPyramid(wave);
    expect(levels.length).toBeGreaterThanOrEqual(2);
    const cols = queryRmsPyramidColumns(levels, sampleRate, wave.length, 0, 5_000, 50);
    expect(cols.max[10]).toBeGreaterThan(0.75);
    expect(cols.min[10]).toBeLessThan(-0.75);
    // 正弦波理论 RMS = A / sqrt(2) ≈ 0.566
    expect(cols.rms[10]).toBeGreaterThan(0.5);
    expect(cols.rms[10]).toBeLessThan(0.62);

    // 超出音频区域返回 NaN
    const outOfRange = queryRmsPyramidColumns(levels, sampleRate, wave.length, -100_000, 10_000, 5);
    expect(Number.isNaN(outOfRange.max[0]!)).toBe(true);
  });

  it('queryWorldAlignedPyramid 在连续滚屏平移 startUs 时保持世界时间桶幅值 100% 不变（防抖动）', () => {
    // 构造含尖峰瞬态的非平稳信号，检验亚像素平移不会导致峰值闪烁
    const len = sampleRate * 2;
    const signal = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      signal[i] = Math.sin(i * 0.03) * 0.25 + (i % 137 === 0 ? 0.95 : 0);
    }
    const levels = buildRmsPyramid(signal);
    const usPerPx = 4_000;
    const frameA = queryWorldAlignedPyramid(levels, sampleRate, len, 400_000, 1_400_000, usPerPx, 1.5);
    const frameB = queryWorldAlignedPyramid(levels, sampleRate, len, 401_333, 1_401_333, usPerPx, 1.5);

    const mapA = new Map<number, [number, number, number]>();
    for (let i = 0; i < frameA.timesUs.length; i++) {
      mapA.set(frameA.timesUs[i]!, [frameA.min[i]!, frameA.max[i]!, frameA.rms[i]!]);
    }
    let overlapCount = 0;
    for (let i = 0; i < frameB.timesUs.length; i++) {
      const prev = mapA.get(frameB.timesUs[i]!);
      if (prev) {
        overlapCount++;
        expect(frameB.min[i]).toBe(prev[0]);
        expect(frameB.max[i]).toBe(prev[1]);
        expect(frameB.rms[i]).toBe(prev[2]);
      }
    }
    expect(overlapCount).toBeGreaterThan(20);
  });

  it('人声聚焦滤波保留 1kHz 中置人声，显著衰减 60Hz 低频、9kHz 高频与反相侧声道', () => {
    const vocal = sineWave(1000, 0.3, sampleRate, 0.8);
    const bass = sineWave(60, 0.3, sampleRate, 0.8);
    const treble = sineWave(9000, 0.3, sampleRate, 0.8);

    const vocalOut = computeVocalFocus([vocal], sampleRate);
    const bassOut = computeVocalFocus([bass], sampleRate);
    const trebleOut = computeVocalFocus([treble], sampleRate);

    // 跳过滤波器起振瞬态
    const skip = 2000;
    expect(rmsOf(vocalOut, skip)).toBeGreaterThan(0.45);
    expect(rmsOf(bassOut, skip)).toBeLessThan(rmsOf(vocalOut, skip) * 0.2);
    expect(rmsOf(trebleOut, skip)).toBeLessThan(rmsOf(vocalOut, skip) * 0.3);

    // 反相立体声（L = -R）在单声道 Mid 提取后完全抵消
    const antiRight = vocal.map((v) => -v);
    const midCancelled = computeVocalFocus([vocal, antiRight], sampleRate);
    expect(rmsOf(midCancelled, skip)).toBeLessThan(1e-5);

    // 立体声人声聚焦滤波保留左右声道独立人声信息，同时滤除低频，支持与双声道波形图层叠加
    const stereoVocal = computeVocalFocusStereo([vocal, bass], sampleRate);
    expect(stereoVocal).toBeDefined();
    expect(rmsOf(stereoVocal![0], skip)).toBeGreaterThan(0.45);
    expect(rmsOf(stereoVocal![1], skip)).toBeLessThan(rmsOf(stereoVocal![0], skip) * 0.2);
    expect(computeVocalFocusStereo([vocal], sampleRate)).toBeUndefined();
  });

  it('STFT Mel 频谱图与实时色带 LUT 正确映射能量峰', () => {
    const tone = sineWave(1000, 0.25, sampleRate, 0.9);
    const matrix = computeStftSpectrogram(tone, sampleRate, {
      startSample: 0,
      endSample: tone.length,
      bandCount: 64,
    });
    expect(matrix.columns).toBeGreaterThan(5);
    expect(matrix.bands).toBe(64);

    // 找中间一列最大能量频带，应落在 1000Hz 对应的 Mel 频带附近
    const midCol = Math.floor(matrix.columns / 2);
    let peakBand = 0;
    let peakVal = -1;
    for (let b = 0; b < matrix.bands; b++) {
      const val = matrix.data[midCol * matrix.bands + b]!;
      if (val > peakVal) {
        peakVal = val;
        peakBand = b;
      }
    }
    const expectedBand = Math.round(freqToMelNorm(1000) * (matrix.bands - 1));
    expect(Math.abs(peakBand - expectedBand)).toBeLessThanOrEqual(3);
    expect(peakVal).toBeGreaterThan(150);

    // 切换不同色带 LUT 输出不同 RGBA 且维度一致
    const inferno = colorizeSpectrogramToRgba(matrix, buildSpectrogramLut('inferno', -85, -10));
    const viridis = colorizeSpectrogramToRgba(matrix, buildSpectrogramLut('viridis', -85, -10));
    expect(inferno.length).toBe(matrix.columns * matrix.bands * 4);
    expect(inferno).not.toEqual(viridis);
  });

  it('瞬态 Onset 检测能准确捕捉突发音头时间戳', () => {
    const len = sampleRate * 2;
    const signal = new Float32Array(len);
    // 在 0.5s 和 1.2s 注入衰减正弦突发冲击
    for (const onsetSec of [0.5, 1.2]) {
      const start = Math.round(onsetSec * sampleRate);
      for (let i = 0; i < 4000 && start + i < len; i++) {
        const env = Math.exp(-i / 700);
        signal[start + i] = env * Math.sin((2 * Math.PI * 800 * i) / sampleRate);
      }
    }
    const onsets = computeOnsetsUs(signal, sampleRate);
    expect(onsets.length).toBeGreaterThanOrEqual(2);
    const hasNear = (targetUs: number) =>
      Array.from(onsets).some((t) => Math.abs(t - targetUs) < 40_000);
    expect(hasNear(500_000)).toBe(true);
    expect(hasNear(1_200_000)).toBe(true);
  });

  it('F0 人声音高提取准确识别 440Hz 基频、140Hz 低音男声及带立体声伴奏的连续主旋律', () => {
    // 1. 纯净 440Hz A4
    const a4 = sineWave(440, 0.35, sampleRate, 0.7);
    const contour = computePitchContour(a4, sampleRate);
    expect(contour.timesUs.length).toBeGreaterThan(10);
    const mid = Math.floor(contour.freqsHz.length / 2);
    expect(Math.abs(contour.freqsHz[mid]! - 440)).toBeLessThan(3);
    expect(contour.clarities[mid]!).toBeGreaterThan(0.6);

    // 2. 低音男声谐波（140Hz，以前会被 250Hz 高通切掉基频）
    const maleLen = Math.round(0.4 * sampleRate);
    const male = new Float32Array(maleLen);
    for (let i = 0; i < maleLen; i++) {
      const t = i / sampleRate;
      male[i] =
        0.45 * Math.sin(2 * Math.PI * 140 * t) +
        0.3 * Math.sin(2 * Math.PI * 280 * t) +
        0.18 * Math.sin(2 * Math.PI * 420 * t) +
        0.1 * Math.sin(2 * Math.PI * 560 * t);
    }
    const maleContour = computePitchContour(male, sampleRate);
    expect(maleContour.freqsHz.length).toBeGreaterThan(10);
    const maleMid = Math.floor(maleContour.freqsHz.length / 2);
    expect(Math.abs(maleContour.freqsHz[maleMid]! - 140)).toBeLessThan(4);

    // 3. 立体声带伴奏混音：居中人声旋律（前 0.5s 330Hz → 后 0.5s 440Hz）+ 强声像偏置伴奏和弦
    const mixLen = sampleRate;
    const left = new Float32Array(mixLen);
    const right = new Float32Array(mixLen);
    for (let i = 0; i < mixLen; i++) {
      const t = i / sampleRate;
      const f0 = t < 0.5 ? 330 : 440;
      const vocalSig =
        0.35 * Math.sin(2 * Math.PI * f0 * t) +
        0.24 * Math.sin(2 * Math.PI * f0 * 2 * t) +
        0.16 * Math.sin(2 * Math.PI * f0 * 3 * t) +
        0.1 * Math.sin(2 * Math.PI * f0 * 4 * t);
      // 左声道重伴奏（261.6Hz + 523.2Hz）与右声道重伴奏（196Hz + 392Hz）
      const leftAccomp = 0.35 * Math.sin(2 * Math.PI * 261.63 * t) + 0.25 * Math.sin(2 * Math.PI * 523.25 * t);
      const rightAccomp = 0.35 * Math.sin(2 * Math.PI * 196 * t) + 0.25 * Math.sin(2 * Math.PI * 392 * t);
      left[i] = vocalSig + leftAccomp;
      right[i] = vocalSig + rightAccomp;
    }
    const mixContour = computePitchContour([left, right], sampleRate);
    // 1 秒混音应产出大量连续有效帧（而非零星断续）
    expect(mixContour.timesUs.length).toBeGreaterThan(50);

    const firstHalf = Array.from(mixContour.freqsHz).filter((_, idx) => mixContour.timesUs[idx]! > 150_000 && mixContour.timesUs[idx]! < 420_000);
    const secondHalf = Array.from(mixContour.freqsHz).filter((_, idx) => mixContour.timesUs[idx]! > 580_000 && mixContour.timesUs[idx]! < 880_000);
    expect(firstHalf.length).toBeGreaterThan(15);
    expect(secondHalf.length).toBeGreaterThan(15);
    const median = (arr: number[]) => [...arr].sort((a, b) => a - b)[Math.floor(arr.length / 2)]!;
    expect(Math.abs(median(firstHalf) - 330)).toBeLessThan(6);
    expect(Math.abs(median(secondHalf) - 440)).toBeLessThan(6);
  });
});

describe('AudioAnalysisEngine 生命周期与消息编排', () => {
  class FakeWorker implements AnalysisWorkerLike {
    readonly sent: AudioAnalysisRequest[] = [];
    terminated = false;
    private readonly messageListeners: Array<(event: { data: AudioAnalysisResponse }) => void> = [];
    private readonly errorListeners: Array<(event: { message?: string }) => void> = [];

    postMessage(message: AudioAnalysisRequest): void {
      this.sent.push(message);
    }

    addEventListener(
      type: 'message' | 'error',
      listener: ((event: { data: AudioAnalysisResponse }) => void) | ((event: { message?: string }) => void),
    ): void {
      if (type === 'message') this.messageListeners.push(listener as (event: { data: AudioAnalysisResponse }) => void);
      else this.errorListeners.push(listener as (event: { message?: string }) => void);
    }

    emit(data: AudioAnalysisResponse): void {
      for (const listener of this.messageListeners) listener({ data });
    }

    terminate(): void {
      this.terminated = true;
    }
  }

  it('缓冲 init 前的请求、更新 version$ 并在 dispose 时终止 Worker', () => {
    const worker = new FakeWorker();
    const engine = new AudioAnalysisEngine({ createWorker: () => worker });

    // 先触发请求，尚未 attachBuffer
    const mockBuffer = {
      sampleRate: 44_100,
      numberOfChannels: 1,
      length: 128,
      getChannelData: () => new Float32Array(128).fill(0.5),
    } as unknown as AudioBuffer;

    engine.attachBuffer(mockBuffer);
    // 第二次 attachBuffer 应幂等忽略
    engine.attachBuffer(mockBuffer);
    expect(worker.sent.filter((m) => m.type === 'init')).toHaveLength(1);

    // 在 ready 前请求 onsets，应入队等待
    expect(engine.getOnsetsUs()).toBeUndefined();
    expect(worker.sent.some((m) => m.type === 'requestOnsets')).toBe(false);

    // Worker 回复 ready 后自动刷出队列
    worker.emit({ type: 'ready', generation: 1, sampleRate: 44_100, sampleCount: 128, channelCount: 1 });
    expect(engine.state).toBe('ready');
    expect(worker.sent.some((m) => m.type === 'requestOnsets')).toBe(true);

    const prevVer = engine.version$.get();
    worker.emit({ type: 'onsets', generation: 1, onsetsUs: Float64Array.of(500_000, 1_000_000) });
    expect(engine.version$.get()).toBe(prevVer + 1);
    expect(Array.from(engine.getOnsetsUs()!)).toEqual([500_000, 1_000_000]);

    engine.dispose();
    expect(worker.terminated).toBe(true);
  });

  it('解码超预算或失败时安全降级为 unavailable', async () => {
    const worker = new FakeWorker();
    const decodeAudio = vi.fn(async () => {
      throw new Error('音频超过内存解码预算');
    });
    const engine = new AudioAnalysisEngine({ decodeAudio, createWorker: () => worker });
    engine.ensureInitialized();
    await Promise.resolve();
    await Promise.resolve();
    expect(engine.state).toBe('unavailable');
    expect(engine.reason).toContain('内存解码预算');
    engine.dispose();
  });
});
