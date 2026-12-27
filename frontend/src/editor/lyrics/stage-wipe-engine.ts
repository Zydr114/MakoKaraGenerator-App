// 动态打轴画布的增量扫字索引与行级元数据缓存：
// - 按 EditorLine 对象引用 WeakMap 缓存词元分类、停顿提示、多拍注音权重与无时间桥接阈值，修改单行只重算该行；
// - rAF 每帧只访问处于活跃时间区间或跨越边界的已计时行，避免 O(totalTokens) 全量扫描。

import type { RubyAnnotation } from '../../protocol';
import { isTimed, type EditorLine } from '../model/lyrics';
import { segmentTimed } from '../model/ruby-segments';
import { fromLyricTime } from '../model/time';
import { graphemes } from '../model/token-segments';
import { classifyToken, hasPhraseEndHint, isLastContentToken, type TokenKind } from '../model/token-semantics';

const LATIN_ONLY_RE = /^(?=.*\p{Script=Latin})[\p{Script=Latin}\p{M}'’＇]+$/u;

export interface StageTokenMeta {
  kind: TokenKind;
  isPhraseEnd: boolean;
  isLatin: boolean;
  hasNextLatin: boolean;
  ruby: RubyAnnotation | undefined;
}

export interface CompiledRubySeg {
  startUs: number;
  endUs: number;
  wStart: number;
  wEnd: number;
}

export interface LineTimingPlan {
  hasTiming: boolean;
  lineTimed: boolean;
  lineStartUs: number;
  lineEndUs: number;
  minStartUs: number;
  maxEndUs: number;
  tokenKinds: readonly TokenKind[];
  rubyByTokenId: ReadonlyMap<string, RubyAnnotation>;
  /** 每个无时间空白/标点对应的桥接阈值微秒（未找到有效相邻实义词元时为 undefined）。 */
  bridgeThresholdUs: readonly (number | undefined)[];
  /** 多拍注音（>=2 个合法有序分段）预计算权重表，按 tokenId 索引。 */
  multiSegsByTokenId: ReadonlyMap<string, readonly CompiledRubySeg[]>;
  /** 单个注音分段的预解析时间范围，按 `${tokenId}:${segmentId}` 索引。 */
  rubySegTimeByKey: ReadonlyMap<string, { startUs: number; endUs: number }>;
}

const tokenMetaCache = new WeakMap<EditorLine, readonly StageTokenMeta[]>();
const timingPlanCache = new WeakMap<EditorLine, LineTimingPlan>();

/** 一次遍历预计算整行词元的渲染元数据，避免 1,400 个字块反复调用 classifyToken / rubyOf / O(N^2) 扫描。 */
export function getLineTokenMeta(line: EditorLine): readonly StageTokenMeta[] {
  const cached = tokenMetaCache.get(line);
  if (cached) return cached;

  const { tokens, ruby } = line;
  const count = tokens.length;
  const rubyByTokenId = new Map<string, RubyAnnotation>();
  for (let i = 0; i < ruby.length; i++) {
    const r = ruby[i]!;
    if (!rubyByTokenId.has(r.baseTokenId)) rubyByTokenId.set(r.baseTokenId, r);
  }

  const kinds = new Array<TokenKind>(count);
  const isLatins = new Array<boolean>(count);
  const rubies = new Array<RubyAnnotation | undefined>(count);
  for (let i = 0; i < count; i++) {
    const tok = tokens[i]!;
    const kind = classifyToken(tok.text);
    const tokRuby = rubyByTokenId.get(tok.id);
    kinds[i] = kind;
    rubies[i] = tokRuby;
    isLatins[i] = kind === 'content' && !tokRuby && LATIN_ONLY_RE.test(tok.text);
  }

  const meta = new Array<StageTokenMeta>(count);
  for (let i = 0; i < count; i++) {
    const kind = kinds[i]!;
    const isPhraseEnd =
      kind === 'content' && (hasPhraseEndHint(tokens, i) || isLastContentToken(tokens, i));
    meta[i] = {
      kind,
      isPhraseEnd,
      isLatin: isLatins[i]!,
      hasNextLatin: isLatins[i]! && i + 1 < count && isLatins[i + 1]!,
      ruby: rubies[i],
    };
  }

  tokenMetaCache.set(line, meta);
  return meta;
}

/** 预编译单行的扫字计时计划（WeakMap 按 EditorLine 引用缓存）。 */
export function getLineTimingPlan(line: EditorLine): LineTimingPlan {
  const cached = timingPlanCache.get(line);
  if (cached) return cached;

  const { tokens, ruby } = line;
  const count = tokens.length;
  const rubyByTokenId = new Map<string, RubyAnnotation>();
  for (let i = 0; i < ruby.length; i++) {
    const r = ruby[i]!;
    if (!rubyByTokenId.has(r.baseTokenId)) rubyByTokenId.set(r.baseTokenId, r);
  }

  const tokenKinds = new Array<TokenKind>(count);
  const tokenTimed = new Array<boolean>(count);
  let minStartUs = Infinity;
  let maxEndUs = -Infinity;
  let hasTiming = false;

  const lineTimed = isTimed(line);
  const lineStartUs = lineTimed ? line.startUs : 0;
  const lineEndUs = lineTimed ? line.endUs : 0;
  if (lineTimed) {
    hasTiming = true;
    minStartUs = Math.min(minStartUs, lineStartUs);
    maxEndUs = Math.max(maxEndUs, lineEndUs);
  }

  const multiSegsByTokenId = new Map<string, readonly CompiledRubySeg[]>();
  const rubySegTimeByKey = new Map<string, { startUs: number; endUs: number }>();

  for (let i = 0; i < count; i++) {
    const tok = tokens[i]!;
    const kind = classifyToken(tok.text);
    tokenKinds[i] = kind;
    const timed = isTimed(tok);
    tokenTimed[i] = timed;
    if (timed) {
      hasTiming = true;
      if (tok.startUs < minStartUs) minStartUs = tok.startUs;
      if (tok.endUs > maxEndUs) maxEndUs = tok.endUs;
    }

    const tokRuby = rubyByTokenId.get(tok.id);
    if (tokRuby) {
      const rawSegs: Array<{ startUs: number; endUs: number; weight: number }> = [];
      let validMulti = timed;
      for (let s = 0; s < tokRuby.segments.length; s++) {
        const seg = tokRuby.segments[s]!;
        const parsed = fromLyricTime(seg.time);
        if (isTimed(parsed)) {
          hasTiming = true;
          if (parsed.startUs < minStartUs) minStartUs = parsed.startUs;
          if (parsed.endUs > maxEndUs) maxEndUs = parsed.endUs;
          rubySegTimeByKey.set(`${tok.id}:${seg.id}`, parsed);
        }
        if (validMulti && segmentTimed(seg) && seg.timingStatus !== 'missing' && seg.timingStatus !== 'invalid') {
          if (isTimed(parsed) && parsed.endUs > parsed.startUs) {
            const prevEnd = rawSegs.length > 0 ? rawSegs[rawSegs.length - 1]!.endUs : tok.startUs!;
            if (parsed.startUs < prevEnd || parsed.endUs > tok.endUs!) {
              rawSegs.length = 0;
              validMulti = false;
            } else {
              rawSegs.push({
                startUs: parsed.startUs,
                endUs: parsed.endUs,
                weight: Math.max(1, graphemes(seg.text).length),
              });
            }
          }
        }
      }
      if (validMulti && rawSegs.length >= 2) {
        let totalWeight = 0;
        for (let s = 0; s < rawSegs.length; s++) totalWeight += rawSegs[s]!.weight;
        let acc = 0;
        const compiled: CompiledRubySeg[] = new Array(rawSegs.length);
        for (let s = 0; s < rawSegs.length; s++) {
          const seg = rawSegs[s]!;
          const wStart = acc / totalWeight;
          acc += seg.weight;
          const wEnd = acc / totalWeight;
          compiled[s] = { startUs: seg.startUs, endUs: seg.endUs, wStart, wEnd };
        }
        multiSegsByTokenId.set(tok.id, compiled);
      }
    }
  }

  // 预计算无时间空白/标点的桥接阈值（与 computeUntimedBridgeFill 1:1 等价）
  const bridgeThresholdUs = new Array<number | undefined>(count);
  let lastTimedContentEndUs: number | undefined;
  let firstTimedContentStartUs: number | undefined;
  for (let i = 0; i < count; i++) {
    if (tokenKinds[i] === 'content' && tokenTimed[i]) {
      firstTimedContentStartUs = tokens[i]!.startUs!;
      break;
    }
  }
  for (let i = 0; i < count; i++) {
    const kind = tokenKinds[i]!;
    if (kind === 'content') {
      if (tokenTimed[i]) lastTimedContentEndUs = tokens[i]!.endUs!;
      continue;
    }
    if (tokenTimed[i]) continue;
    bridgeThresholdUs[i] = lastTimedContentEndUs !== undefined ? lastTimedContentEndUs : firstTimedContentStartUs;
  }

  const plan: LineTimingPlan = {
    hasTiming,
    lineTimed,
    lineStartUs,
    lineEndUs,
    minStartUs,
    maxEndUs,
    tokenKinds,
    rubyByTokenId,
    bridgeThresholdUs,
    multiSegsByTokenId,
    rubySegTimeByKey,
  };
  timingPlanCache.set(line, plan);
  return plan;
}

/** 使用预编译计划 O(1) 计算词元扫字进度（与 computeTokenWipeProgress + computeUntimedBridgeFill 1:1 等价）。 */
export function evalTokenWipe(
  line: EditorLine,
  plan: LineTimingPlan,
  tokenIndex: number,
  playheadUs: number,
): number {
  const token = line.tokens[tokenIndex];
  if (!token) return 0;
  const kind = plan.tokenKinds[tokenIndex]!;

  if (kind !== 'content') {
    if (isTimed(token)) {
      const span = token.endUs - token.startUs;
      if (span <= 0) return playheadUs >= token.endUs ? 1 : 0;
      return Math.min(1, Math.max(0, (playheadUs - token.startUs) / span));
    }
    const threshold = plan.bridgeThresholdUs[tokenIndex];
    return threshold !== undefined && playheadUs >= threshold ? 1 : 0;
  }

  const multi = plan.multiSegsByTokenId.get(token.id);
  if (multi) {
    if (playheadUs <= multi[0]!.startUs) return 0;
    for (let i = 0; i < multi.length; i++) {
      const seg = multi[i]!;
      if (playheadUs < seg.startUs) return seg.wStart;
      if (playheadUs < seg.endUs) {
        const span = seg.endUs - seg.startUs;
        const local = span > 0 ? Math.min(1, Math.max(0, (playheadUs - seg.startUs) / span)) : 1;
        return seg.wStart + (seg.wEnd - seg.wStart) * local;
      }
    }
    return 1;
  }

  if (!isTimed(token)) return 0;
  const span = token.endUs - token.startUs;
  if (span <= 0) return playheadUs >= token.endUs ? 1 : 0;
  return Math.min(1, Math.max(0, (playheadUs - token.startUs) / span));
}

/** 使用预编译计划 O(1) 计算单个注音分段的扫字进度。 */
export function evalRubySegWipe(
  plan: LineTimingPlan,
  tokenId: string,
  segmentId: string,
  fallbackTokenProgress: number,
  playheadUs: number,
): number {
  const range = plan.rubySegTimeByKey.get(`${tokenId}:${segmentId}`);
  if (!range) return fallbackTokenProgress;
  const span = range.endUs - range.startUs;
  if (span <= 0) return playheadUs >= range.endUs ? 1 : 0;
  return Math.min(1, Math.max(0, (playheadUs - range.startUs) / span));
}

export type LinePaintPhase = 'before' | 'active' | 'after';

export function computeLinePhase(plan: LineTimingPlan, playheadUs: number): LinePaintPhase {
  if (!plan.hasTiming || playheadUs < plan.minStartUs) return 'before';
  if (playheadUs > plan.maxEndUs) return 'after';
  return 'active';
}

export interface TimedLineEntry {
  line: EditorLine;
  plan: LineTimingPlan;
}

/** 仅提取包含任意时间的行，用于每帧 O(timedLines) / O(activeLines) 增量更新与演唱行定位。 */
export function buildTimedLineEntries(lines: readonly EditorLine[]): TimedLineEntry[] {
  const entries: TimedLineEntry[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const plan = getLineTimingPlan(line);
    if (plan.hasTiming) {
      entries.push({ line, plan });
    }
  }
  return entries;
}

/** 与 lineAt(lines, us) 语义 1:1 一致：按文档顺序返回第一个包含 playheadUs 的已计时行 ID。 */
export function findSingingLineId(timedEntries: readonly TimedLineEntry[], playheadUs: number): string | null {
  for (let i = 0; i < timedEntries.length; i++) {
    const entry = timedEntries[i]!;
    if (entry.plan.lineTimed && playheadUs >= entry.plan.lineStartUs && playheadUs < entry.plan.lineEndUs) {
      return entry.line.id;
    }
  }
  return null;
}
