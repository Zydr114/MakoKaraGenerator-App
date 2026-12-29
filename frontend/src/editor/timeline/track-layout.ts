import type { BranchTrackLine } from '../model/branch-tracks';
import type { EditorLine } from '../model/lyrics';
import { packTrackRows, type ContentTrack, type StageBand } from '../model/unified-tracks';

export interface PackedTrack {
  track: ContentTrack;
  rows: readonly (readonly BranchTrackLine[])[];
  bandRows: readonly (readonly StageBand[])[];
}

export interface BandSelection {
  trackId: string;
  ids: readonly string[];
}

/** 分行与选区分开，避免选择、播放和平移循环重复排序整首歌。 */
export function packContent(tracks: readonly ContentTrack[], minimumUs: number): PackedTrack[] {
  return tracks.map(track => ({
    track,
    rows: track.branch ? packTrackRows(track.branch.lines, line => line.lineId, minimumUs) : [],
    bandRows: track.bands.length ? packTrackRows(track.bands, band => band.id, minimumUs) : [],
  }));
}

export function markBands(packed: readonly PackedTrack[], selection?: BandSelection): readonly PackedTrack[] {
  if (!selection?.ids.length) return packed;
  const selected = new Set(selection.ids);
  return packed.map(group => group.track.id !== selection.trackId ? group : {
    ...group, bandRows: group.bandRows.map(row => row.map(band =>
      selected.has(band.id) ? { ...band, selected: true } : band)),
  });
}

export function referenceCapacity(content: readonly PackedTrack[], expanded: ReadonlySet<string>): number {
  let total = 0;
  let smallest = Infinity;
  for (const { track, rows, bandRows } of content) {
    const detail = expanded.has(track.id) && track.branch
      ? Number(track.branch.hasTimedTokens) + Number(track.branch.hasTimedRuby) : 0;
    const count = Math.max(1, rows.length * (1 + detail), bandRows.length);
    total += count;
    smallest = Math.min(smallest, count);
  }
  return content.length > 1 ? total - smallest : 0;
}

const NO_LINES: readonly EditorLine[] = [];

/** 切换计时模式后原始行可能仍带旧时间。跟随轨只使用关联主行的生效区间。 */
export function stageLyrics(track: ContentTrack | undefined) {
  if (!track?.branch || track.branch.timingMode === 'none') return { lines: NO_LINES };
  if (track.branch.timingMode === 'independent') return { lines: track.lines ?? NO_LINES };
  const followSpans = new Map(track.branch.lines.map(line => [line.lineId, line]));
  const lines: EditorLine[] = track.branch.lines.map(line => ({
    id: line.lineId, branchId: track.branch!.branchId, text: line.text, tokens: [], ruby: [],
  }));
  return { lines, followSpans };
}

export function trackPage(track: PackedTrack | undefined, id: string, rowsPerPage: number, pagesPerRow: number, ruby: boolean) {
  const row = track?.track.branch
    ? track.rows.findIndex(items => items.some(item => item.lineId === id))
    : track?.bandRows.findIndex(items => items.some(item => item.id === id)) ?? -1;
  return Math.floor(Math.max(0, row) / rowsPerPage) * pagesPerRow + (ruby ? pagesPerRow - 1 : 0);
}
