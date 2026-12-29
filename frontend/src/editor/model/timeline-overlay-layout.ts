// 覆盖式声学舞台（Overlay Acoustic Stage）的纯垂直几何与指针命中判定模型。
// 分行结果贯穿波形、命中和键盘导航。当前轨的胶囊从两侧向中间排，保留可拖听的核心声学区。

import { hitEdges, hitSpan, linkedEdges, usAt, xOf, type TimedSpan, type Viewport } from './timeline';

export const OVERLAY_RULER_HEIGHT = 22;
export const OVERLAY_LINE_BAR_HEIGHT = 22;
export const OVERLAY_RUBY_BAR_HEIGHT = 18;
export const OVERLAY_TOKEN_BAR_HEIGHT = 26;
export const OVERLAY_CLIP_TRACK_HEIGHT = 22;
export const OVERLAY_STAGE_PADDING_Y = 4;
export const OVERLAY_BAND_GAP = 3;
export const OVERLAY_NATURAL_STAGE_HEIGHT = 144;
export const OVERLAY_MIN_STAGE_HEIGHT = 104;

export interface VerticalBand {
  top: number;
  height: number;
  bottom: number;
}

export interface OverlayLyricRow {
  index: number;
  lineBar: VerticalBand;
  rubyBar: VerticalBand;
  tokenBar: VerticalBand;
}

export interface OverlayStageGeometry {
  ruler: VerticalBand;
  stage: VerticalBand;
  lineBar: VerticalBand;
  /** 行顶条下方到注音/Token 胶囊顶部的无遮挡核心声学透视区。 */
  acousticCore: VerticalBand;
  /** 仅当 showRuby 为 true 时有非零高度。 */
  rubyBar: VerticalBand;
  tokenBar: VerticalBand;
  clipsTop: number;
  clipTrackHeight: number;
  clipTrackCount: number;
  showRuby: boolean;
  totalHeight: number;
  /** 紧凑布局允许多行注音共用一条带，歌词和逐字始终各自分行。 */
  sharedRuby: boolean;
  lyricRows: readonly OverlayLyricRow[];
  clipRows: readonly { index: number; area: VerticalBand }[];
  compactOverlay: boolean;
}

function band(top: number, height: number): VerticalBand {
  const safeHeight = Math.max(0, height);
  return { top, height: safeHeight, bottom: top + safeHeight };
}

interface OverlayStageOptions {
  showRuby: boolean;
  clipTrackCount: number;
  /** 外部指定的总画布高度（包含标尺），缺省时采用自然高度。 */
  totalHeight?: number | undefined;
  /** 传入行高启用统一轨道布局。 */
  rowHeight?: number | undefined;
  lineRowCount?: number | undefined;
  showTokens?: boolean | undefined;
}

function currentTrackGeometry(options: OverlayStageOptions, rowHeight: number): OverlayStageGeometry {
  const ruler = band(0, rowHeight <= 20 ? 20 : 22);
  const stage = band(ruler.bottom, (options.totalHeight ?? ruler.bottom + OVERLAY_NATURAL_STAGE_HEIGHT) - ruler.bottom);
  const structure = options.clipTrackCount > 0;
  const count = structure ? options.clipTrackCount : Math.max(1, options.lineRowCount ?? 1);
  const showTokens = !structure && (options.showTokens ?? true);
  const showRuby = !structure && options.showRuby;
  // 每个分行始终可见。上下各留 2px，中间留 20px 给拖听，拥挤时先让注音共用一条带，再等比压低行高。
  const top = stage.top + 2;
  const bottom = stage.bottom - 2;
  const minCore = 20;
  const available = Math.max(0, bottom - top - minCore);
  const sharedRuby = showRuby && count > 1 && available < count * (2 + Number(showTokens)) * rowHeight;
  const details = Number(showTokens) + Number(showRuby && !sharedRuby);
  const upper = showTokens || showRuby ? count : Math.ceil(count / 2);
  const lower = count - upper + details * count + Number(sharedRuby);
  const pitch = Math.min(rowHeight, available / (upper + lower));
  const coreTop = top + upper * pitch;
  const coreBottom = bottom - lower * pitch;
  const inset = Math.min(1, pitch / 16);
  const slot = (y: number) => band(y + inset, pitch - 2 * inset);
  const emptyTop = band(top, 0);
  const emptyBottom = band(bottom, 0);
  const commonRuby = sharedRuby ? slot(coreBottom) : undefined;
  const lyricRows: OverlayLyricRow[] = [];
  const clipRows: OverlayStageGeometry['clipRows'][number][] = [];
  for (let index = 0; index < count; index++) {
    const area = slot(index < upper ? top + index * pitch : coreBottom + (index - upper) * pitch);
    if (structure) {
      clipRows.push({ index, area });
    } else {
      const detailTop = coreBottom + (Number(sharedRuby) + index * details) * pitch;
      lyricRows.push({
        index,
        lineBar: area,
        rubyBar: commonRuby ?? (showRuby ? slot(detailTop) : emptyBottom),
        tokenBar: showTokens ? slot(detailTop + (details - 1) * pitch) : emptyBottom,
      });
    }
  }
  return {
    ruler, stage, showRuby, sharedRuby, lyricRows, clipRows,
    compactOverlay: true,
    totalHeight: stage.bottom,
    acousticCore: band(coreTop, Math.max(minCore, coreBottom - coreTop)),
    lineBar: lyricRows[0]?.lineBar ?? emptyTop,
    rubyBar: lyricRows[0]?.rubyBar ?? emptyBottom,
    tokenBar: lyricRows[0]?.tokenBar ?? emptyBottom,
    clipsTop: stage.bottom,
    clipTrackHeight: pitch,
    clipTrackCount: options.clipTrackCount,
  };
}

/** 计算覆盖式声学舞台的完整垂直分区几何。 */
export function computeOverlayStageGeometry(options: OverlayStageOptions): OverlayStageGeometry {
  if (options.rowHeight) return currentTrackGeometry(options, options.rowHeight);
  const { showRuby, clipTrackCount, totalHeight } = options;
  const clipsHeight = Math.max(0, clipTrackCount) * OVERLAY_CLIP_TRACK_HEIGHT;
  const naturalStage = OVERLAY_NATURAL_STAGE_HEIGHT + (showRuby ? OVERLAY_RUBY_BAR_HEIGHT + OVERLAY_BAND_GAP : 0);
  const stageHeight =
    totalHeight === undefined
      ? naturalStage
      : Math.max(OVERLAY_MIN_STAGE_HEIGHT, totalHeight - OVERLAY_RULER_HEIGHT - clipsHeight);

  const ruler = band(0, OVERLAY_RULER_HEIGHT);
  const stage = band(ruler.bottom, stageHeight);
  const lineBar = band(stage.top + OVERLAY_STAGE_PADDING_Y, OVERLAY_LINE_BAR_HEIGHT);
  const tokenTop = Math.max(lineBar.bottom + OVERLAY_BAND_GAP, stage.bottom - OVERLAY_STAGE_PADDING_Y - OVERLAY_TOKEN_BAR_HEIGHT);
  const tokenBar = band(tokenTop, OVERLAY_TOKEN_BAR_HEIGHT);

  const rubyBar = showRuby
    ? band(Math.max(lineBar.bottom + OVERLAY_BAND_GAP, tokenBar.top - OVERLAY_BAND_GAP - OVERLAY_RUBY_BAR_HEIGHT), OVERLAY_RUBY_BAR_HEIGHT)
    : band(tokenBar.top, 0);

  const coreBottom = showRuby ? rubyBar.top : tokenBar.top;
  const acousticCore = band(lineBar.bottom, Math.max(0, coreBottom - lineBar.bottom));
  const clipsTop = stage.bottom;

  return {
    compactOverlay: false,
    sharedRuby: false,
    lyricRows: [{ index: 0, lineBar, rubyBar, tokenBar }],
    clipRows: Array.from({ length: clipTrackCount }, (_, index) => ({
      index, area: band(clipsTop + index * OVERLAY_CLIP_TRACK_HEIGHT, OVERLAY_CLIP_TRACK_HEIGHT),
    })),
    ruler,
    stage,
    lineBar,
    acousticCore,
    rubyBar,
    tokenBar,
    clipsTop,
    clipTrackHeight: OVERLAY_CLIP_TRACK_HEIGHT,
    clipTrackCount: Math.max(0, clipTrackCount),
    showRuby,
    totalHeight: clipsTop + clipsHeight,
  };
}

export interface OverlayLineSpan extends TimedSpan {
  lineId: string;
  follow?: boolean | undefined;
}

export interface OverlayTokenSpan extends TimedSpan {
  lineId: string;
  tokenId: string;
}

export interface OverlayRubySpan extends TimedSpan {
  lineId: string;
  tokenId: string;
  rubyId: string;
  segmentId: string;
  follow?: boolean | undefined;
}

export interface OverlayClipSpan extends TimedSpan {
  bandId: string;
}

export interface OverlayHitData {
  lines: readonly OverlayLineSpan[];
  tokens: readonly OverlayTokenSpan[];
  ruby: readonly OverlayRubySpan[];
  rowByLine?: ReadonlyMap<string, OverlayLyricRow> | undefined;
  clipTracks?: readonly (readonly OverlayClipSpan[])[] | undefined;
}

/** 绘制与命中共用全曲行号。未完成整句打拍时，已有的字和活动拍点仍属于第一行。 */
export function visibleLyricRows(
  geometry: OverlayStageGeometry,
  lineRows: readonly (readonly string[])[] | undefined,
  lines: readonly { id: string; startUs?: number | undefined; endUs?: number | undefined }[],
  follows?: ReadonlyMap<string, unknown>,
): ReadonlyMap<string, OverlayLyricRow> | undefined {
  if (!lineRows) return undefined;
  const rows = new Map<string, OverlayLyricRow>();
  for (const row of geometry.lyricRows) {
    for (const id of lineRows[row.index] ?? []) rows.set(id, row);
    if (row.index === 0) {
      for (const line of lines) {
        if (!follows?.has(line.id) && (line.startUs === undefined || line.endUs === undefined)) rows.set(line.id, row);
      }
    }
  }
  return rows;
}

/** 真实色带优先。极窄块的补充热区仅供选中，不作为可编辑的端点。 */
function hitBlock<T extends TimedSpan>(vp: Viewport, spans: readonly T[], x: number, compact: boolean): T | undefined {
  const body = hitSpan(vp, spans, x) as T | undefined;
  if (body || !compact) return body;
  return spans.find((span) => {
    const offset = x - xOf(vp, span.startUs);
    return offset >= 0 && offset < 12 && xOf(vp, span.endUs) > 0;
  });
}

export interface OverlayEditPermissions {
  lineEdge: boolean;
  lineShift: boolean;
  tokenEdge: boolean;
  rubyEdge: boolean;
  /** 当前选中的 Token ID：在相邻两个 Token 共用边界处拖动时，优先抓取当前选中 Token 的边缘。 */
  selectedTokenId?: string | undefined;
  /** 按住断开修饰键（如 Shift）时，注音边界只抓单个边界而不联动。 */
  singleEdgeOnly?: boolean | undefined;
  tolerancePx?: number | undefined;
}

export type OverlayHit =
  | { kind: 'ruler' }
  | { kind: 'lineEdge'; line: OverlayLineSpan; edge: 'start' | 'end' }
  | { kind: 'lineBody'; line: OverlayLineSpan; shiftable: boolean }
  | { kind: 'rubyEdge'; targets: Array<{ span: OverlayRubySpan; edge: 'start' | 'end' }> }
  | { kind: 'rubyBody'; ruby: OverlayRubySpan }
  | { kind: 'tokenEdge'; targets: Array<{ span: OverlayTokenSpan; edge: 'start' | 'end' }>; inCore: boolean }
  | { kind: 'tokenBody'; token: OverlayTokenSpan }
  | { kind: 'clipTrack'; trackIndex: number; bandId?: string | undefined }
  | { kind: 'acousticEmpty'; inLineBand: boolean };

function inBand(y: number, target: VerticalBand): boolean {
  return target.height > 0 && y >= target.top && y < target.bottom;
}

function pickEdges<T extends TimedSpan>(
  viewport: Viewport,
  spans: readonly T[],
  x: number,
  tolerancePx: number,
  singleEdgeOnly: boolean,
): Array<{ span: T; edge: 'start' | 'end' }> {
  const linked = linkedEdges(viewport, spans, x, tolerancePx);
  if (linked.length === 0) return [];
  return singleEdgeOnly ? [linked[0]!] : linked;
}

/**
 * 拾取单个 Token 边界（绝不联动相邻 Token）：
 * - 若指针同时命中相邻两个 Token 的共用边界，优先命中当前已选中的 Token；
 * - 否则按指针在边界左侧/右侧归属（左归前一个的 end，右归后一个的 start）。
 */
export function pickSingleTokenEdge<T extends TimedSpan>(
  viewport: Viewport,
  spans: readonly T[],
  x: number,
  tolerancePx: number,
  selectedId?: string | undefined,
): { span: T; edge: 'start' | 'end' } | undefined {
  const hits = hitEdges(viewport, spans, x, tolerancePx);
  const first = hits[0];
  if (!first) return undefined;
  const byId = new Map(spans.map((s) => [s.id, s]));
  const edgeUs = (hit: (typeof hits)[number]) => {
    const span = byId.get(hit.id)!;
    return hit.edge === 'start' ? span.startUs : span.endUs;
  };
  const boundaryUs = edgeUs(first);
  const sameBoundary = hits.filter((hit) => edgeUs(hit) === boundaryUs);

  if (selectedId) {
    const preferred = sameBoundary.find((hit) => hit.id === selectedId);
    if (preferred) return { span: byId.get(preferred.id)!, edge: preferred.edge };
  }

  if (sameBoundary.length > 1) {
    const boundaryX = xOf(viewport, boundaryUs);
    const wantedEdge: 'start' | 'end' = x <= boundaryX ? 'end' : 'start';
    const sideMatch = sameBoundary.find((hit) => hit.edge === wantedEdge);
    if (sideMatch) return { span: byId.get(sideMatch.id)!, edge: sideMatch.edge };
  }

  return { span: byId.get(first.id)!, edge: first.edge };
}

/**
 * 计算单 Token 边界拖动时的安全夹紧区间 [minUs, maxUs]：
 * 仅允许移动当前 Token 自身边界，不得越过自身另一端，也不得越过同行相邻 Token 的边界（避免后端拒绝重叠）。
 */
export function tokenEdgeDragBounds<T extends TimedSpan>(
  lineTokens: readonly T[],
  tokenId: string,
  edge: 'start' | 'end',
): { minUs: number; maxUs: number } {
  const sorted = [...lineTokens].sort((a, b) => a.startUs - b.startUs || a.endUs - b.endUs);
  const idx = sorted.findIndex((t) => t.id === tokenId);
  if (idx < 0) return { minUs: 0, maxUs: Number.POSITIVE_INFINITY };
  const current = sorted[idx]!;
  const prev = idx > 0 ? sorted[idx - 1] : undefined;
  const next = idx + 1 < sorted.length ? sorted[idx + 1] : undefined;

  if (edge === 'start') {
    return {
      minUs: prev ? Math.max(0, prev.endUs) : 0,
      maxUs: Math.max(0, current.endUs - 1),
    };
  }
  return {
    minUs: current.startUs + 1,
    maxUs: next ? Math.max(current.startUs + 1, next.startUs) : Number.POSITIVE_INFINITY,
  };
}

/**
 * 覆盖式声学舞台命中判定：
 * 1. 顶部标尺区：点击/拖拽播放头
 * 2. 行顶条：优先命中行起止边界（可编辑且非跟随行），否则命中行体（支持整行平移或点选）
 * 3. 注音带（存在时）：优先命中非跟随注音片段边界，否则命中注音胶囊体
 * 4. Token 胶囊条：优先命中 Token 边界（默认联动相邻共用边界，单边修饰键断开），否则命中 Token 胶囊体
 * 5. 核心声学透视区：优先命中贯穿全高的 Token 边界切分线（悬停浮现 Pill 抓手），否则落入声学空白（拖拽 Scrub 或只读框选）
 * 6. 结构色块按同一分行几何命中，空白透传给波形
 */
export function hitTestOverlayStage(
  geometry: OverlayStageGeometry,
  viewport: Viewport,
  x: number,
  y: number,
  data: OverlayHitData,
  permissions: OverlayEditPermissions,
): OverlayHit {
  const tolerancePx = permissions.tolerancePx ?? 6;
  const singleEdgeOnly = permissions.singleEdgeOnly ?? false;

  if (y < geometry.ruler.bottom) {
    return { kind: 'ruler' };
  }

  const clip = geometry.clipRows.find((row) => inBand(y, row.area));
  if (clip) {
    const spans = data.clipTracks?.[clip.index] ?? [];
    const item = hitBlock(viewport, spans, x, geometry.compactOverlay);
    if (item) return { kind: 'clipTrack', trackIndex: clip.index, bandId: item.bandId };
    if (!geometry.compactOverlay) return { kind: 'clipTrack', trackIndex: clip.index };
  }

  const empty = { kind: 'acousticEmpty', inLineBand: false } as const;
  // 多行的同一时刻可能有多条切分线重合。此时仅允许在对应字条上改动，保留中间拖听区域。
  const row = geometry.lyricRows.length === 1
    ? geometry.lyricRows[0]
    : geometry.lyricRows.find((item) => inBand(y, item.lineBar) || inBand(y, item.rubyBar) || inBand(y, item.tokenBar));
  if (!row) return empty;
  const inRow = <T extends { lineId: string }>(spans: readonly T[]) => data.rowByLine
    ? spans.filter((item) => data.rowByLine!.get(item.lineId)?.index === row.index)
    : spans;
  // 行顶条
  if (inBand(y, row.lineBar)) {
    const lines = inRow(data.lines);
    const line = hitBlock(viewport, lines, x, geometry.compactOverlay);
    if (line && x > xOf(viewport, line.endUs)) return { kind: 'lineBody', line, shiftable: false };
    if (permissions.lineEdge) {
      const editableLines = lines.filter((item) => !item.follow);
      const edge = hitEdges(viewport, editableLines, x, tolerancePx)[0];
      if (edge) {
        const line = editableLines.find((item) => item.id === edge.id);
        if (line) return { kind: 'lineEdge', line, edge: edge.edge };
      }
    }
    if (line) {
      return { kind: 'lineBody', line, shiftable: permissions.lineShift && !line.follow };
    }
    return { kind: 'acousticEmpty', inLineBand: true };
  }

  // 注音带
  if (inBand(y, row.rubyBar)) {
    // 共用注音带时从最后绘制的片段开始命中。只联动同一句的边界，避免把交叠的另一句一起拖走。
    let rubySpans: readonly OverlayRubySpan[];
    if (geometry.sharedRuby) {
      const us = usAt(viewport, x);
      const front = data.ruby.findLast(item => {
        const margin = permissions.rubyEdge && !item.follow ? tolerancePx * viewport.usPerPx : 0;
        return us >= item.startUs - margin && us < item.endUs + margin;
      });
      if (!front) return empty;
      rubySpans = data.ruby.filter(item => item.lineId === front.lineId);
    } else {
      rubySpans = inRow(data.ruby);
    }
    if (permissions.rubyEdge) {
      const editableRuby = rubySpans.filter((item) => !item.follow);
      const targets = pickEdges(viewport, editableRuby, x, tolerancePx, singleEdgeOnly);
      if (targets.length > 0) return { kind: 'rubyEdge', targets };
    }
    const ruby = hitSpan(viewport, rubySpans, x) as OverlayRubySpan | undefined;
    if (ruby) return { kind: 'rubyBody', ruby };
    return empty;
  }

  // Token 底部胶囊条（单 Token 边缘，不联动相邻 Token）
  if (inBand(y, row.tokenBar)) {
    const tokens = inRow(data.tokens);
    if (permissions.tokenEdge) {
      const picked = pickSingleTokenEdge(viewport, tokens, x, tolerancePx, permissions.selectedTokenId);
      if (picked) return { kind: 'tokenEdge', targets: [picked], inCore: false };
    }
    const token = hitSpan(viewport, tokens, x) as OverlayTokenSpan | undefined;
    if (token) return { kind: 'tokenBody', token };
  }

  // 核心声学区（贯穿全高的单 Token 边界切分线，不联动相邻 Token）
  if (permissions.tokenEdge && row.tokenBar.height && inBand(y, geometry.acousticCore)) {
    const picked = pickSingleTokenEdge(viewport, inRow(data.tokens), x, tolerancePx, permissions.selectedTokenId);
    if (picked) return { kind: 'tokenEdge', targets: [picked], inCore: true };
  }

  return empty;
}
