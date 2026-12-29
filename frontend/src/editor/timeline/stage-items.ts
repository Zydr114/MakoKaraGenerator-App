// 当前轨命中、悬停和键盘导航共用对象标识。只在轨道数据变化时重建，播放和水平平移不重新分行。
import { isTimed, type EditorLine, type Selection } from '../model/lyrics';
import type { RubyBand } from '../model/ruby-segments';
import { formatTime } from '../model/time';
import type { TimedSpan } from '../model/timeline';
import type {
  OverlayHit, OverlayLineSpan, OverlayTokenSpan,
} from '../model/timeline-overlay-layout';
import type { StageClipTrack } from './acoustic-stage-draw';

export interface StageItem {
  row: number;
  span: TimedSpan;
  label: string;
  status: string;
  selection?: Selection;
  track?: StageClipTrack;
  selected?: boolean;
}

export function stageItemLabel(item: StageItem): string {
  const { span, label, status } = item;
  return [label, status, formatTime(span.startUs) + ' – ' + formatTime(span.endUs)].filter(Boolean).join(' · ');
}

// 保持每句内部的顺序和对象引用。绘制时选中句最后落笔，命中时从最后一个开始找。
export function lineOnTop<T extends { id: string; lineId?: string }>(items: readonly T[], lineId?: string): readonly T[] {
  if (!lineId) return items;
  const front: T[] = [];
  const rest: T[] = [];
  for (const item of items) {
    if ((item.lineId ?? item.id) === lineId) front.push(item);
    else rest.push(item);
  }
  return front.length ? rest.concat(front) : items;
}

export function buildStageItems(
  lines: readonly EditorLine[],
  rubyBands: readonly RubyBand[],
  tracks: readonly StageClipTrack[] | undefined,
  follows: ReadonlyMap<string, { startUs: number; endUs: number }> | undefined,
  lineRows: readonly (readonly string[])[] | undefined,
) {
  const indices = new Map<string, number>();
  lineRows?.forEach((row, i) => { for (const id of row) indices.set(id, i); });
  const bySpan = new Map<TimedSpan, StageItem>();
  const lineSpans: OverlayLineSpan[] = [];
  const tokenSpans: OverlayTokenSpan[] = [];
  const rubySpans: RubyBand[] = [];
  for (const line of lines) {
    const row = indices.get(line.id) ?? 0;
    const follow = follows?.get(line.id);
    const range = follow ?? (isTimed(line) ? line : undefined);
    if (range && (!lineRows || indices.has(line.id))) {
      const span = { id: line.id, lineId: line.id, startUs: range.startUs, endUs: range.endUs, follow: !!follow };
      lineSpans.push(span);
      bySpan.set(span, { row, span, label: line.text, status: follow ? '跟随主歌词' : '独立计时', selection: { lineId: line.id } });
    }
    if (follow) continue;
    for (const token of line.tokens) {
      if (!isTimed(token)) continue;
      const span = { id: token.id, lineId: line.id, tokenId: token.id, startUs: token.startUs, endUs: token.endUs };
      tokenSpans.push(span);
      bySpan.set(span, {
        row, span, label: token.text, status: token.status === 'estimated' ? '逐字 · 估算' : '逐字',
        selection: { lineId: line.id, tokenId: token.id },
      });
    }
  }
  for (const band of rubyBands) {
    if (follows?.has(band.lineId)) continue;
    rubySpans.push(band);
    bySpan.set(band, {
      row: indices.get(band.lineId) ?? 0, span: band, label: band.text, status: band.follow ? '注音 · 跟随' : '注音',
      selection: { lineId: band.lineId, tokenId: band.tokenId, segmentId: band.segmentId },
    });
  }
  const clipTracks = (tracks ?? []).map((track, row) => track.bands.map(band => {
    const span = { id: band.id, bandId: band.id, startUs: band.startUs, endUs: band.endUs };
    bySpan.set(span, { row, span, label: band.label, status: band.dim ? '停用' : '', track, selected: band.selected });
    return span;
  }));

  function itemAt(hit: OverlayHit): StageItem | undefined {
    switch (hit.kind) {
      case 'lineBody':
      case 'lineEdge': return bySpan.get(hit.line);
      case 'rubyBody': return bySpan.get(hit.ruby);
      case 'tokenBody': return bySpan.get(hit.token);
      case 'tokenEdge':
      case 'rubyEdge': return bySpan.get(hit.targets[0]!.span);
      case 'clipTrack': {
        const block = clipTracks[hit.trackIndex]?.find(span => span.bandId === hit.bandId);
        return block && bySpan.get(block);
      }
      default: return undefined;
    }
  }
  // 大工程不在播放或打拍时为键盘遍历预先排序。
  let ordered: StageItem[] | undefined;
  function keyboardItems() {
    return ordered ??= [...bySpan.values()].sort((a, b) => a.row - b.row || a.span.startUs - b.span.startUs);
  }
  return { lines: lineSpans, tokens: tokenSpans, ruby: rubySpans, clipTracks, itemAt, keyboardItems };
}
