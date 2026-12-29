import { describe, expect, it } from 'vitest';
import demo from '../../src/editor/home/demo-lyrics.ttml?raw';
import { timelineLayout } from '../../src/editor/model/timeline-layout';
import { packTrackRows } from '../../src/editor/model/unified-tracks';
import {
  computeOverlayStageGeometry, hitTestOverlayStage, visibleLyricRows,
  type OverlayHitData, type OverlayStageGeometry, type VerticalBand,
} from '../../src/editor/model/timeline-overlay-layout';

const viewport = { widthPx: 800, usPerPx: 10_000, startUs: 0 };
const editable = { lineEdge: true, lineShift: true, tokenEdge: true, rubyEdge: true };
const compact = { totalHeight: 96, rowHeight: 20, showRuby: false, clipTrackCount: 0 };
const center = (area: VerticalBand) => area.top + area.height / 2;
const hit = (g: OverlayStageGeometry, data: OverlayHitData, x: number, area: VerticalBand) =>
  hitTestOverlayStage(g, viewport, x, center(area), data, editable);
const span = (id: string, startUs: number, endUs: number) => ({ id, bandId: id, startUs, endUs });

describe('当前轨在波形内分行', () => {
  it.each([[90, 20], [96, 20], [112, 20], [152, 24]])(
    '高度 %i，行高 %i 时可同时命中全部结构行，中央保留拖听区',
    (totalHeight, rowHeight) => {
      const clipTracks = Array.from({ length: 11 }, (_, i) => [span(String(i), 0, 8_000_000)]);
      const data = { lines: [], tokens: [], ruby: [], clipTracks };
      const g = computeOverlayStageGeometry({ totalHeight, rowHeight, clipTrackCount: clipTracks.length, showRuby: false });
      expect(g.totalHeight).toBe(totalHeight);
      expect(g.stage.bottom).toBe(totalHeight);
      expect(g.acousticCore.height).toBeGreaterThanOrEqual(20);
      expect(hit(g, data, 250, g.acousticCore).kind).toBe('acousticEmpty');
      expect(g.clipRows.map(row => row.index)).toEqual(clipTracks.map((_, i) => i));
      for (const { index, area } of g.clipRows) {
        expect(hit(g, data, 250, area)).toEqual({ kind: 'clipTrack', trackIndex: index, bandId: String(index) });
        expect(area.top).toBeGreaterThan(g.ruler.bottom);
        expect(area.bottom).toBeLessThan(g.stage.bottom);
      }
    },
  );

  it.each([[190, 130], [150, 90]])('经典双行 15 秒全曲在 %i px 画布上同时显示五句及逐字、注音', (height, stage) => {
    const { stageHeight, rowHeight } = timelineLayout(height, 2);
    expect(stageHeight).toBe(stage);
    const shift = (s: string) => Math.round(Number(s) * 1_000_000) - 11_328_837 + 2_000_000;
    const lines = [...demo.matchAll(/<p begin="([\d.]+)s" end="([\d.]+)s"/g)].map((match, i) => ({
      id: String(i), lineId: String(i), startUs: shift(match[1]!), endUs: shift(match[2]!),
    }));
    const rows = packTrackRows(lines, line => line.id).map(row => row.map(line => line.id));
    expect(rows).toEqual([['0', '2', '4'], ['1', '3']]);
    const g = computeOverlayStageGeometry({ ...compact, totalHeight: stageHeight, rowHeight, showRuby: true, lineRowCount: rows.length });
    const rowByLine = visibleLyricRows(g, rows, lines)!;
    expect(rowByLine.size).toBe(5);
    const vp = { startUs: 0, widthPx: 1880, usPerPx: 15_000_000 / 1880 };
    for (const line of lines) {
      const row = rowByLine.get(line.id)!;
      expect(row.index).toBe(Number(line.id) % 2);
      const x = (line.startUs + line.endUs) / (2 * vp.usPerPx);
      const data = { lines, tokens: [], ruby: [], rowByLine };
      expect(hitTestOverlayStage(g, vp, x, center(row.lineBar), data, editable)).toMatchObject({ kind: 'lineBody', line });
    }
    const [a, b] = g.lyricRows;
    expect(a!.rubyBar).toBe(b!.rubyBar);
    expect(a!.tokenBar).toBe(b!.tokenBar);
    const areas = [a!.lineBar, b!.lineBar, g.acousticCore, g.rubyBar, g.tokenBar];
    for (const [i, area] of areas.entries()) {
      expect(area.height).toBeGreaterThanOrEqual(8);
      expect(area.top).toBeGreaterThanOrEqual(i ? areas[i - 1]!.bottom : g.ruler.bottom);
      expect(area.bottom).toBeLessThanOrEqual(g.stage.bottom);
    }
  });

  it('结构轨的空白透传给波形，极短色块可从起点右侧 12 px 内选中', () => {
    const g = computeOverlayStageGeometry({ ...compact, clipTrackCount: 1 });
    const data = { lines: [], tokens: [], ruby: [], clipTracks: [[span('tiny', 100_000, 110_000)]] };
    const { area } = g.clipRows[0]!;
    expect(hit(g, data, 21, area)).toMatchObject({ bandId: 'tiny' });
    expect(hit(g, data, 22, area).kind).toBe('acousticEmpty');
  });

  it('当前轨的短行扩展点击区不应触发平移或改时', () => {
    const g = computeOverlayStageGeometry(compact);
    const line = { id: 'a', lineId: 'a', startUs: 100_000, endUs: 110_000 };
    const data = { lines: [line], tokens: [], ruby: [] };
    expect(hit(g, data, 13, g.lineBar)).toEqual({ kind: 'lineBody', line, shiftable: false });
    expect(hit(g, data, 11, g.lineBar).kind).toBe('lineEdge');
  });

  it('仅句子错开，逐字重叠时只命中最上层的字和端点', () => {
    const g = computeOverlayStageGeometry({ ...compact, rowHeight: 24, totalHeight: 152, lineRowCount: 3 });
    const lines = ['a', 'b', 'c'].map(id => ({ id, lineId: id, startUs: 1_000_000, endUs: 3_000_000 }));
    const tokens = lines.map(line => ({ ...line, id: 't' + line.id, tokenId: 't' + line.id }));
    const rowByLine = visibleLyricRows(g, [['a'], ['b'], ['c']], lines);
    const data = { lines, tokens, ruby: [], rowByLine };
    expect(g.lyricRows).toHaveLength(3);
    for (const row of g.lyricRows) {
      const line = lines[row.index]!;
      expect(hit(g, data, 150, row.lineBar)).toMatchObject({ kind: 'lineBody', line });
      expect(hit(g, data, 100, row.lineBar)).toMatchObject({ kind: 'lineEdge', line });
      expect(row.tokenBar).toBe(g.tokenBar);
    }
    expect(hit(g, data, 150, g.tokenBar)).toMatchObject({ kind: 'tokenBody', token: tokens[2] });
    expect(hit(g, data, 100, g.tokenBar)).toMatchObject({ kind: 'tokenEdge', targets: [{ span: tokens[2] }] });
    expect(hit(g, data, 100, g.acousticCore).kind).toEqual('acousticEmpty');
  });

  it('注音重叠时可命中上层，联动同句相邻片段，不拖走其他句', () => {
    const g = computeOverlayStageGeometry({ ...compact, showRuby: true, lineRowCount: 2 });
    const rowByLine = visibleLyricRows(g, [['a'], ['b']], []);
    const band = (lineId: string, id: string, startUs: number, endUs: number) =>
      ({ lineId, id, startUs, endUs, tokenId: id, segmentId: id, rubyId: id });
    const a = band('a', 'a1', 1_000_000, 2_000_000);
    const b = band('b', 'b1', 1_500_000, 2_000_000);
    const c = band('b', 'b2', 2_000_000, 3_000_000);
    const data = { lines: [], tokens: [], ruby: [a, b, c], rowByLine };
    expect(hit(g, data, 120, g.rubyBar)).toMatchObject({ kind: 'rubyBody', ruby: a });
    expect(hit(g, data, 180, g.rubyBar)).toMatchObject({ kind: 'rubyBody', ruby: b });
    expect(hit(g, data, 250, g.rubyBar)).toMatchObject({ kind: 'rubyBody', ruby: c });
    expect(hit(g, data, 200, g.rubyBar)).toEqual({
      kind: 'rubyEdge', targets: [{ span: b, edge: 'end' }, { span: c, edge: 'start' }],
    });
  });

  it('紧凑时保留歌词、注音、逐字，拉高后也只有一条注音带和一条逐字带', () => {
    const g = computeOverlayStageGeometry({ ...compact, showRuby: true });
    expect(g.lineBar.height).toBeGreaterThan(0);
    expect(g.rubyBar.top).toBeGreaterThan(g.acousticCore.bottom);
    expect(g.tokenBar.top).toBeGreaterThan(g.rubyBar.bottom);
    const large = computeOverlayStageGeometry({ ...compact, totalHeight: 200, rowHeight: 24, lineRowCount: 2, showRuby: true });
    const single = computeOverlayStageGeometry({ ...compact, totalHeight: 200, rowHeight: 24, showRuby: true });
    for (const row of large.lyricRows) {
      expect(row.rubyBar).toEqual(single.rubyBar);
      expect(row.tokenBar).toEqual(single.tokenBar);
    }
    expect(large.lyricRows[1]!.lineBar.top).toBeGreaterThan(large.lineBar.bottom);
  });

  it('显示所有跟随译文，尚未完成打轴的行仍可显示已打拍的字', () => {
    const g = computeOverlayStageGeometry({ ...compact, showTokens: false, lineRowCount: 3 });
    const lines = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    const rows = visibleLyricRows(g, [['a'], ['b'], ['c']], lines, new Map([['a', true], ['b', true], ['c', true]]));
    expect(rows?.get('b')?.index).toBe(1);
    expect(rows?.get('c')?.index).toBe(2);
    expect(rows?.get('d')?.index).toBe(0);
  });
});
