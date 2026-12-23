// 共享的无写入歌词切分与注音分析规划模块：
// 供「切分与注音」浮层预览与批量执行共用，确保预览、按钮目标与实际落盘命令严格一致。

import type { Revision } from '../../protocol';
import { lineHasChildTiming } from '../lyrics/timing-keymap';
import type { EditorLine } from '../model/lyrics';
import { rubyOf } from '../model/ruby-segments';
import { containsKanji } from '../model/token-semantics';
import {
  partitionByUserDictionary,
  spanHasRubyBase,
  type FuriganaReadingCandidate,
  type FuriganaSpan,
  type LineFuriganaAnalysis,
  type LineFuriganaPlan,
} from './japanese-furigana';
import {
  analyzeEnglishWord,
  type CmuDict,
  type EnglishSplitResult,
} from './english';
import {
  analyzeLineLanguage,
  type Language,
  type LanguageSegment,
  type LineLanguageAnalysis,
  type MaskedRange,
} from './language';
import {
  singingSegments,
  validSegments,
  type MorphemeBoundaryInfo,
} from './singing';
import type { TimingPreferences } from './timing-preferences';
import type { UserDictionaryEntry } from './user-dictionary';

export type PhoneticsAction = 'prepare' | 'split' | 'furigana';
export type PhoneticsScope = 'line' | 'branch';
export type DictionaryKind = 'japanese' | 'english';

export interface DictionaryAvailability {
  japanese: boolean;
  english: boolean;
}

export interface LineSnapshot {
  branchId: string;
  lineId: string;
  lineIndex: number;
  revision?: Revision;
  text: string;
  tokenTexts: readonly string[];
  tokenIds: readonly string[];
  isTimed: boolean;
  rubyFingerprint: string;
}

export type LanguageSpan = LanguageSegment;

export interface RubyConflict {
  lineId: string;
  lineIndex: number;
  tokenId?: string;
  start: number;
  end: number;
  surface: string;
  existing: string[];
  proposed: string[];
  reason: 'different-ruby' | 'timed-ruby' | 'boundary-loss';
}

export interface EnglishSplitConflict {
  lineId: string;
  lineIndex: number;
  start: number;
  end: number;
  word: string;
  existingParts: string[];
  proposedParts: string[];
  candidates: string[][];
  reason: string;
}

export interface PlannedReadingAmbiguity {
  start: number;
  end: number;
  surface: string;
  preferred: string[];
  candidates: FuriganaReadingCandidate[];
  reason: string;
}

export interface PlannedToken {
  start: number;
  end: number;
  text: string;
  rubySegments?: string[];
  existingRubySegments?: string[];
  rubySource: 'user-dict' | 'kuromoji' | 'kanji-fallback' | 'existing' | 'none';
  protected: boolean;
  boundaryChange: 'unchanged' | 'merged' | 'split';
  conflict?: RubyConflict;
  skipReason?: string;
  englishResult?: EnglishSplitResult;
  /** 词典/语境保留的候选读音拍列表（首选在前，供预览核对与第二部分 CTC 评分共用）。 */
  readingCandidates?: string[][];
  /** 结构化候选读音明细（含首选、备选、来源、说明及备选分词边界）。 */
  readingCandidateDetails?: FuriganaReadingCandidate[];
  /** 是否存在值得用户关注核对的读音歧义。 */
  needsConfirmation?: boolean;
  confirmationReason?: string;
}

export interface EnglishWordStats {
  splitWords: number;
  preservedWords: number;
  pendingWords: number;
}

export interface LinePlanStats {
  contentTokenCount: number;
  rubyBeatCount: number;
  rubyTokenCount: number;
  conflictCount: number;
  changedBoundaries: boolean;
  english: EnglishWordStats;
}

export interface LinePhoneticsPlan {
  snapshot: LineSnapshot;
  action: PhoneticsAction;
  status: 'ready' | 'no-change' | 'skipped-timed' | 'skipped-empty' | 'conflict' | 'estimated';
  estimated: boolean;
  missingDictionaries: DictionaryKind[];
  skipReason?: string;
  tokens: PlannedToken[];
  conflicts: RubyConflict[];
  /** 英文已有人工切点与 CMUdict 建议切点的冲突列表（默认保留原切点，与日语读音冲突完全分离）。 */
  englishConflicts: EnglishSplitConflict[];
  /** 存在实际歧义、建议用户核对的日语读音列表（不机械罗列全部多音字）。 */
  ambiguousReadings: PlannedReadingAmbiguity[];
  pendingConfirmations: string[];
  stats: LinePlanStats;
  resplitSegments?: string[];
  rubyByTokenIndex: Map<number, string[]>;
  timedRubyEdits: Array<{ tokenId: string; segments: string[] }>;
  furiganaPlan?: LineFuriganaPlan;
  languageSpans: LanguageSpan[];
  languageAnalysis: LineLanguageAnalysis;
}

export interface LineDictionaryNeeds {
  needsJapanese: boolean;
  needsEnglish: boolean;
  wantsJapaneseMorphemes: boolean;
  /** 用户自定义词典即可独立产生有效注音（即使未安装 NAIST-jdic）。 */
  hasUserDictionaryRuby?: boolean;
}

export interface LineProtectedRanges {
  /** 禁止触发英文音节切分或重切拆散的区间（已有注音的词元，或已计时整行）。 */
  splitProtectedRanges: Array<{ start: number; end: number }>;
  /** 已计时注音区间（绝对不可覆盖，无需为此请求日语词典）。 */
  timedRubyProtectedRanges: Array<{ start: number; end: number }>;
}

/** 提取单行中受保护的 UTF-16 坐标区间，供语言识别、词典需求判断与预览/执行共用。 */
export function extractLineProtectedRanges(line: EditorLine): LineProtectedRanges {
  const isTimed = lineHasChildTiming(line);
  const splitProtectedRanges: Array<{ start: number; end: number }> = [];
  const timedRubyProtectedRanges: Array<{ start: number; end: number }> = [];
  if (isTimed && line.text.length > 0) {
    splitProtectedRanges.push({ start: 0, end: line.text.length });
  }
  let offset = 0;
  for (const token of line.tokens) {
    const start = offset;
    const end = offset + token.text.length;
    offset = end;
    const ruby = rubyOf(line, token.id);
    if (!ruby) continue;
    const hasSegments = ruby.segments.length > 0;
    const hasTimedRuby = ruby.segments.some((s) => s.time.startUs !== undefined || s.time.endUs !== undefined);
    if (!isTimed && (token.text.length > 1 || hasSegments)) {
      splitProtectedRanges.push({ start, end });
    }
    if (hasTimedRuby) {
      timedRubyProtectedRanges.push({ start, end });
    }
  }
  return { splitProtectedRanges, timedRubyProtectedRanges };
}

function isRangeFullyCovered(
  range: { start: number; end: number },
  covers: ReadonlyArray<{ start: number; end: number }>,
): boolean {
  if (range.end <= range.start || covers.length === 0) return false;
  let cursor = range.start;
  const sorted = [...covers]
    .filter((c) => c.start < range.end && c.end > range.start)
    .sort((a, b) => a.start - b.start);
  for (const c of sorted) {
    if (c.start > cursor) return false;
    cursor = Math.max(cursor, c.end);
    if (cursor >= range.end) return true;
  }
  return cursor >= range.end;
}

export interface PlanLineOptions {
  line: EditorLine;
  lineIndex: number;
  action: PhoneticsAction;
  prefs: TimingPreferences;
  overrides: readonly Language[];
  branchLanguage?: string;
  neighborTexts?: readonly string[];
  userDictionary: readonly UserDictionaryEntry[];
  dictAvailability: DictionaryAvailability;
  furiganaSpans?: readonly FuriganaSpan[];
  morphemeSurfaces?: readonly string[];
  morphemes?: readonly MorphemeBoundaryInfo[];
  englishSplitter?: (word: string, existingParts?: readonly string[], range?: { start: number; end: number }) => string[];
  englishDict?: CmuDict;
  /** 日语读音冲突覆盖开关（向后兼容别名，仅影响日语读音，绝不覆盖英文人工切点）。 */
  overwriteConflicts?: boolean;
  /** 显式允许覆盖未计时的日语读音冲突（与英文切点覆盖完全独立）。 */
  overwriteRubyConflicts?: boolean;
  /** 显式允许覆盖英文已有人工切点（默认 false；未明确授权绝不覆盖英文人工切点）。 */
  overwriteEnglishSplits?: boolean;
  /** 仅允许覆盖集合中明确确认的日语读音冲突（由 rubyConflictKey 生成）；优先级高于 overwriteRubyConflicts，且绝不覆盖已计时注音。 */
  confirmedRubyConflictKeys?: ReadonlySet<string>;
  revision?: Revision;
}

export interface ConflictOverwriteContext {
  kind: 'prepare' | 'furigana';
  scope: PhoneticsScope;
  branchId: string;
  branchLanguage: string;
  revision: Revision;
  targetLineIds: string[];
  /** 首次执行（含已写入非冲突部分）后采集的有效行快照，对应 targetLineIds。 */
  postPassSnapshots: LineSnapshot[];
  /** 确认弹窗实际展示并待用户确认的可替换日语读音冲突集合（不含 timed-ruby）。 */
  confirmedConflicts: RubyConflict[];
  prefsFingerprint: string;
  overridesByLineId: Record<string, readonly Language[]>;
  userDictVersion: string;
  dictAvailability: DictionaryAvailability;
}

export interface LiveConflictValidationState {
  branchId: string;
  branchLanguage: string;
  latestRevision: Revision;
  linesRevision: Revision | undefined;
  lines: readonly EditorLine[];
  prefsFingerprint: string;
  overridesForLine: (branchId: string, lineId: string) => readonly Language[];
  userDictVersion: string;
  dictAvailability: DictionaryAvailability;
}

export interface ConflictValidationResult {
  ok: boolean;
  reason?: string;
}

export function rubyConflictKey(
  conflict: Pick<RubyConflict, 'lineId' | 'start' | 'end' | 'surface' | 'existing' | 'proposed'>,
): string {
  return `${conflict.lineId}\0${conflict.start}\0${conflict.end}\0${conflict.surface}\0${conflict.existing.join('\u001f')}\0${conflict.proposed.join('\u001f')}`;
}

export function phoneticsPrefsFingerprint(prefs: TimingPreferences): string {
  const s = prefs.singing;
  return [
    prefs.groupKana ? '1' : '0',
    prefs.englishSyllables ? '1' : '0',
    s.yoon ? '1' : '0',
    s.small ? '1' : '0',
    s.mark ? '1' : '0',
    s.long ? '1' : '0',
    s.repeat ? '1' : '0',
    s.stop ? '1' : '0',
    s.nasal ? '1' : '0',
  ].join('');
}

export function validateConflictOverwriteContext(
  ctx: ConflictOverwriteContext,
  live: LiveConflictValidationState,
): ConflictValidationResult {
  if (live.branchId !== ctx.branchId) {
    return { ok: false, reason: '当前歌词来源已切换，冲突确认已失效，请重新分析。' };
  }
  if (live.branchLanguage !== ctx.branchLanguage) {
    return { ok: false, reason: '来源语言设置已变化，冲突确认已失效，请重新分析。' };
  }
  if (live.latestRevision !== ctx.revision || live.linesRevision !== ctx.revision) {
    return { ok: false, reason: '歌词或工程内容已变化，冲突确认已失效，请重新分析。' };
  }
  if (live.prefsFingerprint !== ctx.prefsFingerprint) {
    return { ok: false, reason: '切分与注音偏好已变化，冲突确认已失效，请重新分析。' };
  }
  if (live.userDictVersion !== ctx.userDictVersion) {
    return { ok: false, reason: '用户自定义词典已变化，冲突确认已失效，请重新分析。' };
  }
  if (
    live.dictAvailability.japanese !== ctx.dictAvailability.japanese ||
    live.dictAvailability.english !== ctx.dictAvailability.english
  ) {
    return { ok: false, reason: '词典安装状态已变化，冲突确认已失效，请重新分析。' };
  }
  if (ctx.targetLineIds.length === 0 || ctx.confirmedConflicts.length === 0) {
    return { ok: false, reason: '没有可替换的冲突项，请重新分析。' };
  }
  if (ctx.confirmedConflicts.some((c) => c.reason === 'timed-ruby')) {
    return { ok: false, reason: '包含受保护的已计时注音冲突，已中止替换。' };
  }
  const targetSet = new Set(ctx.targetLineIds);
  if (ctx.confirmedConflicts.some((c) => !targetSet.has(c.lineId))) {
    return { ok: false, reason: '冲突项与目标歌词行不匹配，请重新分析。' };
  }
  if (ctx.postPassSnapshots.length !== ctx.targetLineIds.length) {
    return { ok: false, reason: '目标行快照不完整，请重新分析。' };
  }

  const lineById = new Map(live.lines.map((l) => [l.id, l]));
  for (const lineId of ctx.targetLineIds) {
    const expectedOverrides = ctx.overridesByLineId[lineId] ?? [];
    const currentOverrides = live.overridesForLine(ctx.branchId, lineId);
    if (!sameStrings(expectedOverrides, currentOverrides)) {
      return { ok: false, reason: '语言识别覆盖设置已变化，冲突确认已失效，请重新分析。' };
    }
  }
  for (const snap of ctx.postPassSnapshots) {
    const line = lineById.get(snap.lineId);
    if (!snapshotMatchesLine(snap, line, live.latestRevision)) {
      return { ok: false, reason: '目标歌词行、词元、已有读音或计时状态已变化，请重新分析。' };
    }
  }
  return { ok: true };
}

interface ExistingTokenRuby {
  tokenId: string;
  start: number;
  end: number;
  text: string;
  hasRubyEntry: boolean;
  segments: string[];
  hasTimedRuby: boolean;
}

function sameStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a.length === b.length && a.every((item, i) => item === b[i]);
}

function rubyFingerprint(line: EditorLine): string {
  return line.ruby
    .map((r) => `${r.baseTokenId}:${r.segments.map((s) => `${s.text}@${s.time.startUs ?? ''}-${s.time.endUs ?? ''}`).join(',')}`)
    .join('|');
}

export function captureLineSnapshot(line: EditorLine, lineIndex: number, revision?: Revision): LineSnapshot {
  return {
    branchId: line.branchId,
    lineId: line.id,
    lineIndex,
    ...(revision !== undefined ? { revision } : {}),
    text: line.text,
    tokenTexts: line.tokens.map((t) => t.text),
    tokenIds: line.tokens.map((t) => t.id),
    isTimed: lineHasChildTiming(line),
    rubyFingerprint: rubyFingerprint(line),
  };
}

export function snapshotMatchesLine(snapshot: LineSnapshot, line: EditorLine | undefined, currentRevision?: Revision): boolean {
  if (!line) return false;
  if (snapshot.revision !== undefined && currentRevision !== undefined && snapshot.revision !== currentRevision) return false;
  if (line.branchId !== snapshot.branchId || line.id !== snapshot.lineId || line.text !== snapshot.text) return false;
  if (lineHasChildTiming(line) !== snapshot.isTimed) return false;
  if (line.tokens.length !== snapshot.tokenTexts.length) return false;
  for (let i = 0; i < line.tokens.length; i++) {
    if (line.tokens[i]!.id !== snapshot.tokenIds[i] || line.tokens[i]!.text !== snapshot.tokenTexts[i]) return false;
  }
  return rubyFingerprint(line) === snapshot.rubyFingerprint;
}

export function userDictionaryVersion(entries: readonly UserDictionaryEntry[]): string {
  return entries.map((e) => `${e.surface}=${e.segments.join('\u001f')}`).join('\u001e');
}

export function buildJapaneseMaskedText(
  text: string,
  overrides: readonly Language[],
  branchContext = '',
  userDictionary: readonly UserDictionaryEntry[] = [],
  neighborTexts?: readonly string[],
): string {
  return analyzeLineLanguage(text, {
    overrides,
    branchLanguage: branchContext,
    userDictionary,
    ...(neighborTexts ? { neighborTexts } : {}),
  }).maskedText;
}

export function restoreMaskedAnalysis(
  originalText: string,
  maskedText: string,
  analysis: LineFuriganaAnalysis | undefined,
  maskedRanges: readonly MaskedRange[] = [],
): { spans: FuriganaSpan[]; morphemeSurfaces?: string[]; morphemes?: MorphemeBoundaryInfo[] } {
  if (!analysis) return { spans: [] };
  let spans: FuriganaSpan[] = [];
  if (analysis.spans.map((s) => s.surface).join('') === maskedText) {
    let pos = 0;
    spans = analysis.spans.map((span) => {
      const start = pos;
      const end = pos + span.surface.length;
      const surface = originalText.slice(start, end);
      pos = end;
      const masked = maskedRanges.find((r) => r.start < end && r.end > start);
      if (masked && !span.rubySegments?.length) {
        return {
          ...span,
          surface,
          isKanji: containsKanji(surface),
          source: 'none' as const,
          ...(masked.kind === 'ambiguous-language'
            ? { ambiguousLanguage: true }
            : { intentionallySkipped: true }),
          skipReason: masked.reason,
        };
      }
      return { ...span, surface };
    });
  }
  let morphemeSurfaces: string[] | undefined;
  let morphemes: MorphemeBoundaryInfo[] | undefined;
  if (analysis.morphemeSurfaces.join('') === maskedText) {
    let pos = 0;
    morphemeSurfaces = analysis.morphemeSurfaces.map((s) => {
      const surface = originalText.slice(pos, pos + s.length);
      pos += s.length;
      return surface;
    });
    if (analysis.morphemes && analysis.morphemes.length === morphemeSurfaces.length) {
      morphemes = analysis.morphemes.map((m, idx) => ({
        surface_form: morphemeSurfaces![idx]!,
        ...(m.pos ? { pos: m.pos } : {}),
      }));
    }
  }
  return {
    spans,
    ...(morphemeSurfaces ? { morphemeSurfaces } : {}),
    ...(morphemes ? { morphemes } : {}),
  };
}

/** 构造带原文 UTF-16 坐标的语言区间。 */
export function analyzeLanguageSpans(
  text: string,
  overrides: readonly Language[],
  branchContext = '',
  neighborTexts?: readonly string[],
  userDictionary?: readonly UserDictionaryEntry[],
): LanguageSpan[] {
  return analyzeLineLanguage(text, {
    overrides,
    branchLanguage: branchContext,
    ...(neighborTexts ? { neighborTexts } : {}),
    ...(userDictionary ? { userDictionary } : {}),
  }).segments;
}

export function detectLineDictionaryNeeds(
  text: string,
  isTimed: boolean,
  action: PhoneticsAction,
  prefs: TimingPreferences,
  maskedText: string,
  userDictionary: readonly UserDictionaryEntry[],
  languageAnalysis?: LineLanguageAnalysis,
  protectedRanges?: LineProtectedRanges,
): LineDictionaryNeeds {
  const timedRubyCovers = protectedRanges?.timedRubyProtectedRanges ?? [];
  const splitCovers = protectedRanges?.splitProtectedRanges ?? [];
  const hasKana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  const hasEligibleEnglish = languageAnalysis ? languageAnalysis.hasEligibleEnglish : /\p{Script=Latin}{2,}/u.test(text);

  let hasUncoveredJapaneseKanji: boolean;
  let hasUserDictionaryRuby = false;
  if (languageAnalysis) {
    hasUncoveredJapaneseKanji = false;
    for (const seg of languageAnalysis.segments) {
      if (!seg.allowJapaneseRuby) continue;
      if (isRangeFullyCovered(seg, timedRubyCovers)) continue;
      if (seg.isUserDictionary) {
        hasUserDictionaryRuby = true;
        continue;
      }
      if (/[\p{Script=Han}々〆]/u.test(seg.text)) {
        hasUncoveredJapaneseKanji = true;
      }
    }
  } else {
    const parts = partitionByUserDictionary(maskedText, userDictionary);
    hasUserDictionaryRuby = parts.some((p) => !!p.userEntry);
    hasUncoveredJapaneseKanji = parts.some((p) => !p.userEntry && /\p{Script=Han}/u.test(p.text));
  }

  const hasUnprotectedKana =
    hasKana &&
    (splitCovers.length === 0 ||
      !isRangeFullyCovered({ start: 0, end: text.length }, splitCovers));

  const needsEnglish =
    (action === 'split' || action === 'prepare') && !isTimed && prefs.englishSyllables && hasEligibleEnglish;
  const needsJapanese = (action === 'furigana' || action === 'prepare') && hasUncoveredJapaneseKanji;
  const wantsJapaneseMorphemes = (action === 'split' || action === 'prepare') && !isTimed && hasUnprotectedKana;
  const hasUserDictRuby = (action === 'furigana' || action === 'prepare') && hasUserDictionaryRuby;
  return {
    needsJapanese,
    needsEnglish,
    wantsJapaneseMorphemes,
    ...(hasUserDictRuby ? { hasUserDictionaryRuby: true } : {}),
  };
}

function hasReading(span: FuriganaSpan): span is FuriganaSpan & { rubySegments: string[] } {
  return !!span.rubySegments?.length && spanHasRubyBase(span);
}

function positionedSpans(spans: readonly FuriganaSpan[]) {
  let offset = 0;
  return spans.map((span) => {
    const start = offset;
    offset += span.surface.length;
    return { start, end: offset, span };
  });
}

function extractExistingTokens(line: EditorLine): ExistingTokenRuby[] {
  const result: ExistingTokenRuby[] = [];
  let offset = 0;
  for (const token of line.tokens) {
    const start = offset;
    const end = offset + token.text.length;
    offset = end;
    const ruby = rubyOf(line, token.id);
    const segments = ruby?.segments.map((s) => s.text) ?? [];
    const hasTimedRuby = ruby?.segments.some((s) => s.time.startUs !== undefined || s.time.endUs !== undefined) ?? false;
    result.push({
      tokenId: token.id,
      start,
      end,
      text: token.text,
      hasRubyEntry: !!ruby,
      segments,
      hasTimedRuby,
    });
  }
  return result;
}

function classifyBoundaryChange(
  start: number,
  end: number,
  existingTokens: readonly ExistingTokenRuby[],
): 'unchanged' | 'merged' | 'split' {
  if (!existingTokens.length) return 'unchanged';
  const exact = existingTokens.find((t) => t.start === start && t.end === end);
  if (exact) return 'unchanged';
  const overlapping = existingTokens.filter((t) => t.start < end && t.end > start);
  if (overlapping.length > 1) return 'merged';
  if (overlapping.length === 1 && (overlapping[0]!.start < start || overlapping[0]!.end > end)) return 'split';
  return 'unchanged';
}

function synthesizeUserDictSpans(text: string, userDictionary: readonly UserDictionaryEntry[]): FuriganaSpan[] {
  if (!text) return [];
  return partitionByUserDictionary(text, userDictionary).map((part) =>
    part.userEntry
      ? {
          surface: part.text,
          rubySegments: [...part.userEntry.segments],
          isKanji: containsKanji(part.text),
          source: 'user-dict' as const,
        }
      : {
          surface: part.text,
          isKanji: containsKanji(part.text),
          source: 'none' as const,
        },
  );
}

function buildStats(
  tokens: readonly PlannedToken[],
  conflicts: readonly RubyConflict[],
  existingTokenTexts: readonly string[],
  english: EnglishWordStats = { splitWords: 0, preservedWords: 0, pendingWords: 0 },
): LinePlanStats {
  let contentTokenCount = 0;
  let rubyBeatCount = 0;
  let rubyTokenCount = 0;
  for (const tok of tokens) {
    if (tok.text.trim().length > 0) contentTokenCount++;
    if (tok.rubySegments?.length) {
      rubyTokenCount++;
      rubyBeatCount += tok.rubySegments.length;
    }
  }
  const changedBoundaries =
    tokens.length !== existingTokenTexts.length || tokens.some((t, i) => t.text !== existingTokenTexts[i]);
  return {
    contentTokenCount,
    rubyBeatCount,
    rubyTokenCount,
    conflictCount: conflicts.length,
    changedBoundaries,
    english,
  };
}

/**
 * 为单行歌词生成无写入的完整切分/注音规划（预览与批量执行共用）。
 */
export function planLinePhonetics(options: PlanLineOptions): LinePhoneticsPlan {
  const {
    line,
    lineIndex,
    action,
    prefs,
    overrides,
    branchLanguage = '',
    neighborTexts,
    userDictionary,
    dictAvailability,
    morphemeSurfaces,
    morphemes,
    englishSplitter: rawEnglishSplitter,
    englishDict,
    overwriteConflicts = false,
    overwriteRubyConflicts,
    overwriteEnglishSplits = false,
    confirmedRubyConflictKeys,
    revision,
  } = options;

  const allowRubyOverwrite = overwriteRubyConflicts ?? overwriteConflicts;
  const allowEnglishSplitOverwrite = overwriteEnglishSplits === true;

  const canOverwriteRubyConflict = (
    conflict: Pick<RubyConflict, 'lineId' | 'start' | 'end' | 'surface' | 'existing' | 'proposed' | 'reason'>,
  ): boolean => {
    if (conflict.reason === 'timed-ruby') return false;
    if (confirmedRubyConflictKeys) {
      return confirmedRubyConflictKeys.has(rubyConflictKey(conflict));
    }
    return allowRubyOverwrite;
  };

  // 按 UTF-16 区间记录每个英文词实例的分析结果，避免同行重复单词互相覆盖，并让切分后的子词元准确关联所属词的分析结果
  const englishResultsByRange: Array<{ start: number; end: number; result: EnglishSplitResult }> = [];
  const englishConflicts: EnglishSplitConflict[] = [];
  const englishStats: EnglishWordStats = { splitWords: 0, preservedWords: 0, pendingWords: 0 };

  const lookupEnglishResultForToken = (start: number, end: number): EnglishSplitResult | undefined =>
    englishResultsByRange.find((entry) => entry.start <= start && entry.end >= end)?.result;

  const englishSplitter:
    | ((word: string, existingParts?: readonly string[], range?: { start: number; end: number }) => string[])
    | undefined =
    (action === 'split' || action === 'prepare') && prefs.englishSyllables && englishDict
      ? (word, existingParts, range) => {
          const result = analyzeEnglishWord(word, englishDict, {
            ...(existingParts ? { existingParts } : {}),
            overwriteExisting: allowEnglishSplitOverwrite,
          });
          if (range) {
            englishResultsByRange.push({ start: range.start, end: range.end, result });
          }
          if (result.conflict && result.proposedParts && existingParts) {
            englishConflicts.push({
              lineId: line.id,
              lineIndex,
              start: range?.start ?? 0,
              end: range?.end ?? word.length,
              word,
              existingParts: [...existingParts],
              proposedParts: [...result.proposedParts],
              candidates: result.candidates.map((c) => [...c]),
              reason: result.reason,
            });
          }
          if (result.status === 'split') englishStats.splitWords++;
          else if (result.status === 'variant-conflict' || result.conflict) englishStats.pendingWords++;
          else englishStats.preservedWords++;
          return result.parts;
        }
      : action === 'furigana'
        ? undefined
        : rawEnglishSplitter;

  const snapshot = captureLineSnapshot(line, lineIndex, revision);
  const protectedRanges = extractLineProtectedRanges(line);
  const languageAnalysis = analyzeLineLanguage(line.text, {
    overrides,
    branchLanguage,
    ...(neighborTexts ? { neighborTexts } : {}),
    userDictionary,
    protectedRanges: protectedRanges.splitProtectedRanges,
  });
  const languageSpans = languageAnalysis.segments;
  const maskedText = languageAnalysis.maskedText;
  const allowedEnglishRanges = languageSpans
    .filter((s) => s.allowEnglishSplit)
    .map((s) => ({ start: s.start, end: s.end }));
  // 语言切换边界不可跨越
  const hardBoundaries = new Set<number>();
  for (let i = 1; i < languageSpans.length; i++) {
    if (languageSpans[i]!.language !== languageSpans[i - 1]!.language) {
      hardBoundaries.add(languageSpans[i]!.start);
    }
  }
  const needs = detectLineDictionaryNeeds(
    line.text,
    snapshot.isTimed,
    action,
    prefs,
    maskedText,
    userDictionary,
    languageAnalysis,
    protectedRanges,
  );

  const missingDictionaries: DictionaryKind[] = [];
  if (needs.needsJapanese && !dictAvailability.japanese) missingDictionaries.push('japanese');
  if (needs.needsEnglish && !dictAvailability.english) missingDictionaries.push('english');
  const estimated =
    missingDictionaries.length > 0 || (needs.wantsJapaneseMorphemes && !dictAvailability.japanese);

  const existingTokens = extractExistingTokens(line);
  const existingTokenTexts = line.tokens.map((t) => t.text);
  const existingByStart = new Map(existingTokens.map((t) => [t.start, t]));

  const pendingConfirmations: string[] = [];
  if (missingDictionaries.includes('japanese')) pendingConfirmations.push('缺少日语词典 NAIST-jdic，当前为估算预览');
  if (missingDictionaries.includes('english')) pendingConfirmations.push('缺少英文词典 CMUdict，英文暂保持整词');
  if (languageAnalysis.hasAmbiguousHan) pendingConfirmations.push('存在待确认汉字，已跳过自动注音');

  // Empty line
  if (!line.text.trim()) {
    const tokens: PlannedToken[] = existingTokens.map((t) => ({
      start: t.start,
      end: t.end,
      text: t.text,
      ...(t.segments.length ? { rubySegments: t.segments, existingRubySegments: t.segments } : {}),
      rubySource: t.segments.length ? 'existing' : 'none',
      protected: t.hasRubyEntry,
      boundaryChange: 'unchanged',
    }));
    return {
      snapshot,
      action,
      status: 'skipped-empty',
      estimated: false,
      missingDictionaries: [],
      skipReason: '空行已跳过',
      tokens,
      conflicts: [],
      englishConflicts: [],
      ambiguousReadings: [],
      pendingConfirmations: [],
      stats: buildStats(tokens, [], existingTokenTexts),
      rubyByTokenIndex: new Map(),
      timedRubyEdits: [],
      languageSpans,
      languageAnalysis,
    };
  }

  // Action: split only
  if (action === 'split') {
    if (snapshot.isTimed) {
      const tokens: PlannedToken[] = existingTokens.map((t) => ({
        start: t.start,
        end: t.end,
        text: t.text,
        ...(t.segments.length ? { rubySegments: t.segments, existingRubySegments: t.segments } : {}),
        rubySource: t.segments.length ? 'existing' : 'none',
        protected: true,
        boundaryChange: 'unchanged',
        skipReason: '已计时行',
      }));
      return {
        snapshot,
        action,
        status: 'skipped-timed',
        estimated: false,
        missingDictionaries: [],
        skipReason: '已有词元或注音拍时间，仅切分跳过',
        tokens,
        conflicts: [],
        englishConflicts: [],
        ambiguousReadings: [],
        pendingConfirmations: [],
        stats: buildStats(tokens, [], existingTokenTexts),
        rubyByTokenIndex: new Map(),
        timedRubyEdits: [],
        languageSpans,
        languageAnalysis,
      };
    }

    const preserveRanges = existingTokens
      .filter((t) => t.hasRubyEntry && (t.text.length > 1 || t.segments.length > 0))
      .map((t) => ({ start: t.start, end: t.end }));

    const nextSegments = singingSegments(line.text, prefs, existingTokenTexts, englishSplitter, {
      ...(morphemeSurfaces ? { morphemeSurfaces } : {}),
      ...(morphemes ? { morphemes } : {}),
      preserveRanges,
      allowedEnglishRanges,
      hardBoundaries,
    });
    const finalSegments = validSegments(line.text, nextSegments) ? nextSegments : existingTokenTexts.length ? existingTokenTexts : [line.text];

    let offset = 0;
    const tokens: PlannedToken[] = finalSegments.map((seg) => {
      const start = offset;
      const end = offset + seg.length;
      offset = end;
      const matched = existingByStart.get(start);
      const exactExisting = matched && matched.end === end ? matched : undefined;
      const hasRuby = !!exactExisting?.segments.length;
      const engRes = lookupEnglishResultForToken(start, end);
      return {
        start,
        end,
        text: seg,
        ...(hasRuby ? { rubySegments: exactExisting!.segments, existingRubySegments: exactExisting!.segments } : {}),
        rubySource: hasRuby ? 'existing' : 'none',
        protected: !!exactExisting?.hasRubyEntry || !!engRes?.conflict,
        boundaryChange: classifyBoundaryChange(start, end, existingTokens),
        ...(engRes ? { englishResult: engRes, ...(engRes.status !== 'split' ? { skipReason: engRes.reason } : {}) } : {}),
      };
    });

    if (englishStats.pendingWords > 0) {
      pendingConfirmations.push(`英文存在 ${englishStats.pendingWords} 处待确认切点（变体或已有切点冲突）`);
    }
    const stats = buildStats(tokens, [], existingTokenTexts, englishStats);
    const resplitSegments = stats.changedBoundaries ? finalSegments : undefined;
    return {
      snapshot,
      action,
      status: estimated ? 'estimated' : resplitSegments ? 'ready' : 'no-change',
      estimated,
      missingDictionaries,
      tokens,
      conflicts: [],
      englishConflicts,
      ambiguousReadings: [],
      pendingConfirmations,
      stats,
      ...(resplitSegments ? { resplitSegments } : {}),
      rubyByTokenIndex: new Map(),
      timedRubyEdits: [],
      languageSpans,
      languageAnalysis,
    };
  }

  // Effective spans for 'furigana' and 'prepare'
  const effectiveSpans: readonly FuriganaSpan[] =
    options.furiganaSpans && options.furiganaSpans.map((s) => s.surface).join('') === line.text
      ? options.furiganaSpans
      : synthesizeUserDictSpans(line.text, userDictionary);
  const spanRanges = positionedSpans(effectiveSpans);

  // Timed line path (shared by 'furigana' and 'prepare'): never resplit, never touch timed rubies.
  if (snapshot.isTimed) {
    const byStart = new Map(spanRanges.map((r) => [r.start, r]));
    const conflicts: RubyConflict[] = [];
    const ambiguousReadings: PlannedReadingAmbiguity[] = [];
    const timedRubyEdits: Array<{ tokenId: string; segments: string[] }> = [];
    const tokens: PlannedToken[] = [];

    for (const existing of existingTokens) {
      let cursor = existing.start;
      const proposed: string[] = [];
      let proposedSource: PlannedToken['rubySource'] = 'none';
      const matchedSpans: FuriganaSpan[] = [];
      while (cursor < existing.end) {
        const range = byStart.get(cursor);
        if (!range || range.end <= cursor || range.end > existing.end || !hasReading(range.span)) break;
        proposed.push(...range.span.rubySegments);
        proposedSource = range.span.source;
        matchedSpans.push(range.span);
        cursor = range.end;
      }
      const singleSpan = matchedSpans.length === 1 ? matchedSpans[0] : undefined;
      const candProps = singleSpan?.readingCandidates?.length
        ? {
            readingCandidates: singleSpan.readingCandidates.map((c) => [...c]),
            ...(singleSpan.readingCandidateDetails
              ? { readingCandidateDetails: singleSpan.readingCandidateDetails.map((d) => ({ ...d, segments: [...d.segments] })) }
              : {}),
            ...(singleSpan.needsConfirmation ? { needsConfirmation: true } : {}),
            ...(singleSpan.confirmationReason ? { confirmationReason: singleSpan.confirmationReason } : {}),
          }
        : {};

      const fullMatch = cursor === existing.end && proposed.length > 0;
      if (!fullMatch) {
        tokens.push({
          start: existing.start,
          end: existing.end,
          text: existing.text,
          ...(existing.segments.length
            ? { rubySegments: existing.segments, existingRubySegments: existing.segments }
            : {}),
          rubySource: existing.segments.length ? 'existing' : 'none',
          protected: true,
          boundaryChange: 'unchanged',
        });
        continue;
      }

      if (sameStrings(existing.segments, proposed)) {
        tokens.push({
          start: existing.start,
          end: existing.end,
          text: existing.text,
          rubySegments: existing.segments,
          existingRubySegments: existing.segments,
          rubySource: 'existing',
          protected: true,
          boundaryChange: 'unchanged',
        });
        continue;
      }

      if (existing.hasTimedRuby) {
        const conflict: RubyConflict = {
          lineId: line.id,
          lineIndex,
          tokenId: existing.tokenId,
          start: existing.start,
          end: existing.end,
          surface: existing.text,
          existing: existing.segments,
          proposed,
          reason: 'timed-ruby',
        };
        conflicts.push(conflict);
        tokens.push({
          start: existing.start,
          end: existing.end,
          text: existing.text,
          rubySegments: existing.segments,
          existingRubySegments: existing.segments,
          rubySource: 'existing',
          protected: true,
          boundaryChange: 'unchanged',
          conflict,
          skipReason: '已有注音时间，保持原读音',
        });
        continue;
      }

      if (existing.segments.length > 0) {
        const conflict: RubyConflict = {
          lineId: line.id,
          lineIndex,
          tokenId: existing.tokenId,
          start: existing.start,
          end: existing.end,
          surface: existing.text,
          existing: existing.segments,
          proposed,
          reason: 'different-ruby',
        };
        if (!canOverwriteRubyConflict(conflict)) {
          conflicts.push(conflict);
          tokens.push({
            start: existing.start,
            end: existing.end,
            text: existing.text,
            rubySegments: existing.segments,
            existingRubySegments: existing.segments,
            rubySource: 'existing',
            protected: true,
            boundaryChange: 'unchanged',
            conflict,
            skipReason: '已有不同读音，默认保留',
          });
          continue;
        }
      }

      timedRubyEdits.push({ tokenId: existing.tokenId, segments: proposed });
      if (singleSpan?.needsConfirmation && singleSpan.readingCandidateDetails && singleSpan.readingCandidateDetails.length > 1) {
        ambiguousReadings.push({
          start: existing.start,
          end: existing.end,
          surface: existing.text,
          preferred: proposed,
          candidates: singleSpan.readingCandidateDetails.map((d) => ({ ...d, segments: [...d.segments] })),
          reason: singleSpan.confirmationReason ?? '存在备选读音',
        });
      }
      tokens.push({
        start: existing.start,
        end: existing.end,
        text: existing.text,
        rubySegments: proposed,
        ...(existing.segments.length ? { existingRubySegments: existing.segments } : {}),
        rubySource: proposedSource,
        protected: true,
        boundaryChange: 'unchanged',
        ...candProps,
      });
    }

    if (conflicts.length) {
      pendingConfirmations.push(`存在 ${conflicts.length} 处已有读音冲突（默认保留）`);
    }
    if (ambiguousReadings.length) {
      pendingConfirmations.push(`存在 ${ambiguousReadings.length} 处待核对日语读音歧义`);
    }
    const stats = buildStats(tokens, conflicts, existingTokenTexts);
    return {
      snapshot,
      action,
      status: estimated
        ? 'estimated'
        : timedRubyEdits.length > 0
          ? 'ready'
          : conflicts.length > 0
            ? 'conflict'
            : 'no-change',
      estimated,
      missingDictionaries,
      ...(timedRubyEdits.length === 0 && conflicts.length === 0 ? { skipReason: '已计时行无可补注词元' } : {}),
      tokens,
      conflicts,
      englishConflicts: [],
      ambiguousReadings,
      pendingConfirmations,
      stats,
      rubyByTokenIndex: new Map(),
      timedRubyEdits,
      languageSpans,
      languageAnalysis,
    };
  }

  // Untimed line: evaluate conflicts against existing rubies first so both 'furigana' and 'prepare'
  // protect timed/conflicting rubies and never break mount points of preserved rubies.
  const conflicts: RubyConflict[] = [];
  const conflictByStart = new Map<number, RubyConflict>();
  const protectedExisting = new Map<number, ExistingTokenRuby>();
  const acceptedSpans = new Map<number, { start: number; end: number; span: FuriganaSpan & { rubySegments: string[] } }>();

  // First, always protect timed existing rubies
  for (const ex of existingTokens) {
    if (ex.hasTimedRuby) protectedExisting.set(ex.start, ex);
  }

  for (const range of spanRanges) {
    if (!hasReading(range.span)) continue;
    const overlappingRubied = existingTokens.filter(
      (ex) => ex.segments.length > 0 && ex.start < range.end && ex.end > range.start,
    );

    if (overlappingRubied.length === 0) {
      acceptedSpans.set(range.start, { start: range.start, end: range.end, span: range.span });
      continue;
    }

    const exact = overlappingRubied.length === 1 && overlappingRubied[0]!.start === range.start && overlappingRubied[0]!.end === range.end
      ? overlappingRubied[0]!
      : undefined;

    if (exact) {
      if (sameStrings(exact.segments, range.span.rubySegments)) {
        acceptedSpans.set(range.start, { start: range.start, end: range.end, span: range.span });
      } else if (exact.hasTimedRuby) {
        const conflict: RubyConflict = {
          lineId: line.id,
          lineIndex,
          tokenId: exact.tokenId,
          start: exact.start,
          end: exact.end,
          surface: exact.text,
          existing: exact.segments,
          proposed: range.span.rubySegments,
          reason: 'timed-ruby',
        };
        conflicts.push(conflict);
        conflictByStart.set(exact.start, conflict);
        protectedExisting.set(exact.start, exact);
      } else {
        const conflict: RubyConflict = {
          lineId: line.id,
          lineIndex,
          tokenId: exact.tokenId,
          start: exact.start,
          end: exact.end,
          surface: exact.text,
          existing: exact.segments,
          proposed: range.span.rubySegments,
          reason: 'different-ruby',
        };
        if (!canOverwriteRubyConflict(conflict)) {
          conflicts.push(conflict);
          conflictByStart.set(exact.start, conflict);
          protectedExisting.set(exact.start, exact);
        } else {
          acceptedSpans.set(range.start, { start: range.start, end: range.end, span: range.span });
        }
      }
      continue;
    }

    // Partial overlap with existing rubied token(s): changing boundaries would detach existing ruby!
    const rangeRuby = range.span.rubySegments;
    const hasTimedOverlap = overlappingRubied.some((ex) => ex.hasTimedRuby);
    const overlapConflicts: RubyConflict[] = overlappingRubied.map((ex) => {
      const aggregatedProposed: string[] = [];
      for (const r of spanRanges) {
        if (hasReading(r.span) && r.start < ex.end && r.end > ex.start) {
          aggregatedProposed.push(...r.span.rubySegments);
        }
      }
      return {
        lineId: line.id,
        lineIndex,
        tokenId: ex.tokenId,
        start: ex.start,
        end: ex.end,
        surface: ex.text,
        existing: ex.segments,
        proposed: aggregatedProposed.length > 0 ? aggregatedProposed : rangeRuby,
        reason: ex.hasTimedRuby ? 'timed-ruby' : 'boundary-loss',
      };
    });
    const allConfirmed = !hasTimedOverlap && overlapConflicts.every((c) => canOverwriteRubyConflict(c));
    if (!allConfirmed) {
      for (let oi = 0; oi < overlappingRubied.length; oi++) {
        const ex = overlappingRubied[oi]!;
        const conflict = overlapConflicts[oi]!;
        protectedExisting.set(ex.start, ex);
        if (!conflictByStart.has(ex.start)) {
          conflicts.push(conflict);
          conflictByStart.set(ex.start, conflict);
        }
      }
      continue;
    }

    acceptedSpans.set(range.start, { start: range.start, end: range.end, span: range.span });
  }

  // Also protect any untouched existing rubied token so resplit never detaches its mount point.
  for (const ex of existingTokens) {
    if (!ex.hasRubyEntry || (!ex.segments.length && ex.text.length <= 1)) continue;
    const coveredByAccepted = [...acceptedSpans.values()].some((a) => a.start < ex.end && a.end > ex.start);
    if (!coveredByAccepted) {
      protectedExisting.set(ex.start, ex);
    }
  }

  let tokenTexts: string[];
  if (action === 'furigana') {
    const cuts = new Set<number>([0, line.text.length]);
    let pos = 0;
    let tokensAlignText = true;
    for (const token of line.tokens) {
      if (!line.text.startsWith(token.text, pos)) {
        tokensAlignText = false;
        break;
      }
      pos += token.text.length;
      cuts.add(pos);
    }
    if (!tokensAlignText || pos !== line.text.length) {
      cuts.clear();
      cuts.add(0).add(line.text.length);
    }
    for (const { start, end } of acceptedSpans.values()) {
      for (let p = start + 1; p < end; p++) cuts.delete(p);
      cuts.add(start).add(end);
    }
    // Re-assert protected existing boundaries
    for (const ex of protectedExisting.values()) {
      for (let p = ex.start + 1; p < ex.end; p++) cuts.delete(p);
      cuts.add(ex.start).add(ex.end);
    }
    const sortedCuts = [...cuts].sort((a, b) => a - b);
    tokenTexts = [];
    for (let i = 1; i < sortedCuts.length; i++) {
      tokenTexts.push(line.text.slice(sortedCuts[i - 1]!, sortedCuts[i]!));
    }
    if (!validSegments(line.text, tokenTexts)) {
      tokenTexts = existingTokenTexts.length ? [...existingTokenTexts] : [line.text];
    }
  } else {
    // action === 'prepare'
    const preserveRanges: Array<{ start: number; end: number }> = [];
    for (const { start, end } of acceptedSpans.values()) preserveRanges.push({ start, end });
    for (const ex of protectedExisting.values()) preserveRanges.push({ start: ex.start, end: ex.end });
    const computed = singingSegments(line.text, prefs, existingTokenTexts, englishSplitter, {
      preserveRanges,
      ...(morphemeSurfaces ? { morphemeSurfaces } : {}),
      ...(morphemes ? { morphemes } : {}),
      allowedEnglishRanges,
      hardBoundaries,
    });
    tokenTexts = validSegments(line.text, computed)
      ? computed
      : existingTokenTexts.length
        ? [...existingTokenTexts]
        : [line.text];
  }

  // Assemble PlannedToken[] and rubyByTokenIndex (note: rubyByTokenIndex contains rubies that should
  // exist on the resulting tokens, including preserved existing rubies if resplit happens, so
  // buildFuriganaRubyEdits can restore preserved rubies if the line is resplit!)
  const rubyByTokenIndex = new Map<number, string[]>();
  const tokens: PlannedToken[] = [];
  const ambiguousReadings: PlannedReadingAmbiguity[] = [];
  let offset = 0;
  let hasNewOrChangedRuby = false;

  for (const [idx, text] of tokenTexts.entries()) {
    const start = offset;
    const end = offset + text.length;
    offset = end;

    const accepted = acceptedSpans.get(start);
    const preserved = protectedExisting.get(start);
    const exactExisting = existingByStart.get(start);
    const matchedExisting = exactExisting && exactExisting.end === end ? exactExisting : undefined;
    const conflict = conflictByStart.get(start);
    const boundaryChange = classifyBoundaryChange(start, end, existingTokens);

    if (preserved && preserved.end === end) {
      if (preserved.segments.length > 0) {
        rubyByTokenIndex.set(idx, [...preserved.segments]);
      }
      tokens.push({
        start,
        end,
        text,
        ...(preserved.segments.length
          ? { rubySegments: [...preserved.segments], existingRubySegments: [...preserved.segments] }
          : {}),
        rubySource: preserved.segments.length ? 'existing' : 'none',
        protected: true,
        boundaryChange,
        ...(conflict ? { conflict } : {}),
        ...(conflict ? { skipReason: conflict.reason === 'timed-ruby' ? '已有注音时间，保持原读音' : '已有不同读音，默认保留' } : {}),
      });
    } else if (accepted && accepted.end === end) {
      rubyByTokenIndex.set(idx, [...accepted.span.rubySegments]);
      if (!matchedExisting || !sameStrings(matchedExisting.segments, accepted.span.rubySegments)) {
        hasNewOrChangedRuby = true;
      }
      const candDetails = accepted.span.readingCandidateDetails?.map((d) => ({ ...d, segments: [...d.segments] }));
      const candSegments = accepted.span.readingCandidates?.map((c) => [...c]);
      if (accepted.span.needsConfirmation && candDetails && candDetails.length > 1) {
        ambiguousReadings.push({
          start,
          end,
          surface: text,
          preferred: [...accepted.span.rubySegments],
          candidates: candDetails,
          reason: accepted.span.confirmationReason ?? '存在备选读音',
        });
      }
      tokens.push({
        start,
        end,
        text,
        rubySegments: [...accepted.span.rubySegments],
        ...(matchedExisting?.segments.length ? { existingRubySegments: [...matchedExisting.segments] } : {}),
        rubySource: accepted.span.source,
        protected: false,
        boundaryChange,
        ...(candSegments?.length ? { readingCandidates: candSegments } : {}),
        ...(candDetails?.length ? { readingCandidateDetails: candDetails } : {}),
        ...(accepted.span.needsConfirmation ? { needsConfirmation: true } : {}),
        ...(accepted.span.confirmationReason ? { confirmationReason: accepted.span.confirmationReason } : {}),
      });
    } else {
      const engRes = lookupEnglishResultForToken(start, end);
      tokens.push({
        start,
        end,
        text,
        ...(matchedExisting?.segments.length
          ? { rubySegments: [...matchedExisting.segments], existingRubySegments: [...matchedExisting.segments] }
          : {}),
        rubySource: matchedExisting?.segments.length ? 'existing' : 'none',
        protected: !!engRes?.conflict,
        boundaryChange,
        ...(engRes ? { englishResult: engRes, ...(engRes.status !== 'split' ? { skipReason: engRes.reason } : {}) } : {}),
      });
    }
  }

  if (conflicts.length) {
    pendingConfirmations.push(`存在 ${conflicts.length} 处已有读音冲突（默认保留）`);
  }
  if (ambiguousReadings.length) {
    pendingConfirmations.push(`存在 ${ambiguousReadings.length} 处待核对日语读音歧义`);
  }
  if (englishStats.pendingWords > 0) {
    pendingConfirmations.push(`英文存在 ${englishStats.pendingWords} 处待确认切点（变体或已有切点冲突）`);
  }

  const stats = buildStats(tokens, conflicts, existingTokenTexts, englishStats);
  const resplitSegments = stats.changedBoundaries ? tokenTexts : undefined;
  const furiganaPlan: LineFuriganaPlan | undefined =
    resplitSegments || hasNewOrChangedRuby ? { tokenTexts, rubyByTokenIndex } : undefined;

  return {
    snapshot,
    action,
    status: estimated
      ? 'estimated'
      : furiganaPlan
        ? 'ready'
        : conflicts.length > 0
          ? 'conflict'
          : 'no-change',
    estimated,
    missingDictionaries,
    tokens,
    conflicts,
    englishConflicts,
    ambiguousReadings,
    pendingConfirmations,
    stats,
    ...(resplitSegments ? { resplitSegments } : {}),
    rubyByTokenIndex,
    timedRubyEdits: [],
    ...(furiganaPlan ? { furiganaPlan } : {}),
    languageSpans,
    languageAnalysis,
  };
}
