import { xOf, type Viewport } from '../model/timeline';
import type { TimelinePalette } from '../theme/timeline';
import { roundedRectPath } from './acoustic-stage-draw';
import { syncCanvasResolution } from './canvas-dpr';
import type { ReferenceItem, ReferenceRow, ReferenceHit } from './reference-items';

export interface ReferencePreview extends ReferenceHit {
  deltaUs: number;
  box?: { startX: number; endX: number } | undefined;
}

export function isMarked(item: ReferenceItem, marked?: ReadonlySet<string>) {
  return item.kind === 'band' ? item.selected
    : marked?.has(item.id) || (item.kind === 'ruby' && marked?.has(item.tokenId));
}

function previewRange(item: ReferenceItem, drag?: ReferencePreview) {
  if (drag?.deltaUs) {
    const { deltaUs, edges, shift } = drag;
    const edge = edges?.find(t => t.span.id === item.id && t.span.kind === item.kind);
    if (edge) return edge.edge === 'start'
      ? { startUs: item.startUs + deltaUs, endUs: item.endUs }
      : { startUs: item.startUs, endUs: item.endUs + deltaUs };
    const lineId = 'lineId' in item ? item.lineId : item.id;
    if (shift && drag.item?.id === lineId) return { startUs: item.startUs + deltaUs, endUs: item.endUs + deltaUs };
  }
  return item;
}

function paintItem(
  ctx: CanvasRenderingContext2D, p: TimelinePalette, item: ReferenceItem,
  x0: number, x1: number, top: number, height: number, accent: string, marked?: ReadonlySet<string>,
) {
  const selected = isMarked(item, marked);
  const follow = 'follow' in item && item.follow;
  const band = item.kind === 'band';
  const fill = band ? p.bands[item.color % p.bands.length]!
    : item.kind === 'line' ? p.branchLineFill
    : item.kind === 'ruby' ? p.branchRubyFill
    : item.estimated ? p.branchLineBorder : p.branchTokenFill;
  const font = band ? p.fonts.band : item.kind === 'line' ? p.fonts.branchLine
    : item.kind === 'ruby' ? p.fonts.branchRuby : p.fonts.branchToken;
  const radius = band ? p.radius.band : item.kind === 'line' ? p.radius.branchLine : p.radius.branchDetail;
  const width = x1 - x0;
  if (width <= 0) return;
  ctx.save();
  ctx.globalAlpha = band && item.dim ? 0.54 : 1;
  if (width < 3) {
    // 极窄块只画分割线。点击热区的额外宽度不参与绘制。
    ctx.fillStyle = selected ? p.lineBarSelectedBorder : accent;
    ctx.fillRect(x0, top + 2, width, height - 4);
    ctx.restore();
    return;
  }
  roundedRectPath(ctx, x0 + 0.75, top + 1.5, width - 1.5, height - 3, radius);
  ctx.fillStyle = selected ? p.lineBarSelectedFill : fill;
  ctx.fill();
  ctx.strokeStyle = selected ? p.lineBarSelectedBorder : follow ? accent
    : item.kind === 'ruby' ? p.branchRubyBorder : p.branchLineBorder;
  if (follow) ctx.setLineDash([4, 3]);
  ctx.lineWidth = selected ? 2 : 1;
  ctx.stroke();
  if (item.kind === 'line' && !follow && width >= 10) {
    ctx.fillStyle = accent;
    ctx.fillRect(x0 + 2, top + 4, 2.5, height - 8);
  }
  const left = Math.max(x0, 0) + (item.kind === 'line' && !follow ? 7 : 4);
  if (x1 - left >= 8) {
    ctx.clip();
    ctx.fillStyle = selected ? p.lineBarSelectedText : item.kind === 'ruby' ? p.branchRubyText : p.trackText;
    ctx.font = font.css;
    ctx.textBaseline = 'middle';
    ctx.fillText(band ? item.label : item.text, left, top + height / 2);
  }
  ctx.restore();
}

export function drawReferenceLane(
  canvas: HTMLCanvasElement, rows: readonly ReferenceRow[], vp: Viewport,
  rowHeight: number, palette: TimelinePalette, accent: string, hint: string,
  marked?: ReadonlySet<string>, drag?: ReferencePreview,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const height = rows.length * rowHeight;
  const { cssWidth: width } = syncCanvasResolution(canvas, ctx, vp.widthPx, height);
  ctx.fillStyle = palette.trackSurface;
  ctx.fillRect(0, 0, width, height);
  for (const [index, row] of rows.entries()) {
    const top = index * rowHeight;
    ctx.fillStyle = palette.outline;
    ctx.fillRect(0, top, width, 1);
    for (const item of row.items) {
      const range = previewRange(item, drag);
      paintItem(ctx, palette, item, xOf(vp, range.startUs), xOf(vp, range.endUs), top, rowHeight, accent, marked);
    }
  }
  if (hint) {
    ctx.fillStyle = palette.trackMuted;
    ctx.font = palette.fonts.trackHint.css;
    ctx.textBaseline = 'middle';
    ctx.fillText(hint, 8, rowHeight / 2);
  }
  if (drag?.box) {
    const { startX, endX } = drag.box;
    ctx.fillStyle = palette.selectionBoxFill;
    ctx.fillRect(startX, 0, endX - startX, height);
    ctx.strokeStyle = palette.selectionBoxBorder;
    ctx.strokeRect(startX, 0.5, endX - startX, height - 1);
  }
}
