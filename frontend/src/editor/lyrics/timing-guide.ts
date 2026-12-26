import { isTimed, type EditorLine, type Selection } from '../model/lyrics';
import { rubyOf } from '../model/ruby-segments';
import { isContentToken } from '../model/token-semantics';
import { beatDisplayTime, firstBeatSelectionForLine } from './timing-keymap';

interface Gap {
  selection: Selection;
  label: string;
  nearUs: number;
}

interface Coverage {
  hasContent: boolean;
  anyTiming: boolean;
  gap?: Gap;
  previewUs?: number;
}

function usable(time: { startUs?: number; endUs?: number; status?: string | undefined }): time is { startUs: number; endUs: number } {
  return time.status !== 'invalid' && isTimed(time) && time.endUs > time.startUs;
}

// 会话用不可变行对象做增量更新。只在暂停且显示提示时查看本轨，热路径不建立全曲拍点表。
const cache = new WeakMap<EditorLine, Coverage>();
export function lineCoverage(line: EditorLine): Coverage {
  const saved = cache.get(line);
  if (saved) return saved;
  const data: Coverage = { hasContent: false, anyTiming: false };
  const tokens = line.tokens.filter(t => t.text && isContentToken(t));
  let nearUs = line.startUs ?? 0;
  for (const token of tokens) {
    data.hasContent = true;
    const ruby = rubyOf(line, token.id);
    const hasSegments = ruby?.segments.some(s => s.time.startUs !== undefined || s.time.endUs !== undefined);
    const tokenTimed = usable(token);
    if (hasSegments || token.startUs !== undefined || token.endUs !== undefined) data.anyTiming = true;
    // 已有逐字时间但没有任何单独注音拍时，渲染会跟随正文。部分独立拍则定位到缺的那拍。
    if (!data.gap && (hasSegments || !tokenTimed)) {
      const i = ruby?.segments.findIndex((_, index) => !usable(beatDisplayTime(token, ruby, index))) ?? -1;
      const part = ruby?.segments[i];
      if (part || !tokenTimed) {
        const previous = i > 0 && ruby ? beatDisplayTime(token, ruby, i - 1).endUs : undefined;
        data.gap = {
          selection: { lineId: line.id, tokenId: token.id, ...(part && { segmentId: part.id }) },
          label: part?.text ?? token.text,
          nearUs: previous ?? token.startUs ?? nearUs,
        };
      }
    }
    nearUs = token.endUs ?? token.startUs ?? nearUs;
  }
  // 定位在中间一个有效字内部，避免停在前奏、字间停顿或刚好消失的帧。
  const mid = tokens[Math.floor(tokens.length / 2)];
  if (!data.gap && mid && usable(mid) && usable(line)) {
    const left = Math.max(mid.startUs, line.startUs);
    const right = Math.min(mid.endUs, line.endUs);
    if (right > left) data.previewUs = Math.floor((left + right) / 2);
  }
  cache.set(line, data);
  return data;
}

export type TimingGuide =
  | { kind: 'empty' }
  | { kind: 'plain' | 'lineTimes'; first: Selection }
  | { kind: 'gap'; gap: Gap; number: number }
  | { kind: 'lineRange'; number: number; line: EditorLine }
  | { kind: 'ready'; number: number; line: EditorLine; previewUs: number };

export function timingGuide(lines: readonly EditorLine[]): TimingGuide {
  let first: EditorLine | undefined;
  let missing: TimingGuide | undefined;
  let range: TimingGuide | undefined;
  let anyTiming = false;
  let starts = false;
  for (const [index, line] of lines.entries()) {
    const data = lineCoverage(line);
    if (!data.hasContent) continue;
    first ??= line;
    anyTiming ||= data.anyTiming;
    starts ||= line.startUs !== undefined;
    if (!missing && data.gap) missing = { kind: 'gap', gap: data.gap, number: index + 1 };
    if (anyTiming && missing) return missing;
    if (data.previewUs === undefined && !range) range = { kind: 'lineRange', line, number: index + 1 };
  }
  if (!first) return { kind: 'empty' };
  if (!anyTiming) return { kind: starts ? 'lineTimes' : 'plain', first: firstBeatSelectionForLine(first) };
  if (range) return range;
  return { kind: 'ready', line: first, number: lines.indexOf(first) + 1, previewUs: lineCoverage(first).previewUs! };
}
