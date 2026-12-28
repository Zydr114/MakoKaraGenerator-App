import type { TextBlockRow, TextBlockSpan } from '../../protocol';
import { graphemes } from '../model/token-segments';
import { createRow, textSpan } from './draft';
import type { GapSelection } from './edit-history';

export const MAX_ROWS = 256;
export const MAX_PIECES = 128;
const MAX_TEXT = 4096;

/** 编辑后按位置找回目标，再由组件把稳定 ID 交给属性栏和历史。 */
export interface InlineEdit {
  rows: TextBlockRow[];
  row: number;
  piece: number;
  caret?: number;
  gap?: number;
}

export function moved<T>(items: T[], from: number, to: number) {
  const list = items.slice();
  list.splice(to, 0, ...list.splice(from, 1));
  return list;
}

function copyText(span: TextBlockSpan, text: string): TextBlockSpan {
  return { ...textSpan(text), style: span.style };
}

export function replacePieces(rows: TextBlockRow[], row: number, spans: TextBlockSpan[], piece: number): InlineEdit {
  return { rows: rows.with(row, { ...rows[row]!, spans }), row, piece };
}

export function gapBounds({ anchor, at }: GapSelection) {
  return { from: Math.min(anchor, at), to: Math.max(anchor, at) };
}

/** 块外输入与选区替换一次落入历史。空串删除选区，换行只拆开行，不生成占位块。 */
export function editGap(rows: TextBlockRow[], row: number, gap: GapSelection, value: string | TextBlockSpan): InlineEdit | string {
  const line = rows[row]!;
  const { from, to } = gapBounds(gap);
  const lines = typeof value === 'string' ? value.split(/\r\n?|\n/) : [value];
  if (rows.length + lines.length - 1 > MAX_ROWS) return '每份字幕最多可以有 256 行。';
  const left = line.spans.slice(0, from);
  const right = line.spans.slice(to);
  const added: TextBlockRow[] = [];
  let target = 0;
  for (const [i, chunk] of lines.entries()) {
    const spans = i === 0 ? left : [];
    target = spans.length;
    if (typeof chunk !== 'string') spans.push(chunk);
    else if (chunk.length) {
      if (chunk.includes('\0')) return '文字中不能包含空字符。';
      if (chunk.length > MAX_TEXT) return '单个文字块不能超过 4096 个字符，请拆开后再输入。';
      spans.push(textSpan(chunk));
    }
    if (i === lines.length - 1) spans.push(...right);
    if (spans.length > MAX_PIECES) return '每行最多可以有 128 块文字。';
    added.push(i === 0 ? { ...line, spans } : { ...line, id: crypto.randomUUID(), spaceAfterPx: 0, spans });
  }
  const result = { rows: rows.toSpliced(row, 1, ...added), row: row + added.length - 1 };
  const last = lines.at(-1)!;
  return last === '' ? { ...result, piece: -1, gap: target, caret: 0 }
    : { ...result, piece: target, caret: typeof last === 'string' ? last.length : 0 };
}

/** 普通编辑保留原 ID。换行或粘贴时仅切开编辑中的文字，其右侧的块随末行移动。 */
export function typeText(rows: TextBlockRow[], row: number, piece: number, value: string, caret: number): InlineEdit | string {
  const current = rows[row]!;
  const span = current.spans[piece]!;
  if (value.includes('\0')) return '文字中不能包含空字符。';
  const lines = value.split(/\r\n?|\n/);
  if (rows.length + lines.length - 1 > MAX_ROWS) return '每份字幕最多可以有 256 行。';
  if (lines.some(line => line.length > MAX_TEXT)) return '单个文字块不能超过 4096 个字符，请拆开后再输入。';
  const first = { ...span, text: lines[0]! };
  if (lines.length === 1) return replacePieces(rows, row, current.spans.with(piece, first), piece);

  const after = current.spans.slice(piece + 1);
  const added = lines.slice(1).map((text, i) => ({
    ...createRow(copyText(span, text), ...(i === lines.length - 2 ? after : [])),
    style: current.style, hideWhenEmpty: current.hideWhenEmpty,
  }));
  const head = { ...current, spans: [...current.spans.slice(0, piece), first] };
  return {
    rows: rows.toSpliced(row, 1, head, ...added), row: row + added.length, piece: 0,
    caret: Math.max(0, caret - value.length + lines.at(-1)!.length),
  };
}

/** 选区独立成块，或在光标处一分为二；不会把引用展开成普通文字。 */
export function splitText(rows: TextBlockRow[], row: number, piece: number, from: number, to: number): InlineEdit | string {
  const { spans } = rows[row]!;
  const span = spans[piece]!;
  const text = span.text;
  if (text == null) return '只能拆分普通文字。';
  const chunks = [text.slice(0, from), text.slice(from, to), text.slice(to)].filter(Boolean);
  if (chunks.length < 2) return '请在块内放置光标，或选中要独立的部分文字。';
  if (spans.length + chunks.length - 1 > MAX_PIECES) return '每行最多可以有 128 块文字。';
  let offset = 0;
  for (const g of graphemes(text)) {
    if ([from, to].some(p => p > offset && p < offset + g.length)) return '不能在一个字的中间拆分。';
    offset += g.length;
  }
  const parts = chunks.map((t, index) => index === 0 ? { ...span, text: t } : copyText(span, t));
  const target = from > 0 ? 1 : 0;
  return { ...replacePieces(rows, row, spans.toSpliced(piece, 1, ...parts), piece + target), caret: to - from };
}

export function mergeText(rows: TextBlockRow[], row: number, piece: number): InlineEdit | string {
  const { spans } = rows[row]!;
  const left = spans[piece - 1], right = spans[piece];
  if (left?.text == null || right?.text == null) return '只能合并相邻的普通文字。';
  const text = left.text + right.text;
  if (text.length > MAX_TEXT) return '合并后的文字块会超过 4096 个字符。';
  const next = spans.toSpliced(piece - 1, 2, { ...left, text });
  return { ...replacePieces(rows, row, next, piece - 1), caret: left.text.length };
}
