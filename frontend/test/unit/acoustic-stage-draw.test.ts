// @vitest-environment happy-dom
// 覆盖式声学舞台底层绘制回归测试：
// - 视口连续平移时的单次直绘路径（零离屏重分配、单帧单次波形查询）
// - 静止视口推进播放头时的离屏缓存按需填充、缓存命中与依赖失效尺寸守卫
// - lowerBound 二分查找与瞬态标记 / 音高轮廓绘制坐标与全量线性扫描完全一致

import { describe, expect, it } from 'vitest';
import { freqToMelNorm } from '../../src/editor/audio/audio-analysis-dsp';
import type { AudioAnalysisEngine } from '../../src/editor/audio/audio-analysis-engine';
import { PITCH_MAX_HZ, PITCH_MIN_HZ } from '../../src/editor/audio/audio-analysis-protocol';
import type { PeakSource } from '../../src/editor/model/peaks';
import { endUs, xOf, type Viewport } from '../../src/editor/model/timeline';
import { computeOverlayStageGeometry } from '../../src/editor/model/timeline-overlay-layout';
import { md3Palette } from '../../src/editor/theme/skins/md3/scheme';
import { buildTimelinePalette, type TimelinePalette } from '../../src/editor/theme/timeline';
import {
  drawAcousticBaseLayer,
  lowerBound,
  type AcousticBackdropCacheSlot,
  type DragVisualState,
} from '../../src/editor/timeline/acoustic-stage-draw';
import { DEFAULT_TIMELINE_PREFERENCES, type TimelinePreferences } from '../../src/editor/timeline/timeline-preferences';

interface SegmentOp {
  kind: 'moveTo' | 'lineTo';
  x: number;
  y: number;
  strokeStyle: string;
  lineWidth: number;
}

interface MockCanvasCounters {
  offscreenCreated: number;
  offscreenWidthWrites: number;
  offscreenHeightWrites: number;
  offscreenClearRectCalls: number;
  mainDrawImageCalls: number;
  waveformQueries: number;
  ops: SegmentOp[];
}

function createCounters(): MockCanvasCounters {
  return {
    offscreenCreated: 0,
    offscreenWidthWrites: 0,
    offscreenHeightWrites: 0,
    offscreenClearRectCalls: 0,
    mainDrawImageCalls: 0,
    waveformQueries: 0,
    ops: [],
  };
}

function createMockCtx(counters: MockCanvasCounters, isOffscreen: boolean, recordOps: boolean): CanvasRenderingContext2D {
  const grad = { addColorStop() {} };
  const ctxState = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '',
    textBaseline: 'alphabetic',
    imageSmoothingEnabled: true,
    imageSmoothingQuality: 'high',
  };
  let pending: Array<{ kind: 'moveTo' | 'lineTo'; x: number; y: number }> = [];

  return {
    get fillStyle() {
      return ctxState.fillStyle;
    },
    set fillStyle(v: string) {
      ctxState.fillStyle = v;
    },
    get strokeStyle() {
      return ctxState.strokeStyle;
    },
    set strokeStyle(v: string) {
      ctxState.strokeStyle = v;
    },
    get lineWidth() {
      return ctxState.lineWidth;
    },
    set lineWidth(v: number) {
      ctxState.lineWidth = v;
    },
    get lineCap() {
      return ctxState.lineCap;
    },
    set lineCap(v: string) {
      ctxState.lineCap = v;
    },
    get lineJoin() {
      return ctxState.lineJoin;
    },
    set lineJoin(v: string) {
      ctxState.lineJoin = v;
    },
    get globalAlpha() {
      return ctxState.globalAlpha;
    },
    set globalAlpha(v: number) {
      ctxState.globalAlpha = v;
    },
    get font() {
      return ctxState.font;
    },
    set font(v: string) {
      ctxState.font = v;
    },
    get textBaseline() {
      return ctxState.textBaseline;
    },
    set textBaseline(v: string) {
      ctxState.textBaseline = v;
    },
    get imageSmoothingEnabled() {
      return ctxState.imageSmoothingEnabled;
    },
    set imageSmoothingEnabled(v: boolean) {
      ctxState.imageSmoothingEnabled = v;
    },
    get imageSmoothingQuality() {
      return ctxState.imageSmoothingQuality;
    },
    set imageSmoothingQuality(v: string) {
      ctxState.imageSmoothingQuality = v;
    },
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {
      if (isOffscreen) counters.offscreenClearRectCalls++;
    },
    fillRect() {},
    beginPath() {
      pending = [];
    },
    closePath() {},
    moveTo(x: number, y: number) {
      if (recordOps) pending.push({ kind: 'moveTo', x, y });
    },
    lineTo(x: number, y: number) {
      if (recordOps) pending.push({ kind: 'lineTo', x, y });
    },
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {
      if (recordOps && pending.length > 0) {
        for (const p of pending) {
          counters.ops.push({
            kind: p.kind,
            x: p.x,
            y: p.y,
            strokeStyle: ctxState.strokeStyle,
            lineWidth: ctxState.lineWidth,
          });
        }
      }
    },
    setLineDash() {},
    fillText() {},
    createLinearGradient() {
      return grad;
    },
    drawImage() {
      if (!isOffscreen) counters.mainDrawImageCalls++;
    },
  } as unknown as CanvasRenderingContext2D;
}

function createMockCanvas(
  counters: MockCanvasCounters,
  isOffscreen: boolean,
  cssW: number,
  cssH: number,
  recordOps = false,
): HTMLCanvasElement {
  let _w = 0;
  let _h = 0;
  const ctx = createMockCtx(counters, isOffscreen, recordOps);
  return {
    dataset: {} as Record<string, string>,
    get width() {
      return _w;
    },
    set width(v: number) {
      if (isOffscreen) counters.offscreenWidthWrites++;
      _w = v;
    },
    get height() {
      return _h;
    },
    set height(v: number) {
      if (isOffscreen) counters.offscreenHeightWrites++;
      _h = v;
    },
    getContext(type: string) {
      return type === '2d' ? ctx : null;
    },
    getBoundingClientRect() {
      return { width: cssW, height: cssH, top: 0, left: 0, right: cssW, bottom: cssH };
    },
  } as unknown as HTMLCanvasElement;
}

function makePalette(spectrogramBackdrop = false): TimelinePalette {
  const roles = md3Palette.buildScheme({ seed: '#6750a4', dark: true, vivid: false });
  const vars = new Map<string, string>();
  for (const [role, hex] of Object.entries(roles)) {
    const n = Number.parseInt(hex.slice(1), 16);
    vars.set(`--${role}-rgb`, `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`);
  }
  return buildTimelinePalette((name) => vars.get(name) ?? '', { spectrogramBackdrop });
}

function createMockAnalysis(
  counters: MockCanvasCounters,
  options?: {
    onsetsUs?: Float64Array;
    pitch?: { timesUs: Float64Array; freqsHz: Float32Array; clarities: Float32Array };
  },
): AudioAnalysisEngine {
  const binCount = 64;
  const timesUs = new Float64Array(binCount);
  const min = new Float32Array(binCount).fill(-0.5);
  const max = new Float32Array(binCount).fill(0.5);
  const rms = new Float32Array(binCount).fill(0.25);

  return {
    state: 'ready',
    audioInfo: { sampleRate: 44_100, sampleCount: 44_100 * 300, channelCount: 2 },
    getOnsetsUs: () => options?.onsetsUs,
    getPitchContour: () => options?.pitch,
    queryWorldAlignedWaveform: (_src: string, _ch: string, startUs: number, endUsVal: number) => {
      counters.waveformQueries++;
      const step = (endUsVal - startUs) / binCount;
      for (let i = 0; i < binCount; i++) timesUs[i] = startUs + i * step;
      return { mono: { timesUs, min, max, rms } };
    },
    getSpectrogramRenderables: () => ({ overview: undefined, tiles: [] }),
    queryPcmSlice: () => undefined,
  } as unknown as AudioAnalysisEngine;
}

function createMockPeaks(loadedChunks: number): PeakSource & { loadedChunks: number } {
  return {
    loadedChunks,
    columns: (_startUs: number, _stepUs: number, count: number) => ({
      min: new Float32Array(count).fill(-0.4),
      max: new Float32Array(count).fill(0.4),
    }),
    subscribe: () => () => {},
  } as unknown as PeakSource & { loadedChunks: number };
}

function withMockOffscreenCanvas<T>(
  counters: MockCanvasCounters,
  cssW: number,
  cssH: number,
  dpr: number,
  fn: () => T,
): T {
  const prevDpr = window.devicePixelRatio;
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: dpr });
  const origCreateElement = document.createElement.bind(document);
  document.createElement = ((tag: string, options?: ElementCreationOptions) => {
    if (tag === 'canvas') {
      counters.offscreenCreated++;
      return createMockCanvas(counters, true, cssW, cssH);
    }
    return origCreateElement(tag, options);
  }) as typeof document.createElement;
  try {
    return fn();
  } finally {
    document.createElement = origCreateElement;
    Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: prevDpr });
  }
}

describe('lowerBound 二分查找', () => {
  it('覆盖空数组、越界、精确匹配与重复值首下标', () => {
    expect(lowerBound(new Float64Array(0), 100)).toBe(0);

    const arr = new Float64Array([10, 20, 20, 20, 35, 50]);
    expect(lowerBound(arr, 5)).toBe(0);
    expect(lowerBound(arr, 10)).toBe(0);
    expect(lowerBound(arr, 15)).toBe(1);
    expect(lowerBound(arr, 20)).toBe(1);
    expect(lowerBound(arr, 21)).toBe(4);
    expect(lowerBound(arr, 50)).toBe(5);
    expect(lowerBound(arr, 51)).toBe(6);
  });
});

describe('drawAcousticBaseLayer 视口变动直绘与静止离屏缓存', () => {
  const geometry = computeOverlayStageGeometry({ showRuby: true, clipTrackCount: 0, totalHeight: 240 });
  const prefs: TimelinePreferences = {
    ...DEFAULT_TIMELINE_PREFERENCES,
    viewMode: 'waveform',
    showRms: true,
    showOnsets: false,
    showPitch: false,
  };

  it('连续平移视口 60 帧时离屏宽高重设次数为 0 且单帧仅调用 1 次波形查询', () => {
    const counters = createCounters();
    const palette = makePalette(false);
    const analysis = createMockAnalysis(counters);
    const peaks = createMockPeaks(12);
    const backdropCache: AcousticBackdropCacheSlot = { current: null };

    withMockOffscreenCanvas(counters, 1280, 240, 2, () => {
      const canvas = createMockCanvas(counters, false, 1280, 240);
      for (let f = 0; f < 60; f++) {
        const startUs = 10_000_000 + f * 16_667;
        drawAcousticBaseLayer({
          canvas,
          geometry,
          viewport: { startUs, usPerPx: 10_000, widthPx: 1280 },
          palette,
          prefs,
          lines: [],
          rubyBands: [],
          peaks,
          peaksVersion: 1,
          analysis,
          playheadUs: startUs + 3_200_000,
          playing: true,
          drag: null,
          backdropCache,
        });
      }

      expect(counters.offscreenCreated).toBe(0);
      expect(counters.offscreenWidthWrites).toBe(0);
      expect(counters.offscreenHeightWrites).toBe(0);
      expect(counters.waveformQueries).toBe(60);
      expect(counters.mainDrawImageCalls).toBe(0);
      expect(canvas.dataset.waveformChunks).toBe('12');
    });
  });

  it('静止视口多次推进 playheadUs 时按需填充并命中离屏缓存，不重复光栅化', () => {
    const counters = createCounters();
    const palette = makePalette(false);
    const analysis = createMockAnalysis(counters);
    const peaks = createMockPeaks(7);
    const backdropCache: AcousticBackdropCacheSlot = { current: null };
    const viewport: Viewport = { startUs: 10_000_000, usPerPx: 10_000, widthPx: 1000 };

    withMockOffscreenCanvas(counters, 1000, 240, 2, () => {
      const canvas = createMockCanvas(counters, false, 1000, 240);
      const baseParams = {
        canvas,
        geometry,
        viewport,
        palette,
        prefs,
        lines: [] as const,
        rubyBands: [] as const,
        peaks,
        peaksVersion: 1,
        analysis,
        playing: true,
        drag: null,
        backdropCache,
      };

      // 第 1 帧（首帧）：单次直绘，不提前分配离屏画布
      drawAcousticBaseLayer({ ...baseParams, playheadUs: 9_000_000 });
      expect(counters.waveformQueries).toBe(1);
      expect(counters.offscreenCreated).toBe(0);
      expect(counters.mainDrawImageCalls).toBe(0);

      // 第 2 帧（视口静止且 playhead 在视口左侧 splitPx <= 0）：仅按需构建 unplayedCanvas
      drawAcousticBaseLayer({ ...baseParams, playheadUs: 9_500_000 });
      expect(counters.waveformQueries).toBe(2);
      expect(counters.offscreenCreated).toBe(1);
      expect(counters.offscreenWidthWrites).toBe(1);
      expect(counters.offscreenHeightWrites).toBe(1);
      expect(counters.mainDrawImageCalls).toBe(1);
      expect(canvas.dataset.waveformChunks).toBe('7');

      // 第 3 帧（仍在视口左侧）：直接命中 unplayedCanvas，0 次新增波形查询
      drawAcousticBaseLayer({ ...baseParams, playheadUs: 10_000_000 });
      expect(counters.waveformQueries).toBe(2);
      expect(counters.mainDrawImageCalls).toBe(2);

      // 第 4 帧（playhead 进入视口中间 0 < splitPx < backingWidth）：仅按需补建 playedCanvas，复用已有 unplayedCanvas
      drawAcousticBaseLayer({ ...baseParams, playheadUs: 12_000_000 });
      expect(counters.waveformQueries).toBe(3);
      expect(counters.offscreenCreated).toBe(2);
      expect(counters.offscreenWidthWrites).toBe(2);
      expect(counters.offscreenHeightWrites).toBe(2);
      expect(counters.mainDrawImageCalls).toBe(4); // played + unplayed 两段 drawImage

      // 第 5..14 帧（静止视口持续推进分色）：100% 命中双离屏缓存，零波形查询、零离屏重分配
      for (let i = 1; i <= 10; i++) {
        drawAcousticBaseLayer({ ...baseParams, playheadUs: 12_000_000 + i * 500_000 });
      }
      expect(counters.waveformQueries).toBe(3);
      expect(counters.offscreenWidthWrites).toBe(2);
      expect(counters.offscreenHeightWrites).toBe(2);
      expect(counters.mainDrawImageCalls).toBe(24);

      // 第 15 帧（playhead 超过视口右端 splitPx >= backingWidth）：命中 playedCanvas，仅 1 次 drawImage
      drawAcousticBaseLayer({ ...baseParams, playheadUs: 25_000_000 });
      expect(counters.waveformQueries).toBe(3);
      expect(counters.mainDrawImageCalls).toBe(25);
    });
  });

  it('静止视口依赖失效时复用同尺寸离屏画布（0 次宽高重写）并同步更新 waveformChunks；尺寸变更时正确重设', () => {
    const counters = createCounters();
    let palette = makePalette(false);
    const analysis = createMockAnalysis(counters);
    let peaks = createMockPeaks(5);
    const backdropCache: AcousticBackdropCacheSlot = { current: null };
    const viewport: Viewport = { startUs: 10_000_000, usPerPx: 10_000, widthPx: 1000 };

    withMockOffscreenCanvas(counters, 1000, 240, 2, () => {
      const canvas = createMockCanvas(counters, false, 1000, 240);
      const drawAt = (overrides?: Partial<Parameters<typeof drawAcousticBaseLayer>[0]>) => {
        drawAcousticBaseLayer({
          canvas,
          geometry,
          viewport,
          palette,
          prefs,
          lines: [],
          rubyBands: [],
          peaks,
          peaksVersion: 1,
          analysis,
          analysisVersion: 1,
          playheadUs: 15_000_000,
          playing: false,
          drag: null,
          backdropCache,
          ...overrides,
        });
      };

      // 建立静止视口双离屏缓存
      drawAt();
      drawAt();
      expect(counters.offscreenWidthWrites).toBe(2);
      expect(counters.offscreenHeightWrites).toBe(2);
      expect(counters.waveformQueries).toBe(3);
      expect(canvas.dataset.waveformChunks).toBe('5');

      // 1. peaksVersion 变化 -> 失效重绘，但尺寸未变故 0 次 width/height 重写，且 waveformChunks 同步更新
      peaks = createMockPeaks(9);
      drawAt({ peaksVersion: 2 });
      expect(counters.offscreenWidthWrites).toBe(2);
      expect(counters.offscreenHeightWrites).toBe(2);
      expect(counters.waveformQueries).toBe(5);
      expect(canvas.dataset.waveformChunks).toBe('9');

      // 2. analysisVersion / palette / prefs / loop / frameRate / activeSnapUs 变化均触发失效但不重分配画布
      drawAt({ peaksVersion: 2, analysisVersion: 2 });
      expect(counters.waveformQueries).toBe(7);

      palette = makePalette(false);
      drawAt({ peaksVersion: 2, analysisVersion: 2, palette });
      expect(counters.waveformQueries).toBe(9);

      const nextPrefs = { ...prefs, showRms: false };
      drawAt({ peaksVersion: 2, analysisVersion: 2, palette, prefs: nextPrefs });
      expect(counters.waveformQueries).toBe(11);

      drawAt({ peaksVersion: 2, analysisVersion: 2, palette, prefs: nextPrefs, loop: { startUs: 11_000_000, endUs: 13_000_000 } });
      expect(counters.waveformQueries).toBe(13);

      drawAt({
        peaksVersion: 2,
        analysisVersion: 2,
        palette,
        prefs: nextPrefs,
        loop: { startUs: 11_000_000, endUs: 13_000_000 },
        frameRate: { numerator: 30, denominator: 1 },
      });
      expect(counters.waveformQueries).toBe(15);

      const snapDrag: DragVisualState = {
        mode: 'tokenEdge',
        currentUs: 12_000_000,
        originUs: 12_000_000,
        deltaUs: 0,
        snappedTo: 'onset',
        overrides: new Map(),
        pointerX: 200,
        pointerY: 100,
      };
      drawAt({
        peaksVersion: 2,
        analysisVersion: 2,
        palette,
        prefs: nextPrefs,
        loop: { startUs: 11_000_000, endUs: 13_000_000 },
        frameRate: { numerator: 30, denominator: 1 },
        drag: snapDrag,
      });
      expect(counters.waveformQueries).toBe(17);

      // 整个静止视口同尺寸失效序列中，离屏画布宽高始终未被重写
      expect(counters.offscreenWidthWrites).toBe(2);
      expect(counters.offscreenHeightWrites).toBe(2);

      // 3. 视口先平移再停稳（同尺寸）：平移期间直绘且保留离屏画布实例，停稳后复用不重写宽高
      const movedVp: Viewport = { startUs: 20_000_000, usPerPx: 10_000, widthPx: 1000 };
      drawAt({ viewport: movedVp, playheadUs: 25_000_000 });
      expect(counters.waveformQueries).toBe(18);
      drawAt({ viewport: movedVp, playheadUs: 25_000_000 });
      expect(counters.waveformQueries).toBe(20);
      expect(counters.offscreenWidthWrites).toBe(2);
      expect(counters.offscreenHeightWrites).toBe(2);

      // 4. DPR / backingWidth 变更时，尺寸守卫正确触发离屏画布重设
      Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: 1 });
      drawAt({ viewport: movedVp, playheadUs: 25_000_000 });
      expect(counters.offscreenWidthWrites).toBe(4);
      expect(counters.offscreenHeightWrites).toBe(4);
    });
  });

  it('纯频谱模式下静止视口仅构建 unplayedCanvas，不创建 playedCanvas', () => {
    const counters = createCounters();
    const palette = makePalette(true);
    const analysis = createMockAnalysis(counters);
    const backdropCache: AcousticBackdropCacheSlot = { current: null };
    const viewport: Viewport = { startUs: 0, usPerPx: 10_000, widthPx: 800 };
    const specPrefs: TimelinePreferences = { ...prefs, viewMode: 'spectrogram' };

    withMockOffscreenCanvas(counters, 800, 240, 2, () => {
      const canvas = createMockCanvas(counters, false, 800, 240);
      const drawSpec = (playheadUs: number) =>
        drawAcousticBaseLayer({
          canvas,
          geometry,
          viewport,
          palette,
          prefs: specPrefs,
          lines: [],
          rubyBands: [],
          analysis,
          playheadUs,
          playing: true,
          drag: null,
          backdropCache,
        });

      drawSpec(1_000_000);
      drawSpec(2_000_000);
      drawSpec(4_000_000);
      expect(counters.offscreenCreated).toBe(1);
      expect(counters.mainDrawImageCalls).toBe(2);
    });
  });
});

describe('drawOnsetMarkers 与 drawPitchContour 二分定位坐标等价性', () => {
  const geometry = computeOverlayStageGeometry({ showRuby: false, clipTrackCount: 0, totalHeight: 240 });

  it('长瞬态数组（2,000 点）在开启 onsetHalo 与 snappedUs 时与全量遍历坐标完全一致', () => {
    const onsetsUs = new Float64Array(2000);
    for (let i = 0; i < 2000; i++) onsetsUs[i] = i * 150_000; // 0s .. 300s

    const palette = makePalette(true); // spectrogramBackdrop=true 启用 onsetHalo
    expect(palette.onsetHalo).toBeTruthy();

    const testViewports: Viewport[] = [
      { startUs: 0, usPerPx: 10_000, widthPx: 1000 }, // 开头
      { startUs: 145_000_000, usPerPx: 10_000, widthPx: 1000 }, // 中段
      { startUs: 295_000_000, usPerPx: 10_000, widthPx: 1000 }, // 结尾
      { startUs: 400_000_000, usPerPx: 10_000, widthPx: 1000 }, // 越界（音频之后）
      { startUs: -20_000_000, usPerPx: 10_000, widthPx: 1000 }, // 越界（音频之前）
    ];

    const prefs: TimelinePreferences = {
      ...DEFAULT_TIMELINE_PREFERENCES,
      viewMode: 'spectrogram',
      showOnsets: true,
      showPitch: false,
    };

    for (const vp of testViewports) {
      const counters = createCounters();
      const analysis = createMockAnalysis(counters, { onsetsUs });
      const canvas = createMockCanvas(counters, false, vp.widthPx, 240, true);
      const snappedUs = vp.startUs + 5_000_000;
      const drag: DragVisualState = {
        mode: 'tokenEdge',
        currentUs: snappedUs,
        originUs: snappedUs,
        deltaUs: 0,
        snappedTo: 'onset',
        overrides: new Map(),
        pointerX: 500,
        pointerY: 100,
      };

      drawAcousticBaseLayer({
        canvas,
        geometry,
        viewport: vp,
        palette,
        prefs,
        lines: [],
        rubyBands: [],
        analysis,
        playheadUs: vp.startUs,
        playing: false,
        drag,
      });

      // 参考全量线性扫描计算预期 X 坐标
      const expectedXs: number[] = [];
      const vpEnd = endUs(vp);
      for (let i = 0; i < onsetsUs.length; i++) {
        const t = onsetsUs[i]!;
        if (t < vp.startUs) continue;
        if (t > vpEnd) break;
        expectedXs.push(Math.round(xOf(vp, t)) + 0.5);
      }

      const haloMoveXs = counters.ops
        .filter((op) => op.kind === 'moveTo' && op.strokeStyle === palette.onsetHalo)
        .map((op) => op.x);
      const lineMoveXs = counters.ops
        .filter((op) => op.kind === 'moveTo' && op.strokeStyle === palette.onsetLine)
        .map((op) => op.x);
      const snapMoveXs = counters.ops
        .filter((op) => op.kind === 'moveTo' && op.strokeStyle === palette.onsetSnapLine)
        .map((op) => op.x);

      expect(haloMoveXs).toEqual(expectedXs);
      expect(lineMoveXs).toEqual(expectedXs);
      expect(snapMoveXs).toEqual([Math.round(xOf(vp, snappedUs)) + 0.5]);
    }
  });

  it('长音高数组（30,000 帧）在各视口区间及空数组下与全量遍历绘制坐标完全一致', () => {
    const count = 30_000;
    const timesUs = new Float64Array(count);
    const freqsHz = new Float32Array(count);
    const clarities = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      timesUs[i] = i * 10_000;
      freqsHz[i] = 220 + 60 * Math.sin(i * 0.03);
      clarities[i] = 0.85;
    }

    const palette = makePalette(false);
    const prefs: TimelinePreferences = {
      ...DEFAULT_TIMELINE_PREFERENCES,
      viewMode: 'spectrogram',
      showOnsets: false,
      showPitch: true,
    };

    const pitchTop = geometry.acousticCore.top;
    const pitchH = Math.max(24, geometry.acousticCore.bottom - geometry.acousticCore.top);

    const testViewports: Viewport[] = [
      { startUs: 0, usPerPx: 10_000, widthPx: 1000 },
      { startUs: 150_000_000, usPerPx: 10_000, widthPx: 1000 },
      { startUs: 298_000_000, usPerPx: 10_000, widthPx: 1000 },
      { startUs: 400_000_000, usPerPx: 10_000, widthPx: 1000 },
    ];

    for (const vp of testViewports) {
      const counters = createCounters();
      const analysis = createMockAnalysis(counters, { pitch: { timesUs, freqsHz, clarities } });
      const canvas = createMockCanvas(counters, false, vp.widthPx, 240, true);

      drawAcousticBaseLayer({
        canvas,
        geometry,
        viewport: vp,
        palette,
        prefs,
        lines: [],
        rubyBands: [],
        analysis,
        playheadUs: vp.startUs,
        playing: false,
        drag: null,
      });

      // 参考全量线性扫描计算预期音高线段顶点
      const vpEnd = endUs(vp);
      const expectedPts: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < timesUs.length; i++) {
        const t = timesUs[i]!;
        if (t < vp.startUs - 90_000) continue;
        if (t > vpEnd + 90_000) break;
        const norm = freqToMelNorm(freqsHz[i]!, PITCH_MIN_HZ, PITCH_MAX_HZ);
        expectedPts.push({ x: xOf(vp, t), y: pitchTop + (1 - norm) * (pitchH - 8) + 4 });
      }

      const actualPts = counters.ops
        .filter((op) => op.strokeStyle === palette.pitchStroke)
        .map((op) => ({ x: op.x, y: op.y }));

      expect(actualPts).toEqual(expectedPts.length >= 2 ? expectedPts : []);
    }

    // 空音高数组安全跳过
    const emptyCounters = createCounters();
    const emptyAnalysis = createMockAnalysis(emptyCounters, {
      pitch: { timesUs: new Float64Array(0), freqsHz: new Float32Array(0), clarities: new Float32Array(0) },
    });
    const emptyCanvas = createMockCanvas(emptyCounters, false, 1000, 240, true);
    drawAcousticBaseLayer({
      canvas: emptyCanvas,
      geometry,
      viewport: { startUs: 0, usPerPx: 10_000, widthPx: 1000 },
      palette,
      prefs,
      lines: [],
      rubyBands: [],
      analysis: emptyAnalysis,
      playheadUs: 0,
      playing: false,
      drag: null,
    });
    expect(emptyCounters.ops.filter((op) => op.strokeStyle === palette.pitchStroke)).toHaveLength(0);
  });
});
