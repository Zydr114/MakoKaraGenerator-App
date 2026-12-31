import type { EditorLine } from '../model/lyrics';
import {
  defaultJapaneseFuriganaService, extractNextJapaneseContext, spanHasRubyBase, type FuriganaSpan,
} from '../phonetics/japanese-furigana';
import { analyzeLineLanguage, neighborTextsForLine, type Language } from '../phonetics/language';
import { formatRubySegments, hasExplicitRubySeparator, splitJapaneseMora, type SingingRules } from '../phonetics/mora-splitter';
import { overridesForLineFromMap, type FuriganaAnalyzerService } from '../phonetics/pipeline';
import { restoreMaskedAnalysis } from '../phonetics/planner';
import type { UserDictionaryEntry } from '../phonetics/user-dictionary';
import { computeFullTextDiff, escapeInline, inspectInlineRubyLine, type DiffPreviewRow, type ParsedInlineRubyLine } from './full-text-diff';

export type DraftRubyScope = 'line' | 'selection' | 'branch';

export interface DraftRubyTarget {
  branchId: string;
  language?: string | null | undefined;
  languages?: Readonly<Record<string, Language>> | undefined;
  lines?: readonly EditorLine[] | undefined;
  singing: SingingRules;
  text: string;
  from: number;
  to: number;
}

export interface DraftRubyChange {
  line: number;
  parts: Array<string | { markup: string; check: boolean }>;
}

export function draftRubyRange({ text, from, to }: DraftRubyTarget, scope: DraftRubyScope) {
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const first = scope === 'branch' ? 0 : text.slice(0, start).split('\n').length - 1;
  // 选区末端恰好落在下一行行首时，那一行不参与注音。
  const last = scope === 'branch' ? text.split('\n').length - 1 :
    scope === 'line' || start === end ? first : text.slice(0, end - 1).split('\n').length - 1;
  return { first, last };
}

function inlineReading(segments: string[], singing: SingingRules): string {
  if (segments.some(s => /[\r\n]/u.test(s) || hasExplicitRubySeparator(s))) {
    throw new Error('词典读音中含换行或分拍符，请在词典中修正后重试。');
  }
  const reading = segments.join('');
  const automatic = splitJapaneseMora(reading, { singing, isKanjiBase: true });
  if (automatic.length === segments.length && automatic.every((s, i) => s === segments[i])) return reading;
  // 词典可以把多个假名合在同一拍。单段后也要保留显式分拍符，否则保存时会重新拆开。
  return segments.length === 1 ? reading + '・' : formatRubySegments(segments);
}

/** 在原稿坐标系插入标记。手工注音（包括自选分拍和转义）整块保留，跨越它的候选也跳过。 */
function annotateLine(raw: string, parsed: ReturnType<typeof inspectInlineRubyLine>, spans: FuriganaSpan[], singing: SingingRules) {
  const parts: DraftRubyChange['parts'] = [];
  let offset = 0;
  let cursor = 0;
  let added = 0;
  for (const span of spans) {
    const start = offset;
    offset += span.surface.length;
    if (!span.rubySegments?.length || !spanHasRubyBase(span) || span.intentionallySkipped || span.ambiguousLanguage ||
        parsed.spans.some(block => block.start < offset && start < block.start + block.length)) continue;
    let before = raw.slice(cursor, parsed.rawOffsets[start]);
    // 例如 \君 中的反斜杠是字面文字。新增左花括号时不能把它变成转义符。
    if ((before.match(/\\+$/u)?.[0].length ?? 0) % 2) before += '\\';
    if (before) parts.push(before);
    const reading = inlineReading(span.rubySegments, singing);
    const markup = '{' + escapeInline(span.surface) + '|' + escapeInline(reading) + '}';
    parts.push({ markup, check: !!span.needsConfirmation });
    cursor = parsed.rawOffsets[offset]!;
    added++;
  }
  if (!added) return;
  if (cursor < raw.length) parts.push(raw.slice(cursor));
  const replacement = parts.map(part => typeof part === 'string' ? part : part.markup).join('');
  const check = inspectInlineRubyLine(replacement, { singing });
  if (check.invalid || check.plainText !== parsed.plainText || check.spans.length !== parsed.spans.length + added) {
    throw new Error('注音与原文边界不一致，请检查转义符和已有注音。');
  }
  return { replacement, parts, added };
}

/** 仅分析传入的草稿，既不构造工程编辑命令，也不读取工程选区。 */
function analyzeReadings(line: ParsedInlineRubyLine, languages: DraftRubyTarget['languages'] = {},
  branchId: string, lineId: string | undefined, language: DraftRubyTarget['language'],
  neighborTexts: string[], userDictionary: readonly UserDictionaryEntry[]) {
  const protectedRanges = line.spans.map(s => ({ start: s.start, end: s.start + s.length }));
  const analysis = analyzeLineLanguage(line.plainText, {
    overrides: overridesForLineFromMap(languages, branchId, lineId ?? ''),
    branchLanguage: language ?? '', neighborTexts, userDictionary, protectedRanges,
  });
  const chars = line.plainText.split('');
  for (const range of protectedRanges) chars.fill(' ', range.start, range.end);
  const uncovered = chars.join('');
  const uncoveredHan = analysis.segments.filter(s => /[\p{Script=Han}々〆]/u.test(uncovered.slice(s.start, s.end)));
  return { analysis, uncoveredHan };
}

/** 只提示明确可按日语注音的未覆盖行。含中日共用字的歧义行留给预览确认。 */
export function missingReading(rows: readonly DiffPreviewRow[], index: number,
  target: Pick<DraftRubyTarget, 'languages' | 'branchId' | 'language'>) {
  const row = rows[index]!;
  if (!/[\p{Script=Han}々〆]/u.test(row.text)) return false;
  const line = inspectInlineRubyLine(row.displayText);
  if (line.invalid) return false;
  return analyzeReadings(line, target.languages, target.branchId, row.sourceLineId, target.language,
    neighborTextsForLine(rows, index), []).uncoveredHan.some(segment => segment.allowJapaneseRuby);
}

export async function planDraftRuby(
  target: DraftRubyTarget,
  scope: DraftRubyScope,
  userDictionary: readonly UserDictionaryEntry[],
  installed: boolean,
  analyzer: FuriganaAnalyzerService = defaultJapaneseFuriganaService,
) {
  const { branchId, language, singing, text, languages = {}, lines = [] } = target;
  const { first, last } = draftRubyRange(target, scope);
  const raw = text.split('\n');
  const parsed = raw.map(s => inspectInlineRubyLine(s, { singing }));
  const branch = parsed.map(line => ({ text: line.plainText }));
  // 有行级语言覆盖时才计算对齐，保证插行后仍按真正的原行 ID 继承。
  const aligned = Object.keys(languages).some(key => key.startsWith('line:' + branchId + ':'))
    ? computeFullTextDiff(lines, text, { inlineRuby: true, moraOptions: { singing } }).rows : undefined;
  let protectedCount = 0;
  let ambiguousLines = 0;
  const targets = parsed.flatMap((line, index) => {
    if (index < first || index > last || !line.plainText.trim()) return [];
    if (line.invalid) throw new Error('第 ' + (index + 1) + ' 行有未完成的注音，请修正后再试。');
    protectedCount += line.spans.length;
    const { analysis, uncoveredHan } = analyzeReadings(line, languages, branchId, aligned?.[index]?.sourceLineId,
      language, neighborTextsForLine(branch, index), userDictionary);
    if (uncoveredHan.some(s => s.language === 'ambiguous')) ambiguousLines++;
    const needsJapanese = uncoveredHan.some(s => s.allowJapaneseRuby && !s.isUserDictionary);
    if (!needsJapanese && !analysis.segments.some(s => s.isUserDictionary)) return [];
    let next = index + 1;
    while (next < branch.length && !branch[next]!.text.trim()) next++;
    const nextContext = extractNextJapaneseContext(branch[next]?.text.trim() ?? '');
    return [{ index, line, analysis, needsJapanese, nextContext }];
  });

  const pending = targets.filter(t => t.needsJapanese);
  const analyzed = new Map<number, FuriganaSpan[]>();
  if (installed && pending.length) {
    const results = await analyzer.analyzeLinesDetailed(pending.map(t => t.analysis.maskedText), {
      singing, userDictionary, maskedRangesPerLine: pending.map(t => t.analysis.maskedRanges),
      nextContextsPerLine: pending.map(t => t.nextContext),
    });
    if (results.length !== pending.length) throw new Error('分词结果不完整，请重新预览。');
    pending.forEach(({ index, line, analysis }, i) => {
      const { maskedText, maskedRanges } = analysis;
      const { spans } = restoreMaskedAnalysis(line.plainText, maskedText, results[i], maskedRanges);
      if (!spans.length) throw new Error('分词结果与第 ' + (index + 1) + ' 行不符，请重新预览。');
      // 避免候选跨越被遮盖的中文或待确认片段。
      let pos = 0;
      for (const span of spans) {
        const start = pos;
        pos += span.surface.length;
        if (maskedRanges.some(r => r.start < pos && start < r.end)) span.intentionallySkipped = true;
      }
      analyzed.set(index, spans);
    });
  }

  const custom = new Map(userDictionary.map(entry => [entry.surface, entry.segments]));
  const changes: DraftRubyChange[] = [];
  let count = 0;
  for (const { index, line, analysis } of targets) {
    // 仅命中用户词典时，无需下载安装日语词典，也无需启动 Worker。
    const spans = analyzed.get(index) ?? analysis.segments.map<FuriganaSpan>(segment => {
      const rubySegments = segment.isUserDictionary && custom.get(segment.text);
      return rubySegments ? { surface: segment.text, isKanji: false, source: 'user-dict', rubySegments } :
        { surface: segment.text, isKanji: false, source: 'none' };
    });
    const result = annotateLine(raw[index]!, line, spans, singing);
    if (!result) continue;
    changes.push({ line: index + 1, parts: result.parts });
    raw[index] = result.replacement;
    count += result.added;
  }
  return { text: raw.join('\n'), changes, count, protectedCount, ambiguousLines, needsDictionary: !installed && pending.length > 0 };
}
