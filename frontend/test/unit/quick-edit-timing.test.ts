import { describe, expect, it } from 'vitest';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { toMicros } from '../../src/editor/model/time';
import { computeFullTextDiff, serializeBranchText } from '../../src/editor/lyrics/full-text-diff';
import { kasugaTimestamp, quickPlaybackTarget, quickTimingRows, type QuickTimingRow } from '../../src/editor/lyrics/quick-edit-timing';

function original(): EditorLine {
  return {
    branchId: 'a', id: 'r', text: '先朝光', startUs: 123456, endUs: 2_500_000,
    tokens: [
      { id: 'a', lineId: 'r', text: '先', startUs: 123456, endUs: 480000 },
      { id: 'b', lineId: 'r', text: '朝', startUs: 500000, endUs: 1_300_000 },
      { id: 'c', lineId: 'r', text: '光', startUs: 1_300_000, endUs: 2_500_000 },
    ],
    ruby: [{ id: 'ruby', baseTokenId: 'b', text: 'あさ', alignment: 'center', relativeScale: .5, gapPx: 0, segments: [
      { id: 's1', text: 'あ', timingStatus: 'edited', time: { startUs: toMicros(500000), endUs: toMicros(875000) } },
      { id: 's2', text: 'さ', timingStatus: 'edited', time: { startUs: toMicros(875000), endUs: toMicros(1_300_000) } },
    ] }],
  };
}

function rows(lines: EditorLine[], text = serializeBranchText(lines, true), primary?: EditorLine[]) {
  const diff = computeFullTextDiff(lines, text, { inlineRuby: true });
  return quickTimingRows(diff.rows, lines, primary ? 'followPrimary' : 'independent', primary);
}

function display({ row, tags }: QuickTimingRow) {
  let result = row.displayText;
  for (const { offset, timeUs } of [...tags].reverse()) result = result.slice(0, offset) + kasugaTimestamp(timeUs) + result.slice(offset);
  return result;
}

describe('快编时间戳和播放位置', () => {
  it('按春日向百分秒四舍五入并向分钟进位，遵守格式的时间范围', () => {
    expect([0, 994999, 995000, 59_995_000, 6_000_000_000].map(kasugaTimestamp)).toEqual([
      '[00:00:00]', '[00:00:99]', '[00:01:00]', '[01:00:00]', '[99:59:99]',
    ]);
  });
  it('标出词、停顿收尾与完整假名分拍，正文之前不重复注音起点', () => {
    const line = original();
    const [row] = rows([line]);
    expect(display(row!)).toBe('[00:00:12]先[00:00:48]{朝|[00:00:50]あ[00:00:88]さ}[00:01:30]光[00:02:50]');
    expect(row!.tags[0]!.timeUs).toBe(123456);
    line.ruby[0]!.segments[0]!.time = {};
    expect(display(rows([line])[0]!)).toContain('{朝|[00:00:50]あさ}');
  });
  it('草稿合并多个字的注音时只在读音侧显示组起点，仍按原词时间定位基字', () => {
    const data = rows([original()], '先{朝光|あさひかり}');
    expect(display(data[0]!)).toBe('[00:00:12]先[00:00:48]{朝光|[00:00:50]あさひかり}[00:02:50]');
    expect(quickPlaybackTarget(data, 1_300_000, false)?.offset).toBe('先{朝'.length);
  });
  it('只有行时间时用首尾标签，已关联的跟随行按主行时间定位，新增行不借用原行时间', () => {
    const source = { ...original(), tokens: [], ruby: [], primaryLineId: 'p' };
    const followed = rows([source], '新句\n先朝光', [{ ...original(), id: 'p', startUs: 9_000_000, endUs: 10_000_000 }]);
    expect(followed.map(display)).toEqual(['[00:09:00]先朝光[00:10:00]']);
    expect(quickPlaybackTarget(followed, 9_000_000, false)?.row.newLineIndex).toBe(1);
    expect(quickPlaybackTarget(followed, 500000, false)).toBeUndefined();
    expect(rows([{ ...source, tokens: [], startUs: 0, endUs: 0 }])).toEqual([]);
  });
  it('仍用微秒判断左右端点，停顿中退到行首，基字定位区分正文视图', () => {
    const data = rows([original()]);
    expect(quickPlaybackTarget(data, 123455, false)).toBeUndefined();
    expect(quickPlaybackTarget(data, 123456, false)?.offset).toBe(0);
    expect(quickPlaybackTarget(data, 485000, false)?.offset).toBe(0);
    expect(quickPlaybackTarget(data, 500000, false)?.offset).toBe(2);
    expect(quickPlaybackTarget(data, 1_300_000, false)?.offset).toBe('先{朝|あさ}'.length);
    expect(quickPlaybackTarget(data, 1_300_000, true)?.offset).toBe(2);
    expect(quickPlaybackTarget(data, 2_500_000, false)).toBeUndefined();
  });
  it('尚无行时间时按词定位，不把修改后的歌词套用旧词时间', () => {
    const { startUs: _, endUs: __, ...line } = original();
    expect(quickPlaybackTarget(rows([line]), 520000, false)?.offset).toBe(2);
    expect(quickPlaybackTarget(rows([line]), 490000, false)).toBeUndefined();
    expect(rows([original()], '先朝星').map(display)).toEqual(['[00:00:12]先朝星[00:02:50]']);
  });
});
