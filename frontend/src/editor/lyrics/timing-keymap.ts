// 动态打轴画布纯逻辑模块：
// - 模式 M1 快捷键解析与默认键位表（Space / J / K / L / Backspace / G / Q / W / Z / X / F2 / 方向键 / []）；
// - 分支实义拍点序列（跳过空白与标点，自动展开多拍注音分段）；
// - 契约 B1 分段加权扫字进度与无时间空白/标点跟亮桥接；
// - 高速轮指（J/K 交替）单调时间戳保护。

import type { LyricBeatTarget, RubyAnnotation, TimingStatus } from '../../protocol';
import { isTimed, type EditorLine, type EditorToken, type Selection } from '../model/lyrics';
import { rubyOf, segmentTimed } from '../model/ruby-segments';
import { fromLyricTime } from '../model/time';
import { graphemes } from '../model/token-segments';
import { classifyToken, hasPhraseEndHint, isContentToken, isLastContentToken } from '../model/token-semantics';
import { applyTagOffsetUs, type TimingActionId, type TimingPreferences } from '../phonetics/timing-preferences';

export type LyricsWorkMode = 'timing' | 'edit' | 'quickEdit';

export interface BeatItem {
  /** 拍点唯一标识（tokenId 或 tokenId:segmentId）。 */
  key: string;
  target: LyricBeatTarget;
  selection: Selection;
  lineId: string;
  lineIndex: number;
  tokenId: string;
  tokenIndex: number;
  rubyId?: string;
  segmentId?: string;
  segmentIndex?: number;
  segmentCount: number;
  text: string;
  baseText: string;
  startUs?: number;
  endUs?: number;
  status?: TimingStatus;
  /** 该拍是否为行末或带有句中停顿收尾提示 ○ 的最后一拍。 */
  isPhraseEnd: boolean;
}

export function beatKeyOf(target: LyricBeatTarget): string {
  return target.segmentId ? `${target.lineId}:${target.tokenId}:${target.segmentId}` : `${target.lineId}:${target.tokenId}`;
}

export function sameBeatTarget(a: LyricBeatTarget | null | undefined, b: LyricBeatTarget | null | undefined): boolean {
  if (!a || !b) return false;
  return (
    a.branchId === b.branchId &&
    a.lineId === b.lineId &&
    a.tokenId === b.tokenId &&
    (a.rubyId ?? undefined) === (b.rubyId ?? undefined) &&
    (a.segmentId ?? undefined) === (b.segmentId ?? undefined)
  );
}

export function timingSelection(line: EditorLine, selection: Selection): Selection {
  const token = line.tokens.find(t => t.id === selection.tokenId);
  if (!token || !isContentToken(token)) return selection;
  const segments = rubyOf(line, token.id)?.segments;
  const segment = segments?.find(s => s.id === selection.segmentId) ?? segments?.[0];
  return { lineId: line.id, tokenId: token.id, ...(segment && { segmentId: segment.id }) };
}

/** 单段注音也独立打拍。旧工程只在显示时借用父词元时间。 */
export function beatDisplayTime(token: EditorToken, ruby: RubyAnnotation, index: number) {
  const seg = ruby.segments[index]!;
  const time = fromLyricTime(seg.time);
  return ruby.segments.length === 1 && !isTimed(time) && isTimed(token)
    ? { startUs: token.startUs, endUs: token.endUs, status: token.status }
    : { ...time, status: seg.timingStatus };
}

function collectLineBeats(line: EditorLine, lineIndex: number, out: BeatItem[]): void {
  for (let tokenIndex = 0; tokenIndex < line.tokens.length; tokenIndex++) {
    const token = line.tokens[tokenIndex]!;
    if (!isContentToken(token)) continue;
    const phraseEnd = hasPhraseEndHint(line.tokens, tokenIndex) || isLastContentToken(line.tokens, tokenIndex);
    const ruby = rubyOf(line, token.id);
    if (ruby?.segments.length) {
      const count = ruby.segments.length;
      for (let segIdx = 0; segIdx < count; segIdx++) {
        const seg = ruby.segments[segIdx]!;
        const time = beatDisplayTime(token, ruby, segIdx);
        const target: LyricBeatTarget = {
          branchId: line.branchId,
          lineId: line.id,
          tokenId: token.id,
          rubyId: ruby.id,
          segmentId: seg.id,
        };
        out.push({
          key: beatKeyOf(target),
          target,
          selection: { lineId: line.id, tokenId: token.id, segmentId: seg.id },
          lineId: line.id,
          lineIndex,
          tokenId: token.id,
          tokenIndex,
          rubyId: ruby.id,
          segmentId: seg.id,
          segmentIndex: segIdx,
          segmentCount: count,
          text: seg.text,
          baseText: token.text,
          ...(time.startUs !== undefined ? { startUs: time.startUs } : {}),
          ...(time.endUs !== undefined ? { endUs: time.endUs } : {}),
          status: time.status ?? seg.timingStatus,
          isPhraseEnd: phraseEnd && segIdx === count - 1,
        });
      }
    } else {
      const target: LyricBeatTarget = {
        branchId: line.branchId,
        lineId: line.id,
        tokenId: token.id,
      };
      out.push({
        key: beatKeyOf(target),
        target,
        selection: { lineId: line.id, tokenId: token.id },
        lineId: line.id,
        lineIndex,
        tokenId: token.id,
        tokenIndex,
        segmentCount: 1,
        text: token.text,
        baseText: token.text,
        ...(token.startUs !== undefined ? { startUs: token.startUs } : {}),
        ...(token.endUs !== undefined ? { endUs: token.endUs } : {}),
        ...(token.status !== undefined ? { status: token.status } : {}),
        isPhraseEnd: phraseEnd,
      });
    }
  }
}

export function collectBranchBeats(lines: readonly EditorLine[]): BeatItem[] {
  const beats: BeatItem[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    collectLineBeats(lines[lineIndex]!, lineIndex, beats);
  }
  return beats;
}

function firstBeatFrom(lines: readonly EditorLine[], startLineIndex: number): { beat: BeatItem; lineIndex: number; beats: BeatItem[] } | undefined {
  for (let i = startLineIndex; i < lines.length; i++) {
    const beats: BeatItem[] = [];
    collectLineBeats(lines[i]!, i, beats);
    if (beats.length > 0) return { beat: beats[0]!, lineIndex: i, beats };
  }
  return undefined;
}

function lastBeatBefore(lines: readonly EditorLine[], startLineIndex: number): BeatItem | undefined {
  for (let i = startLineIndex; i >= 0; i--) {
    const beats: BeatItem[] = [];
    collectLineBeats(lines[i]!, i, beats);
    if (beats.length > 0) return beats[beats.length - 1];
  }
  return undefined;
}

/** 局部游标定位当前拍点及其前后相邻拍点，避免每次按键全量展开整首歌所有拍点。 */
export function resolveBeatStep(
  lines: readonly EditorLine[],
  selection: Selection | undefined,
): { current?: BeatItem; next?: BeatItem; prev?: BeatItem } {
  if (lines.length === 0) return {};

  const fallbackFirst = () => {
    const first = firstBeatFrom(lines, 0);
    if (!first) return {};
    const next = first.beats[1] ?? firstBeatFrom(lines, first.lineIndex + 1)?.beat;
    return { current: first.beat, ...(next ? { next } : {}) };
  };

  if (!selection) return fallbackFirst();

  const lineIndex = lines.findIndex((l) => l.id === selection.lineId);
  if (lineIndex < 0) return fallbackFirst();

  const lineBeats: BeatItem[] = [];
  collectLineBeats(lines[lineIndex]!, lineIndex, lineBeats);
  if (lineBeats.length === 0) return fallbackFirst();

  let idx = -1;
  if (selection.tokenId && selection.segmentId) {
    idx = lineBeats.findIndex((b) => b.tokenId === selection.tokenId && b.segmentId === selection.segmentId);
  }
  if (idx < 0 && selection.tokenId) {
    idx = lineBeats.findIndex((b) => b.tokenId === selection.tokenId);
  }
  if (idx < 0) idx = 0;

  const current = lineBeats[idx]!;
  const next = idx + 1 < lineBeats.length ? lineBeats[idx + 1] : firstBeatFrom(lines, lineIndex + 1)?.beat;
  const prev = idx > 0 ? lineBeats[idx - 1] : lastBeatBefore(lines, lineIndex - 1);
  return { current, ...(next ? { next } : {}), ...(prev ? { prev } : {}) };
}

/** 将当前选择解析到拍点列表中的下标（若只选中行则定位到该行首个实义拍点）。 */
export function findBeatIndexForSelection(beats: readonly BeatItem[], selection: Selection | undefined): number {
  if (beats.length === 0) return -1;
  if (!selection) return 0;
  if (selection.tokenId && selection.segmentId) {
    const exact = beats.findIndex(
      (b) => b.lineId === selection.lineId && b.tokenId === selection.tokenId && b.segmentId === selection.segmentId,
    );
    if (exact >= 0) return exact;
  }
  if (selection.tokenId) {
    const byToken = beats.findIndex((b) => b.lineId === selection.lineId && b.tokenId === selection.tokenId);
    if (byToken >= 0) return byToken;
  }
  const byLine = beats.findIndex((b) => b.lineId === selection.lineId);
  return byLine >= 0 ? byLine : 0;
}

/** 在实义词元之间跨行移动（自动跳过空白与标点）。 */
export function stepContentToken(
  lines: readonly EditorLine[],
  selection: Selection | undefined,
  delta: 1 | -1,
): Selection | undefined {
  const firstIn = (line: EditorLine): Selection | undefined => {
    for (const token of line.tokens) {
      if (isContentToken(token)) return timingSelection(line, { lineId: line.id, tokenId: token.id });
    }
    return undefined;
  };
  const firstOverall = (): Selection | undefined => {
    for (const line of lines) {
      const hit = firstIn(line);
      if (hit) return hit;
    }
    return undefined;
  };
  if (!selection) return firstOverall();

  const lineIndex = lines.findIndex((l) => l.id === selection.lineId);
  if (lineIndex < 0) return firstOverall();
  const line = lines[lineIndex]!;

  if (selection.tokenId) {
    const tokenIndex = line.tokens.findIndex((t) => t.id === selection.tokenId);
    if (tokenIndex >= 0 && isContentToken(line.tokens[tokenIndex]!)) {
      let li = lineIndex;
      let ti = tokenIndex + delta;
      while (li >= 0 && li < lines.length) {
        const curLine = lines[li]!;
        while (ti >= 0 && ti < curLine.tokens.length) {
          const tok = curLine.tokens[ti]!;
          if (isContentToken(tok)) return timingSelection(curLine, { lineId: curLine.id, tokenId: tok.id });
          ti += delta;
        }
        li += delta;
        if (li >= 0 && li < lines.length) {
          ti = delta === 1 ? 0 : lines[li]!.tokens.length - 1;
        }
      }
      return undefined;
    }
  }
  return firstIn(line) ?? firstOverall();
}

/** 在同一行内按拍点移动，或在全分支拍点列表中前进/后退一拍。 */
export function stepBranchBeat(
  beats: readonly BeatItem[],
  selection: Selection | undefined,
  delta: 1 | -1,
): BeatItem | undefined {
  if (beats.length === 0) return undefined;
  const idx = findBeatIndexForSelection(beats, selection);
  if (idx < 0) return beats[0];
  return beats[idx + delta];
}

/**
 * 契约 B1 扫字进度计算（与后端 LyricSampler.cs 保持 1:1 一致）：
 * - 若基础词元挂载 >= 2 个已计时注音分段，按各分段字素数权重做分段插值，拍间空隙静止等待；
 * - 否则按基础词元 [startUs, endUs] 线性插值；未定时返回 0。
 */
export function computeTokenWipeProgress(
  token: Pick<EditorToken, 'startUs' | 'endUs'>,
  ruby: RubyAnnotation | undefined,
  playheadUs: number,
): number {
  if (ruby && isTimed(token)) {
    const timedSegs: Array<{ startUs: number; endUs: number; weight: number }> = [];
    for (const seg of ruby.segments) {
      if (!segmentTimed(seg) || seg.timingStatus === 'missing' || seg.timingStatus === 'invalid') continue;
      const range = fromLyricTime(seg.time);
      if (!isTimed(range) || range.endUs <= range.startUs) continue;
      if (range.startUs < (timedSegs.at(-1)?.endUs ?? token.startUs) || range.endUs > token.endUs) {
        timedSegs.length = 0;
        break;
      }
      timedSegs.push({
        startUs: range.startUs,
        endUs: range.endUs,
        weight: Math.max(1, graphemes(seg.text).length),
      });
    }
    if (timedSegs.length >= 2) {
      const totalWeight = timedSegs.reduce((sum, s) => sum + s.weight, 0);
      if (playheadUs <= timedSegs[0]!.startUs) return 0;
      let accWeight = 0;
      for (let i = 0; i < timedSegs.length; i++) {
        const seg = timedSegs[i]!;
        const wStart = accWeight / totalWeight;
        const wEnd = (accWeight + seg.weight) / totalWeight;
        accWeight += seg.weight;
        if (playheadUs < seg.startUs) {
          // 拍间微小静默空隙：保持上一拍结束权重，不倒退也不提前冲过。
          return wStart;
        }
        if (playheadUs < seg.endUs) {
          const span = seg.endUs - seg.startUs;
          const local = span > 0 ? Math.min(1, Math.max(0, (playheadUs - seg.startUs) / span)) : 1;
          return wStart + (wEnd - wStart) * local;
        }
      }
      return 1;
    }
  }

  if (!isTimed(token)) return 0;
  const span = token.endUs - token.startUs;
  if (span <= 0) return playheadUs >= token.endUs ? 1 : 0;
  return Math.min(1, Math.max(0, (playheadUs - token.startUs) / span));
}

/**
 * 契约 Phase 0 无时间空白/标点跟亮桥接（绝不作用于未定时实义字）：
 * - 行首前导无时间空白/标点：绑定到后方首个已定时实义词元，t >= first.startUs 时亮起；
 * - 句中/行尾无时间空白/标点：绑定到紧邻前驱已定时实义词元，t >= prev.endUs 时亮起。
 */
export function computeUntimedBridgeFill(
  tokens: readonly EditorToken[],
  tokenIndex: number,
  playheadUs: number,
): number {
  const token = tokens[tokenIndex];
  if (!token) return 0;
  const kind = classifyToken(token.text);
  if (kind === 'content') return 0;
  if (isTimed(token)) {
    return computeTokenWipeProgress(token, undefined, playheadUs);
  }

  for (let i = tokenIndex - 1; i >= 0; i--) {
    const prev = tokens[i]!;
    if (classifyToken(prev.text) === 'content' && isTimed(prev)) {
      return playheadUs >= prev.endUs ? 1 : 0;
    }
  }
  for (let i = tokenIndex + 1; i < tokens.length; i++) {
    const next = tokens[i]!;
    if (classifyToken(next.text) === 'content' && isTimed(next)) {
      return playheadUs >= next.startUs ? 1 : 0;
    }
  }
  return 0;
}

/** 计算单个注音分段的扫字填充进度（未单独定时时跟随基础词元）。 */
export function computeRubySegmentWipeProgress(
  segmentTime: { startUs?: number; endUs?: number },
  fallbackTokenProgress: number,
  playheadUs: number,
): number {
  if (!isTimed(segmentTime)) return fallbackTokenProgress;
  const span = segmentTime.endUs - segmentTime.startUs;
  if (span <= 0) return playheadUs >= segmentTime.endUs ? 1 : 0;
  return Math.min(1, Math.max(0, (playheadUs - segmentTime.startUs) / span));
}

/**
 * 计算应用延迟补偿后的连打落点微秒，并在高速双指轮指时保证严格递增（至少 +1ms），
 * 防止两次极快击键命中同一个音频时钟刻度导致 endUs <= startUs 被拒。
 */
export function computeMonotonicStrikeUs(
  rawPlayheadUs: number,
  tagOffsetMs: number,
  lastStrikeUs: number | null,
): number {
  const adjusted = applyTagOffsetUs(rawPlayheadUs, tagOffsetMs);
  if (lastStrikeUs !== null && adjusted <= lastStrikeUs) {
    return lastStrikeUs + 1000;
  }
  return adjusted;
}

/** 判断一行是否包含任何词元或注音拍时间。 */
export function lineHasChildTiming(line: EditorLine | undefined): boolean {
  if (!line) return false;
  if (line.tokens.some(t => t.startUs !== undefined || t.endUs !== undefined)) return true;
  return line.ruby.some(r => r.segments.some(s => s.time.startUs !== undefined || s.time.endUs !== undefined));
}

/** 判断一行是否包含任何行级、词元或注音拍时间。 */
export function lineHasAnyTiming(line: EditorLine | undefined): boolean {
  if (!line) return false;
  return line.startUs !== undefined || lineHasChildTiming(line);
}

export function firstBeatSelectionForLine(line: EditorLine): Selection {
  for (const token of line.tokens) {
    if (!isContentToken(token)) continue;
    const segId = rubyOf(line, token.id)?.segments[0]?.id;
    return segId ? { lineId: line.id, tokenId: token.id, segmentId: segId } : { lineId: line.id, tokenId: token.id };
  }
  return { lineId: line.id };
}

/** 模式 M1 默认快捷键绑定表。 */
export const DEFAULT_KEYMAP: Readonly<Record<TimingActionId, readonly string[]>> = {
  togglePlay: [' '],
  strikeBeat: ['j', 'k'],
  closeBeat: ['l'],
  undoBeat: ['backspace', 'g'],
  clearLineTiming: ['shift+backspace'],
  speedDown: ['q'],
  speedUp: ['w'],
  seekBack: ['z'],
  seekForward: ['x'],
  openRubyPopover: ['f2'],
  prevLine: ['arrowup'],
  nextLine: ['arrowdown'],
  prevToken: ['arrowleft'],
  nextToken: ['arrowright'],
  prevBeat: ['arrowleft'],
  nextBeat: ['arrowright'],
};

export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
}

export type ResolvedKeyIntent =
  | { kind: 'assignPerformer'; digit: number; toggle: boolean }
  | { kind: 'strikeBeat' }
  | { kind: 'closeBeat' }
  | { kind: 'togglePhraseEndHint' }
  | { kind: 'undoBeat' }
  | { kind: 'clearLineTiming' }
  | { kind: 'clearSelectedTiming' }
  | { kind: 'speedDown'; fine: boolean }
  | { kind: 'speedUp'; fine: boolean }
  | { kind: 'seekBack' }
  | { kind: 'seekForward' }
  | { kind: 'openRubyPopover' }
  | { kind: 'prevLine' }
  | { kind: 'nextLine' }
  | { kind: 'prevToken' }
  | { kind: 'nextToken' }
  | { kind: 'prevBeat' }
  | { kind: 'nextBeat' }
  | { kind: 'nudgeTime'; frameDelta: -1 | 1 }
  | { kind: 'splitRubyBeat' }
  | { kind: 'mergeRubyBeat' }
  | { kind: 'splitLine' }
  | { kind: 'mergeLines' }
  | { kind: 'inlineEditLine' }
  | { kind: 'openStageMenu' };

function bindingsFor(action: TimingActionId, overrides?: TimingPreferences['keymapOverrides']): readonly string[] {
  const custom = overrides?.[action];
  return Array.isArray(custom) && custom.length && custom.every(key => typeof key === 'string' && key.length)
    ? custom : DEFAULT_KEYMAP[action];
}

const KEY_LABELS: Record<string, string> = {
  ' ': '空格', space: '空格', backspace: 'Backspace', delete: 'Delete', enter: 'Enter', escape: 'Esc', tab: 'Tab',
  arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
};

function keyLabel(binding: string): string {
  const normalized = binding.toLowerCase();
  if (normalized.startsWith('shift+')) return 'Shift+' + keyLabel(binding.slice(6));
  if (normalized.startsWith('alt+')) return 'Alt+' + keyLabel(binding.slice(4));
  return KEY_LABELS[normalized] ?? binding.replace(/^(?:key(?=[a-z]$)|digit(?=\d$))/i, '').toUpperCase();
}

/** 改键草稿需分别保留原始编码与显示名，重复键也要能定位到具体输入格。 */
export { bindingsFor as timingBindings, keyLabel as timingKeyLabel };

/** 提示和按键解析使用同一份生效绑定。兼容 KeyboardEvent.code 与按键名两种偏好。 */
export function timingKeyLabels(action: TimingActionId, overrides?: TimingPreferences['keymapOverrides']): string[] {
  return [...new Set(bindingsFor(action, overrides).map(keyLabel))];
}

function matchesAction(
  event: KeyEventLike,
  action: TimingActionId,
  overrides?: Partial<Record<TimingActionId, string[]>>,
  allowImplicitAlt = false,
): boolean {
  const bindings = bindingsFor(action, overrides);
  const keyLower = event.key.toLowerCase();
  const codeLower = (event.code ?? '').toLowerCase();
  return bindings.some((b) => {
    const norm = b.toLowerCase();
    if (norm.startsWith('shift+')) {
      if (!event.shiftKey || event.altKey) return false;
      const base = norm.slice('shift+'.length);
      return base === keyLower || (codeLower !== '' && base === codeLower);
    }
    if (norm.startsWith('alt+')) {
      if (!event.altKey || event.shiftKey) return false;
      const base = norm.slice('alt+'.length);
      return base === keyLower || (codeLower !== '' && base === codeLower);
    }
    if (event.altKey && !allowImplicitAlt) return false;
    return norm === keyLower || (codeLower !== '' && norm === codeLower);
  });
}

export function isTimingPlayKey(event: KeyEventLike, overrides?: TimingPreferences['keymapOverrides']): boolean {
  if (event.ctrlKey || event.metaKey) return false;
  if (event.shiftKey && !bindingsFor('togglePlay', overrides).some(binding => binding.toLowerCase().startsWith('shift+'))) return false;
  return matchesAction(event, 'togglePlay', overrides);
}

function performerDigit(event: KeyEventLike): ResolvedKeyIntent | null {
  if (event.repeat || event.altKey) return null;
  const key = event.code ? /^Digit([0-9])$/.exec(event.code)?.[1] : /^[0-9]$/.exec(event.key)?.[0];
  if (key === undefined || (key === '0' && event.shiftKey)) return null;
  return { kind: 'assignPerformer', digit: Number(key), toggle: event.shiftKey };
}

/**
 * 解析模式 M1 键盘事件意图（不含全局 Space / Ctrl+Z / Ctrl+Y / Ctrl+S）。
 * 在 quickEdit 模式下返回 null，将所有按键留给多行编辑器。
 */
export function resolveTimingKeyAction(
  event: KeyEventLike,
  mode: LyricsWorkMode,
  overrides?: Partial<Record<TimingActionId, string[]>>,
): ResolvedKeyIntent | null {
  if (mode === 'quickEdit') return null;

  const mod = event.ctrlKey || event.metaKey;
  const keyLower = event.key.toLowerCase();

  // Ctrl/Cmd + Enter in edit mode: inline line text editing
  if (mod && event.key === 'Enter' && !event.altKey && mode === 'edit') {
    return { kind: 'inlineEditLine' };
  }
  if (mod) return null;

  if (!event.altKey && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
    return event.repeat ? null : { kind: 'openStageMenu' };
  }

  // F2: open inline ruby popover in both timing & edit modes
  if (!event.altKey && matchesAction(event, 'openRubyPopover', overrides)) {
    return event.repeat ? null : { kind: 'openRubyPopover' };
  }

  // Alt + Arrows: token step in timing mode, frame nudge in edit mode
  if (event.altKey && !event.shiftKey) {
    if (mode === 'timing') {
      if (matchesAction(event, 'prevBeat', overrides)) return { kind: 'prevBeat' };
      if (matchesAction(event, 'nextBeat', overrides)) return { kind: 'nextBeat' };
      if (matchesAction(event, 'prevToken', overrides, true)) return { kind: 'prevToken' };
      if (matchesAction(event, 'nextToken', overrides, true)) return { kind: 'nextToken' };
      return null;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      return { kind: 'nudgeTime', frameDelta: -1 };
    }
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      return { kind: 'nudgeTime', frameDelta: 1 };
    }
    return null;
  }

  // Q / W: pitch-preserved speed step (Shift for fine ±5%)
  if (matchesAction(event, 'speedDown', overrides)) {
    return { kind: 'speedDown', fine: event.shiftKey };
  }
  if (matchesAction(event, 'speedUp', overrides)) {
    return { kind: 'speedUp', fine: event.shiftKey };
  }

  if (event.shiftKey) {
    // Shift+Backspace in timing mode: clear current line timing
    if (mode === 'timing' && matchesAction(event, 'clearLineTiming', overrides)) {
      return event.repeat ? null : { kind: 'clearLineTiming' };
    }
    // Shift+Enter in edit mode: merge current line with previous line
    if (mode === 'edit' && event.key === 'Enter') {
      return event.repeat ? null : { kind: 'mergeLines' };
    }
    return performerDigit(event);
  }

  // Z / X: seek -2s / +3s
  if (matchesAction(event, 'seekBack', overrides)) {
    return { kind: 'seekBack' };
  }
  if (matchesAction(event, 'seekForward', overrides)) {
    return { kind: 'seekForward' };
  }

  // [ / ]: split / merge ruby beats on current token
  if (event.key === '[') {
    return event.repeat ? null : { kind: 'splitRubyBeat' };
  }
  if (event.key === ']') {
    return event.repeat ? null : { kind: 'mergeRubyBeat' };
  }

  // Arrows: line navigation + beat step in timing mode / content token step in edit mode
  if (matchesAction(event, 'prevLine', overrides)) return { kind: 'prevLine' };
  if (matchesAction(event, 'nextLine', overrides)) return { kind: 'nextLine' };
  if (mode === 'timing') {
    if (matchesAction(event, 'prevBeat', overrides)) return { kind: 'prevBeat' };
    if (matchesAction(event, 'nextBeat', overrides)) return { kind: 'nextBeat' };
    if (overrides?.prevToken?.length && matchesAction(event, 'prevToken', overrides)) return { kind: 'prevToken' };
    if (overrides?.nextToken?.length && matchesAction(event, 'nextToken', overrides)) return { kind: 'nextToken' };
  } else {
    if (matchesAction(event, 'prevToken', overrides)) return { kind: 'prevToken' };
    if (matchesAction(event, 'nextToken', overrides)) return { kind: 'nextToken' };
  }

  // Mode-specific primary actions
  if (mode === 'timing') {
    if (matchesAction(event, 'strikeBeat', overrides)) {
      return event.repeat ? null : { kind: 'strikeBeat' };
    }
    if (matchesAction(event, 'closeBeat', overrides)) {
      return event.repeat ? null : { kind: 'closeBeat' };
    }
    if (matchesAction(event, 'clearLineTiming', overrides)) {
      return event.repeat ? null : { kind: 'clearLineTiming' };
    }
    if (matchesAction(event, 'undoBeat', overrides)) {
      return event.repeat ? null : { kind: 'undoBeat' };
    }
  } else if (mode === 'edit') {
    if (matchesAction(event, 'closeBeat', overrides)) {
      return event.repeat ? null : { kind: 'togglePhraseEndHint' };
    }
    if (event.key === 'Enter') {
      return event.repeat ? null : { kind: 'splitLine' };
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      return event.repeat ? null : { kind: 'clearSelectedTiming' };
    }
    if (keyLower === 'j') {
      return event.repeat ? null : { kind: 'openStageMenu' };
    }
  }

  return performerDigit(event);
}
