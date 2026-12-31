import { expect, it } from 'vitest';
import { editDrafts, planQuickEdit, timingEntry } from '../../src/editor/lyrics/quick-edit-drafts';
import { singingDefaults } from '../../src/editor/phonetics/mora-splitter';

const line = (id: string, text: string) => ({ branchId: 'a', id, text, tokens: [], ruby: [] });
const state = { linesByBranch: { a: [line('1', '朝'), line('2', '光')], b: [] } };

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
