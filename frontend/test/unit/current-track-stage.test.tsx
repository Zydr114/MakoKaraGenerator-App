// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeOverlayStageGeometry, visibleLyricRows, type VerticalBand } from '../../src/editor/model/timeline-overlay-layout';
import { readTimelinePalette } from '../../src/editor/theme/timeline';
import { AcousticStage } from '../../src/editor/timeline/AcousticStage';
import { drawAcousticBaseLayer, type StageClipTrack } from '../../src/editor/timeline/acoustic-stage-draw';
import { DEFAULT_TIMELINE_PREFERENCES } from '../../src/editor/timeline/timeline-preferences';

const dispose: (() => void)[] = [];
afterEach(() => {
  dispose.splice(0).forEach(fn => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const center = (band: VerticalBand) => Math.round(band.top + band.height / 2);
const compact = { totalHeight: 96, rowHeight: 20, showRuby: false, clipTrackCount: 0 };
const viewport = { widthPx: 800, usPerPx: 10_000, startUs: 0 };
const tracks: StageClipTrack[] = ['全片角标', '片头', '署名'].map((label, i) => ({
  id: 'textBlock', empty: '',
  bands: [{ id: String(i), startUs: i * 1_000_000, endUs: 4_000_000, label, color: i, selected: i === 1 }],
}));
const lines = ['a', 'b', 'c'].map(id => ({
  id, text: id, branchId: 'primary', startUs: 1_000_000, endUs: 3_000_000, ruby: [],
  tokens: [{ id: 't' + id, text: 't' + id, lineId: id, startUs: 1_000_000, endUs: 3_000_000 }],
}));

function mount(patch: Partial<ComponentProps<typeof AcousticStage>>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  dispose.push(() => {
    act(() => root.unmount());
    host.remove();
  });
  const callbacks = {
    onSeek: vi.fn(), onSelect: vi.fn(), onSelectBand: vi.fn(), onOpenItem: vi.fn(),
    onSelectLines: vi.fn(), onCommitLine: vi.fn(), onShiftLine: vi.fn(),
  };
  const props = {
    viewport, prefs: DEFAULT_TIMELINE_PREFERENCES, lines, lineRows: [['a'], ['b'], ['c']], rubyBands: [],
    geometry: computeOverlayStageGeometry({ ...compact, lineRowCount: 3 }), palette: readTimelinePalette(false),
    durationUs: 8_000_000, playheadUs: 0, playing: false, readPlayheadUs: () => 0, analysisVersion: 0,
    onViewportChange: vi.fn(), onWidthChange: vi.fn(), onReattachPlayhead: vi.fn(),
    playheadDetached: false, fixedPlayheadLocked: false, ...callbacks, ...patch,
  };
  act(() => root.render(<AcousticStage {...props} />));
  const canvas = host.querySelector<HTMLCanvasElement>('.timeline-stage-base')!;
  canvas.setPointerCapture = vi.fn();
  canvas.releasePointerCapture = vi.fn();
  canvas.hasPointerCapture = vi.fn(() => true);
  const dispatch = (event: Event) => act(() => { canvas.dispatchEvent(event); });
  const pointer = (type: string, clientX: number, clientY: number) =>
    dispatch(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 1, clientX, clientY }));
  const click = (x: number, y: number) => {
    pointer('pointerdown', x, y);
    pointer('pointerup', x, y);
  };
  return { canvas, click, pointer, dispatch, ...callbacks };
}

describe('当前轨叠加层', () => {
  it('上下沿独立命中相同时刻的文本块，单击不定位，双击按真实起点打开，中央可拖听', () => {
    const g = computeOverlayStageGeometry({ ...compact, clipTrackCount: 3 });
    const stage = mount({ lines: [], lineRows: [], tracks, geometry: g });
    const a = g.clipRows[0]!.area.top + 5;
    const b = g.clipRows[1]!.area.top + 5;
    stage.click(250, a);
    stage.click(250, b);
    expect(stage.onSelectBand.mock.calls).toEqual([
      ['textBlock', '0', { additive: false }],
      ['textBlock', '1', { additive: false }],
    ]);
    expect(stage.onSeek).not.toHaveBeenCalled();
    expect(stage.onOpenItem).not.toHaveBeenCalled();
    stage.dispatch(new MouseEvent('dblclick', { bubbles: true, clientX: 250, clientY: b }));
    expect(stage.onOpenItem).toHaveBeenCalledWith('1', 1_000_000, undefined);
    const core = g.acousticCore.top + 10;
    stage.pointer('pointerdown', 250, core);
    stage.pointer('pointermove', 290, core);
    stage.pointer('pointerup', 290, core);
    expect(stage.onSeek.mock.calls).toEqual([[2_500_000], [2_900_000]]);
    expect(stage.onSelectLines).not.toHaveBeenCalled();
  });

  it('键盘可以选中下沿的第三行，悬停能读到文本和时间', () => {
    const g = computeOverlayStageGeometry({ ...compact, clipTrackCount: 3 });
    const stage = mount({ lines: [], lineRows: [], tracks, geometry: g, trackName: '文本块' });
    stage.pointer('pointermove', 250, g.clipRows[1]!.area.top + 4);
    expect(stage.canvas.title).toContain('片头 · 0:01.000');
    stage.dispatch(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowRight' }));
    expect(stage.onSelectBand).toHaveBeenCalledWith('textBlock', '2', { additive: false });
    expect(stage.canvas.parentElement?.textContent).toContain('文本块 · 署名');
  });

  it('歌词右键命中目标句，不触发定位或拖动', () => {
    const onLineMenu = vi.fn();
    const geometry = computeOverlayStageGeometry({ ...compact, lineRowCount: 3 });
    const stage = mount({ geometry, onLineMenu });
    const y = center(geometry.lyricRows[1]!.lineBar);
    for (const x of [150, 500]) stage.dispatch(new MouseEvent('contextmenu', {
      bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y,
    }));
    expect(onLineMenu.mock.calls).toEqual([['b', { x: 150, y }]]);
    expect(stage.onSeek).not.toHaveBeenCalled();
    expect(stage.onCommitLine).not.toHaveBeenCalled();
  });

  it('相同时间只拖命中行，失焦及修订失效取消提交', () => {
    const validate = vi.fn(() => true);
    const g = computeOverlayStageGeometry({ ...compact, lineRowCount: 3 });
    const stage = mount({ geometry: g, validateTimeDrag: validate });
    const y = center(g.lyricRows[1]!.lineBar);
    stage.pointer('pointerdown', 100, y);
    stage.pointer('pointermove', 110, y);
    stage.pointer('pointerup', 110, y);
    expect(stage.onCommitLine).toHaveBeenCalledWith('b', 1_100_000, 3_000_000);
    stage.pointer('pointerdown', 150, y);
    stage.pointer('pointermove', 160, y);
    act(() => { window.dispatchEvent(new Event('blur')); });
    stage.pointer('pointerup', 160, y);
    expect(stage.onShiftLine).not.toHaveBeenCalled();
    validate.mockReturnValue(false);
    stage.pointer('pointerdown', 300, y);
    stage.pointer('pointermove', 280, y);
    stage.pointer('pointerup', 280, y);
    expect(stage.onCommitLine).toHaveBeenCalledTimes(1);
  });

  it.each([
    { height: 90, selected: 'a', beat: undefined },
    { height: 130, selected: 'b', beat: undefined },
    { height: 280, selected: 'a', beat: 'b' },
  ])('高度 $height 时选中句或打拍目标的逐字与注音共同置顶，可悬停、点选和拖动', ({ height, selected, beat }) => {
    const geometry = computeOverlayStageGeometry({ ...compact, totalHeight: height, showRuby: true, lineRowCount: 3 });
    const rubyBands = lines.map(line => ({
      id: line.id, lineId: line.id, tokenId: 't' + line.id, rubyId: 'r' + line.id, segmentId: 's' + line.id,
      text: 'r' + line.id, startUs: line.startUs, endUs: line.endUs, status: 'imported' as const, follow: false,
    }));
    const onCommitRuby = vi.fn();
    const onCommitTokens = vi.fn();
    const selection = { lineId: selected };
    const liveBeatTarget = beat ? { branchId: 'primary', lineId: beat, tokenId: 't' + beat } : undefined;
    const stage = mount({ geometry, rubyBands, selection, liveBeatTarget, onCommitRuby, onCommitTokens });
    const lineId = beat ?? selected;
    const token = { lineId, tokenId: 't' + lineId };
    const segment = { ...token, segmentId: 's' + lineId };
    for (const [area, label, target] of [
      [geometry.tokenBar, 't' + lineId, token], [geometry.rubyBar, 'r' + lineId, segment],
    ] as const) {
      const y = center(area);
      stage.pointer('pointermove', 150, y);
      expect(stage.canvas.title).toContain(label + ' · ');
      stage.click(150, y);
      expect(stage.onSelect).toHaveBeenLastCalledWith(target, { additive: false });
      stage.pointer('pointerdown', 100, y);
      stage.pointer('pointermove', 110, y);
      stage.pointer('pointerup', 110, y);
      stage.pointer('pointerdown', 300, y);
      stage.pointer('pointermove', 290, y);
      stage.pointer('pointerup', 290, y);
    }
    for (const [callback, target] of [[onCommitTokens, token], [onCommitRuby, { ...segment, rubyId: 'r' + lineId }]] as const) {
      expect(callback.mock.calls).toEqual([
        [[{ ...target, startUs: 1_100_000, endUs: 3_000_000 }]],
        [[{ ...target, startUs: 1_000_000, endUs: 2_900_000 }]],
      ]);
    }
  });

  it('同一时刻交叠的句子和字同时绘制，结构色带与命中区域对齐', () => {
    const canvas = document.createElement('canvas');
    const labels: [string, number][] = [];
    const ctx = {
      setTransform() {}, save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, fillRect() {},
      stroke() {}, rect() {}, clip() {}, fill() {}, closePath() {}, quadraticCurveTo() {},
      createLinearGradient() { return { addColorStop() {} }; },
      fillText(text: string, _: number, y: number) { labels.push([text, y]); },
    };
    Object.defineProperty(canvas, 'getContext', { value: () => ctx });
    const base = {
      canvas, viewport, prefs: DEFAULT_TIMELINE_PREFERENCES, palette: readTimelinePalette(false),
      playheadUs: 0, playing: false, drag: null, rubyBands: [],
    };
    const geometry = computeOverlayStageGeometry({ ...compact, lineRowCount: 3 });
    const rowByLine = visibleLyricRows(geometry, [['a'], ['b'], ['c']], lines);
    drawAcousticBaseLayer({ ...base, geometry, lines, rowByLine });
    expect(labels.filter(([label]) => /^t?[abc]$/.test(label))).toEqual([
      ...lines.map(line => [line.text, center(rowByLine!.get(line.id)!.lineBar)]),
      ...lines.map(line => ['t' + line.text, center(geometry.tokenBar)]),
    ]);
    const structure = computeOverlayStageGeometry({ ...compact, clipTrackCount: 3 });
    drawAcousticBaseLayer({ ...base, geometry: structure, lines: [], tracks });
    expect(labels.slice(-3)).toEqual(tracks.map((track, i) => [track.bands[0]!.label, center(structure.clipRows[i]!.area)]));
  });
});
