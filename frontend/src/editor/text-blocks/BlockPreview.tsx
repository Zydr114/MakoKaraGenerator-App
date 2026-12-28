import type { CSSProperties } from 'react';
import type { SceneTextBlock, SongField } from '../../protocol';
import type { StaticTextStyle } from '../appearance/CountdownAppearanceEditor';
import { cssColor, materialCss } from '../model/style-text';
import { rowContent } from './draft';
import { resolveStyle, SYSTEM_STYLE } from './styles';

function textStyle({ typography, pending, opacity }: StaticTextStyle, scale: number): CSSProperties {
  const { fill, shadow, glow, strokes } = pending;
  const outer = strokes.at(-1);
  const angle = (shadow?.angleDegrees ?? 0) * Math.PI / 180;
  const shadows: string[] = [];
  if (shadow) {
    const distance = shadow.distancePx * scale;
    shadows.push(Math.cos(angle) * distance + 'px ' + Math.sin(angle) * distance + 'px ' + shadow.blurRadiusPx * scale + 'px '
      + cssColor({ ...shadow.color, alpha: shadow.color.alpha * shadow.opacity }));
  }
  if (glow) shadows.push('0 0 ' + glow.blurRadiusPx * scale + 'px ' + cssColor({ ...glow.color, alpha: glow.color.alpha * glow.opacity }));
  return {
    opacity,
    fontFamily: [typography.fontFamilyName, ...typography.fallbackFamilyNames].filter(Boolean).map(font => JSON.stringify(font)).concat('sans-serif').join(', '),
    fontSize: typography.fontSizePx * scale,
    fontStyle: typography.isItalic ? 'italic' : 'normal',
    fontWeight: typography.isBold ? Math.max(700, typography.fontWeight) : typography.fontWeight,
    letterSpacing: typography.letterSpacingPx * scale,
    ...(fill.kind === 'solid' ? { color: cssColor(fill.color) } :
      { background: materialCss(fill), backgroundClip: 'text', color: 'transparent' }),
    ...(outer?.material.kind === 'solid' && { WebkitTextStroke: outer.widthPx * scale + 'px ' + cssColor(outer.material.color), paintOrder: 'stroke fill' }),
    textShadow: shadows.join(', '),
  };
}

/** 仅供即时核对文案和层级，精确测量、缩放与字体回退由画布负责。 */
export function BlockPreview({ block, fields, canvasHeight }: { block: SceneTextBlock; fields: SongField[]; canvasHeight: number }) {
  const values = new Map(fields.map(field => [field.id, field.value]));
  const rows = block.rows.map(row => ({ row, ...rowContent(row, values) })).filter(row => row.visible);
  const style = resolveStyle(SYSTEM_STYLE, block.style);
  // 固定预览比例，1080p 下 32px 的角标约为 15px，增删文字时不跳变。
  const scale = 510 / canvasHeight;
  const { crossAlign, mainAlign, paddingPx, gapPx } = block.layout;
  // 内部溢出时退回起点，否则居中、末端对齐会把开头挤到无法滚动到的位置。
  const align = { Start: 'flex-start', Center: 'safe center', End: 'safe flex-end' };
  return <section className="tb-proof" aria-label="文字排版示意">
    <div className="tb-sample" style={{ padding: paddingPx * scale, gap: gapPx * scale, justifyContent: align[mainAlign], alignItems: align[crossAlign] }}>
      {rows.map(({ row, spans }, index) => {
        const base = resolveStyle(style, row.style);
        return <div key={row.id} style={{ marginBottom: index < rows.length - 1 ? row.spaceAfterPx * scale : 0 }}>
          {spans.map(span => <span key={span.id} style={textStyle(resolveStyle(base, span.style), scale)}>{span.text}</span>)}
        </div>;
      })}
    </div>
    <small>{rows.length ? '排版示意 · 最终效果以画布为准' : '暂无内容，空行会自动隐藏'}</small>
  </section>;
}
