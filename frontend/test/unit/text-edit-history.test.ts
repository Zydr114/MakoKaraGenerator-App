import { describe, expect, it, vi } from 'vitest';
import { createBlock, draftFields } from '../../src/editor/text-blocks/draft';
import { TextEditHistory } from '../../src/editor/text-blocks/edit-history';

describe('字幕草稿历史', () => {
  const block = createBlock('blank', 1080);
  const fields = draftFields([]);
  const typed = { ...block, name: '输入中' };
  const changed = { ...typed, name: '输入完成' };
  const selected = { rowId: 'row', spanId: 'a' };

  it('只合并同一处连续输入，恢复原对象以便对话框判断脏状态', () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
    try {
      const history = new TextEditHistory();
      history.select(selected);
      history.record(block, selected, 'a');
      history.select(selected);
      history.record(typed, selected, 'a');
      clock.mockReturnValue(1000);
      history.record(changed, { rowId: 'row' }, 'a');
      expect(history.restore('undo', typed, fields)).toBe(changed);
      expect(history.selection).toEqual(selected);
      expect(history.restore('undo', changed, fields)).toBe(block);
      expect(history.can('undo', fields)).toBe(false);
      expect(history.restore('redo', block, fields)).toBe(changed);
      history.record(changed, {});
      expect(history.can('redo', fields)).toBe(false);
    } finally { clock.mockRestore(); }
  });

  it('切换选择对象后产生新记录，引用已移除时防止撤销写入无效字段', () => {
    const history = new TextEditHistory();
    const linked = createBlock('corner', 1080);
    history.record(linked, selected, 'a');
    history.select({ rowId: 'row' });
    history.record(typed, selected, 'a');
    expect(history.restore('undo', changed, [])).toBe(typed);
    expect(history.restore('undo', typed, [])).toBeUndefined();
    expect(history.restore('undo', typed, fields)).toBe(linked);
  });
});
