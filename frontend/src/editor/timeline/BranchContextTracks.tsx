// 多分支可垂直滚动参考轨区（Focus + Context）：
// 位于主声学舞台下方，固定左侧轨头（DOM），默认全部收起为紧凑行轨（26px），
// 点击可展开查看并直接编辑独立计时分支的 Token（24px）与 Ruby（18px）；与上方声学舞台共享精确时间坐标。

import { memo, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { BranchTrackModel, BranchTrackRuby, BranchTrackToken } from '../model/branch-tracks';
import { TIMING_MODE_TEXT } from '../model/branches';
import type { FrameRate } from '../model/time';
import {
  endUs,
  hitEdges,
  hitSpan,
  linkedEdges,
  shrinkingFirst,
  snapTargetUs,
  usAt,
  xOf,
  type SnapMode,
  type Viewport,
} from '../model/timeline';
import { pickSingleTokenEdge, tokenEdgeDragBounds } from '../model/timeline-overlay-layout';
import { Icon } from '../ui/Icon';
import { roundedRectPath } from './acoustic-stage-draw';
import { observeCanvasDevicePixels, syncCanvasResolution, useDevicePixelRatio } from './canvas-dpr';
import type { TimelineFont, TimelinePalette } from '../theme/timeline';

export const BRANCH_HEADER_WIDTH = 148;
const COMPACT_ROW_HEIGHT = 26;
const EXPANDED_LINE_HEIGHT = 24;
const EXPANDED_TOKEN_HEIGHT = 24;
const EXPANDED_RUBY_HEIGHT = 18;

export interface BranchTokenEdit {
  lineId: string;
  tokenId: string;
  startUs: number;
  endUs: number;
}

export interface BranchRubyEdit {
  lineId: string;
  tokenId: string;
  rubyId: string;
  segmentId: string;
  startUs: number;
  endUs: number;
}

type BranchDragTarget =
  | { kind: 'line'; lineId: string; edge: 'start' | 'end'; startUs: number; endUs: number }
  | { kind: 'token'; lineId: string; tokenId: string; edge: 'start' | 'end'; startUs: number; endUs: number }
  | {
      kind: 'ruby';
      lineId: string;
      tokenId: string;
      rubyId: string;
      segmentId: string;
      bandId: string;
      edge: 'start' | 'end';
      startUs: number;
      endUs: number;
    };

interface BranchDrag {
  validateTimeDrag?: (() => boolean) | undefined;
  pointerId: number;
  mode: 'edge' | 'shift';
  targets: BranchDragTarget[];
  shiftLineId?: string | undefined;
  shiftLineStartUs?: number | undefined;
  startClientX: number;
  originUs: number;
  currentUs: number;
  deltaUs: number;
  moved: boolean;
}

interface BranchRowLayout {
  totalHeight: number;
  lineTop: number;
  lineHeight: number;
  tokenTop: number;
  tokenHeight: number;
  rubyTop: number;
  rubyHeight: number;
}

function rowLayoutOf(track: BranchTrackModel, expanded: boolean): BranchRowLayout {
  if (!expanded) {
    return {
      totalHeight: COMPACT_ROW_HEIGHT,
      lineTop: 0,
      lineHeight: COMPACT_ROW_HEIGHT,
      tokenTop: COMPACT_ROW_HEIGHT,
      tokenHeight: 0,
      rubyTop: COMPACT_ROW_HEIGHT,
      rubyHeight: 0,
    };
  }
  const hasTokens = track.hasTimedTokens || track.editable;
  const tokenTop = EXPANDED_LINE_HEIGHT;
  const tokenHeight = hasTokens ? EXPANDED_TOKEN_HEIGHT : 0;
  const rubyTop = tokenTop + tokenHeight;
  const rubyHeight = track.hasTimedRuby ? EXPANDED_RUBY_HEIGHT : 0;
  return {
    totalHeight: rubyTop + rubyHeight,
    lineTop: 0,
    lineHeight: EXPANDED_LINE_HEIGHT,
    tokenTop,
    tokenHeight,
    rubyTop,
    rubyHeight,
  };
}

function drawBranchText(
  ctx: CanvasRenderingContext2D,
  font: TimelineFont,
  text: string,
  x0: number,
  x1: number,
  centerY: number,
  color: string,
): void {
  const size = font.px;
  const left = Math.max(x0 + 4, BRANCH_HEADER_WIDTH + 6);
  const avail = x1 - left - 4;
  if (avail < 8 || !text) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(left, Math.floor(centerY - size), avail, Math.ceil(size * 2));
  ctx.clip();
  ctx.fillStyle = color;
  ctx.font = font.css;
  ctx.textBaseline = 'middle';
  // 水平 X 与行/Token 胶囊外框共用连续浮点坐标，防止滚屏时文字相对外框轻微抖动
  ctx.fillText(text, left + 1, Math.round(centerY));
  ctx.restore();
}

function BranchTrackRow(props: {
  track: BranchTrackModel;
  expanded: boolean;
  onToggleExpand: () => void;
  viewport: Viewport;
  playheadUs: number;
  playing: boolean;
  readPlayheadUs: () => number;
  palette: TimelinePalette;
  snapMode: SnapMode;
  frameRate?: FrameRate | undefined;
  onsetsUs?: Float64Array | undefined;
  validateTimeDrag?: (() => boolean) | undefined;
  onCommitBranchLine?: ((branchId: string, lineId: string, startUs: number, endUs: number) => void) | undefined;
  onCommitBranchTokens?: ((branchId: string, edits: BranchTokenEdit[]) => void) | undefined;
  onCommitBranchRuby?: ((branchId: string, edits: BranchRubyEdit[]) => void) | undefined;
  onShiftBranchLine?: ((branchId: string, lineId: string, deltaUs: number) => void) | undefined;
  onOpenBranch?: ((branchId: string) => void) | undefined;
  onOpenBranchLine?: ((branchId: string, lineId: string) => void) | undefined;
}) {
  const { track, expanded, viewport, palette } = props;
  const layout = rowLayoutOf(track, expanded);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<BranchDrag | null>(null);
  const dpr = useDevicePixelRatio();
  const propsRef = useRef(props);
  propsRef.current = props;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const paint = useCallback((overridePlayheadUs?: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const p = propsRef.current;
    const lay = layoutRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { cssWidth: width } = syncCanvasResolution(
      canvas,
      ctx,
      Math.max(100, p.viewport.widthPx),
      lay.totalHeight,
    );

    ctx.save();

    // 轨道底色：始终使用当前亮/暗主题表面色，不受上方频谱深底影响
    ctx.fillStyle = p.palette.trackSurface;
    ctx.fillRect(0, 0, width, lay.totalHeight);

    const vp = p.viewport;
    const vpStart = vp.startUs;
    const vpEnd = endUs(vp);
    const visible = (s: number, e: number) => e >= vpStart && s <= vpEnd;
    const drag = dragRef.current;
    const accent = p.palette.branchRoleAccent[p.track.role];

    const overrideMap = new Map<string, { startUs: number; endUs: number }>();
    if (drag?.mode === 'edge') {
      for (const t of drag.targets) {
        const s = t.edge === 'start' ? Math.max(0, drag.currentUs) : t.startUs;
        const e = t.edge === 'end' ? Math.max(0, drag.currentUs) : t.endUs;
        if (e <= s) continue;
        if (t.kind === 'line') overrideMap.set(`l:${t.lineId}`, { startUs: s, endUs: e });
        else if (t.kind === 'token') overrideMap.set(`t:${t.tokenId}`, { startUs: s, endUs: e });
        else overrideMap.set(`r:${t.bandId}`, { startUs: s, endUs: e });
      }
    }

    if (p.track.lines.length === 0) {
      ctx.fillStyle = p.palette.trackMuted;
      ctx.font = p.palette.fonts.trackHint.css;
      ctx.textBaseline = 'middle';
      ctx.fillText(p.track.empty, BRANCH_HEADER_WIDTH + 10, Math.round(lay.lineTop + lay.lineHeight / 2));
    } else {
      // 行块
      for (const line of p.track.lines) {
        const shift = drag?.mode === 'shift' && drag.shiftLineId === line.lineId ? drag.deltaUs : 0;
        const range = overrideMap.get(`l:${line.lineId}`) ?? {
          startUs: line.startUs + shift,
          endUs: line.endUs + shift,
        };
        if (!visible(range.startUs, range.endUs)) continue;
        const x0 = xOf(vp, range.startUs);
        const x1 = xOf(vp, range.endUs);
        const w = Math.max(3, x1 - x0 - 1);

        ctx.save();
        roundedRectPath(ctx, x0 + 0.5, lay.lineTop + 3, w, lay.lineHeight - 6, p.palette.radius.branchLine);
        if (line.follow) {
          ctx.fillStyle = p.palette.branchLineFill;
          ctx.globalAlpha = 0.72;
          ctx.fill();
          ctx.globalAlpha = 1;
          ctx.setLineDash([4, 3]);
          ctx.strokeStyle = accent;
          ctx.lineWidth = 1;
          ctx.stroke();
        } else {
          ctx.fillStyle = p.palette.branchLineFill;
          ctx.fill();
          ctx.strokeStyle = p.palette.branchLineBorder;
          ctx.lineWidth = 1;
          ctx.stroke();
          // 左侧角色色条点缀
          ctx.fillStyle = accent;
          ctx.fillRect(x0 + 1, lay.lineTop + 5, 2.5, Math.max(2, lay.lineHeight - 10));
        }
        ctx.restore();

        drawBranchText(ctx, p.palette.fonts.branchLine, line.text, x0 + 4, x1, lay.lineTop + lay.lineHeight / 2, p.palette.trackText);

        // 展开态：Token 子轨
        if (lay.tokenHeight > 0) {
          for (const token of line.tokens) {
            const tRange = overrideMap.get(`t:${token.id}`) ?? {
              startUs: token.startUs + shift,
              endUs: token.endUs + shift,
            };
            if (!visible(tRange.startUs, tRange.endUs)) continue;
            const tx0 = xOf(vp, tRange.startUs);
            const tx1 = xOf(vp, tRange.endUs);
            const twRect = Math.max(3, tx1 - tx0 - 1);
            ctx.save();
            roundedRectPath(ctx, tx0 + 0.5, lay.tokenTop + 2, twRect, lay.tokenHeight - 4, p.palette.radius.branchDetail);
            ctx.fillStyle = token.estimated ? p.palette.branchLineBorder : p.palette.branchTokenFill;
            ctx.fill();
            ctx.strokeStyle = p.palette.branchLineBorder;
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
            drawBranchText(
              ctx,
              p.palette.fonts.branchToken,
              token.text,
              tx0,
              tx1,
              lay.tokenTop + lay.tokenHeight / 2,
              p.palette.trackText,
            );
          }
        }

        // 展开态：Ruby 子轨
        if (lay.rubyHeight > 0) {
          for (const ruby of line.ruby) {
            const rRange = overrideMap.get(`r:${ruby.id}`) ?? {
              startUs: ruby.startUs + shift,
              endUs: ruby.endUs + shift,
            };
            if (!visible(rRange.startUs, rRange.endUs)) continue;
            const rx0 = xOf(vp, rRange.startUs);
            const rx1 = xOf(vp, rRange.endUs);
            const rwRect = Math.max(3, rx1 - rx0 - 1);
            ctx.save();
            roundedRectPath(ctx, rx0 + 0.5, lay.rubyTop + 2, rwRect, lay.rubyHeight - 4, p.palette.radius.branchDetail);
            ctx.fillStyle = p.palette.branchRubyFill;
            if (ruby.follow) {
              ctx.globalAlpha = 0.65;
              ctx.fill();
              ctx.globalAlpha = 1;
              ctx.setLineDash([3, 2]);
            } else {
              ctx.fill();
            }
            ctx.strokeStyle = p.palette.branchRubyBorder;
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.restore();
            drawBranchText(
              ctx,
              p.palette.fonts.branchRuby,
              ruby.text,
              rx0,
              rx1,
              lay.rubyTop + lay.rubyHeight / 2,
              p.palette.branchRubyText,
            );
          }
        }
      }
    }

    // 展开态子轨分隔细线
    if (lay.tokenHeight > 0) {
      ctx.fillStyle = p.palette.outline;
      ctx.fillRect(BRANCH_HEADER_WIDTH, lay.tokenTop, width - BRANCH_HEADER_WIDTH, 1);
    }
    if (lay.rubyHeight > 0) {
      ctx.fillStyle = p.palette.outline;
      ctx.fillRect(BRANCH_HEADER_WIDTH, lay.rubyTop, width - BRANCH_HEADER_WIDTH, 1);
    }

    // 同步播放头细线
    const phUs = overridePlayheadUs ?? (p.playing ? p.readPlayheadUs() : p.playheadUs);
    const phX = xOf(vp, phUs);
    if (phX >= BRANCH_HEADER_WIDTH && phX <= width) {
      ctx.strokeStyle = p.palette.playhead;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(Math.round(phX) + 0.5, 0);
      ctx.lineTo(Math.round(phX) + 0.5, lay.totalHeight);
      ctx.stroke();
    }

    ctx.restore();
  }, []);

  useEffect(() => {
    paint();
  }, [dpr, track, expanded, viewport, props.playheadUs, palette, paint]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return observeCanvasDevicePixels(canvas, () => paint());
  }, [paint]);

  useEffect(() => {
    if (!props.playing) return;
    let raf = 0;
    const tick = () => {
      paint(propsRef.current.readPlayheadUs());
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [props.playing, paint]);

  const flatTokens = (): BranchTrackToken[] => propsRef.current.track.lines.flatMap((line) => line.tokens);
  const flatRuby = (): BranchTrackRuby[] =>
    propsRef.current.track.lines.flatMap((line) => line.ruby).filter((r) => !r.follow);

  const hitBranchTarget = (x: number, y: number, shiftKey: boolean) => {
    const p = propsRef.current;
    const lay = layoutRef.current;
    if (!p.track.editable || x < BRANCH_HEADER_WIDTH) return null;

    if (y >= lay.lineTop && y < lay.lineTop + lay.lineHeight) {
      const spans = p.track.lines.map((l) => ({ id: l.lineId, startUs: l.startUs, endUs: l.endUs }));
      if (p.onCommitBranchLine) {
        const edge = hitEdges(p.viewport, spans, x, 6)[0];
        if (edge) {
          const line = p.track.lines.find((l) => l.lineId === edge.id);
          if (line) {
            return {
              kind: 'edge' as const,
              targets: [
                {
                  kind: 'line' as const,
                  lineId: line.lineId,
                  edge: edge.edge,
                  startUs: line.startUs,
                  endUs: line.endUs,
                },
              ],
              originUs: edge.edge === 'start' ? line.startUs : line.endUs,
            };
          }
        }
      }
      if (p.onShiftBranchLine) {
        const lineHit = hitSpan(p.viewport, spans, x);
        if (lineHit) {
          return {
            kind: 'shift' as const,
            lineId: lineHit.id,
            startUs: lineHit.startUs,
          };
        }
      }
      return null;
    }

    if (lay.tokenHeight > 0 && y >= lay.tokenTop && y < lay.tokenTop + lay.tokenHeight && p.onCommitBranchTokens) {
      const tokens = flatTokens();
      const picked = pickSingleTokenEdge(p.viewport, tokens, x, 6);
      if (picked) {
        return {
          kind: 'edge' as const,
          targets: [
            {
              kind: 'token' as const,
              lineId: picked.span.lineId,
              tokenId: picked.span.id,
              edge: picked.edge,
              startUs: picked.span.startUs,
              endUs: picked.span.endUs,
            },
          ],
          originUs: picked.edge === 'start' ? picked.span.startUs : picked.span.endUs,
        };
      }
    }

    if (lay.rubyHeight > 0 && y >= lay.rubyTop && y < lay.rubyTop + lay.rubyHeight && p.onCommitBranchRuby) {
      const rubies = flatRuby();
      const linked = linkedEdges(p.viewport, rubies, x, 6);
      const picked = shiftKey && linked.length > 0 ? [linked[0]!] : linked;
      if (picked.length > 0) {
        const first = picked[0]!;
        return {
          kind: 'edge' as const,
          targets: picked.map((t) => ({
            kind: 'ruby' as const,
            lineId: t.span.lineId,
            tokenId: t.span.tokenId,
            rubyId: t.span.rubyId,
            segmentId: t.span.segmentId,
            bandId: t.span.id,
            edge: t.edge,
            startUs: t.span.startUs,
            endUs: t.span.endUs,
          })),
          originUs: first.edge === 'start' ? first.span.startUs : first.span.endUs,
        };
      }
    }

    return null;
  };

  const finishDrag = useCallback(
    (commit: boolean) => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      const p = propsRef.current;

      if (commit && drag.moved && drag.currentUs !== drag.originUs && drag.validateTimeDrag?.() !== false) {
        if (drag.mode === 'shift' && drag.shiftLineId && drag.deltaUs !== 0) {
          p.onShiftBranchLine?.(p.track.branchId, drag.shiftLineId, drag.deltaUs);
        } else if (drag.mode === 'edge') {
          const ordered = shrinkingFirst(drag.targets, drag.originUs, drag.currentUs);
          const tokenEdits: BranchTokenEdit[] = [];
          const rubyEdits: BranchRubyEdit[] = [];
          const clamped = Math.max(0, drag.currentUs);
          for (const t of ordered) {
            const s = t.edge === 'start' ? clamped : t.startUs;
            const e = t.edge === 'end' ? clamped : t.endUs;
            if (e <= s) {
              paint();
              return;
            }
            if (t.kind === 'line') p.onCommitBranchLine?.(p.track.branchId, t.lineId, s, e);
            else if (t.kind === 'token') tokenEdits.push({ lineId: t.lineId, tokenId: t.tokenId, startUs: s, endUs: e });
            else {
              rubyEdits.push({
                lineId: t.lineId,
                tokenId: t.tokenId,
                rubyId: t.rubyId,
                segmentId: t.segmentId,
                startUs: s,
                endUs: e,
              });
            }
          }
          if (tokenEdits.length > 0) p.onCommitBranchTokens?.(p.track.branchId, tokenEdits);
          if (rubyEdits.length > 0) p.onCommitBranchRuby?.(p.track.branchId, rubyEdits);
        }
      }
      paint();
    },
    [paint],
  );

  const handlePointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const hit = hitBranchTarget(x, y, e.shiftKey);
    if (!hit) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (hit.kind === 'edge') {
      dragRef.current = {
        pointerId: e.pointerId,
        validateTimeDrag: propsRef.current.validateTimeDrag,
        mode: 'edge',
        targets: hit.targets,
        startClientX: e.clientX,
        originUs: hit.originUs,
        currentUs: hit.originUs,
        deltaUs: 0,
        moved: false,
      };
    } else {
      dragRef.current = {
        pointerId: e.pointerId,
        validateTimeDrag: propsRef.current.validateTimeDrag,
        mode: 'shift',
        targets: [],
        shiftLineId: hit.lineId,
        shiftLineStartUs: hit.startUs,
        startClientX: e.clientX,
        originUs: hit.startUs,
        currentUs: hit.startUs,
        deltaUs: 0,
        moved: false,
      };
      e.currentTarget.style.cursor = 'grabbing';
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const drag = dragRef.current;

    if (!drag) {
      const hit = hitBranchTarget(x, y, e.shiftKey);
      e.currentTarget.style.cursor = hit?.kind === 'edge' ? 'ew-resize' : hit?.kind === 'shift' ? 'grab' : 'default';
      return;
    }
    if (drag.pointerId !== e.pointerId) return;

    const p = propsRef.current;
    const dx = e.clientX - drag.startClientX;
    if (Math.abs(dx) >= 3) drag.moved = true;

    if (drag.mode === 'shift' && drag.shiftLineStartUs !== undefined) {
      const rawStart = Math.max(0, drag.shiftLineStartUs + Math.round(dx * p.viewport.usPerPx));
      const snapped = snapTargetUs(rawStart, {
        mode: p.snapMode,
        frameRate: p.frameRate,
        onsetsUs: p.onsetsUs,
        usPerPx: p.viewport.usPerPx,
        disabled: e.altKey,
      });
      const clampedStart = Math.max(0, snapped.us);
      drag.deltaUs = clampedStart - drag.shiftLineStartUs;
      drag.currentUs = clampedStart;
    } else {
      const rawUs = Math.max(0, usAt(p.viewport, x));
      const snapped = snapTargetUs(rawUs, {
        mode: p.snapMode,
        frameRate: p.frameRate,
        onsetsUs: p.onsetsUs,
        usPerPx: p.viewport.usPerPx,
        disabled: e.altKey,
      });
      let clampedUs = Math.max(0, snapped.us);
      if (drag.targets.length === 1 && drag.targets[0]!.kind === 'token') {
        const target = drag.targets[0]!;
        const sameLine = flatTokens().filter((t) => t.lineId === target.lineId);
        const bounds = tokenEdgeDragBounds(sameLine, target.tokenId, target.edge);
        clampedUs = Math.min(bounds.maxUs, Math.max(bounds.minUs, clampedUs));
      }
      drag.currentUs = clampedUs;
      drag.deltaUs = drag.currentUs - drag.originUs;
    }
    paint();
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    finishDrag(true);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < BRANCH_HEADER_WIDTH) return;
    const p = propsRef.current;
    const spans = p.track.lines.map((l) => ({ id: l.lineId, startUs: l.startUs, endUs: l.endUs }));
    const hit = hitSpan(p.viewport, spans, x);
    if (hit) {
      p.onOpenBranchLine?.(p.track.branchId, hit.id);
    } else {
      p.onOpenBranch?.(p.track.branchId);
    }
  };

  const canExpand = track.hasTimedTokens || track.hasTimedRuby;
  const accentColor = palette.branchRoleAccent[track.role];

  return (
    <div className="timeline-branch-row" style={{ height: layout.totalHeight }}>
      <div className="timeline-branch-header" style={{ width: BRANCH_HEADER_WIDTH }}>
        <button
          type="button"
          className="timeline-branch-toggle"
          disabled={!canExpand}
          aria-expanded={expanded}
          aria-label={expanded ? `收起 ${track.name} 详情` : `展开 ${track.name} Token 与注音`}
          title={canExpand ? (expanded ? '收起为紧凑行轨' : '展开 Token / 注音轨') : '该分支暂无逐字计时'}
          onClick={props.onToggleExpand}
        >
          <Icon name={expanded ? 'keyboard_arrow_down' : 'chevron_right'} />
        </button>
        <span className="timeline-branch-dot" style={{ background: accentColor }} aria-hidden />
        <button
          type="button"
          className="timeline-branch-name"
          title={`切换到「${track.name}」进行主编辑`}
          onClick={() => props.onOpenBranch?.(track.branchId)}
        >
          {track.name}
        </button>
        {track.timingMode !== 'independent' && (
          <span className="timeline-branch-badge" title={TIMING_MODE_TEXT[track.timingMode]}>
            {track.timingMode === 'followPrimary' ? '跟随' : '无'}
          </span>
        )}
      </div>
      <canvas
        ref={canvasRef}
        className="timeline-branch-canvas"
        style={{ height: layout.totalHeight }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => finishDrag(false)}
        onDoubleClick={handleDoubleClick}
      />
    </div>
  );
}

export const BranchContextTracks = memo(function BranchContextTracks(props: {
  tracks: readonly BranchTrackModel[];
  viewport: Viewport;
  playheadUs: number;
  playing: boolean;
  readPlayheadUs: () => number;
  palette: TimelinePalette;
  snapMode: SnapMode;
  frameRate?: FrameRate | undefined;
  onsetsUs?: Float64Array | undefined;
  validateTimeDrag?: (() => boolean) | undefined;
  onCommitBranchLine?: ((branchId: string, lineId: string, startUs: number, endUs: number) => void) | undefined;
  onCommitBranchTokens?: ((branchId: string, edits: BranchTokenEdit[]) => void) | undefined;
  onCommitBranchRuby?: ((branchId: string, edits: BranchRubyEdit[]) => void) | undefined;
  onShiftBranchLine?: ((branchId: string, lineId: string, deltaUs: number) => void) | undefined;
  onOpenBranch?: ((branchId: string) => void) | undefined;
  onOpenBranchLine?: ((branchId: string, lineId: string) => void) | undefined;
}) {
  // 默认全部收起为紧凑行轨
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());

  const toggle = useCallback((branchId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(branchId)) next.delete(branchId);
      else next.add(branchId);
      return next;
    });
  }, []);

  if (props.tracks.length === 0) return null;

  return (
    <div className="timeline-branches-scroll" aria-label="多分支参考轨">
      {props.tracks.map((track) => (
        <BranchTrackRow
          key={track.branchId}
          track={track}
          expanded={expandedIds.has(track.branchId)}
          onToggleExpand={() => toggle(track.branchId)}
          viewport={props.viewport}
          playheadUs={props.playheadUs}
          playing={props.playing}
          readPlayheadUs={props.readPlayheadUs}
          palette={props.palette}
          snapMode={props.snapMode}
          frameRate={props.frameRate}
          onsetsUs={props.onsetsUs}
          validateTimeDrag={props.validateTimeDrag}
          onCommitBranchLine={props.onCommitBranchLine}
          onCommitBranchTokens={props.onCommitBranchTokens}
          onCommitBranchRuby={props.onCommitBranchRuby}
          onShiftBranchLine={props.onShiftBranchLine}
          onOpenBranch={props.onOpenBranch}
          onOpenBranchLine={props.onOpenBranchLine}
        />
      ))}
    </div>
  );
});
