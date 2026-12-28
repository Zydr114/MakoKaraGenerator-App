import type { ProjectCommand, ProjectEditCommand } from '../../protocol';
import { isTimed, type EditorLine } from './lyrics';
import { segmentTimed } from './ruby-segments';
import { graphemes } from './token-segments';
import { classifyToken } from './token-semantics';

// 切点 n 表示第 n 个字素之后。只在当前行建立这份索引，不能把正文中的符号当分隔符。
export interface SplitSource {
  line: EditorLine;
  chars: string[];
  tokenStarts: number[];
  original: ReadonlySet<number>;
}

export function splitSource(line: EditorLine): SplitSource | string {
  const chars = graphemes(line.text);
  if (chars.length < 2) return chars.length ? '只有一个字，无法切分' : '空行无法切分';
  const original = new Set<number>();
  const tokenStarts: number[] = [];
  const mismatch = '原词元与正文字素无法对齐，请先检查正文';
  let end = 0;
  for (const token of line.tokens) {
    tokenStarts.push(end);
    let length = 0;
    while (length < token.text.length && end < chars.length) length += chars[end++]!.length;
    if (!length || length !== token.text.length) return mismatch;
    if (end < chars.length) original.add(end);
  }
  if (line.tokens.length && line.tokens.map(t => t.text).join('') !== line.text) return mismatch;
  return { line, chars, tokenStarts, original };
}

export function toggleCut(cuts: ReadonlySet<number>, at: number): Set<number> {
  const next = new Set(cuts);
  if (!next.delete(at)) next.add(at);
  return next;
}

export function cutHint(chars: string[], cuts: ReadonlySet<number>, at: number): string {
  let start = at - 1;
  let end = at + 1;
  while (start > 0 && !cuts.has(start)) start--;
  while (end < chars.length && !cuts.has(end)) end++;
  const display = (a: number, b: number) => chars.slice(a, b).join('').replace(/\s/gu, '␣');
  return (cuts.has(at) ? '合并' : '拆成') + '「' + display(start, at) + '」和「' + display(at, end) + '」';
}

export interface SplitPlan {
  segments: string[];
  command: ProjectCommand;
  warnings: string[];
}

export function planSplit(source: SplitSource, cuts: ReadonlySet<number>, estimate: boolean): SplitPlan | string | undefined {
  const { line, chars, original } = source;
  const common = new Set([...original].filter(at => cuts.has(at)));
  const removed = common.size < original.size;
  const added = common.size < cuts.size;
  if (!removed && !added) return undefined;
  if (cuts.size >= 20_000) return '每行最多可切分为 20,000 段';
  const segments: string[] = [];
  const merged: string[] = [];
  const warnings = new Set<string>();
  const rubyById = new Map(line.ruby.map(r => [r.baseTokenId, r]));

  // 两次切分都保留的边界隔开了相互独立的改动范围。逐段给出时间和注音提示。
  let start = 0, groupStart = 0, firstOld = 0, firstNew = 0, oldEnd = 0;
  for (let end = 1; end <= chars.length; end++) {
    const last = end === chars.length;
    if (original.has(end) || last) oldEnd++;
    if (cuts.has(end) || last) {
      segments.push(chars.slice(start, end).join(''));
      start = end;
    }
    if (!common.has(end) && !last) continue;
    const text = chars.slice(groupStart, end).join('');
    merged.push(text);
    const old = line.tokens.slice(firstOld, oldEnd);
    const parts = segments.slice(firstNew);
    groupStart = end;
    firstOld = oldEnd;
    firstNew = segments.length;
    if (old.length === 1 && parts.length === 1) continue;
    const content = parts.filter(s => classifyToken(s) === 'content');
    const timed = old.length > 0 && old.every(isTimed);
    // 两步提交时，仅合并的组在第二步已完全匹配，不会再次估算。
    const willEstimate = estimate && !(removed && added && parts.length === 1);
    const inherits = timed && !willEstimate && content.length > 0;
    if (willEstimate && content.length && (timed || isTimed(line))) {
      warnings.add('「' + text + '」将按字数估算新段时间');
    } else if (inherits) {
      warnings.add('「' + content[0] + '」沿用' + (old.length > 1 ? '合并后的' : '原') + '时间'
        + (content.length > 1 ? '，「' + content.slice(1).join('」「') + '」需重新打轴' : ''));
    } else if (old.some(isTimed)) {
      warnings.add('「' + text + '」将失去原时间' + (content.length ? '，需重新打轴' : ''));
    }
    if (new Set(old.map(t => JSON.stringify(t.performerIds))).size > 1) {
      warnings.add('「' + text + '」的演唱者分配不同，合并后将继承行设置');
    }
    if (old.some(t => t.phraseEndHint !== undefined)) warnings.add('「' + text + '」的手动停顿设置可能改变');
    for (const token of old) {
      const ruby = rubyById.get(token.id);
      if (!ruby) continue;
      warnings.add('「' + token.text + '」的' + (ruby.segments.some(segmentTimed) ? '已计时' : '') + '注音「' + ruby.text + '」'
        + (old.length === 1 && inherits ? '将留在「' + content[0] + '」上' : '将被移除'));
    }
  }
  if (segments.length !== cuts.size + 1 || segments.join('') !== line.text) return '切点与正文不匹配';
  const target = { branchId: line.branchId, lineId: line.id };
  const edit = (parts: string[], estimateTimes: boolean): ProjectEditCommand =>
    ({ type: 'lyrics.resplitLine', target, segments: parts, estimateTimes });
  const final = edit(segments, estimate);
  // 直接跨旧边界重切可能产生重叠时间。先取消再增加，整批只写一次历史。
  const command: ProjectCommand = removed && added
    ? { type: 'project.applyEdits', edits: [edit(merged, false), final] }
    : final;
  return { segments, command, warnings: [...warnings] };
}
