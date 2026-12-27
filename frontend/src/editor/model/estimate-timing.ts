import type { TokenTimeChange } from '../../protocol';
import { isTimed, type EditorLine, type EditorToken } from './lyrics';
import { toMicros } from './time';
import { graphemes } from './token-segments';
import { isContentToken } from './token-semantics';

interface EstimatePlan {
  contentCount: number;
  changes: TokenTimeChange[];
  skipped: { token: EditorToken; reason: string }[];
}

/** 只在两个已知端点之间估算。已有时间的标点也占用区间，不动已有端点。 */
export function estimateLineTimes(line: EditorLine): EstimatePlan {
  const plan: EstimatePlan = { contentCount: 0, changes: [], skipped: [] };
  const pending: EditorToken[] = [];
  let start = line.startUs;

  function flush(end: number | undefined) {
    if (!pending.length) return;
    const tokens = pending.splice(0);
    if (!isTimed(line) || line.endUs <= line.startUs || start === undefined || end === undefined
        || start < line.startUs || end > line.endUs || end - start < tokens.length) {
      const reason = start === undefined || end === undefined ? '相邻时间端点不完整'
        : end <= start ? '前后没有空隙' : '可用时间不足';
      for (const token of tokens) plan.skipped.push({ token, reason });
      return;
    }
    const weights = tokens.map(token => Math.max(1, graphemes(token.text).length));
    const total = weights.reduce((a, b) => a + b, 0);
    let cursor = start;
    let acc = 0;
    for (const [index, token] of tokens.entries()) {
      acc += weights[index]!;
      // 向最近的微秒舍入，前后至少各保留 1μs，避免零长度时间。
      const boundary = Math.round(start + (end - start) * (acc / total));
      const next = Math.max(cursor + 1, Math.min(end - (tokens.length - index - 1), boundary));
      plan.changes.push({
        target: { branchId: line.branchId, lineId: line.id, tokenId: token.id },
        startUs: toMicros(cursor), endUs: toMicros(next),
      });
      cursor = next;
    }
  }

  for (const token of line.tokens) {
    const content = !!token.text && isContentToken(token);
    if (content) plan.contentCount++;
    if (token.startUs !== undefined || token.endUs !== undefined) {
      flush(token.startUs);
      if (content && !isTimed(token)) plan.skipped.push({ token, reason: '仅有一个时间端点' });
      start = token.endUs;
    } else if (content) {
      pending.push(token);
    }
  }
  flush(line.endUs);
  return plan;
}

export function estimateResultText({ contentCount, changes, skipped }: EstimatePlan): string {
  if (!contentCount) return '本句没有可打轴的文字';
  if (!changes.length && !skipped.length) return '本句可唱的字都已有时间';
  const first = skipped[0];
  if (!first) return `已按字数估算 ${changes.length} 处时间`;
  return `已估算 ${changes.length} 处，跳过 ${skipped.length} 处。「${first.token.text}」${first.reason}，请手动调整`;
}
