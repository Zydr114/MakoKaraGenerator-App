import { describe, expect, it } from 'vitest';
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
  it.each([[90, 20, 2], [96, 20, 2], [112, 20, 3], [152, 24, 4]])(
    '高度 %i，行高 %i 时可叠 %i 行，翻组后仍按全曲行号命中',
    (totalHeight, rowHeight, capacity) => {
      const clipTracks = Array.from({ length: 11 }, (_, i) => [span(String(i), 0, 8_000_000)]);
      const data = { lines: [], tokens: [], ruby: [], clipTracks };
      const options = { totalHeight, rowHeight, clipTrackCount: clipTracks.length, showRuby: false };
      const { pageCount } = computeOverlayStageGeometry(options);
      expect(pageCount).toBe(Math.ceil(11 / capacity));
      const indices: number[] = [];
      for (let page = 0; page < pageCount; page++) {
        const g = computeOverlayStageGeometry({ ...options, page });
        expect(g.totalHeight).toBe(totalHeight);
        expect(g.stage.bottom).toBe(totalHeight);
        expect(g.acousticCore.height).toBeGreaterThanOrEqual(20);
        expect(hit(g, data, 250, g.acousticCore).kind).toBe('acousticEmpty');
        for (const { index, area } of g.clipRows) {
          expect(hit(g, data, 250, area)).toEqual({ kind: 'clipTrack', trackIndex: index, bandId: String(index) });
          expect(area.top).toBeGreaterThan(g.ruler.bottom);
          expect(area.bottom).toBeLessThan(g.stage.bottom);
          indices.push(index);
        }
      }
      expect(indices).toEqual(clipTracks.map((_, i) => i));
    },
  );

  it('结构轨的空白透传给波形，极短色块可从起点右侧 12 px 内选中', () => {
    const g = computeOverlayStageGeometry({ ...compact, clipTrackCount: 1, page: 8 });
    expect(g.page).toBe(0);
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

  it('同一时刻的重叠行、字与端点分别命中，无关行不联动', () => {
    const g = computeOverlayStageGeometry({ ...compact, rowHeight: 24, totalHeight: 152, lineRowCount: 3 });
    const lines = ['a', 'b', 'c'].map(id => ({ id, lineId: id, startUs: 1_000_000, endUs: 3_000_000 }));
    const tokens = lines.map(line => ({ ...line, id: 't' + line.id, tokenId: 't' + line.id }));
    const rowByLine = visibleLyricRows(g, [['a'], ['b'], ['c']], lines);
    const data = { lines, tokens, ruby: [], rowByLine };
    expect(g.lyricRows).toHaveLength(2);
    expect(g.pageCount).toBe(2);
    for (const row of g.lyricRows) {
      const line = lines[row.index]!;
      expect(hit(g, data, 150, row.lineBar)).toMatchObject({ kind: 'lineBody', line });
      expect(hit(g, data, 100, row.lineBar)).toMatchObject({ kind: 'lineEdge', line });
      expect(hit(g, data, 150, row.tokenBar)).toMatchObject({ kind: 'tokenBody', token: tokens[row.index] });
      expect(hit(g, data, 100, row.tokenBar)).toMatchObject({ kind: 'tokenEdge', targets: [{ span: tokens[row.index] }] });
    }
    expect(hit(g, data, 100, g.acousticCore).kind).toEqual('acousticEmpty');
  });

  it('紧凑窗口切换注音与行，逐字保持在下沿，放大后同组显示三种元素', () => {
    const g = computeOverlayStageGeometry({ ...compact, showRuby: true });
    expect(g.pagesPerRow).toBe(2);
    expect(g.showRuby).toBe(false);
    const alt = computeOverlayStageGeometry({ ...compact, page: 1, showRuby: true });
    expect(alt.showRuby).toBe(true);
    expect(alt.lineBar.height).toBe(0);
    expect(alt.rubyBar.top).toBeLessThan(alt.tokenBar.top);
    expect(alt.tokenBar).toEqual(g.tokenBar);
    const large = computeOverlayStageGeometry({ ...compact, totalHeight: 152, rowHeight: 24, page: 1, showRuby: true });
    expect(large.pageCount).toBe(1);
    expect(large.rubyBar.top).toBeGreaterThan(large.acousticCore.bottom);
    expect(large.tokenBar.top).toBeGreaterThan(large.rubyBar.bottom);
  });

  it('不重复显示其他页的跟随译文，尚未完成打轴的行仍可显示已打拍的字', () => {
    const g = computeOverlayStageGeometry({ ...compact, showTokens: false, lineRowCount: 3 });
    const lines = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    const rows = visibleLyricRows(g, [['a'], ['b'], ['c']], lines, new Map([['a', true], ['b', true], ['c', true]]));
    expect(rows?.get('b')?.index).toBe(1);
    expect(rows?.has('c')).toBe(false);
    expect(rows?.get('d')?.index).toBe(0);
  });
});
