import { describe, expect, it } from 'vitest';
import { buildContentTracks, hasDynamicTrackTimes, packTrackRows } from '../../src/editor/model/unified-tracks';
import { buildOrchestration } from '../../src/editor/model/orchestration';
import type { EditorLine } from '../../src/editor/model/lyrics';
import { createBlock, createRow, fieldSpan, textSpan } from '../../src/editor/text-blocks/draft';
import { micros, revision, type LyricBranchSummary, type OrchestrationNode } from '../../src/protocol';
import { emptySong } from '../support/empty-song';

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

function line(branchId: string, id: string, startUs: number, endUs: number): EditorLine {
  return { ...span(id, startUs, endUs), branchId, text: id, tokens: [], ruby: [] };
}

const branches: LyricBranchSummary[] = [
  { id: 'zh', role: 'translation', timingMode: 'followPrimary', name: '中文', lineCount: 2 },
  { id: 'en', role: 'translation', timingMode: 'independent', name: '英文', lineCount: 1 },
  { id: 'p', role: 'primary', timingMode: 'independent', name: '主歌词', lineCount: 2 },
  { id: 'n', role: 'annotation', timingMode: 'none', name: '旁白', lineCount: 1 },
];
const source = {
  primaryBranchId: 'p', branchId: 'zh', branches,
  linesByBranch: {
    p: [line('p', 'p1', 1000, 3000), line('p', 'p2', 2000, 2200)],
    zh: [{ ...line('zh', 'z1', 1, 2), primaryLineId: 'p1' }, { ...line('zh', 'z2', 5, 6), primaryLineId: 'gone' }],
    en: [line('en', 'e1', 500, 800)],
    n: [line('n', 'n1', 200, 500)],
  },
};

function node(id: string, dynamic = false): OrchestrationNode {
  const block = createBlock(dynamic ? 'intro' : 'corner', 1080);
  block.textBlock.rows = [createRow(fieldSpan('title'), textSpan(id))];
  return { ...block, id, name: dynamic ? '片头' : '角标', textBlockRange: { startUs: micros(0), endUs: micros(8000) } };
}

function model() {
  const disabled = node('B');
  disabled.textBlock!.enabled = false;
  return buildOrchestration({
    ...emptySong(), projectSessionId: 's', projectRevision: revision('3'), protocolVersion: '1',
    songFields: [{ id: 'title', name: '曲名', value: '歌' }],
    nodes: [node('A'), disabled, node('C', true), { ...node('X'), textBlockRange: null },
      { ...node('Y'), textBlockRange: { startUs: micros(1), endUs: micros(2), warning: '缺少歌词' } },
      { ...node('Z'), textBlockRange: { startUs: micros(8), endUs: micros(3) } }],
    programs: [
      { id: 'main', branchId: 'p', rootContainerId: 'root', defaultContainerId: 'main', paragraphs: null,
        clips: [{ id: 'one', lineIds: ['p1', 'p2'], containerId: 'main' }],
        leadIns: [{ id: 'lead', enabled: false, targetLineId: 'p1', origin: 'Manual', durationUs: '1000', startUs: '0', endUs: '1000' }] },
      { id: 'zh', branchId: 'zh', rootContainerId: 'root2', defaultContainerId: 'other', paragraphs: null,
        clips: [{ id: 'one', lineIds: ['z1', 'z2'], containerId: 'other' }] },
    ],
  });
}

describe('统一轨道投影', () => {
  it('所有来源均存在，主歌词优先，已关联的跟随行仅读主行的有效时间', () => {
    const tracks = buildContentTracks(source);
    expect(tracks.map(t => t.id)).toEqual(['branch:p', 'branch:zh', 'branch:en', 'branch:n']);
    expect(tracks[1]!.branch!.lines).toMatchObject([{ lineId: 'z1', follow: true, startUs: 1000, endUs: 3000 }]);
    expect(tracks[1]!.lines).toBe(source.linesByBranch.zh);
    expect(tracks[1]!.status).toContain('1 行自身或关联主行无有效时间');
    expect(tracks[3]!.branch!.lines).toEqual([]);
    expect(tracks[3]!.status).toContain('1 行不计时');
  });

  it('单来源与最小读模型保留主轨，每个来源复用未变化的数据，主行变化仅使跟随轨联动失效', () => {
    const single = { branchId: 'p', linesByBranch: { p: source.linesByBranch.p } };
    expect(buildContentTracks(single)).toMatchObject([{ id: 'branch:p', branch: { isPrimary: true } }]);
    expect(buildContentTracks({ ...single, branches: [branches[2]!] })[0]!.branch!.lines).toHaveLength(2);
    const before = buildContentTracks(source);
    const changed = buildContentTracks({ ...source, linesByBranch: { ...source.linesByBranch, p: [line('p', 'p1', 77, 88)] } });
    expect(changed[1]!.branch!.lines[0]!.startUs).toBe(77);
    expect(changed[2]!.branch).toBe(before[2]!.branch);
  });

  it('同名文本块补首行摘要，警告结束时间不参与命中，片段取所有成员外沿，前奏用服务端时间', () => {
    const tracks = buildContentTracks(source, model()).slice(4);
    expect(tracks.map(t => t.id)).toEqual(['textBlock', 'clip:p', 'prelude:p', 'clip:zh']);
    expect(tracks[0]!.bands).toMatchObject([
      { id: 'A', label: '角标 · 歌A', selected: false },
      { id: 'B', label: '角标 · 歌B', dim: true },
      { id: 'C', label: '片头' },
    ]);
    expect(tracks[0]!.status).toContain('3 项时间待确认');
    expect(tracks[1]!.bands).toMatchObject([span('one', 1000, 3000)]);
    expect(tracks[2]!.bands).toMatchObject([{ ...span('lead', 0, 1000), dim: true }]);
    expect(tracks[3]!.bands).toMatchObject([span('one', 1000, 3000)]);
  });

  it('纯计时更新中仅暂停动态区间命中，结构重读时保留轨道身份，隐藏原有区间', () => {
    const data = model();
    expect(hasDynamicTrackTimes(data)).toBe(true);
    const timing = buildContentTracks(source, data, 'timing').slice(4);
    expect(timing.map(track => track.bands.map(band => band.id))).toEqual([['A', 'B'], ['one'], [], ['one']]);
    expect(timing[2]!.empty).toContain('更新中');
    const stale = buildContentTracks(source, data, 'all').slice(4);
    expect(stale.map(track => track.id)).toEqual(timing.map(track => track.id));
    expect(stale.every(track => !track.bands.length)).toBe(true);
  });
});
