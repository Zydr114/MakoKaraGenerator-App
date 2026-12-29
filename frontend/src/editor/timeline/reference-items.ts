// 参考区的横向坐标只相对于绘图区。每个分行里的句子、字和注音沿用同一组来源 ID。
import type { BranchTrackLine, BranchTrackRuby, BranchTrackToken } from '../model/branch-tracks';
import type { Selection } from '../model/lyrics';
import { formatTime } from '../model/time';
import { endUs, hitEdges, linkedEdges, usAt, xOf, type TimedSpan, type Viewport } from '../model/timeline';
import { pickSingleTokenEdge } from '../model/timeline-overlay-layout';
import type { ContentTrack, StageBand } from '../model/unified-tracks';

type LineItem = TimedSpan & { kind: 'line'; text: string; follow: boolean };
type TokenItem = BranchTrackToken & { kind: 'token' };
type RubyItem = BranchTrackRuby & { kind: 'ruby' };
type BandItem = StageBand & { kind: 'band' };
export type ReferenceItem = LineItem | TokenItem | RubyItem | BandItem;
export type ReferenceRow = {
  kind: ReferenceItem['kind'];
  items: readonly ReferenceItem[];
};

export function referenceRows(
  track: ContentTrack, lines: readonly BranchTrackLine[], bands: readonly StageBand[], expanded: boolean,
): ReferenceRow[] {
  const { branch } = track;
  if (!branch) return [{ kind: 'band', items: bands.map(b => ({ ...b, kind: 'band' })) }];
  const rows: ReferenceRow[] = [{
    kind: 'line',
    items: lines.map(l => ({ kind: 'line', id: l.lineId, startUs: l.startUs, endUs: l.endUs, text: l.text, follow: l.follow })),
  }];
  if (expanded && branch.hasTimedTokens) {
    rows.push({
      kind: 'token',
      items: lines.flatMap(l => l.tokens.map(t => ({ ...t, kind: 'token' as const }))).sort((a, b) => a.startUs - b.startUs),
    });
  }
  if (expanded && branch.hasTimedRuby) {
    rows.push({
      kind: 'ruby',
      items: lines.flatMap(l => l.ruby.map(r => ({ ...r, kind: 'ruby' as const }))).sort((a, b) => a.startUs - b.startUs),
    });
  }
  return rows;
}

/** 已分行的句子与结构块互不重叠，二分跳过视野左侧。逐字和注音可能独立伸出所属行。 */
export function visibleItems({ items, kind }: ReferenceRow, vp: Viewport): readonly ReferenceItem[] {
  const end = endUs(vp);
  if (kind === 'token' || kind === 'ruby') return items.filter(it => it.endUs > vp.startUs && it.startUs < end);
  let min = 0, max = items.length;
  while (min < max) {
    const middle = (min + max) >>> 1;
    if (items[middle]!.endUs <= vp.startUs) min = middle + 1;
    else max = middle;
  }
  while (max < items.length && items[max]!.startUs < end) max++;
  return items.slice(min, max);
}

export function itemSelection(item: ReferenceItem): Selection | undefined {
  switch (item.kind) {
    case 'line': return { lineId: item.id };
    case 'token': return { lineId: item.lineId, tokenId: item.id };
    case 'ruby': return { lineId: item.lineId, tokenId: item.tokenId, segmentId: item.segmentId };
    case 'band': return undefined;
  }
}

export function itemLabel(item: ReferenceItem) {
  const label = item.kind === 'band' ? item.label : item.text;
  const state = item.kind === 'band' ? (item.dim ? '停用' : '')
    : item.kind === 'token' ? (item.estimated ? '逐字 · 估算' : '逐字')
    : item.kind === 'ruby' ? (item.follow ? '注音 · 跟随' : '注音')
    : item.follow ? '跟随主歌词' : '独立时间';
  return [label, state, formatTime(item.startUs) + ' – ' + formatTime(item.endUs)].filter(Boolean).join(' · ');
}

export type EditEdge = { span: ReferenceItem; edge: 'start' | 'end' };
export interface ReferenceHit {
  item?: ReferenceItem | undefined;
  edges?: readonly EditEdge[] | undefined;
  shift?: boolean;
}

export function hitReference(
  items: readonly ReferenceItem[], vp: Viewport, x: number, shiftKey: boolean,
  editable: boolean, shiftable: boolean, marked?: ReadonlySet<string>,
): ReferenceHit {
  const t = usAt(vp, x);
  const item = items.find(it => it.startUs <= t && t < it.endUs);
  if (!item) {
    // 极短块保留 12 px 的点击热区，额外的空间不提供时间手柄。
    const padded = items.find(it =>
      (it.kind === 'line' || it.kind === 'band') && it.endUs <= t && x - xOf(vp, it.startUs) < 12);
    if (padded) return { item: padded };
  }
  if (editable) {
    const spans = items.filter(it => !('follow' in it && it.follow));
    switch (spans[0]?.kind) {
      case 'line': {
        const edge = hitEdges(vp, spans, x, 6)[0];
        if (edge) {
          const span = spans.find(s => s.id === edge.id)!;
          return { item: item ?? span, edges: [{ span, edge: edge.edge }] };
        }
        break;
      }
      case 'token': {
        const edge = pickSingleTokenEdge(vp, spans, x, 6, spans.find(s => marked?.has(s.id))?.id);
        if (edge) return { item: item ?? edge.span, edges: [edge] };
        break;
      }
      case 'ruby': {
        const edges = linkedEdges(vp, spans, x, 6);
        if (edges.length) return { item: item ?? edges[0]!.span, edges: shiftKey ? edges.slice(0, 1) : edges };
        break;
      }
    }
  }
  return { item, shift: shiftable && item?.kind === 'line' && !item.follow };
}
