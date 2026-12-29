import { describe, expect, it } from 'vitest';
import { packTrackRows } from '../../src/editor/model/unified-tracks';

function span(id: string, startUs: number, endUs: number) {
  return { id, startUs, endUs };
}
const key = (item: ReturnType<typeof span>) => item.id;

describe('波形的全曲稳定分行', () => {
  it('同起点长块优先，半开区间首尾相接时复用最上方空行，不改动输入', () => {
    const items = Object.freeze([span('C', 2, 4), span('D', 4, 6), span('B', 0, 3), span('A', 0, 8)]);
    const rows = packTrackRows(items, key);
    expect(rows.map(row => row.map(key))).toEqual([['A'], ['B', 'D'], ['C']]);
    expect(rows[0]![0]).toBe(items[3]);
    expect(packTrackRows([...items].reverse(), key)).toEqual(rows);
  });

  it('短块按点击范围错开，保留真实终点，排除无效时间', () => {
    const short = Object.freeze(span('B', 0, 1));
    const rows = packTrackRows([short, span('A', 0, 1), span('C', 5, 10), span('D', 12, 14),
      span('空', 10, 10), span('反向', 4, 3), span('非法', 7, Infinity), span('负', -1, 1)], key, 12);
    expect(rows.map(row => row.map(key))).toEqual([['A', 'D'], ['B'], ['C']]);
    expect(rows[1]![0]).toBe(short);
    expect(short.endUs).toBe(1);
  });

  it('重复占用和归还多行后仍等价于按行号顺序扫描', () => {
    const items = Array.from({ length: 1024 }, (_, i) => span(String(i), i, i + (i * 17) % 103 + 1));
    const expected: string[][] = [];
    const ends: number[] = [];
    for (const item of items) {
      const free = ends.findIndex(end => end <= item.startUs);
      const row = free < 0 ? ends.length : free;
      (expected[row] ??= []).push(item.id);
      ends[row] = Math.max(item.endUs, item.startUs + 12);
    }
    expect(packTrackRows(items.reverse(), key, 12).map(row => row.map(key))).toEqual(expected);
  });
});
