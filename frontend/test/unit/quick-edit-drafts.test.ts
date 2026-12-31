import { expect, it } from 'vitest';
import { editDrafts, moveDraftLines, planQuickEdit, timingEntry } from '../../src/editor/lyrics/quick-edit-drafts';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';

const line = (id: string, text: string) => ({ branchId: 'a', id, text, tokens: [], ruby: [] });
const state = { linesByBranch: { a: [line('1', '朝'), line('2', '光')], b: [] } };

it('移动当前行、跨行选区、末行或全文，保留原始标记和空白，不带入选区外的行', () => {
  expect(moveDraftLines('春\n夏\n秋', '', 2, 2)).toEqual({ source: '春\n秋', target: '夏', cursor: 2, count: 1 });
  expect(moveDraftLines('春\n夏\n秋', '冬', 0, 4)).toEqual({ source: '秋', target: '冬\n春\n夏', cursor: 0, count: 2 });
  expect(moveDraftLines('春\n夏\n秋', '冬', 4, 5)).toEqual({ source: '春\n夏', target: '冬\n秋', cursor: 3, count: 1 });
  const text = ' {朝|あさ}\n光 ';
  expect(moveDraftLines(text, '', 1, text.length)).toEqual({ source: '', target: text, cursor: 0, count: 2 });
  expect(moveDraftLines('春\n\n夏', '', 2, 2)).toBeUndefined();
});

it('只提交有改动的分支，内联注音在目标分支新建，保留分支间独立的行身份', () => {
  const drafts = editDrafts(new Map(), state, true, [['a', '光'], ['b', '{朝|あさ}']]);
  expect(planQuickEdit(drafts, state, true, singingDefaults)).toEqual({ command: {
    type: 'project.applyEdits', edits: [
      { type: 'lyrics.applyTextDiff', branchId: 'a', lines: [{ text: '光', sourceLineId: '2' }] },
      { type: 'lyrics.applyTextDiff', branchId: 'b', lines: [{ text: '朝', rubySpans: [{ start: 0, length: 1, segments: ['あ', 'さ'] }] }] },
    ],
  } });
  const one = editDrafts(drafts, state, true, [['a', '朝\n光']]);
  expect(planQuickEdit(one, state, true, singingDefaults)).toMatchObject({ command: { type: 'lyrics.applyTextDiff', branchId: 'b' } });
  expect(editDrafts(one, state, true, [['b', '']]).size).toBe(0);
});

it('任一标签有语法错误、已被删除或行已替换时整批停止，改时间不影响草稿', () => {
  const bad = editDrafts(new Map(), state, true, [['a', '光'], ['b', '{朝|']]);
  expect(planQuickEdit(bad, state, true, singingDefaults)).toMatchObject({ branchId: 'b', problem: expect.stringContaining('第 1 行') });
  const good = editDrafts(bad, state, true, [['b', '朝']]);
  expect(planQuickEdit(good, { linesByBranch: { a: state.linesByBranch.a } }, true, singingDefaults)).toMatchObject({ branchId: 'b', problem: '来源已删除' });
  const changed = { linesByBranch: { a: [line('3', '朝'), line('2', '光')], b: [] } };
  expect(planQuickEdit(good, changed, true, singingDefaults)).toMatchObject({ branchId: 'a', problem: '歌词已在快编外修改' });
  const retimed = { linesByBranch: { a: state.linesByBranch.a.map(l => ({ ...l, startUs: 1 })), b: [] } };
  expect(planQuickEdit(good, retimed, true, singingDefaults)).toHaveProperty('command');
});

it('整行复制到对侧光标行后，保留手工分拍和原稿', () => {
  const source = '{風|か・ぜ}\n光';
  expect(moveDraftLines(source, '春\n秋', 1, 1, { copy: true, afterCursor: 1 }))
    .toMatchObject({ source, target: '春\n{風|か・ぜ}\n秋', count: 1 });
  expect(moveDraftLines(source, '春\n秋', 8, 9, { afterCursor: 2 }))
    .toMatchObject({ source: '{風|か・ぜ}', target: '春\n秋\n光' });
});

it('打轴按刷新后的行序处理重复歌词，选区优先，否则跳到缺拍，静态只检查行时间', () => {
  const first = { ...line('a', '風'), startUs: 0, endUs: 200 };
  const second = { ...first, id: 'b', tokens: [{ id: 'x', lineId: 'b', text: '風' }] };
  const lines = [first, second, line('c', '風')];
  expect(timingEntry(lines, true)).toMatchObject({ lineId: 'b', tokenId: 'x' });
  expect(timingEntry(lines, false)?.lineId).toBe('c');
  expect(timingEntry(lines, true, 3)?.lineId).toBe('c');
  expect(timingEntry([first], false)?.lineId).toBe('a');
  expect(timingEntry([], true)).toBeUndefined();
});
