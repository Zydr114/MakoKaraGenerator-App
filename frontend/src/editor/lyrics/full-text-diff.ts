// 「全文快编」纯 Diff 引擎：
// - 支持纯文本与可选内联注音语法（如 `{二人|ふたり}`）双向序列化；
// - 执行行级精确 LCS + 字素级相似度对齐，准确生成 `lyrics.applyTextDiff` 所需的 `TextDiffLine[]`；
// - 实时计算预览统计（未变/修改/新增/删除行数，预计保留/重置词元数）。

import type { TextDiffLine, TextDiffRubySpan } from '../../protocol';
import type { EditorLine } from '../model/lyrics';
import { graphemes } from '../model/token-segments';
import { hasExplicitRubySeparator, splitExplicitRubySegments, splitJapaneseMora, type MoraSplitOptions } from '../phonetics/mora-splitter';

export type DiffLineStatus = 'unchanged' | 'modified' | 'added';

export interface InlineRubySpan extends TextDiffRubySpan {
  baseText: string;
  reading: string;
}

export interface ParsedInlineRubyLine {
  plainText: string;
  spans: InlineRubySpan[];
  invalid?: boolean;
}

export interface DiffPreviewRow {
  newLineIndex: number;
  text: string;
  status: DiffLineStatus;
  sourceLineId?: string;
  previousText?: string;
  displayText: string;
}

export interface FullTextDiffResult {
  rows: DiffPreviewRow[];
  invalidLine?: number;
  diffLines: TextDiffLine[];
  removedLines: Array<{ lineId: string; lineIndex: number; text: string }>;
  stats: {
    totalLines: number;
    unchangedLines: number;
    modifiedLines: number;
    addedLines: number;
    removedLines: number;
    estimatedPreservedTokens: number;
    estimatedResetTokens: number;
    hasTextChanges: boolean;
  };
}

/** 将整条分支序列化为纯文本（或带 `{二人|ふたり}` 内联注音语法的文本）。 */
export function serializeBranchText(lines: readonly EditorLine[], inlineRuby: boolean): string {
  return lines.map((line) => (inlineRuby ? serializeLineWithInlineRuby(line) : line.text)).join('\n');
}

/** 内联模式中的字面花括号、竖线和反斜线需要转义，避免已有歌词被当成标记。 */
export function escapeInline(text: string): string {
  return text.replace(/[\\{}|]/gu, '\\$&');
}

function unescapeInline(text: string): string {
  return text.replace(/\\([\\{}|])/gu, '$1');
}

export function serializeLineWithInlineRuby(line: EditorLine): string {
  if (!line.ruby.length || line.tokens.map(t => t.text).join('') !== line.text) return escapeInline(line.text);
  const byToken = new Map(line.ruby.map(ruby => [ruby.baseTokenId, ruby]));
  return line.tokens.map(token => {
    const base = escapeInline(token.text);
    const ruby = byToken.get(token.id);
    return ruby ? '{' + base + '|' + escapeInline(ruby.text) + '}' : base;
  }).join('');
}

/** UTF-16 原文范围。from 指向左花括号，separator 指向竖线，to 在右花括号之后。 */
export interface InlineRubyBlock {
  from: number;
  separator: number;
  to: number;
  span: InlineRubySpan;
}

export interface InlineRubyError {
  from: number;
  to: number;
  message: string;
}

interface InlineRubyLocations {
  /** 从正文字符边界映射到原文。整块基字的首尾边界覆盖整个注音块。 */
  rawOffsets: number[];
  blocks: InlineRubyBlock[];
  errors: InlineRubyError[];
}

/** 高亮、定位、自动注音都使用和提交相同的解析结果。只有这些调用需要逐字符偏移。 */
export function inspectInlineRubyLine(rawLine: string, moraOptions: MoraSplitOptions = {}): ParsedInlineRubyLine & InlineRubyLocations {
  const locations: InlineRubyLocations = { rawOffsets: [0], blocks: [], errors: [] };
  return { ...parseInlineRubyLine(rawLine, moraOptions, locations), ...locations };
}

/** 春日向无时间标签语法。方括号是普通正文，读音默认按当前演唱规则分拍。 */
export function parseInlineRubyLine(rawLine: string, moraOptions: MoraSplitOptions = {}, locations?: InlineRubyLocations): ParsedInlineRubyLine {
  let plainText = '';
  const spans: InlineRubySpan[] = [];
  // 每次最多消耗一个块，遇到新的左括号立即恢复，以便同一行的其余注音仍可编辑。
  const syntax = /\\[\\{}|]|\{((?:\\[\\{}|]|[^\\{}]|\\(?![\\{}|]))*)(\})?|\}/gu;
  const appendLiteral = (from: number, to: number) => {
    plainText += rawLine.slice(from, to);
    if (locations) for (let i = from; i < to; i++) locations.rawOffsets.push(i + 1);
  };
  let cursor = 0;
  let invalid = false;
  for (const match of rawLine.matchAll(syntax)) {
    const from = match.index;
    const to = from + match[0].length;
    appendLiteral(cursor, from);
    cursor = to;
    if (match[0].startsWith('\\')) {
      appendLiteral(from + 1, to);
      continue;
    }
    const fail = (message: string) => {
      invalid = true;
      locations?.errors.push({ from, to, message });
      appendLiteral(from, to);
    };
    const body = match[1];
    if (body === undefined) {
      fail('缺少左花括号「{」');
      continue;
    }
    if (!match[2]) {
      fail('缺少右花括号「}」');
      continue;
    }
    const pair = /^((?:\\[\\{}|]|[^\\|])*)\|((?:\\[\\{}|]|[^\\|])*)$/u.exec(body);
    if (!pair) {
      fail('请用一个「|」分隔正文与读音，字面符号需用反斜线转义');
      continue;
    }
    const rawBase = pair[1]!;
    if (!rawBase) {
      fail('缺少注音正文');
      continue;
    }
    const baseText = unescapeInline(rawBase);
    const reading = unescapeInline(pair[2]!);
    const segments = hasExplicitRubySeparator(reading)
      ? splitExplicitRubySegments(reading)
      : splitJapaneseMora(reading.trim(), moraOptions);
    if (!segments.length) {
      fail('缺少读音，请填写读音或只保留正文');
      continue;
    }
    const span = { start: plainText.length, length: baseText.length, baseText, reading, segments };
    spans.push(span);
    if (locations) {
      locations.blocks.push({ from, separator: from + 1 + rawBase.length, to, span });
      for (let i = 0; i < rawBase.length; i++) {
        if (rawBase[i] === '\\') i++;
        locations.rawOffsets.push(from + 2 + i);
      }
      locations.rawOffsets[locations.rawOffsets.length - 1] = to;
    }
    plainText += baseText;
  }
  appendLiteral(cursor, rawLine.length);
  return { plainText, spans, ...(invalid ? { invalid: true } : {}) };
}

/** 春日向展示省略分拍。重用未改读音的原分段，避免改同一行的其他字时重排已打轴片段。 */
function rubyPayload(spans: InlineRubySpan[], text: string, source?: EditorLine): TextDiffRubySpan[] {
  const originals = new Map<string, string[][]>();
  const sameText = source?.text === text;
  // 正文不变时用偏移区分同词同音的不同分拍。改了正文则按出现顺序匹配。
  const key = (start: number, base: string, reading: string) => JSON.stringify([sameText ? start : null, base, reading]);
  if (source?.ruby.length) {
    const byToken = new Map(source.ruby.map(ruby => [ruby.baseTokenId, ruby]));
    let offset = 0;
    for (const token of source.tokens) {
      const ruby = byToken.get(token.id);
      if (ruby) {
        const id = key(offset, token.text, ruby.text);
        const groups = originals.get(id) ?? [];
        groups.push(ruby.segments.map(s => s.text));
        originals.set(id, groups);
      }
      offset += token.text.length;
    }
  }
  return spans.map(({ start, length, baseText, reading, segments }) => ({
    start, length, segments: originals.get(key(start, baseText, reading))?.shift() ?? segments,
  }));
}

/** 跨分支没有原行 ID。仅在自动分拍会改变原词元的分段时，才把隐含的拍点写成显式标记。 */
export function transferLineText(raw: string, source: EditorLine | undefined, moraOptions: MoraSplitOptions): string {
  if (!source?.ruby.length || !raw.includes('{')) return raw;
  const parsed = inspectInlineRubyLine(raw, moraOptions);
  if (parsed.invalid) return raw;
  const resolved = rubyPayload(parsed.spans, parsed.plainText, source);
  let result = raw;
  for (let i = parsed.blocks.length - 1; i >= 0; i--) {
    const { separator, to, span } = parsed.blocks[i]!;
    const saved = resolved[i]!.segments;
    if (hasExplicitRubySeparator(span.reading) || !saved.length || saved.join('') !== span.reading ||
        (saved.length === span.segments.length && saved.every((s, index) => s === span.segments[index]))) continue;
    const reading = saved.length === 1 ? saved[0] + '・' : saved.join('・');
    result = result.slice(0, separator + 1) + escapeInline(reading) + result.slice(to - 1);
  }
  return result;
}

/** 计算两个字素序列的 LCS 长度（O(m*n)，带长度上限防超长行卡顿）。 */
export function graphemeLcsLength(a: readonly string[], b: readonly string[]): number {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return 0;
  if (m * n > 40_000) {
    // Fallback bag overlap for pathological ultra-long lines.
    const counts = new Map<string, number>();
    for (const ch of a) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    let overlap = 0;
    for (const ch of b) {
      const rem = counts.get(ch) ?? 0;
      if (rem > 0) {
        counts.set(ch, rem - 1);
        overlap++;
      }
    }
    return overlap;
  }

  let prev = new Uint16Array(n + 1);
  let curr = new Uint16Array(n + 1);
  for (let i = 1; i <= m; i++) {
    const ai = a[i - 1]!;
    for (let j = 1; j <= n; j++) {
      curr[j] = ai === b[j - 1]! ? prev[j - 1]! + 1 : Math.max(prev[j]!, curr[j - 1]!);
    }
    [prev, curr] = [curr, prev];
    curr.fill(0);
  }
  return prev[n]!;
}

/** 精确字符串数组 LCS，返回严格匹配的 (oldIdx, newIdx) 锚点对。 */
function exactLineLcs(oldTexts: readonly string[], newTexts: readonly string[]): Array<[number, number]> {
  // 相同的开头一定沿对角线前进。尾部只有在不会与变更区的重复句交叉匹配时才能提前取走。
  const anchors: Array<[number, number]> = [];
  let prefix = 0;
  while (prefix < oldTexts.length && oldTexts[prefix] === newTexts[prefix]) {
    anchors.push([prefix, prefix]);
    prefix++;
  }
  const oldCount = oldTexts.length - prefix;
  const newCount = newTexts.length - prefix;
  if (!oldCount || !newCount) return anchors;
  let suffix = 0;
  while (suffix < Math.min(oldCount, newCount) &&
      oldTexts[oldTexts.length - 1 - suffix] === newTexts[newTexts.length - 1 - suffix]) suffix++;
  if (suffix) {
    const tail = new Set(oldTexts.slice(-suffix));
    const crosses = (text: string) => tail.has(text);
    if (oldTexts.slice(prefix, -suffix).some(crosses) || newTexts.slice(prefix, -suffix).some(crosses)) suffix = 0;
  }
  const m = oldCount - suffix;
  const n = newCount - suffix;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    const oldText = oldTexts[prefix + i]!;
    for (let j = n - 1; j >= 0; j--) {
      row[j] = oldText === newTexts[prefix + j]! ? nextRow[j + 1]! + 1 : Math.max(nextRow[j]!, row[j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldTexts[prefix + i] === newTexts[prefix + j]) {
      anchors.push([prefix + i, prefix + j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  for (let k = suffix; k > 0; k--) anchors.push([oldTexts.length - k, newTexts.length - k]);
  return anchors;
}

/**
 * 计算全文快编 Diff：
 * 1. 先按行正文精确 LCS 锚定未改动行；
 * 2. 在相邻锚点之间的变更区间内，按字素 LCS 相似度贪心/顺序配对修改行，保留 `sourceLineId`；
 * 3. 估算保留/重置的词元数，并输出 `lyrics.applyTextDiff` 载荷。
 */
export function computeFullTextDiff(
  existingLines: readonly EditorLine[],
  draftText: string,
  options: { inlineRuby?: boolean; moraOptions?: MoraSplitOptions } = {},
): FullTextDiffResult {
  const normalized = draftText.replace(/\r\n?/g, '\n');
  const rawNewLines = normalized === '' ? [] : normalized.split('\n');
  const parsedNew: ParsedInlineRubyLine[] = rawNewLines.map((raw) =>
    options.inlineRuby ? parseInlineRubyLine(raw, options.moraOptions) : { plainText: raw, spans: [] },
  );

  const invalidIndex = parsedNew.findIndex(line => line.invalid);
  const oldTexts = existingLines.map((l) => l.text);
  const newTexts = parsedNew.map((p) => p.plainText);
  const anchors = exactLineLcs(oldTexts, newTexts);

  // Pair each new line index to an existing line index (or -1 if added).
  const matchedOldForNew = new Int32Array(newTexts.length).fill(-1);
  const matchedOldSet = new Set<number>();

  const boundaries: Array<[number, number]> = [...anchors, [oldTexts.length, newTexts.length]];
  let prevOld = 0;
  let prevNew = 0;

  for (const [anchorOld, anchorNew] of boundaries) {
    // Gap [prevOld..anchorOld) vs [prevNew..anchorNew): pair modified lines by grapheme similarity in order.
    const oldGap: number[] = [];
    for (let oi = prevOld; oi < anchorOld; oi++) oldGap.push(oi);
    const newGap: number[] = [];
    for (let ni = prevNew; ni < anchorNew; ni++) newGap.push(ni);

    if (oldGap.length > 0 && newGap.length > 0) {
      const oldGraphemes = oldGap.map((oi) => graphemes(oldTexts[oi]!));
      const newGraphemes = newGap.map((ni) => graphemes(newTexts[ni]!));
      let oldCursor = 0;
      for (let gni = 0; gni < newGap.length && oldCursor < oldGap.length; gni++) {
        let bestOffset = -1;
        let bestScore = 0;
        const ng = newGraphemes[gni]!;
        for (let goi = oldCursor; goi < oldGap.length; goi++) {
          const og = oldGraphemes[goi]!;
          const maxLen = Math.max(og.length, ng.length);
          if (maxLen === 0) continue;
          const score = graphemeLcsLength(og, ng) / maxLen;
          if (score > bestScore) {
            bestScore = score;
            bestOffset = goi;
          }
        }
        // Pair when >= 25% grapheme overlap OR 1-to-1 single-line in-place replacement.
        if (bestOffset >= 0 && (bestScore >= 0.25 || (oldGap.length === 1 && newGap.length === 1))) {
          const oi = oldGap[bestOffset]!;
          const ni = newGap[gni]!;
          matchedOldForNew[ni] = oi;
          matchedOldSet.add(oi);
          oldCursor = bestOffset + 1;
        }
      }
    }

    if (anchorOld < oldTexts.length && anchorNew < newTexts.length) {
      matchedOldForNew[anchorNew] = anchorOld;
      matchedOldSet.add(anchorOld);
    }
    prevOld = anchorOld + 1;
    prevNew = anchorNew + 1;
  }

  let unchangedLines = 0;
  let modifiedLines = 0;
  let addedLines = 0;
  let estimatedPreservedTokens = 0;
  let estimatedResetTokens = 0;

  const rows: DiffPreviewRow[] = [];
  const diffLines: TextDiffLine[] = [];

  for (let ni = 0; ni < newTexts.length; ni++) {
    const text = newTexts[ni]!;
    const oi = matchedOldForNew[ni]!;
    const spans = parsedNew[ni]!.spans;
    const displayText = rawNewLines[ni]!;

    if (oi >= 0) {
      const oldLine = existingLines[oi]!;
      const previousText = options.inlineRuby ? serializeLineWithInlineRuby(oldLine) : oldLine.text;
      const unchanged = previousText === displayText;
      if (unchanged) {
        unchangedLines++;
        estimatedPreservedTokens += oldLine.tokens.length;
      } else {
        modifiedLines++;
        const og = graphemes(oldLine.text);
        const ng = graphemes(text);
        const common = graphemeLcsLength(og, ng);
        const ratio = og.length > 0 ? common / og.length : 0;
        const kept = Math.round(oldLine.tokens.length * ratio);
        estimatedPreservedTokens += kept;
        estimatedResetTokens += Math.max(0, ng.length - common);
      }
      rows.push({
        newLineIndex: ni,
        text,
        status: unchanged ? 'unchanged' : 'modified',
        sourceLineId: oldLine.id,
        ...(unchanged ? {} : { previousText }),
        displayText,
      });
      diffLines.push({
        text, sourceLineId: oldLine.id,
        ...(options.inlineRuby && !unchanged ? { rubySpans: rubyPayload(spans, text, oldLine) } : {}),
      });
    } else {
      addedLines++;
      estimatedResetTokens += graphemes(text).length;
      rows.push({
        newLineIndex: ni,
        text,
        status: 'added',
        displayText,
      });
      diffLines.push({ text, ...(options.inlineRuby ? { rubySpans: rubyPayload(spans, text) } : {}) });
    }
  }

  const removedLines: Array<{ lineId: string; lineIndex: number; text: string }> = [];
  for (let oi = 0; oi < existingLines.length; oi++) {
    if (!matchedOldSet.has(oi)) {
      const line = existingLines[oi]!;
      removedLines.push({ lineId: line.id, lineIndex: oi, text: options.inlineRuby ? serializeLineWithInlineRuby(line) : line.text });
    }
  }

  const hasTextChanges =
    modifiedLines > 0 ||
    addedLines > 0 ||
    removedLines.length > 0 ||
    existingLines.length !== newTexts.length ||
    existingLines.some((line, idx) => line.id !== rows[idx]?.sourceLineId);

  return {
    rows,
    ...(invalidIndex >= 0 ? { invalidLine: invalidIndex + 1 } : {}),
    diffLines,
    removedLines,
    stats: {
      totalLines: newTexts.length,
      unchangedLines,
      modifiedLines,
      addedLines,
      removedLines: removedLines.length,
      estimatedPreservedTokens,
      estimatedResetTokens,
      hasTextChanges,
    },
  };
}
