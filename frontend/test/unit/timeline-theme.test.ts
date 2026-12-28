// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { AudioAnalysisEngine } from '../../src/editor/audio/audio-analysis-engine';
import { computeOverlayStageGeometry } from '../../src/editor/model/timeline-overlay-layout';
import { observeTimelinePalette, readTimelinePalette, type TimelinePalette } from '../../src/editor/theme/timeline';
import { drawAcousticBaseLayer } from '../../src/editor/timeline/acoustic-stage-draw';
import { DEFAULT_TIMELINE_PREFERENCES } from '../../src/editor/timeline/timeline-preferences';

describe('时间轴画布主题', () => {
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
      for (const [skin, line, size] of [['fluent', 4, 12], ['adobe', 1, 11], ['macos', 5, 11.5], ['synth', 2, 11.5]] as const) {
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
    expect(ctx.font).toBe(palette.fonts.ruler.css);
  });
});
