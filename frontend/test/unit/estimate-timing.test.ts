import { expect, it } from 'vitest';
import type { EditorLine, EditorToken } from '../../src/editor/model/lyrics';
import { estimateLineTimes, estimateResultText } from '../../src/editor/model/estimate-timing';

const token = (text: string, startUs?: number, endUs?: number): EditorToken => ({
  id: text, lineId: 'L', text, ...(startUs != null && { startUs }), ...(endUs != null && { endUs }),
});
const line = (...tokens: EditorToken[]): EditorLine => ({
  id: 'L', branchId: 'main', text: tokens.map(t => t.text).join(''), tokens, ruby: [], startUs: 500_000, endUs: 3_000_000,
});
const touching = [token('A', 500_000, 1_200_000), token('B'), token('C', 1_200_000, 1_800_000)];

it('相邻人工端点相接时，报告具体的缺口，不误报已有时间', () => {
  const plan = estimateLineTimes(line(...touching));
  expect(plan.changes).toEqual([]);
  expect(plan.skipped).toMatchObject([{ token: { id: 'B' } }]);
  expect(estimateResultText(plan)).toContain('「B」前后没有空隙');
  expect(estimateResultText(plan)).not.toContain('已有时间');
});

it('同一行只写有空间的缺口，按用户看到的字符数分配，手工端点不动', () => {
  const input = line(...touching, token(' '), token('！'), token('e\u0301'), token('星光'), token('D', 2_700_000, 2_900_000));
  const before = structuredClone(input);
  const plan = estimateLineTimes(input);
  expect(plan.changes).toEqual([
    { target: { branchId: 'main', lineId: 'L', tokenId: 'e\u0301' }, startUs: '1800000', endUs: '2100000' },
    { target: { branchId: 'main', lineId: 'L', tokenId: '星光' }, startUs: '2100000', endUs: '2700000' },
  ]);
  expect(estimateResultText(plan)).toMatch(/已估算 2 处，跳过 1 处.*「B」前后没有空隙/);
  expect(input).toEqual(before);
});

it('已有时间的标点也能约束缺口，空白和标点不参与估算', () => {
  const plan = estimateLineTimes(line(token('A'), token(' '), token('，', 1_000_000, 2_000_000), token('B')));
  expect(plan.changes.map(c => [c.startUs, c.endUs])).toEqual([['500000', '1000000'], ['2000000', '3000000']]);
  expect(plan.skipped).toHaveLength(0);
});

it('没有足够微秒或只知道一个端点时保留原值，明确需要手动调整', () => {
  const tiny = estimateLineTimes(line(token('A'), token('BB'), token('C', 500_001, 1_000_000)));
  expect(tiny.changes).toEqual([]);
  expect(tiny.skipped).toHaveLength(2);
  const partial = estimateLineTimes(line(token('A', 500_000), token('B'), token('C', 2_000_000, 2_800_000)));
  expect(partial.changes).toEqual([]);
  expect(estimateResultText(partial)).toContain('端点');
});

it('仅在全部可唱文本都有完整时间时报告无需估算', () => {
  expect(estimateResultText(estimateLineTimes(line(token('夜', 500_000, 1_000_000), token('。'))))).toContain('已有时间');
  expect(estimateResultText(estimateLineTimes(line(token('。'))))).toContain('没有可打轴');
  expect(estimateLineTimes({ ...line(...touching), endUs: 0 }).changes).toEqual([]);
});
