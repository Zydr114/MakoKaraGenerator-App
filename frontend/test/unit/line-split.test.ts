import { describe, expect, it } from 'vitest';
import { micros } from '../../src/protocol';
import { cutHint, planSplit, splitSource, toggleCut } from '../../src/editor/model/line-split';
import type { EditorLine } from '../../src/editor/model/lyrics';

function line(...parts: string[]): EditorLine {
  return {
    id: 'l', branchId: 'b', text: parts.join(''), ruby: [],
    tokens: parts.map((text, i) => ({ id: String(i), lineId: 'l', text, startUs: i * 100, endUs: (i + 1) * 100 })),
  };
}
function source(row: EditorLine) {
  const model = splitSource(row);
  if (typeof model === 'string') throw new Error(model);
  return model;
}

describe('行内切点', () => {
  it('按字素切分，保留字面竖线、重复字、空白与组合字符', () => {
    const model = source(line('啊啊', 'e\u0301|  ', '👩‍🚀。'));
    expect(model.original).toEqual(new Set([2, 6]));
    expect(planSplit(model, new Set([1, 2, 3, 4, 5, 6, 7]), false)).toMatchObject({
      command: { type: 'lyrics.resplitLine', segments: ['啊', '啊', 'e\u0301', '|', ' ', ' ', '👩‍🚀', '。'] },
    });
    expect(planSplit(source({ ...line(), text: '原文' }), new Set([1]), false)).toMatchObject({ segments: ['原', '文'] });
  });
  it('只取消、只增加各发一条命令，恢复原切点完全不提交', () => {
    const model = source(line('晚风', '吹过'));
    const next = toggleCut(model.original, 2);
    expect(cutHint(model.chars, model.original, 2)).toBe('合并「晚风」和「吹过」');
    expect(cutHint(model.chars, next, 1)).toBe('拆成「晚」和「风吹过」');
    expect(planSplit(model, next, false)).toMatchObject({ command: { type: 'lyrics.resplitLine', segments: ['晚风吹过'] } });
    expect(planSplit(model, toggleCut(next, 2), true)).toBeUndefined();
  });
  it('段数相同也按交集先合后拆，只提交一次', () => {
    const model = source(line('晚风', '吹过', '旧车站'));
    const target = { branchId: 'b', lineId: 'l' };
    expect(planSplit(model, new Set([4, 1]), true)).toMatchObject({ command: { type: 'project.applyEdits', edits: [
      { type: 'lyrics.resplitLine', target, segments: ['晚风吹过', '旧车站'], estimateTimes: false },
      { type: 'lyrics.resplitLine', target, segments: ['晚', '风吹过', '旧车站'], estimateTimes: true },
    ] } });
  });
  it('只提示受影响的时间、注音、分配与停顿', () => {
    const row = line('晚风', '吹过', '旧车站');
    row.tokens[0]!.phraseEndHint = false;
    row.tokens[0]!.performerIds = ['one'];
    row.ruby = ['0', '2'].map(baseTokenId => ({
      id: 'r' + baseTokenId, baseTokenId, text: 'wanfeng', relativeScale: 1, gapPx: 0, alignment: 'center',
      segments: [{ id: 'a', text: 'wanfeng', timingStatus: 'edited', time: { startUs: micros(0), endUs: micros(90) } }],
    }));
    const model = source(row);
    const info = (cuts: number[], estimate = false) => {
      const plan = planSplit(model, new Set(cuts), estimate);
      return plan && typeof plan !== 'string' ? plan.warnings.join('') : '';
    };
    expect(info([1, 2, 4])).toContain('已计时注音「wanfeng」将留在「晚」');
    expect(info([1, 2, 4], true)).toContain('将被移除');
    const message = info([1, 4]);
    for (const part of ['「风吹过」需重新打轴', '演唱者', '手动停顿', '将被移除']) expect(message).toContain(part);
    expect(message).not.toContain('旧车站');
    delete row.tokens[1]!.endUs;
    expect(info([4])).toContain('将失去原时间');
  });
  it('拒绝不对齐、空行、单字、非法或过多切点', () => {
    for (const row of [line(), line('👩‍🚀'), line('e', '\u0301!', 'a'), line('a', '', 'b'), { ...line('a', 'b'), text: 'a b' }]) {
      expect(typeof splitSource(row)).toBe('string');
    }
    const model = source(line('晚风'));
    expect(planSplit(model, new Set([2]), false)).toContain('不匹配');
    expect(planSplit(model, new Set(Array.from({ length: 20000 }, (_, i) => i + 1)), false)).toContain('20,000');
  });
});
