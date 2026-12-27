// 行级快照采集、冲突键生成与冲突确认上下文校验：
// 从 planner.ts 拆出的独立状态校验职责模块，确保预览、批量执行与冲突确认严格绑定目标与输入快照。

import type { Revision } from '../../protocol';
import { lineHasChildTiming } from '../lyrics/timing-keymap';
import type { EditorLine } from '../model/lyrics';
import type { DictCacheStatus } from './dict-store';
import type { CmuDict } from './english';
import type { Language } from './language';
import type { TimingPreferences } from './timing-preferences';
import type { UserDictionaryEntry } from './user-dictionary';

export type PhoneticsScope = 'line' | 'branch';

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

export interface ConflictOverwriteContext {
  projectSessionId: string;
  japanese: DictCacheStatus;
  englishDict: CmuDict | undefined;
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
