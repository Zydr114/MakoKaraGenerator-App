import type { SongField, TextBlockEdit } from '../../protocol';

/** 两个端点是本行的块间位置，0 为行首，spans.length 为行尾。相等时只显示光标。 */
export type GapSelection = { anchor: number; at: number };
export type InlineSelection = { rowId?: string; spanId?: string; gap?: GapSelection };
export type TextEditHistories = Map<string, TextEditHistory>;
type Snapshot = { block: TextBlockEdit; selection: InlineSelection };
type Direction = 'undo' | 'redo';

/** 每份字幕独立撤销。草稿是不可变对象，未修改的行、片段和样式始终共享。 */
export class TextEditHistory {
  private readonly undo: Snapshot[] = [];
  private readonly redo: Snapshot[] = [];
  private last?: { group: string | undefined; time: number };
  selection: InlineSelection = {};

  record(block: TextBlockEdit, selection: InlineSelection, group?: string) {
    const time = Date.now();
    if (!group || group !== this.last?.group || time - this.last.time > 750) {
      this.undo.push({ block, selection: this.selection });
      if (this.undo.length > 100) this.undo.shift();
    }
    this.last = { group, time };
    this.selection = selection;
    this.redo.length = 0;
  }

  select(selection: InlineSelection) {
    if (selection.gap || selection.rowId !== this.selection.rowId || selection.spanId !== this.selection.spanId) delete this.last;
    this.selection = selection;
  }

  can(direction: Direction, fields: SongField[]) {
    const frame = this[direction].at(-1);
    if (!frame) return false;
    // 歌曲信息由多个字幕共享。切换页面后，不能恢复指向已删除字段的旧引用。
    const ids = new Set(fields.map(field => field.id));
    return frame.block.textBlock.rows.every(row => row.spans.every(span => span.fieldId == null || ids.has(span.fieldId)));
  }

  restore(direction: Direction, block: TextBlockEdit, fields: SongField[]) {
    if (!this.can(direction, fields)) return;
    const frame = this[direction].pop()!;
    this[direction === 'undo' ? 'redo' : 'undo'].push({ block, selection: this.selection });
    delete this.last;
    this.selection = frame.selection;
    return frame.block;
  }
}
