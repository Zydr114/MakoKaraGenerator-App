// 预编译卡拉 OK 扫字调度表与活跃时间窗口增量绘制引擎：
// - 在 state.lines / DOM 结构变更时一次性预解析 ruby 映射、字素加权分段、无时间桥接触发点与行有效时间跨度；
// - 每帧仅访问与 [min(lastUs, us), max(lastUs, us)] 重叠及上一帧活跃的行，零 Map/数组/字素切分分配；
// - 严格保持与 timing-keymap.ts（B1 分段加权、Phase 0 桥接）及 model/lyrics.ts lineAt() 1:1 语义一致。

import type { RubyAnnotation } from '../../protocol';
import { isTimed, type EditorLine } from '../model/lyrics';
import { segmentTimed } from '../model/ruby-segments';
import { fromLyricTime } from '../model/time';
import { graphemes } from '../model/token-segments';
import { classifyToken } from '../model/token-semantics';

export interface CompiledWeightedSegment {
  readonly startUs: number;
  readonly endUs: number;
  readonly wStart: number;
  readonly wEnd: number;
}

export interface CompiledRubySegmentNode {
  readonly el: HTMLElement;
  readonly timed: boolean;
  readonly startUs: number;
  readonly endUs: number;
  lastWipe: string;
}

export type CompiledTokenMode = 'untimed' | 'linear' | 'weighted' | 'bridge';

export interface CompiledTokenNode {
  readonly el: HTMLElement;
  readonly mode: CompiledTokenMode;
  readonly startUs: number;
  readonly endUs: number;
  readonly weightedSegments: readonly CompiledWeightedSegment[] | null;
  readonly rubySegments: CompiledRubySegmentNode[];
  lastWipe: string;
  lastActive: boolean;
}

export interface CompiledLineSchedule {
  readonly lineIndex: number;
  readonly lineId: string;
  readonly tokens: CompiledTokenNode[];
  hasTiming: boolean;
  minStartUs: number;
  maxEndUs: number;
  visitedStamp: number;
}

export interface SingingLineEntry {
  readonly lineId: string;
  readonly lineIndex: number;
  readonly startUs: number;
  readonly endUs: number;
}

export interface WipeSchedule {
  readonly lines: CompiledLineSchedule[];
  readonly timedLinesByStart: CompiledLineSchedule[];
  readonly timedPrefixMaxEndUs: number[];
  readonly singingLines: SingingLineEntry[];
  readonly singingPrefixMaxEndUs: number[];
  readonly hasOverlappingSingingLines: boolean;
  lastUs: number;
  paintStamp: number;
  activeLines: CompiledLineSchedule[];
  nextActiveLines: CompiledLineSchedule[];
  cachedSinging: SingingLineEntry | null;
  /** 最近一次 paintWipeSchedule 实际访问的行数（用于测试与性能诊断）。 */
  lastVisitedLineCount: number;
}

function extendLineBounds(line: CompiledLineSchedule, startUs: number, endUs: number): void {
  const lo = startUs <= endUs ? startUs : endUs;
  const hi = startUs <= endUs ? endUs : startUs;
  if (!line.hasTiming) {
    line.hasTiming = true;
    line.minStartUs = lo;
    line.maxEndUs = hi;
  } else {
    if (lo < line.minStartUs) line.minStartUs = lo;
    if (hi > line.maxEndUs) line.maxEndUs = hi;
  }
}

function compileWeightedSegments(
  tokenStartUs: number,
  tokenEndUs: number,
  ruby: RubyAnnotation,
): CompiledWeightedSegment[] | null {
  const raw: Array<{ startUs: number; endUs: number; weight: number }> = [];
  let prevEndUs = tokenStartUs;
  let totalWeight = 0;

  for (let i = 0; i < ruby.segments.length; i++) {
    const seg = ruby.segments[i]!;
    if (!segmentTimed(seg) || seg.timingStatus === 'missing' || seg.timingStatus === 'invalid') continue;
    const range = fromLyricTime(seg.time);
    if (!isTimed(range) || range.endUs <= range.startUs) continue;
    if (range.startUs < prevEndUs || range.endUs > tokenEndUs) {
      return null;
    }
    const weight = Math.max(1, graphemes(seg.text).length);
    raw.push({ startUs: range.startUs, endUs: range.endUs, weight });
    prevEndUs = range.endUs;
    totalWeight += weight;
  }

  if (raw.length < 2) return null;

  const compiled: CompiledWeightedSegment[] = new Array(raw.length);
  let accWeight = 0;
  for (let i = 0; i < raw.length; i++) {
    const seg = raw[i]!;
    const wStart = accWeight / totalWeight;
    accWeight += seg.weight;
    const wEnd = accWeight / totalWeight;
    compiled[i] = { startUs: seg.startUs, endUs: seg.endUs, wStart, wEnd };
  }
  return compiled;
}

/**
 * 在 state.lines 或舞台 DOM 变化时一次性预编译只读擦除调度表。
 */
export function compileWipeSchedule(lines: readonly EditorLine[], root: ParentNode): WipeSchedule {
  const lineCount = lines.length;
  const compiledLines: CompiledLineSchedule[] = new Array(lineCount);
  const rubyMaps: Array<Map<string, RubyAnnotation> | null> = new Array(lineCount);
  const tokenNodeLookup: Array<Array<CompiledTokenNode | undefined>> = new Array(lineCount);
  const bridgeTriggerByLine: Array<Array<number | undefined>> = new Array(lineCount);
  const isContentByLine: Array<boolean[]> = new Array(lineCount);

  const singingLines: SingingLineEntry[] = [];

  for (let li = 0; li < lineCount; li++) {
    const line = lines[li]!;
    compiledLines[li] = {
      lineIndex: li,
      lineId: line.id,
      tokens: [],
      hasTiming: false,
      minStartUs: 0,
      maxEndUs: 0,
      visitedStamp: 0,
    };

    if (isTimed(line) && line.endUs > line.startUs) {
      singingLines.push({
        lineId: line.id,
        lineIndex: li,
        startUs: line.startUs,
        endUs: line.endUs,
      });
    }

    if (line.ruby.length > 0) {
      const map = new Map<string, RubyAnnotation>();
      for (let ri = 0; ri < line.ruby.length; ri++) {
        const r = line.ruby[ri]!;
        if (!map.has(r.baseTokenId)) map.set(r.baseTokenId, r);
      }
      rubyMaps[li] = map;
    } else {
      rubyMaps[li] = null;
    }

    const tokCount = line.tokens.length;
    tokenNodeLookup[li] = new Array(tokCount);

    // 一次性分类词元并预解析每个未定时空白/标点的桥接触发时间戳（与 computeUntimedBridgeFill 1:1 对齐）。
    const isContentFlags: boolean[] = new Array(tokCount);
    let firstTimedContentStartUs: number | undefined;
    for (let ti = 0; ti < tokCount; ti++) {
      const tok = line.tokens[ti]!;
      const content = classifyToken(tok.text) === 'content';
      isContentFlags[ti] = content;
      if (content && firstTimedContentStartUs === undefined && isTimed(tok)) {
        firstTimedContentStartUs = tok.startUs;
      }
    }
    isContentByLine[li] = isContentFlags;

    const triggers: Array<number | undefined> = new Array(tokCount);
    let prevTimedContentEndUs: number | undefined;
    for (let ti = 0; ti < tokCount; ti++) {
      const tok = line.tokens[ti]!;
      if (isContentFlags[ti]) {
        if (isTimed(tok)) prevTimedContentEndUs = tok.endUs;
      } else if (!isTimed(tok)) {
        triggers[ti] = prevTimedContentEndUs !== undefined ? prevTimedContentEndUs : firstTimedContentStartUs;
      }
    }
    bridgeTriggerByLine[li] = triggers;
  }

  // 1) 绑定所有 [data-wipe-tok] 节点并预编译擦除模式。
  for (const el of root.querySelectorAll<HTMLElement>('[data-wipe-tok]')) {
    const li = Number(el.dataset.li);
    const ti = Number(el.dataset.ti);
    const line = lines[li];
    const token = line?.tokens[ti];
    if (!line || !token) continue;
    const compiledLine = compiledLines[li]!;
    const domKind = (el.dataset.kind as 'content' | 'whitespace' | 'punctuation') || 'content';

    let mode: CompiledTokenMode = 'untimed';
    let startUs = 0;
    let endUs = 0;
    let weightedSegments: CompiledWeightedSegment[] | null = null;

    if (domKind === 'content') {
      if (isTimed(token)) {
        const ruby = rubyMaps[li]?.get(token.id);
        const weighted = ruby ? compileWeightedSegments(token.startUs, token.endUs, ruby) : null;
        if (weighted) {
          mode = 'weighted';
          startUs = weighted[0]!.startUs;
          endUs = weighted[weighted.length - 1]!.endUs;
          weightedSegments = weighted;
          extendLineBounds(compiledLine, startUs, endUs);
        } else {
          mode = 'linear';
          startUs = token.startUs;
          endUs = token.endUs;
          extendLineBounds(compiledLine, startUs, endUs);
        }
      }
    } else {
      // 非实义词元（whitespace / punctuation），与 computeUntimedBridgeFill 保持一致。
      if (!isContentByLine[li]![ti]) {
        if (isTimed(token)) {
          mode = 'linear';
          startUs = token.startUs;
          endUs = token.endUs;
          extendLineBounds(compiledLine, startUs, endUs);
        } else {
          const triggerUs = bridgeTriggerByLine[li]![ti];
          if (triggerUs !== undefined) {
            mode = 'bridge';
            startUs = triggerUs;
            endUs = triggerUs;
            extendLineBounds(compiledLine, triggerUs, triggerUs);
          }
        }
      }
    }

    const node: CompiledTokenNode = {
      el,
      mode,
      startUs,
      endUs,
      weightedSegments,
      rubySegments: [],
      lastWipe: '',
      lastActive: el.dataset.active === '1',
    };
    compiledLine.tokens.push(node);
    tokenNodeLookup[li]![ti] = node;
  }

  // 2) 绑定所有 [data-wipe-rseg] 节点到其父词元条目下，彻底消除每帧 Map 与字符串键。
  for (const el of root.querySelectorAll<HTMLElement>('[data-wipe-rseg]')) {
    const li = Number(el.dataset.li);
    const ti = Number(el.dataset.ti);
    const si = Number(el.dataset.si);
    const line = lines[li];
    const token = line?.tokens[ti];
    const parentToken = tokenNodeLookup[li]?.[ti];
    if (!line || !token || !parentToken) continue;
    const ruby = rubyMaps[li]?.get(token.id);
    const seg = ruby?.segments[si];
    if (!seg) continue;

    const range = fromLyricTime(seg.time);
    const timed = isTimed(range);
    const startUs = timed ? range.startUs : 0;
    const endUs = timed ? range.endUs : 0;
    if (timed) {
      extendLineBounds(compiledLines[li]!, startUs, endUs);
    }
    parentToken.rubySegments.push({
      el,
      timed,
      startUs,
      endUs,
      lastWipe: '',
    });
  }

  // 3) 按 minStartUs 排序有时间跨度的行并构建前缀最大 maxEndUs 索引。
  const timedLinesByStart = compiledLines.filter((l) => l.hasTiming);
  timedLinesByStart.sort((a, b) => a.minStartUs - b.minStartUs || a.lineIndex - b.lineIndex);
  const timedPrefixMaxEndUs: number[] = new Array(timedLinesByStart.length);
  let maxEnd = -Infinity;
  for (let i = 0; i < timedLinesByStart.length; i++) {
    const end = timedLinesByStart[i]!.maxEndUs;
    if (end > maxEnd) maxEnd = end;
    timedPrefixMaxEndUs[i] = maxEnd;
  }

  // 4) 按 startUs 排序定时演唱行并构建前缀最大 endUs 索引，同时检测是否存在重叠。
  singingLines.sort((a, b) => a.startUs - b.startUs || a.lineIndex - b.lineIndex);
  const singingPrefixMaxEndUs: number[] = new Array(singingLines.length);
  let singingMaxEnd = -Infinity;
  let hasOverlappingSingingLines = false;
  for (let i = 0; i < singingLines.length; i++) {
    const entry = singingLines[i]!;
    if (i > 0 && entry.startUs < singingMaxEnd) {
      hasOverlappingSingingLines = true;
    }
    if (entry.endUs > singingMaxEnd) singingMaxEnd = entry.endUs;
    singingPrefixMaxEndUs[i] = singingMaxEnd;
  }

  return {
    lines: compiledLines,
    timedLinesByStart,
    timedPrefixMaxEndUs,
    singingLines,
    singingPrefixMaxEndUs,
    hasOverlappingSingingLines,
    lastUs: Number.NaN,
    paintStamp: 0,
    activeLines: [],
    nextActiveLines: [],
    cachedSinging: null,
    lastVisitedLineCount: 0,
  };
}

function evalTokenProgress(node: CompiledTokenNode, us: number): number {
  switch (node.mode) {
    case 'untimed':
      return 0;
    case 'bridge':
      return us >= node.startUs ? 1 : 0;
    case 'linear': {
      const span = node.endUs - node.startUs;
      if (span <= 0) return us >= node.endUs ? 1 : 0;
      return Math.min(1, Math.max(0, (us - node.startUs) / span));
    }
    case 'weighted': {
      const segs = node.weightedSegments!;
      if (us <= segs[0]!.startUs) return 0;
      for (let i = 0; i < segs.length; i++) {
        const seg = segs[i]!;
        if (us < seg.startUs) return seg.wStart;
        if (us < seg.endUs) {
          const span = seg.endUs - seg.startUs;
          const local = span > 0 ? Math.min(1, Math.max(0, (us - seg.startUs) / span)) : 1;
          return seg.wStart + (seg.wEnd - seg.wStart) * local;
        }
      }
      return 1;
    }
  }
}

function evalRubySegmentProgress(seg: CompiledRubySegmentNode, fallbackProgress: number, us: number): number {
  if (!seg.timed) return fallbackProgress;
  const span = seg.endUs - seg.startUs;
  if (span <= 0) return us >= seg.endUs ? 1 : 0;
  return Math.min(1, Math.max(0, (us - seg.startUs) / span));
}

function paintLine(line: CompiledLineSchedule, us: number): boolean {
  let lineInProgress = false;
  const tokens = line.tokens;
  for (let i = 0; i < tokens.length; i++) {
    const item = tokens[i]!;
    const progress = evalTokenProgress(item, us);
    const pct = `${(progress * 100).toFixed(2)}%`;
    if (pct !== item.lastWipe) {
      item.el.style.setProperty('--wipe', pct);
      item.lastWipe = pct;
    }
    const active = progress > 0.001 && progress < 0.999;
    if (active !== item.lastActive) {
      if (active) item.el.dataset.active = '1';
      else delete item.el.dataset.active;
      item.lastActive = active;
    }
    if ((progress > 0 && progress < 1) || active) {
      lineInProgress = true;
    }

    const rsegs = item.rubySegments;
    for (let j = 0; j < rsegs.length; j++) {
      const rseg = rsegs[j]!;
      const rProgress = evalRubySegmentProgress(rseg, progress, us);
      const rPct = `${(rProgress * 100).toFixed(2)}%`;
      if (rPct !== rseg.lastWipe) {
        rseg.el.style.setProperty('--wipe', rPct);
        rseg.lastWipe = rPct;
      }
      if (rProgress > 0 && rProgress < 1) {
        lineInProgress = true;
      }
    }
  }
  return lineInProgress;
}

/** 二分查找最后一个满足 arr[i].minStartUs <= target 的下标；若无则返回 -1。 */
function upperBoundTimedLine(arr: readonly CompiledLineSchedule[], target: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]!.minStartUs <= target) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 二分查找最后一个满足 arr[i].startUs <= target 的下标；若无则返回 -1。 */
function upperBoundSingingLine(arr: readonly SingingLineEntry[], target: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]!.startUs <= target) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/**
 * 加速版当前演唱行查找：优先 O(1) 检查缓存行，未命中时使用预排序定时行 + 前缀最大结束时间索引。
 * 严格保持与 model/lyrics.ts `lineAt(lines, us)` 一致的首次匹配语义（文档顺序最小 lineIndex）。
 */
export function findSingingLineId(schedule: WipeSchedule, us: number): string | null {
  const cached = schedule.cachedSinging;
  if (!schedule.hasOverlappingSingingLines && cached && us >= cached.startUs && us < cached.endUs) {
    return cached.lineId;
  }

  const singingLines = schedule.singingLines;
  const upper = upperBoundSingingLine(singingLines, us);
  if (upper < 0) {
    schedule.cachedSinging = null;
    return null;
  }

  const prefixMax = schedule.singingPrefixMaxEndUs;
  let best: SingingLineEntry | null = null;
  for (let i = upper; i >= 0; i--) {
    if (prefixMax[i]! <= us) break;
    const candidate = singingLines[i]!;
    if (us < candidate.endUs) {
      if (best === null || candidate.lineIndex < best.lineIndex) {
        best = candidate;
      }
    }
  }

  schedule.cachedSinging = best;
  return best ? best.lineId : null;
}

/**
 * 将调度表绘制到指定播放头位置 us，返回当前演唱行 ID（无则返回 null）。
 * - forceFull 为 true 或首次绘制时执行零分配全量扫描；
 * - 顺序播放时仅访问与 [min(lastUs, us), max(lastUs, us)] 重叠及上一帧活跃的行。
 */
export function paintWipeSchedule(schedule: WipeSchedule, us: number, forceFull = false): string | null {
  const prevUs = schedule.lastUs;
  if (!forceFull && us === prevUs) {
    schedule.lastVisitedLineCount = 0;
    return findSingingLineId(schedule, us);
  }

  const nextActive = schedule.nextActiveLines;
  nextActive.length = 0;
  let visited = 0;

  if (forceFull || Number.isNaN(prevUs)) {
    const allLines = schedule.lines;
    for (let i = 0; i < allLines.length; i++) {
      const line = allLines[i]!;
      visited++;
      if (paintLine(line, us)) {
        nextActive.push(line);
      }
    }
  } else {
    const stamp = ++schedule.paintStamp;
    const prevActive = schedule.activeLines;
    for (let i = 0; i < prevActive.length; i++) {
      const line = prevActive[i]!;
      line.visitedStamp = stamp;
      visited++;
      if (paintLine(line, us)) {
        nextActive.push(line);
      }
    }

    const windowStart = prevUs <= us ? prevUs : us;
    const windowEnd = prevUs <= us ? us : prevUs;
    const timed = schedule.timedLinesByStart;
    const upper = upperBoundTimedLine(timed, windowEnd);
    const prefixMax = schedule.timedPrefixMaxEndUs;
    for (let i = upper; i >= 0; i--) {
      if (prefixMax[i]! < windowStart) break;
      const line = timed[i]!;
      if (line.maxEndUs >= windowStart && line.visitedStamp !== stamp) {
        line.visitedStamp = stamp;
        visited++;
        if (paintLine(line, us)) {
          nextActive.push(line);
        }
      }
    }
  }

  const oldActive = schedule.activeLines;
  schedule.activeLines = nextActive;
  schedule.nextActiveLines = oldActive;
  schedule.lastUs = us;
  schedule.lastVisitedLineCount = visited;
  return findSingingLineId(schedule, us);
}
