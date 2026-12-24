import type { ProjectEditCommand } from '../../protocol';
import type { EditorLine } from '../model/lyrics';
import { lineHasChildTiming } from '../lyrics/timing-keymap';
import { buildFuriganaRubyEdits, matchesFuriganaTokens, spanHasRubyBase, type FuriganaSpan, type LineFuriganaPlan } from './japanese-furigana';
import { RUBY_EDIT_BATCH_SIZE } from '../model/edit-batches';
import { rubyOf } from '../model/ruby-segments';
import { containsKanji } from '../model/token-semantics';
import { containsSimplifiedChineseOnly } from './reading';
import { singingSegments, validSegments, type AnalysisRun } from './singing';
import {
  planLinePhonetics,
  snapshotMatchesLine,
  type EnglishSplitConflict,
  type EnglishWordStats,
  type LinePhoneticsPlan,
  type RubyConflict,
} from './planner';
import type { TimingPreferences } from './timing-preferences';
import { DEFAULT_TIMING_PREFERENCES } from './timing-preferences';

export type { RubyConflict } from './planner';

function hasReading(span: FuriganaSpan): span is FuriganaSpan & { rubySegments: string[] } {
  return !!span.rubySegments?.length && spanHasRubyBase(span);
}

function positionedSpans(spans: FuriganaSpan[]) {
  let offset = 0;
  return spans.map(span => {
    const start = offset;
    offset += span.surface.length;
    return { start, end: offset, span };
  });
}

/** 在原文 UTF-16 坐标上替换读音区间内的切点，未触及的切点原样保留。 */
export function planReading(line: EditorLine, spans: FuriganaSpan[]): LineFuriganaPlan | undefined {
  if (lineHasChildTiming(line) || spans.map(s => s.surface).join('') !== line.text) return;
  const cuts = new Set([0, line.text.length]);
  let pos = 0;
  for (const token of line.tokens) {
    if (!line.text.startsWith(token.text, pos)) return;
    cuts.add(pos += token.text.length);
  }
  const ruby = new Map<number, string[]>();
  pos = 0;
  for (const span of spans) {
    const end = pos + span.surface.length;
    if (hasReading(span)) {
      for (let p = pos + 1; p < end; p++) cuts.delete(p);
      cuts.add(pos).add(end);
      ruby.set(pos, span.rubySegments);
    }
    pos = end;
  }
  if (!ruby.size) return;
  const plan: LineFuriganaPlan = { tokenTexts: [], rubyByTokenIndex: new Map() };
  pos = 0;
  for (const end of [...cuts].sort((a,b) => a-b).slice(1)) {
    const segments = ruby.get(pos);
    if (segments) plan.rubyByTokenIndex.set(plan.tokenTexts.length, segments);
    plan.tokenTexts.push(line.text.slice(pos, end));
    pos = end;
  }
  return validSegments(line.text, plan.tokenTexts) ? plan : undefined;
}

export function planPreparedLine(line: EditorLine, spans: FuriganaSpan[], prefs: TimingPreferences,
  english?: (word: string) => string[], morphemeSurfaces?: readonly string[]): LineFuriganaPlan | undefined {
  if (lineHasChildTiming(line) || spans.map(s => s.surface).join('') !== line.text) return;
  const preserveRanges = [];
  const rubyByStartOffset = new Map<number, { surface: string; rubySegments: string[] }>();
  for (const { start, end, span } of positionedSpans(spans)) {
    if (!hasReading(span)) continue;
    preserveRanges.push({ start, end });
    rubyByStartOffset.set(start, span);
  }
  const tokenTexts = singingSegments(line.text, prefs, line.tokens.map(t => t.text), english,
    { preserveRanges, ...(morphemeSurfaces && { morphemeSurfaces }) });
  if (!validSegments(line.text, tokenTexts)) return;
  const rubyByTokenIndex = new Map<number, string[]>();
  let offset = 0;
  for (const [i, text] of tokenTexts.entries()) {
    const span = rubyByStartOffset.get(offset);
    if (span?.surface === text) rubyByTokenIndex.set(i, span.rubySegments);
    offset += text.length;
  }
  const plan = { tokenTexts, rubyByTokenIndex };
  if (rubyByTokenIndex.size !== preserveRanges.length || (!rubyByTokenIndex.size && matchesFuriganaTokens(line, plan))) return;
  return plan;
}

type RubyEdit = Extract<ProjectEditCommand, { type: 'lyrics.setRubySegments' }>;

// A timed token must be covered end to end, with no gaps or partial spans.
function timedReadings(line: EditorLine, spans: FuriganaSpan[]) {
  const readings = new Map<string, string[]>();
  if (!lineHasChildTiming(line) || spans.map(s => s.surface).join('') !== line.text ||
      line.tokens.map(t => t.text).join('') !== line.text) return readings;
  const byStart = new Map(positionedSpans(spans).map(range => [range.start, range]));
  let offset = 0;
  for (const token of line.tokens) {
    let cursor = offset;
    offset += token.text.length;
    const segments: string[] = [];
    while (cursor < offset) {
      const range = byStart.get(cursor);
      if (!range || range.end <= cursor || range.end > offset || !hasReading(range.span)) break;
      segments.push(...range.span.rubySegments);
      cursor = range.end;
    }
    if (cursor === offset && segments.length) readings.set(token.id, segments);
  }
  return readings;
}

export function planTimedLineRuby(
  line: EditorLine,
  spans: FuriganaSpan[],
  options?: { overwriteConflicts?: boolean },
): RubyEdit[] {
  const overwriteConflicts = options?.overwriteConflicts ?? false;
  const edits: RubyEdit[] = [];
  for (const [tokenId, segments] of timedReadings(line, spans)) {
    const existing = rubyOf(line, tokenId)?.segments;
    if (existing?.length === segments.length && existing.every((s, i) => s.text === segments[i])) continue;
    if (existing?.some(s => s.time.startUs !== undefined || s.time.endUs !== undefined)) continue;
    if (!overwriteConflicts && existing && existing.length > 0) continue;
    edits.push({ type: 'lyrics.setRubySegments', target: { branchId: line.branchId, lineId: line.id, tokenId }, segments });
  }
  return edits;
}

export interface UnannotatedSpot {
  lineId: string;
  lineIndex: number;
  tokenId?: string;
  surface: string;
  reason: 'oov' | 'simplified' | 'timed-mismatch';
}

export interface AmbiguousLanguageSpot {
  lineId: string;
  lineIndex: number;
  surface: string;
  reason: string;
}

export interface AnnotateReport {
  summary: string;
  completed: number;
  timedAnnotated: number;
  resplitOnly: number;
  partial: number;
  skipped: number;
  needsCheck: number;
  conflicts: RubyConflict[];
  englishConflicts: EnglishSplitConflict[];
  englishStats: EnglishWordStats;
  unannotatedSpots: UnannotatedSpot[];
  ambiguousSpots: AmbiguousLanguageSpot[];
}

export interface AnnotateOptions {
  prepare?: {
    prefs: TimingPreferences;
    english?: (word: string) => string[];
    morphemeSurfaces?: ReadonlyArray<readonly string[] | undefined>;
  };
  timedSpans?: FuriganaSpan[][];
  /** 是否覆盖已有不同读音（默认 false：保留现有读音并在 conflicts 中列出差异）。 */
  overwriteConflicts?: boolean;
  /** 仅允许覆盖明确确认的日语读音冲突集合（优先级高于 overwriteConflicts）。 */
  confirmedRubyConflictKeys?: ReadonlySet<string>;
  /** 可选预计算的行级规划（将与当前快照核对后直接使用）。 */
  linePlans?: ReadonlyMap<string, LinePhoneticsPlan>;
}

function missingSpots(
  line: EditorLine,
  lineIndex: number,
  spans: FuriganaSpan[],
): { unannotated: UnannotatedSpot[]; ambiguous: AmbiguousLanguageSpot[] } {
  const timed = lineHasChildTiming(line);
  const matched = timed ? timedReadings(line, spans) : undefined;
  const unannotated: UnannotatedSpot[] = [];
  const ambiguous: AmbiguousLanguageSpot[] = [];
  const annotated = new Set(line.ruby.filter(r => r.segments.length).map(r => r.baseTokenId));
  let offset = 0;
  const tokens = line.tokens.map(token => ({ token, end: offset += token.text.length }));
  let i = 0;
  for (const { start, end, span } of positionedSpans(spans)) {
    if (!containsKanji(span.surface) && !(span.surface === '々' && span.iterationHasBasis)) continue;
    // 有意跳过（如中文片段或强制非日语覆盖）绝不计为日语漏注。
    if (span.intentionallySkipped) continue;
    // 待确认语言单独统计，不提示用户把中文改成日语汉字。
    if (span.ambiguousLanguage) {
      ambiguous.push({
        lineId: line.id,
        lineIndex,
        surface: span.surface,
        reason: span.skipReason ?? '待确认语言',
      });
      continue;
    }
    while (tokens[i] && tokens[i]!.end <= start) i++;
    let j = i;
    while (tokens[j] && tokens[j]!.end < end && annotated.has(tokens[j]!.token.id)) j++;
    const token = tokens[j]?.token;
    if (token && annotated.has(token.id)) continue;
    const mismatch = timed && hasReading(span) && (!token || !matched?.has(token.id));
    unannotated.push({ lineId: line.id, lineIndex, ...(token && { tokenId: token.id }), surface: span.surface,
      reason: containsSimplifiedChineseOnly(span.surface) ? 'simplified' : mismatch ? 'timed-mismatch' : 'oov' });
  }
  return { unannotated, ambiguous };
}

export async function annotateDetailed(run: AnalysisRun, spans: FuriganaSpan[][], options?: AnnotateOptions): Promise<AnnotateReport> {
  const { session, branch } = run;
  const prepare = options?.prepare;
  const overwriteConflicts = options?.overwriteConflicts ?? false;
  const confirmedRubyConflictKeys = options?.confirmedRubyConflictKeys;
  const lineIndexById = new Map((session.state.lines ?? run.allLines).map((l, idx) => [l.id, idx]));
  const conflicts: RubyConflict[] = [];
  const englishConflicts: EnglishSplitConflict[] = [];
  const englishStats: EnglishWordStats = { splitWords: 0, preservedWords: 0, pendingWords: 0 };
  const initialRevision = run.revision;
  const liveBeforeWriteById = new Map(session.linesOf(branch).map((l) => [l.id, l]));

  if (!run.current()) throw new Error('分析期间工程已变化，未写入。');

  // 预先核对所有预计算方案的快照（含未计时行与已计时行），防止陈旧方案落盘
  if (options?.linePlans) {
    for (const line of run.allLines) {
      const precomputed = options.linePlans.get(line.id);
      if (precomputed) {
        const liveLine = liveBeforeWriteById.get(line.id);
        if (!snapshotMatchesLine(precomputed.snapshot, liveLine, initialRevision)) {
          throw new Error('分析期间目标歌词或工程状态已变化，请重新分析。');
        }
      }
    }
  }

  const plans = run.lines.flatMap((line, i) => {
    const precomputed = options?.linePlans?.get(line.id);
    if (precomputed) {
      conflicts.push(...precomputed.conflicts);
      englishConflicts.push(...precomputed.englishConflicts);
      englishStats.splitWords += precomputed.stats.english.splitWords;
      englishStats.preservedWords += precomputed.stats.english.preservedWords;
      englishStats.pendingWords += precomputed.stats.english.pendingWords;
      return precomputed.furiganaPlan ? [{ line, plan: precomputed.furiganaPlan }] : [];
    }
    const lineIndex = lineIndexById.get(line.id) ?? i;
    const computed = planLinePhonetics({
      line,
      lineIndex,
      action: prepare ? 'prepare' : 'furigana',
      prefs: prepare?.prefs ?? DEFAULT_TIMING_PREFERENCES,
      overrides: [],
      userDictionary: [],
      dictAvailability: { japanese: true, english: !!prepare?.english },
      furiganaSpans: spans[i] ?? [],
      ...(prepare?.morphemeSurfaces?.[i] ? { morphemeSurfaces: prepare.morphemeSurfaces[i] } : {}),
      ...(prepare?.english ? { englishSplitter: prepare.english } : {}),
      overwriteRubyConflicts: overwriteConflicts,
      overwriteEnglishSplits: false,
      ...(confirmedRubyConflictKeys ? { confirmedRubyConflictKeys } : {}),
    });
    conflicts.push(...computed.conflicts);
    englishConflicts.push(...computed.englishConflicts);
    englishStats.splitWords += computed.stats.english.splitWords;
    englishStats.preservedWords += computed.stats.english.preservedWords;
    englishStats.pendingWords += computed.stats.english.pendingWords;
    return computed.furiganaPlan ? [{ line, plan: computed.furiganaPlan }] : [];
  });
  const resplits: Extract<ProjectEditCommand, { type: 'lyrics.resplitLine' }>[] = [];
  for (const { line, plan } of plans) {
    if (!matchesFuriganaTokens(line, plan)) resplits.push({ type: 'lyrics.resplitLine', target: { branchId: branch, lineId: line.id }, segments: plan.tokenTexts, estimateTimes: false });
  }
  if (!run.current()) throw new Error('分析期间工程已变化，未写入。');
  const applied = await run.write(resplits);
  const changed = new Set(resplits.slice(0, applied).map(e => e.target.lineId));
  const fresh = () => session.linesOf(branch);
  const timedEdits = new Map<string, RubyEdit[]>();
  if (applied === resplits.length && run.current()) {
    const rubyEdits = buildFuriganaRubyEdits(plans, fresh(), new Set());
    if (options?.timedSpans) {
      const byId = new Map(fresh().map(l => [l.id, l]));
      for (const [i, original] of run.timedLines.entries()) {
        const line = byId.get(original.id);
        if (!line || line.branchId !== branch || line.text !== original.text) continue;
        const precomputed = options?.linePlans?.get(original.id);
        if (precomputed && !snapshotMatchesLine(precomputed.snapshot, line)) {
          throw new Error('分析期间已计时歌词行已变化，请重新分析。');
        }
        const lineIndex = lineIndexById.get(original.id) ?? i;
        const timedPlan = precomputed ?? planLinePhonetics({
          line,
          lineIndex,
          action: prepare ? 'prepare' : 'furigana',
          prefs: prepare?.prefs ?? DEFAULT_TIMING_PREFERENCES,
          overrides: [],
          userDictionary: [],
          dictAvailability: { japanese: true, english: !!prepare?.english },
          furiganaSpans: options.timedSpans[i] ?? [],
          overwriteConflicts,
          ...(confirmedRubyConflictKeys ? { confirmedRubyConflictKeys } : {}),
        });
        conflicts.push(...timedPlan.conflicts);
        const edits: RubyEdit[] = timedPlan.timedRubyEdits.map((item) => ({
          type: 'lyrics.setRubySegments',
          target: { branchId: line.branchId, lineId: line.id, tokenId: item.tokenId },
          segments: item.segments,
        }));
        if (edits.length) timedEdits.set(line.id, edits);
        rubyEdits.push(...edits);
      }
    }
    await run.write(rubyEdits, RUBY_EDIT_BATCH_SIZE);
  }
  // 中断后只报告读回的事实。未确认的批次不自动重试。
  const report: AnnotateReport = { summary: '', completed: 0, timedAnnotated: 0, resplitOnly: 0, partial: 0,
    skipped: run.allLines.length - plans.length - timedEdits.size, needsCheck: 0, conflicts, englishConflicts, englishStats, unannotatedSpots: [], ambiguousSpots: [] };
  const lines = fresh();
  const byId = new Map(lines.map(l => [l.id, l]));
  const remaining = new Map<string, number>();
  for (const { target } of buildFuriganaRubyEdits(plans, lines, new Set())) {
    remaining.set(target.lineId, (remaining.get(target.lineId) ?? 0) + 1);
  }
  for (const { line, plan } of plans) {
    const current = byId.get(line.id);
    const missing = remaining.get(line.id) ?? 0;
    if (!run.current() || !current || current.text !== line.text || lineHasChildTiming(current) || !matchesFuriganaTokens(current, plan)) report.needsCheck++;
    else if (!plan.rubyByTokenIndex.size) report.resplitOnly++;
    else if (!missing) report.completed++;
    else if (missing < plan.rubyByTokenIndex.size) report.partial++;
    else if (changed.has(line.id)) report.resplitOnly++;
    else report.needsCheck++;
  }
  for (const [id, edits] of timedEdits) {
    const current = byId.get(id);
    const confirmed = current && run.current() && lineHasChildTiming(current) ? edits.filter(edit => {
      const existing = rubyOf(current, edit.target.tokenId)?.segments;
      return existing?.length === edit.segments.length && existing.every((s, i) => s.text === edit.segments[i]);
    }).length : 0;
    if (confirmed === edits.length) report.timedAnnotated++;
    else if (confirmed) report.partial++;
    else report.needsCheck++;
  }
  const rows = new Map(run.lines.map((line, i) => [line.id, spans[i]]));
  run.timedLines.forEach((line, i) => rows.set(line.id, options?.timedSpans?.[i]));
  for (const [index, line] of lines.entries()) {
    const row = rows.get(line.id);
    if (row && row.map(s => s.surface).join('') === line.text) {
      const spots = missingSpots(line, index, row);
      report.unannotatedSpots.push(...spots.unannotated);
      report.ambiguousSpots.push(...spots.ambiguous);
    }
  }
  const counts = { 完成: report.completed, 已计时补注: report.timedAnnotated, 仅重切: report.resplitOnly,
    部分注音: report.partial, 跳过: report.skipped, 待核对: report.needsCheck };
  const parts = Object.entries(counts).filter(([,n]) => n).map(([label,n]) => `${label} ${n} 行`);
  if (report.conflicts.length > 0) parts.push(`保留冲突 ${report.conflicts.length} 处`);
  if (englishStats.splitWords || englishStats.preservedWords || englishStats.pendingWords) {
    parts.push(
      `英文切分 ${englishStats.splitWords}、保留 ${englishStats.preservedWords}${englishStats.pendingWords ? `、待确认 ${englishStats.pendingWords}` : ''} 词`,
    );
  }
  if (report.ambiguousSpots.length > 0) parts.push(`待确认语言 ${report.ambiguousSpots.length} 处`);
  report.summary = parts.join('，') || '没有可注音的歌词';
  return report;
}

export async function annotate(run: AnalysisRun, spans: FuriganaSpan[][]): Promise<string> {
  return (await annotateDetailed(run, spans)).summary;
}
