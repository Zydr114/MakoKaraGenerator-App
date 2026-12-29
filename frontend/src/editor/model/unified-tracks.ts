import type { BranchTrackModel } from './branch-tracks';
import type { EditorLine } from './lyrics';

export interface StageBand {
  id: string;
  startUs: number;
  endUs: number;
  label: string;
  color: number;
  selected: boolean;
  dim?: boolean;
}

/** 与页面、选区无关的轨道。分支的有效时间在 branch.lines，原始行保留给打轴编辑。 */
export interface ContentTrack {
  id: string;
  name: string;
  kind: 'branch' | 'textBlock' | 'clip' | 'prelude';
  branchId?: string | undefined;
  branch?: BranchTrackModel | undefined;
  lines?: readonly EditorLine[] | undefined;
  bands: readonly StageBand[];
  empty: string;
  status?: string | undefined;
}

/** 堆里只保存行号。占用堆按可复用时间排序，空闲堆按行号排序。 */
class RowHeap {
  private readonly rows: number[] = [];

  constructor(private readonly priority: (row: number) => number) {}

  get top(): number | undefined {
    return this.rows[0];
  }

  push(row: number): void {
    let i = this.rows.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.priority(this.rows[parent]!) <= this.priority(row)) break;
      this.rows[i] = this.rows[parent]!;
      i = parent;
    }
    this.rows[i] = row;
  }

  pop(): number | undefined {
    const first = this.top;
    const last = this.rows.pop();
    if (last === undefined || !this.rows.length) return first;
    let i = 0;
    while (2 * i + 1 < this.rows.length) {
      let child = 2 * i + 1;
      if (child + 1 < this.rows.length && this.priority(this.rows[child + 1]!) < this.priority(this.rows[child]!)) child++;
      if (this.priority(last) <= this.priority(this.rows[child]!)) break;
      this.rows[i] = this.rows[child]!;
      i = child;
    }
    this.rows[i] = last;
    return first;
  }
}

/** 对全曲的半开区间一次分行，稳定复用最靠上的空行。最小点击宽度只影响占位，不改原始时间。 */
export function packTrackRows<T extends { startUs: number; endUs: number }>(
  items: readonly T[], key: (item: T) => string, minWidthUs = 0,
): readonly (readonly T[])[] {
  const sorted = items.filter(validRange).sort((a, b) =>
    a.startUs - b.startUs || b.endUs - a.endUs || (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const rows: T[][] = [];
  const ends: number[] = [];
  const occupied = new RowHeap(row => ends[row]!);
  const free = new RowHeap(row => row);
  const minimum = Number.isFinite(minWidthUs) ? Math.max(0, minWidthUs) : 0;
  for (const item of sorted) {
    while (occupied.top !== undefined && ends[occupied.top]! <= item.startUs) free.push(occupied.pop()!);
    const row = free.pop() ?? rows.length;
    (rows[row] ??= []).push(item);
    ends[row] = Math.max(item.endUs, item.startUs + minimum);
    occupied.push(row);
  }
  return rows;
}

function validRange({ startUs, endUs }: { startUs: number; endUs: number }): boolean {
  return Number.isSafeInteger(startUs) && Number.isSafeInteger(endUs) && startUs >= 0 && startUs < endUs;
}
