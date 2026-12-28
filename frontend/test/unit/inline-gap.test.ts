import { describe, expect, it } from 'vitest';
import { createRow, fieldSpan, textSpan } from '../../src/editor/text-blocks/draft';
import { editGap, MAX_PIECES, MAX_ROWS } from '../../src/editor/text-blocks/inline-edit';

describe('行内块间编辑', () => {
  const first = textSpan('演唱：');
  first.style = [{ property: 'typography.isBold', value: true }];
  const last = fieldSpan('artist');
  const row = createRow(first, last);
  row.style = [{ property: 'typography.isItalic', value: true }];
  const gap = { anchor: 1, at: 1 };

  it.each([0, 1, 2])('在位置 %i 输入只新建一块，沿用整行样式，保留相邻块', at => {
    const result = editGap([row], 0, { at, anchor: at }, '新字');
    if (typeof result === 'string') throw new Error(result);
    expect(result).toMatchObject({ row: 0, piece: at, caret: 2 });
    const line = result.rows[0]!;
    expect(line.style).toBe(row.style);
    expect(line.spans[at]).toMatchObject({ text: '新字', style: [] });
    expect(line.spans.toSpliced(at, 1)).toEqual([first, last]);
    expect(row.spans).toEqual([first, last]);
  });

  it('块间换行不创建空块，多行粘贴保留引用及末行光标位置', () => {
    expect(editGap([row], 0, gap, '\n')).toMatchObject({
      row: 1, piece: -1, gap: 0, rows: [{ spans: [first] }, { spans: [last] }],
    });
    expect(editGap([row], 0, gap, '甲\r\n\n乙方')).toMatchObject({
      row: 2, piece: 0, caret: 2, rows: [{ spans: [first, { text: '甲' }] }, { spans: [] }, { spans: [{ text: '乙方' }, last] }],
    });
  });

  it('可向左选择后移除整块、替换为引用或重新在空行输入', () => {
    const selection = { at: 0, anchor: 2 };
    expect(editGap([row], 0, selection, '')).toMatchObject({ gap: 0, piece: -1, rows: [{ spans: [] }] });
    const linked = fieldSpan('title');
    expect(editGap([row], 0, selection, linked)).toMatchObject({ piece: 0, rows: [{ spans: [linked] }] });
    expect(editGap([{ ...row, spans: [] }], 0, { anchor: 0, at: 0 }, '标题')).toMatchObject({ piece: 0, caret: 2 });
  });

  it('在行、块或字数超限时拒绝整次粘贴，满行仍可替换一块', () => {
    const full = createRow(...Array.from({ length: MAX_PIECES }, () => textSpan('甲')));
    expect(editGap([full], 0, gap, '乙')).toContain('128');
    expect(editGap([full], 0, { anchor: 0, at: 1 }, '乙')).toMatchObject({ piece: 0 });
    expect(editGap([row], 0, gap, '\n'.repeat(MAX_ROWS))).toContain('256');
    expect(editGap([row], 0, gap, '好\n' + '字'.repeat(4097))).toContain('4096');
    expect(editGap([row], 0, gap, '\0')).toContain('空字符');
  });
});
