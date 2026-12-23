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

export class AnalysisRun {
  readonly branch: string;
  private rev: Revision;
  readonly lines: EditorLine[];
  readonly timedLines: EditorLine[];
  readonly allLines: EditorLine[];
  readonly skipped: number;

  constructor(readonly session: EditorSession, scope: 'line' | 'branch') {
    const state = session.state;
    this.branch = state.branchId;
    this.rev = session.latestRevision;
    const selected = state.lines.filter(l => (scope === 'branch' || l.id === state.selection?.lineId) && l.text.trim());
    this.allLines = selected;
    this.lines = [];
    this.timedLines = [];
    for (const line of selected) (lineHasChildTiming(line) ? this.timedLines : this.lines).push(line);
    this.skipped = this.timedLines.length;
  }

  current() {
    const { state, latestRevision } = this.session;
    return state.branchId === this.branch && this.rev === latestRevision && state.linesRevision === this.rev;
  }

  async write(edits: ProjectEditCommand[], batchSize?: number) {
    if (!edits.length) return 0;
    if (!this.current()) throw new Error('分析期间工程已变化，请重新分析。');
    const options: CommandOptions = {
      guard: rev => this.session.state.branchId === this.branch && rev === this.rev,
      onReceipt: res => { if (res.previousRevision === this.rev) this.rev = res.projectRevision; },
    };
    const { applied } = await this.session.applyEdits(edits, { ...options, ...(batchSize ? { batchSize } : {}) });
    await this.session.refresh();
    return applied;
  }

  split(
    prefs: TimingPreferences,
    english?: (word: string, existingParts?: readonly string[]) => string[],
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

export interface SingingSplitOptions {
  morphemeSurfaces?: readonly string[];
  preserveRanges?: ReadonlyArray<{ start: number; end: number }>;
  /** 仅在这些 UTF-16 区间内允许对拉丁词执行英文音节切分（缺省时允许全部拉丁词，兼容独立调用）。 */
  allowedEnglishRanges?: ReadonlyArray<{ start: number; end: number }>;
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
  return parts.length > 1 && parts.join('') === text.slice(start, end) ? parts : undefined;
}

/** 只改写演唱相关的区间，其他文字保留原有切点。 */
export function singingSegments(
  text: string,
  prefs: TimingPreferences,
  existing: string[] = [],
  english?: (word: string, existingParts?: readonly string[]) => string[],
  options?: SingingSplitOptions,
) {
  const chars = graphemes(text);
  const ends = endOffsets(existing);
  const surfaces = options?.morphemeSurfaces;
  const morphemeEnds = surfaces?.join('') === text ? endOffsets(surfaces) : undefined;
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
      while (end < chars.length && !preserved.has(end) && !morphemeEnds?.has(offsets[end]!) && kana.test(chars[end]!)) end++;
      const run = chars.slice(i, end);
      parts.push(...(prefs.groupKana ? splitJapaneseMora(run.join(''), { singing: prefs.singing }) : run));
    } else if (latin.test(ch)) {
      while (end < chars.length && !preserved.has(end) && (latin.test(chars[end]!) || (/[’'＇]/u.test(chars[end]!) && latin.test(chars[end + 1] ?? '')))) end++;
      const word = chars.slice(i, end).join('');
      const wordStart = offsets[i]!;
      const wordEnd = offsets[end]!;
      const existingWordParts = existingPartsInRange(text, existing, wordStart, wordEnd);
      const englishAllowed =
        !options?.allowedEnglishRanges ||
        options.allowedEnglishRanges.some((r) => r.start <= wordStart && r.end >= wordEnd);
      if (englishAllowed && english) {
        const split = english(word, existingWordParts);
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
