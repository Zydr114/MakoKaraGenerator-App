import type { LyricBranchTimingMode } from '../../protocol';
import { isTimed, type EditorLine } from '../model/lyrics';
import { fromLyricTime } from '../model/time';
import { escapeInline, inspectInlineRubyLine, type DiffPreviewRow } from './full-text-diff';

interface Span { startUs: number; endUs: number }
interface Word extends Span {
  /** 光标定位在基字上。时间标签可以位于读音侧。两者均为行内 UTF-16 偏移。 */
  offset: number;
  plainOffset: number;
}

export interface QuickTimingRow {
  row: DiffPreviewRow;
  span: Span | undefined;
  words: Word[];
  tags: { offset: number; timeUs: number }[];
}

/** 与 KasugaRubyExporter.Format 对齐。精度转换仅发生在显示阶段。 */
export function kasugaTimestamp(us: number) {
  const cc = Math.floor((Math.max(0, Math.min(us, 5_999_990_000)) + 5000) / 10000);
  const two = (value: number) => String(value).padStart(2, '0');
  return `[${two(Math.floor(cc / 6000))}:${two(Math.floor(cc / 100) % 60)}:${two(cc % 100)}]`;
}

function usable(time: Partial<Span> & { status?: string }): time is Span {
  return time.status !== 'invalid' && isTimed(time) && time.startUs >= 0 && time.endUs > time.startUs;
}

function timedRow(row: DiffPreviewRow, source: EditorLine, primary?: EditorLine): QuickTimingRow | undefined {
  const interval = primary ?? source;
  const span = usable(interval) ? interval : undefined;
  const tags: QuickTimingRow['tags'] = [];
  const words: Word[] = [];
  const tag = (offset: number, timeUs: number) => tags.push({ offset, timeUs });
  // 跟随主歌词只继承行区间。正文已经重写的草稿不能再按旧词元的字符数定位。
  if (!primary && source.text === row.text && (source.ruby.length || source.tokens.some(usable)) &&
      source.tokens.map(t => t.text).join('') === row.text) {
    const parsed = inspectInlineRubyLine(row.displayText);
    let blockIndex = 0;
    const rubies = new Map(source.ruby.map(ruby => [ruby.baseTokenId, ruby]));
    let plainOffset = 0;
    let openEnd: number | undefined;
    for (const token of source.tokens) {
      const start = plainOffset;
      plainOffset += token.text.length;
      const raw = parsed.rawOffsets[start]!;
      while (blockIndex < parsed.blocks.length && parsed.blocks[blockIndex]!.to <= raw) blockIndex++;
      const next = parsed.blocks[blockIndex];
      const block = next && next.from <= raw ? next : undefined;
      const ruby = rubies.get(token.id);
      const segments = ruby?.segments.map(s => ({ ...fromLyricTime(s.time), text: s.text, status: s.timingStatus })) ?? [];
      const complete = segments.length > 0 && segments.every(usable);
      const time = usable(token) ? token : complete
        ? { startUs: segments[0]!.startUs!, endUs: segments.at(-1)!.endUs! } : undefined;
      if (time) words.push({
        startUs: time.startUs, endUs: time.endUs, plainOffset: start, offset: block?.from === raw ? raw + 1 : raw,
      });
      // 新注音可能跨越多个旧词。保留各词的定位，但组内只显示首个起点，不把旧分界插进基字。
      if (block && block.from < raw) {
        if (time && openEnd === undefined) tag(block.separator + 1, time.startUs);
        if (time) openEnd = time.endUs;
        continue;
      }
      if (openEnd !== undefined && (!time || openEnd < time.startUs)) tag(raw, openEnd);
      openEnd = time?.endUs;
      if (!time) continue;
      if (block && complete && block.span.baseText === token.text && block.span.reading === segments.map(s => s.text).join('')) {
        let position = block.separator + 1;
        for (const segment of segments) {
          tag(position, segment.startUs!);
          position += escapeInline(segment.text).length;
        }
      } else {
        tag(block ? block.separator + 1 : raw, time.startUs);
      }
    }
    if (openEnd !== undefined) tag(row.displayText.length, openEnd);
  }
  if (!words.length) {
    if (!span) return;
    tag(0, span.startUs);
    tag(row.displayText.length, span.endUs);
  }
  return { row, span, words, tags };
}

/** 按差异引擎认定的原行 ID 关联时间。新增行不猜测时间，也不依赖重复的歌词正文。 */
export function quickTimingRows(rows: readonly DiffPreviewRow[], lines: readonly EditorLine[],
  mode: LyricBranchTimingMode, primaryLines?: readonly EditorLine[]): QuickTimingRow[] {
  const byId = new Map(lines.map(line => [line.id, line]));
  const primary = mode === 'followPrimary' ? new Map(primaryLines?.map(line => [line.id, line])) : undefined;
  const result: QuickTimingRow[] = [];
  for (const row of rows) {
    const source = row.sourceLineId && byId.get(row.sourceLineId);
    if (!source) continue;
    const linked = source.primaryLineId ? primary?.get(source.primaryLineId) : undefined;
    const timed = timedRow(row, source, linked);
    if (timed) result.push(timed);
  }
  return result;
}

/** 端点采用左闭右开区间。未收尾的行也能通过已有词元定位。 */
export function quickPlaybackTarget(rows: readonly QuickTimingRow[], positionUs: number, plain: boolean) {
  const contains = (span: Span) => span.startUs <= positionUs && positionUs < span.endUs;
  for (const { row, span, words } of rows) {
    if (span && !contains(span)) continue;
    const word = words.find(contains);
    if (span || word) return {
      row,
      offset: word ? (plain ? word.plainOffset : word.offset) : 0,
    };
  }
  return undefined;
}
