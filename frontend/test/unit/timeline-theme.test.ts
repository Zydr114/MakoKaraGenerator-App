// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { AudioAnalysisEngine } from '../../src/editor/audio/audio-analysis-engine';
import { computeOverlayStageGeometry } from '../../src/editor/model/timeline-overlay-layout';
import { buildTimelinePalette, observeTimelinePalette, readTimelinePalette, type TimelinePalette } from '../../src/editor/theme/timeline';
import { drawAcousticBaseLayer, drawAcousticOverlayLayer } from '../../src/editor/timeline/acoustic-stage-draw';
import { DEFAULT_TIMELINE_PREFERENCES } from '../../src/editor/timeline/timeline-preferences';

describe('时间轴画布主题', () => {
  it.each([false, true])('Adobe 文字与裁剪使用相同的缩放值，参考轨与提示也随之放大，频谱=%s', spectrogramBackdrop => {
    const { fonts } = buildTimelinePalette(() => '', { skin: 'adobe', spectrogramBackdrop });
    const expected = {
      mediaHint: 13.2, ruler: 12.1, line: 13.2, lineSelected: 13.2, token: 13.2, tokenSelected: 13.2,
      ruby: 12.1, rubySelected: 12.1, trackHint: 12.1, band: 12.1, branchLine: 12.1, branchToken: 12.1,
      branchRuby: 10.45, tooltip: 12.1,
    };
    for (const key of Object.keys(fonts) as (keyof typeof fonts)[]) {
      expect(fonts[key].px).toBe(expected[key]);
      expect(fonts[key].css).toContain(` ${expected[key]}px `);
    }
    const base = buildTimelinePalette(() => '', { spectrogramBackdrop });
    expect(base.fonts.branchLine.px).toBe(11);
    expect(base.fonts.branchRuby.px).toBe(9.5);
    expect(base.fonts.tooltip.px).toBe(11);
  });

  it.each([false, true])('Adobe 使用独立波形与字幕轨颜色，播放头随强调色，频谱保留高对比度画笔 dark=%s', dark => {
    const vars = (name: string) => name === '--tertiary-rgb' ? '64, 111, 215'
      : ['--stage-rgb', '--stage-high-rgb'].includes(name) ? dark ? '43, 43, 43' : '222, 222, 222' : '';
    const wave = buildTimelinePalette(vars, { skin: 'adobe', spectrogramBackdrop: false });
    expect(wave.wavePeak).toBe(dark ? '#16835e' : '#469c81');
    expect(wave.wavePeakPlayed).not.toBe(wave.wavePeak);
    expect(wave.tokenCapsuleFill).toBe(dark ? '#0e1b32' : '#c9dcf0');
    expect(wave.playhead).toBe('rgb(64, 111, 215)');
    const spectrum = buildTimelinePalette(vars, { skin: 'adobe', spectrogramBackdrop: true });
    const base = buildTimelinePalette(vars, { spectrogramBackdrop: true });
    expect(spectrum.trackSurface).toBe(wave.trackSurface);
    expect(spectrum.playhead).toBe(base.playhead);
    expect(spectrum.tokenCapsuleFill).toBe(base.tokenCapsuleFill);
    expect(spectrum.playheadOutline).toBeUndefined();
  });

  it.each([false, true])('Synth 波形独立配色跟随明暗，频谱保留高对比度画笔 dark=%s', dark => {
    const vars = (name: string) => ['--stage-rgb', '--stage-high-rgb'].includes(name)
      ? dark ? '30, 30, 34' : '230, 229, 226' : '';
    const wave = buildTimelinePalette(vars, { skin: 'synth', spectrogramBackdrop: false });
    expect(wave.trackSurface).toBe(dark ? '#09241e' : '#faf7ed');
    expect(wave.surface).toBe(wave.trackSurface);
    expect(wave.waveGrid).toBeTruthy();
    expect(wave.waveRms).not.toBe(wave.waveRmsPlayed);
    expect(wave.playhead).toBe(dark ? '#ff762d' : '#cf4009');
    const spec = buildTimelinePalette(vars, { skin: 'synth', spectrogramBackdrop: true });
    expect(spec.trackSurface).toBe(wave.trackSurface);
    expect(spec.waveGrid).toBeUndefined();
    expect(spec.surface).not.toBe(wave.surface);
    expect(spec.pitchStroke).toBe(buildTimelinePalette(vars, { spectrogramBackdrop: true }).pitchStroke);
    expect(buildTimelinePalette(vars, { spectrogramBackdrop: false }).waveGrid).toBeUndefined();
  });

  it.each([false, true])('播放头帽只在波形皮肤指定描边时绘制轮廓，频谱=%s', spectrogramBackdrop => {
    const canvas = document.createElement('canvas');
    const strokes: string[] = [];
    const ctx = {
      strokeStyle: '', stroke() { strokes.push(this.strokeStyle); },
      save() {}, restore() {}, setTransform() {}, clearRect() {}, fillRect() {}, fill() {},
      beginPath() {}, moveTo() {}, lineTo() {}, closePath() {},
    };
    Object.defineProperty(canvas, 'getContext', { value: () => ctx });
    const palette = buildTimelinePalette(() => '', { skin: 'pop', spectrogramBackdrop });
    const common = buildTimelinePalette(() => '', { spectrogramBackdrop });
    drawAcousticOverlayLayer({
      canvas, palette, hover: null, drag: null, playheadUs: 2000,
      geometry: computeOverlayStageGeometry({ showRuby: false, clipTrackCount: 0 }),
      viewport: { startUs: 0, widthPx: 400, usPerPx: 20 },
    });
    expect(common.playheadOutline).toBeUndefined();
    if (spectrogramBackdrop) {
      expect(strokes).toEqual([common.playhead]);
      expect(palette.tokenCapsuleFill).toBe(common.tokenCapsuleFill);
    } else {
      expect(strokes).toEqual([palette.playhead, '#281947']);
      expect(palette.tokenCapsuleFill).not.toBe(common.tokenCapsuleFill);
    }
  });

  it('更新根变量会更换调色板，取消订阅后不再刷新', async () => {
    const root = document.documentElement;
    const updates: TimelinePalette[] = [];
    const stop = observeTimelinePalette(true, (p) => updates.push(p));
    try {
      expect(updates[0]?.spectrogramBackdrop).toBe(true);
      root.style.setProperty('--font', 'CanvasTest');
      root.style.setProperty('--primary-rgb', '10, 20, 30');
      await vi.waitFor(() => {
        const current = updates.at(-1)!;
        expect(current).not.toBe(updates[0]);
        expect(current.fonts.ruler.css).toContain('CanvasTest');
        expect(current.branchRoleAccent.primary).toBe('rgb(10, 20, 30)');
      });
      stop();
      const count = updates.length;
      root.style.setProperty('--font', 'NextFont');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(updates).toHaveLength(count);
    } finally {
      stop();
      root.style.removeProperty('--font');
      root.style.removeProperty('--primary-rgb');
    }
  });

  it('只改变风格也会更新已挂载时间轴的圆角和排版', async () => {
    const root = document.documentElement;
    root.dataset.skin = 'md3';
    const updates: TimelinePalette[] = [];
    const stop = observeTimelinePalette(false, p => updates.push(p));
    try {
      expect(updates.at(-1)?.radius.line).toBe(6);
      for (const [skin, line, size] of [['fluent', 4, 12], ['adobe', 0, 13.2], ['macos', 5, 11.5], ['synth', 2, 11.5], ['pop', 9, 12]] as const) {
        root.dataset.skin = skin;
        await vi.waitFor(() => {
          expect(updates.at(-1)?.radius.line).toBe(line);
          expect(updates.at(-1)?.fonts.line.px).toBe(size);
        });
      }
    } finally {
      stop();
      delete root.dataset.skin;
    }
  });

  it.each(['waveform', 'spectrogram', 'overlay', 'split'] as const)('%s 模式按区域使用调色板底色与 PCM 零轴色', (viewMode) => {
    const canvas = document.createElement('canvas');
    const fills: string[] = [];
    const strokes: string[] = [];
    const ctx = {
      fillStyle: '', strokeStyle: '', font: '',
      fillRect() { fills.push(this.fillStyle); },
      stroke() { strokes.push(this.strokeStyle); },
      setTransform() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, fillText() {},
      createLinearGradient: () => ({ addColorStop() {} }),
    };
    Object.defineProperty(canvas, 'getContext', { value: () => ctx });
    const palette = readTimelinePalette(viewMode === 'overlay' || viewMode === 'spectrogram');
    // 使用与 MD3 默认值不同的画笔，防止绘图逻辑重新硬编码特定风格。
    palette.trackSurface = 'navy';
    palette.spectrogramSurface = 'teal';
    palette.waveAxis = 'blue';
    palette.waveOverlayAxis = 'pink';
    palette.waveGrid = 'green';
    const analysis = {
      state: 'ready',
      audioInfo: { sampleRate: 48_000 },
      getSpectrogramRenderables: () => ({ tiles: [] }),
      queryPcmSlice: () => ({ mono: new Float32Array([0, 0.5]), strideSamples: 1, startSample: 0, sampleRate: 48_000 }),
    } as unknown as AudioAnalysisEngine;
    drawAcousticBaseLayer({
      canvas, palette, analysis,
      geometry: computeOverlayStageGeometry({ showRuby: false, clipTrackCount: 0 }),
      viewport: { startUs: 0, widthPx: 400, usPerPx: 20 },
      prefs: { ...DEFAULT_TIMELINE_PREFERENCES, viewMode },
      lines: [], rubyBands: [], playheadUs: 0, playing: false, drag: null,
    });
    expect(fills[0]).toBe(palette.trackSurface);
    expect(fills.includes(palette.spectrogramSurface)).toBe(viewMode !== 'waveform');
    expect(strokes.includes(palette.waveAxis)).toBe(viewMode === 'waveform' || viewMode === 'split');
    expect(strokes.includes(palette.waveOverlayAxis)).toBe(viewMode === 'overlay');
    expect(strokes.includes(palette.waveGrid)).toBe(viewMode === 'waveform' || viewMode === 'split');
    expect(ctx.font).toBe(palette.fonts.ruler.css);
  });
});
