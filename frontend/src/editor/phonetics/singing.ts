import { graphemes } from '../model/token-segments';
import { rubyOf } from '../model/ruby-segments';
import { analyzeLineLanguage, type Language } from './language';
import { splitJapaneseMora } from './mora-splitter';
import type { TimingPreferences } from './timing-preferences';
import type { EditorSession, CommandOptions } from '../session/editor-session';
import type { Revision, ProjectEditCommand } from '../../protocol';
import { lineHasChildTiming } from '../lyrics/timing-keymap';
import type { EditorLine } from '../model/lyrics';

export type { Language } from './language';

export interface AnalysisRunOptions {
  /** 显式绑定目标行 ID 列表（用于冲突确认等已锁定目标的场景，忽略当前 selection）。 */
  targetLineIds?: readonly string[];
  /** 校验预期来源 ID；与当前 session.state.branchId 不一致时立即中止。 */
  expectedBranchId?: string;
  /** 校验预期工程修订号；与当前 session.latestRevision / state.linesRevision 不一致时立即中止。 */
  expectedRevision?: Revision;
  /** 仅在首批真正发送前检查预览输入，后续批次沿用本次操作的修订链。 */
  canStart?: () => boolean;
}

export class AnalysisRun {
  readonly branch: string;
  private rev: Revision;
  private canStart: (() => boolean) | undefined;
  readonly lines: EditorLine[];
  readonly timedLines: EditorLine[];
  readonly allLines: EditorLine[];
  readonly skipped: number;

  constructor(readonly session: EditorSession, scope: 'line' | 'branch', options?: AnalysisRunOptions) {
    const state = session.state;
    this.branch = state.branchId;
    this.rev = session.latestRevision;
    this.canStart = options?.canStart;
    if (options?.expectedBranchId && options.expectedBranchId !== state.branchId) {
      throw new Error('目标来源已切换，请重新分析。');
    }
    if (
      options?.expectedRevision !== undefined &&
      (this.rev !== options.expectedRevision || state.linesRevision !== options.expectedRevision)
    ) {
      throw new Error('分析期间工程已变化，请重新分析。');
    }
    let selected: EditorLine[];
    if (options?.targetLineIds) {
      const targetSet = new Set(options.targetLineIds);
      selected = state.lines.filter((l) => targetSet.has(l.id) && l.text.trim());
    } else {
      selected = state.lines.filter(l => (scope === 'branch' || l.id === state.selection?.lineId) && l.text.trim());
    }
    this.allLines = selected;
    this.lines = [];
    this.timedLines = [];
    for (const line of selected) (lineHasChildTiming(line) ? this.timedLines : this.lines).push(line);
    this.skipped = this.timedLines.length;
  }

  get revision(): Revision {
    return this.rev;
  }

  current() {
    const { state, latestRevision } = this.session;
    return state.branchId === this.branch && this.rev === latestRevision && state.linesRevision === this.rev;
  }

  async write(edits: ProjectEditCommand[], batchSize?: number) {
    if (!edits.length) return 0;
    if (!this.current()) throw new Error('分析期间工程已变化，请重新分析。');
    const options: CommandOptions = {
      guard: rev => this.session.state.branchId === this.branch && rev === this.rev && (this.canStart?.() ?? true),
      onReceipt: res => {
        this.canStart = undefined;
        if (res.previousRevision === this.rev) this.rev = res.projectRevision;
      },
    };
    const { applied } = await this.session.applyEdits(edits, { ...options, ...(batchSize ? { batchSize } : {}) });
    await this.session.refresh();
    return applied;
  }

  split(
    prefs: TimingPreferences,
    english?: (word: string, existingParts?: readonly string[], range?: { start: number; end: number }) => string[],
    morphemesByLineId?: ReadonlyMap<string, readonly string[]>,
  ) {
    const edits: ProjectEditCommand[] = [];
    for (const line of this.lines) {
      const existing = line.tokens.map(t => t.text);
      let offset = 0;
      const preserveRanges = line.tokens.flatMap(t => {
        const start = offset;
        offset += t.text.length;
        return t.text.length > 1 && rubyOf(line, t.id) ? [{ start, end: offset }] : [];
      });
      const morphemeSurfaces = morphemesByLineId?.get(line.id);
      const segments = singingSegments(line.text, prefs, existing, english, { ...(morphemeSurfaces && { morphemeSurfaces }), preserveRanges });
      if (!validSegments(line.text, segments) || (existing.length === segments.length && existing.every((s,i) => segments[i] === s))) continue;
      edits.push({ type: 'lyrics.resplitLine', target: { branchId: this.branch, lineId: line.id }, segments, estimateTimes: false });
    }
    return edits;
  }
}

export function languageFor(text: string, overrides: Language[], context = ''): Language {
  const analysis = analyzeLineLanguage(text, { overrides, branchLanguage: context });
  const { kind, languages } = analysis.summary;
  if (kind === 'ja' || kind === 'zh' || kind === 'en') return kind;
  if (kind === 'mixed') return languages.includes('ja') ? 'ja' : languages[0] ?? 'auto';
  return 'auto';
}

/** 非日语汉字段等长遮盖；Worker 的建议随后按原文区间取回，不把占位符写入工程。 */
export function readingText(text: string, overrides: Language[], context = '') {
  return analyzeLineLanguage(text, { overrides, branchLanguage: context }).maskedText;
}

export function validSegments(text: string, parts: string[]) {
  if (!parts.length || parts.join('') !== text) return false;
  const ends = new Set<number>();
  let pos = 0;
  for (const g of graphemes(text)) ends.add(pos += g.length);
  pos = 0;
  return parts.every(part => part.length > 0 && ends.has(pos += part.length));
}

const kana = /^[\p{Script=Hiragana}\p{Script=Katakana}ーｰ]/u;
const latin = /^\p{Script=Latin}/u;

export interface MorphemeBoundaryInfo {
  surface_form: string;
  pos?: string;
}

export interface SingingSplitOptions {
  morphemeSurfaces?: readonly string[];
  /** 可选词素词性列表（用于区分可合拍的动词意志形边界与不可跨越的硬词界）。 */
  morphemes?: readonly MorphemeBoundaryInfo[];
  preserveRanges?: ReadonlyArray<{ start: number; end: number }>;
  /** 仅在这些 UTF-16 区间内允许对拉丁词执行英文音节切分（缺省时允许全部拉丁词，兼容独立调用）。 */
  allowedEnglishRanges?: ReadonlyArray<{ start: number; end: number }>;
  /** 不可跨越的硬边界 UTF-16 偏移（例如语言切换点）。 */
  hardBoundaries?: ReadonlySet<number>;
}

const VOLITIONAL_STEM_TAIL_RE = /[\p{Script=Han}\p{Script=Hiragana}][おこそとのほもよろごぞどぼぽ]$/u;

function isMergeableMorphemeBoundary(
  prevSurface: string,
  nextSurface: string,
  prevPos?: string,
  nextPos?: string,
): boolean {
  // 动词意志形：如 行こ + う、見よ + う、書こ + う、話そ + う、遊ぼ + う、食べよ + う
  if (nextSurface !== 'う') return false;
  if (prevPos && nextPos) {
    return prevPos === '動詞' && nextPos === '助動詞' && VOLITIONAL_STEM_TAIL_RE.test(prevSurface);
  }
  // 无词性元数据时仅对「汉字词干 + オ段送假名 + 独立 う」放行，证据不足一律保留原词界
  return /\p{Script=Han}/u.test(prevSurface) && VOLITIONAL_STEM_TAIL_RE.test(prevSurface);
}

function buildHardMorphemeEnds(
  text: string,
  surfaces?: readonly string[],
  morphemes?: readonly MorphemeBoundaryInfo[],
): Set<number> | undefined {
  const list: readonly MorphemeBoundaryInfo[] | undefined =
    morphemes && morphemes.map((m) => m.surface_form).join('') === text
      ? morphemes
      : surfaces && surfaces.join('') === text
        ? surfaces.map((surface_form) => ({ surface_form }))
        : undefined;
  if (!list) return undefined;

  const hard = new Set<number>();
  let offset = 0;
  for (let i = 0; i < list.length; i++) {
    const cur = list[i]!;
    offset += cur.surface_form.length;
    const next = list[i + 1];
    if (next && isMergeableMorphemeBoundary(cur.surface_form, next.surface_form, cur.pos, next.pos)) {
      continue;
    }
    hard.add(offset);
  }
  return hard;
}

function endOffsets(parts: readonly string[]) {
  let offset = 0;
  return new Set(parts.map(part => offset += part.length));
}

function existingPartsInRange(
  text: string,
  existing: readonly string[],
  start: number,
  end: number,
): string[] | undefined {
  if (!existing.length) return undefined;
  let pos = 0;
  const parts: string[] = [];
  for (const tok of existing) {
    const tokStart = pos;
    const tokEnd = pos + tok.length;
    pos = tokEnd;
    if (tokEnd <= start) continue;
    if (tokStart >= end) break;
    if (tokStart < start || tokEnd > end) return undefined;
    parts.push(tok);
  }
  // 过滤纯逐字默认切分（如新导入 LRC 的 ['Y','e','a','h'] / ['b','e','a','u','t','i','f','u','l']），
  // 仅当至少存在一个多字符分块（如 ['to','night'] / ['a','gain']）时视为人工或既有音节切点
  const hasMeaningfulChunk = parts.some((p) => graphemes(p).length > 1);
  return parts.length > 1 && hasMeaningfulChunk && parts.join('') === text.slice(start, end) ? parts : undefined;
}

/** 只改写演唱相关的区间，其他文字保留原有切点。 */
export function singingSegments(
  text: string,
  prefs: TimingPreferences,
  existing: string[] = [],
  english?: (word: string, existingParts?: readonly string[], range?: { start: number; end: number }) => string[],
  options?: SingingSplitOptions,
) {
  const chars = graphemes(text);
  const ends = endOffsets(existing);
  const morphemeEnds = buildHardMorphemeEnds(text, options?.morphemeSurfaces, options?.morphemes);
  const hardBoundaries = options?.hardBoundaries;
  const isHardCut = (offset: number) =>
    !!morphemeEnds?.has(offset) || !!hardBoundaries?.has(offset);
  const offsets = [0];
  for (const ch of chars) offsets.push(offsets.at(-1)! + ch.length);
  const preserved = new Map<number, number>();
  if (options?.preserveRanges?.length) {
    const indices = new Map(offsets.map((offset, i) => [offset, i]));
    let previousEnd = 0;
    for (const { start, end } of [...options.preserveRanges].sort((a,b) => a.start - b.start)) {
      if (start < previousEnd || end <= start || !indices.has(start) || !indices.has(end)) continue;
      preserved.set(indices.get(start)!, indices.get(end)!);
      previousEnd = end;
    }
  }
  const parts: string[] = [];
  for (let i = 0; i < chars.length;) {
    const protectedEnd = preserved.get(i);
    if (protectedEnd !== undefined) {
      parts.push(text.slice(offsets[i], offsets[protectedEnd]));
      i = protectedEnd;
      continue;
    }
    const ch = chars[i]!;
    let end = i + 1;
    if (kana.test(ch)) {
      while (end < chars.length && !preserved.has(end) && !isHardCut(offsets[end]!) && kana.test(chars[end]!)) end++;
      const run = chars.slice(i, end);
      parts.push(...(prefs.groupKana ? splitJapaneseMora(run.join(''), { singing: prefs.singing }) : run));
    } else if (latin.test(ch)) {
      while (
        end < chars.length &&
        !preserved.has(end) &&
        !hardBoundaries?.has(offsets[end]!) &&
        (latin.test(chars[end]!) || (/[’'＇]/u.test(chars[end]!) && latin.test(chars[end + 1] ?? '')))
      ) end++;
      const word = chars.slice(i, end).join('');
      const wordStart = offsets[i]!;
      const wordEnd = offsets[end]!;
      const existingWordParts = existingPartsInRange(text, existing, wordStart, wordEnd);
      const englishAllowed =
        !options?.allowedEnglishRanges ||
        options.allowedEnglishRanges.some((r) => r.start <= wordStart && r.end >= wordEnd);
      if (englishAllowed && english) {
        const split = english(word, existingWordParts, { start: wordStart, end: wordEnd });
        // 若词典无法拆分（返回整词）但用户已有非平凡词内切点，保留已有切点不合并回去
        if (split.length <= 1 && existingWordParts) {
          parts.push(...existingWordParts);
        } else {
          parts.push(...split);
        }
      } else {
        parts.push(...(existingWordParts ?? [word]));
      }
    } else {
      if (!/^[\p{Script=Han}\p{P}\s]/u.test(ch)) {
        while (end < chars.length && !preserved.has(end) && !ends.has(offsets[end]!) && !kana.test(chars[end]!) && !latin.test(chars[end]!)
          && !/^[\p{Script=Han}\p{P}\s]/u.test(chars[end]!)) end++;
      }
      parts.push(chars.slice(i, end).join(''));
    }
    i = end;
  }
  return parts;
}
