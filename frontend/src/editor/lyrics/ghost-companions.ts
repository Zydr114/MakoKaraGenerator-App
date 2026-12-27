import { isTimed, type EditorLine } from '../model/lyrics';
import type { EditorState } from '../session/editor-session';

export interface GhostCompanion {
  branchId: string;
  branchName: string;
  lineId: string;
  text: string;
}

export type GhostMapState = Pick<EditorState, 'branches' | 'branchId' | 'lines' | 'linesByBranch' | 'primaryBranchId'>;

interface OtherBranchSignature {
  readonly id: string;
  readonly name: string;
  readonly role: string;
  readonly lines: readonly EditorLine[] | undefined;
}

interface TimedGhostEntry {
  readonly item: GhostCompanion;
  readonly startUs: number;
  readonly endUs: number;
  readonly order: number;
}

export interface GhostBranchIndex {
  readonly empty: boolean;
  readonly activeBranchId: string;
  readonly primaryBranchId: string | undefined;
  readonly linkedToActive: ReadonlyMap<string, readonly GhostCompanion[]>;
  readonly primaryLines: ReadonlyMap<string, GhostCompanion>;
  readonly timedByStart: readonly TimedGhostEntry[];
  readonly prefixMaxEndUs: readonly number[];
  readonly otherBranches: readonly OtherBranchSignature[];
}

export interface GhostMapCache {
  readonly index: GhostBranchIndex;
  readonly linesById: ReadonlyMap<string, EditorLine>;
  readonly map: ReadonlyMap<string, readonly GhostCompanion[]>;
}

const EMPTY_GHOST_MAP: ReadonlyMap<string, readonly GhostCompanion[]> = new Map();
const EMPTY_LINES_BY_ID: ReadonlyMap<string, EditorLine> = new Map();
const EMPTY_LINKED_MAP: ReadonlyMap<string, readonly GhostCompanion[]> = new Map();
const EMPTY_PRIMARY_MAP: ReadonlyMap<string, GhostCompanion> = new Map();

function sameGhostList(a: readonly GhostCompanion[] | undefined, b: readonly GhostCompanion[]): boolean {
  if (a === b) return true;
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ga = a[i]!;
    const gb = b[i]!;
    if (
      ga !== gb &&
      (ga.branchId !== gb.branchId || ga.branchName !== gb.branchName || ga.lineId !== gb.lineId || ga.text !== gb.text)
    ) {
      return false;
    }
  }
  return true;
}

function sameGhostMap(
  a: ReadonlyMap<string, readonly GhostCompanion[]>,
  b: ReadonlyMap<string, readonly GhostCompanion[]>,
): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, v] of b) {
    if (a.get(k) !== v) return false;
  }
  return true;
}

function canReuseGhostBranchIndex(prev: GhostBranchIndex, state: GhostMapState): boolean {
  if (prev.activeBranchId !== state.branchId || prev.primaryBranchId !== state.primaryBranchId) return false;
  const branches = state.branches ?? [];
  let otherCount = 0;
  for (let i = 0; i < branches.length; i++) {
    const b = branches[i]!;
    if (b.id === state.branchId) continue;
    const sig = prev.otherBranches[otherCount];
    if (!sig) return false;
    if (sig.id !== b.id || sig.name !== b.name || sig.role !== b.role || sig.lines !== state.linesByBranch[b.id]) {
      return false;
    }
    otherCount++;
  }
  return otherCount === prev.otherBranches.length;
}

/**
 * 构建非当前分支的显式关联索引与按 startUs 排序的时间重叠区间索引。
 * 仅依赖其他分支数据；当前分支行打拍变动时可直接 O(1) 复用。
 */
export function buildGhostBranchIndex(state: GhostMapState): GhostBranchIndex {
  const branches = state.branches ?? [];
  const otherBranches: OtherBranchSignature[] = [];
  const otherBranchDtos = [];
  for (let i = 0; i < branches.length; i++) {
    const b = branches[i]!;
    if (b.id === state.branchId) continue;
    otherBranchDtos.push(b);
    otherBranches.push({ id: b.id, name: b.name, role: b.role, lines: state.linesByBranch[b.id] });
  }

  if (branches.length < 2 || otherBranchDtos.length === 0) {
    return {
      empty: true,
      activeBranchId: state.branchId,
      primaryBranchId: state.primaryBranchId,
      linkedToActive: EMPTY_LINKED_MAP,
      primaryLines: EMPTY_PRIMARY_MAP,
      timedByStart: [],
      prefixMaxEndUs: [],
      otherBranches,
    };
  }

  const primaryBranch = otherBranchDtos.find((branch) => branch.id === state.primaryBranchId);
  const primaryLines = new Map<string, GhostCompanion>();
  const linkedToActive = new Map<string, GhostCompanion[]>();
  const timedUnsorted: TimedGhostEntry[] = [];
  let order = 0;

  for (const b of otherBranchDtos) {
    const bLines = state.linesByBranch[b.id] ?? [];
    const isPrimary = b === primaryBranch;
    const allowTimedOverlap = b.role !== 'custom';
    for (const ol of bLines) {
      if (!ol.text) continue;
      const item: GhostCompanion = { branchId: b.id, branchName: b.name, lineId: ol.id, text: ol.text };
      if (isPrimary) primaryLines.set(ol.id, item);
      if (allowTimedOverlap && isTimed(ol)) {
        timedUnsorted.push({ item, startUs: ol.startUs, endUs: ol.endUs, order: order++ });
      }
      if (!ol.primaryLineId) continue;
      const list = linkedToActive.get(ol.primaryLineId);
      if (list) list.push(item);
      else linkedToActive.set(ol.primaryLineId, [item]);
    }
  }

  // 按 startUs 升序排序并预计算前缀最大 endUs，支持 O(log M + K) 重叠查询。
  const timedByStart = timedUnsorted.sort((a, b) => (a.startUs - b.startUs) || (a.order - b.order));
  const prefixMaxEndUs = new Array<number>(timedByStart.length);
  let maxEnd = -Infinity;
  for (let i = 0; i < timedByStart.length; i++) {
    const endUs = timedByStart[i]!.endUs;
    if (endUs > maxEnd) maxEnd = endUs;
    prefixMaxEndUs[i] = maxEnd;
  }

  return {
    empty: linkedToActive.size === 0 && primaryLines.size === 0 && timedByStart.length === 0,
    activeBranchId: state.branchId,
    primaryBranchId: state.primaryBranchId,
    linkedToActive,
    primaryLines,
    timedByStart,
    prefixMaxEndUs,
    otherBranches,
  };
}

/** O(log M + K) 区间重叠查询，返回按原始分支/行顺序排列的重叠伴随行。 */
function findTimedOverlaps(index: GhostBranchIndex, lineStartUs: number, lineEndUs: number): TimedGhostEntry[] {
  const { timedByStart, prefixMaxEndUs } = index;
  if (timedByStart.length === 0) return [];

  // 二分查找首个 startUs >= lineEndUs 的位置，所有候选位于 [0, lo - 1]。
  let lo = 0;
  let hi = timedByStart.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (timedByStart[mid]!.startUs < lineEndUs) lo = mid + 1;
    else hi = mid;
  }

  const hits: TimedGhostEntry[] = [];
  for (let j = lo - 1; j >= 0; j--) {
    if (prefixMaxEndUs[j]! <= lineStartUs) break;
    const entry = timedByStart[j]!;
    if (entry.endUs > lineStartUs) hits.push(entry);
  }
  if (hits.length > 1) hits.sort((a, b) => a.order - b.order);
  return hits;
}

/**
 * 增量计算伴随 Ghost 映射：
 * - 其他分支索引与当前分支解耦，主分支单行打拍时直接复用其他分支索引；
 * - 未变动行 O(1) 沿用上一帧数组引用；
 * - 即使重新计算某行伴随内容，只要结果等价仍保留原数组引用，彻底保护 React.memo。
 */
export function computeGhostMapIncremental(state: GhostMapState, previous?: GhostMapCache): GhostMapCache {
  const indexReused = !!previous && canReuseGhostBranchIndex(previous.index, state);
  const index = indexReused ? previous!.index : buildGhostBranchIndex(state);

  if (index.empty) {
    if (previous && previous.index === index && previous.map === EMPTY_GHOST_MAP && previous.linesById.size === 0) {
      return previous;
    }
    return { index, linesById: EMPTY_LINES_BY_ID, map: EMPTY_GHOST_MAP };
  }

  const nextLinesById = new Map<string, EditorLine>();
  const nextMap = new Map<string, readonly GhostCompanion[]>();
  const prevLinesById = previous?.linesById;
  const prevMap = previous?.map;
  const hasTimedCompanions = index.timedByStart.length > 0;
  const hasPrimaryLookup = index.primaryLines.size > 0;

  for (let i = 0; i < state.lines.length; i++) {
    const line = state.lines[i]!;
    nextLinesById.set(line.id, line);
    const prevGhosts = prevMap?.get(line.id);

    // 1) 其他分支未变且当前行（或影响伴随匹配的字段）未变：直接 O(1) 复用。
    if (indexReused && prevLinesById) {
      const prevLine = prevLinesById.get(line.id);
      if (
        prevLine === line ||
        (prevLine &&
          prevLine.primaryLineId === line.primaryLineId &&
          prevLine.startUs === line.startUs &&
          prevLine.endUs === line.endUs)
      ) {
        if (prevGhosts !== undefined) nextMap.set(line.id, prevGhosts);
        continue;
      }
    }

    const linked = index.linkedToActive.get(line.id);
    const primaryItem = hasPrimaryLookup && line.primaryLineId ? index.primaryLines.get(line.primaryLineId) : undefined;
    const checkTimed = hasTimedCompanions && isTimed(line);

    // 2) 快速路径：仅存在显式关联且无主分支反查/无时间重叠候选时，直接共享索引中的数组。
    if (!primaryItem && !checkTimed) {
      if (linked && linked.length > 0) {
        nextMap.set(line.id, sameGhostList(prevGhosts, linked) ? prevGhosts! : linked);
      }
      continue;
    }

    // 3) 完整拼装：显式关联 -> 指向主分支行 -> 非 custom 时间重叠行，按 branchId:lineId 去重。
    const seen = new Set<string>();
    const companions: GhostCompanion[] = [];
    const pushUnique = (item: GhostCompanion) => {
      const k = `${item.branchId}:${item.lineId}`;
      if (seen.has(k)) return;
      seen.add(k);
      companions.push(item);
    };

    if (linked) {
      for (let j = 0; j < linked.length; j++) pushUnique(linked[j]!);
    }
    if (primaryItem) pushUnique(primaryItem);
    if (checkTimed) {
      const overlaps = findTimedOverlaps(index, line.startUs!, line.endUs!);
      for (let j = 0; j < overlaps.length; j++) pushUnique(overlaps[j]!.item);
    }

    if (companions.length > 0) {
      nextMap.set(line.id, sameGhostList(prevGhosts, companions) ? prevGhosts! : companions);
    }
  }

  const finalMap =
    nextMap.size === 0
      ? EMPTY_GHOST_MAP
      : prevMap && sameGhostMap(prevMap, nextMap)
        ? prevMap
        : nextMap;

  return { index, linesById: nextLinesById, map: finalMap };
}

/** 计算当前分支每一行对应的其他分支伴随 Ghost 行（直接关联 primaryLineId 或时间重叠）。 */
export function computeGhostMap(state: GhostMapState): ReadonlyMap<string, readonly GhostCompanion[]> {
  return computeGhostMapIncremental(state).map;
}
