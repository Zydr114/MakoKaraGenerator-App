// 覆盖式声学舞台（Overlay Acoustic Stage）的纯垂直几何与指针命中判定模型。
// 遵循「M3 边缘胶囊 + 全高轻透染色与贯穿切分线」布局：行顶条(22px) · 核心声学区 · 注音带(18px) · Token胶囊条(26px)。

import { hitEdges, hitSpan, linkedEdges, xOf, type TimedSpan, type Viewport } from './timeline';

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
}

function band(top: number, height: number): VerticalBand {
  const safeHeight = Math.max(0, height);
  return { top, height: safeHeight, bottom: top + safeHeight };
}

/** 计算覆盖式声学舞台的完整垂直分区几何。 */
export function computeOverlayStageGeometry(options: {
  showRuby: boolean;
  clipTrackCount: number;
  /** 外部指定的总画布高度（包含标尺与底部片段轨）；缺省时采用自然高度。 */
  totalHeight?: number | undefined;
}): OverlayStageGeometry {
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
  clipTracks?: readonly (readonly OverlayClipSpan[])[] | undefined;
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
 * 6. 底部片段/前奏轨：命中具体色块或轨道空白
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

  if (y >= geometry.clipsTop && geometry.clipTrackCount > 0) {
    const trackIndex = Math.min(
      geometry.clipTrackCount - 1,
      Math.max(0, Math.floor((y - geometry.clipsTop) / geometry.clipTrackHeight)),
    );
    const trackSpans = data.clipTracks?.[trackIndex] ?? [];
    const bandHit = hitSpan(viewport, trackSpans, x);
    return bandHit
      ? { kind: 'clipTrack', trackIndex, bandId: bandHit.id }
      : { kind: 'clipTrack', trackIndex };
  }

  // 行顶条
  if (inBand(y, geometry.lineBar)) {
    const editableLines = data.lines.filter((line) => !line.follow);
    if (permissions.lineEdge) {
      const edge = hitEdges(viewport, editableLines, x, tolerancePx)[0];
      if (edge) {
        const line = editableLines.find((item) => item.id === edge.id);
        if (line) return { kind: 'lineEdge', line, edge: edge.edge };
      }
    }
    const line = hitSpan(viewport, data.lines, x) as OverlayLineSpan | undefined;
    if (line) {
      return { kind: 'lineBody', line, shiftable: permissions.lineShift && !line.follow };
    }
    return { kind: 'acousticEmpty', inLineBand: true };
  }

  // 注音带
  if (inBand(y, geometry.rubyBar)) {
    const editableRuby = data.ruby.filter((item) => !item.follow);
    if (permissions.rubyEdge) {
      const targets = pickEdges(viewport, editableRuby, x, tolerancePx, singleEdgeOnly);
      if (targets.length > 0) return { kind: 'rubyEdge', targets };
    }
    const ruby = hitSpan(viewport, data.ruby, x) as OverlayRubySpan | undefined;
    if (ruby) return { kind: 'rubyBody', ruby };
  }

  // Token 底部胶囊条（单 Token 边缘，不联动相邻 Token）
  if (inBand(y, geometry.tokenBar)) {
    if (permissions.tokenEdge) {
      const picked = pickSingleTokenEdge(viewport, data.tokens, x, tolerancePx, permissions.selectedTokenId);
      if (picked) return { kind: 'tokenEdge', targets: [picked], inCore: false };
    }
    const token = hitSpan(viewport, data.tokens, x) as OverlayTokenSpan | undefined;
    if (token) return { kind: 'tokenBody', token };
  }

  // 核心声学区（贯穿全高的单 Token 边界切分线，不联动相邻 Token）
  if (permissions.tokenEdge && y >= geometry.lineBar.bottom && y <= geometry.tokenBar.bottom) {
    const picked = pickSingleTokenEdge(viewport, data.tokens, x, tolerancePx, permissions.selectedTokenId);
    if (picked) return { kind: 'tokenEdge', targets: [picked], inCore: true };
  }

  return { kind: 'acousticEmpty', inLineBand: false };
}
