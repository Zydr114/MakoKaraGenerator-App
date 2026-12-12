import { graphemes } from '../model/token-segments';
import { splitJapaneseMora } from './mora-splitter';
import type { TimingPreferences } from './timing-preferences';
import type { EditorSession, CommandOptions } from '../session/editor-session';
import type { Revision, ProjectEditCommand } from '../../protocol';
import { lineHasChildTiming } from '../lyrics/timing-keymap';
import type { EditorLine } from '../model/lyrics';

export class AnalysisRun {
  readonly branch: string;
  private rev: Revision;
  readonly lines: EditorLine[];
  readonly skipped: number;

  constructor(readonly session: EditorSession, scope: 'line' | 'branch') {
    const state = session.state;
    this.branch = state.branchId;
    this.rev = session.latestRevision;
    const selected = state.lines.filter(l => (scope === 'branch' || l.id === state.selection?.lineId) && l.text.trim());
    this.lines = selected.filter(l => !lineHasChildTiming(l));
    this.skipped = selected.length - this.lines.length;
  }

  current() {
    const { state, latestRevision } = this.session;
    return state.branchId === this.branch && this.rev === latestRevision && state.linesRevision === this.rev;
  }

  async write(edits: ProjectEditCommand[]) {
    if (!edits.length) return 0;
    if (!this.current()) throw new Error('分析期间工程已变化，请重新分析。');
    const options: CommandOptions = {
      guard: rev => this.session.state.branchId === this.branch && rev === this.rev,
      onReceipt: res => { if (res.previousRevision === this.rev) this.rev = res.projectRevision; },
    };
    const { applied } = await this.session.applyEdits(edits, options);
    await this.session.refresh();
    return applied;
  }

  split(prefs: TimingPreferences, english?: (word: string) => string[]) {
    const edits: ProjectEditCommand[] = [];
    for (const line of this.lines) {
      const existing = line.tokens.map(t => t.text);
      const segments = singingSegments(line.text, prefs, existing, english);
      if (!validSegments(line.text, segments) || (existing.length === segments.length && existing.every((s,i) => segments[i] === s))) continue;
      edits.push({ type: 'lyrics.resplitLine', target: { branchId: this.branch, lineId: line.id }, segments, estimateTimes: false });
    }
    return edits;
  }
}

export type Language = 'auto' | 'ja' | 'zh' | 'en';
export function languageFor(text: string, overrides: Language[], context = '') {
  const explicit = overrides.find(v => v !== 'auto');
  if (explicit) return explicit;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (/[的了们这说爱吗你我她他]/u.test(text)) return 'zh';
  if (/^(zh|ja|en)\b/i.test(context)) return context.slice(0, 2).toLowerCase();
  return 'ja';
}

/** 非日语汉字段等长遮盖；Worker 的建议随后按原文区间取回，不把占位符写入工程。 */
export function readingText(text: string, overrides: Language[], context = '') {
  const fallback = languageFor(text, overrides, context);
  return text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+/gu, run => {
    const lang = languageFor(run, overrides, fallback);
    return lang === 'ja' ? run : run.replace(/\p{Script=Han}/gu, ch => ' '.repeat(ch.length));
  });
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

/** 只改写演唱相关的区间，其他文字保留原有切点。 */
export function singingSegments(text: string, prefs: TimingPreferences, existing: string[] = [], english?: (word: string) => string[]) {
  const chars = graphemes(text);
  let offset = 0;
  const ends = new Set(existing.map(t => offset += t.length));
  const parts: string[] = [];
  offset = 0;
  for (let i = 0; i < chars.length;) {
    const ch = chars[i]!;
    let end = i + 1;
    if (kana.test(ch)) {
      while (end < chars.length && kana.test(chars[end]!)) end++;
      const run = chars.slice(i, end);
      parts.push(...(prefs.groupKana ? splitJapaneseMora(run.join(''), { singing: prefs.singing }) : run));
    } else if (latin.test(ch)) {
      while (end < chars.length && (latin.test(chars[end]!) || (/[’'＇]/u.test(chars[end]!) && latin.test(chars[end + 1] ?? '')))) end++;
      const word = chars.slice(i, end).join('');
      parts.push(...(english?.(word) ?? [word]));
    } else {
      if (!/^[\p{Script=Han}\p{P}\s]/u.test(ch)) {
        let cursor = offset + ch.length;
        while (end < chars.length && !ends.has(cursor) && !kana.test(chars[end]!) && !latin.test(chars[end]!)
          && !/^[\p{Script=Han}\p{P}\s]/u.test(chars[end]!)) cursor += chars[end++]!.length;
      }
      parts.push(chars.slice(i, end).join(''));
    }
    offset += chars.slice(i, end).join('').length;
    i = end;
  }
  return parts;
}
