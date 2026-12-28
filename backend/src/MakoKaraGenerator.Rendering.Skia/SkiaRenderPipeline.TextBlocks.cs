using MakoKaraGenerator.Core.Projects;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 文字叠加层和歌词共用同一个逻辑画布与子采样时刻，不生成歌词、扫字或演唱事件。
    private void DrawTextBlocks(SKCanvas canvas, RenderRequest request, CaptureSceneIndex scene)
    {
        bool antialias = request.Quality != RenderQuality.Draft;
        foreach (var block in TextBlockSchedule.For(request.Project))
        {
            request.CancellationToken.ThrowIfCancellationRequested();
            var node = scene.Nodes.GetValueOrDefault(block.NodeId);
            // 布局参考会装载全部块，其余测量和常规渲染按实际时段筛选。
            if (!(node is { IsTextBlock: true } ? node.IsVisible : block.Range.IsVisible(request.TimeUs))) continue;
            var layout = _geometry.GetBlockLayout(block);
            var world = node?.WorldMatrix ?? block.Reference.WorldMatrix;
            using var state = new SKAutoCanvasRestore(canvas, true);
            canvas.Concat(CaptureMatrix(world * SceneMatrix.RotateScale(0, layout.Fit)));
            foreach (var row in layout.Rows)
            {
                request.CancellationToken.ThrowIfCancellationRequested();
                var ink = row.Ink;
                ink.Offset(row.OriginX, row.BaselineY);
                // 整行渐变在不同字体与不同引用字段的边界保持连续，按字渐变仍按真实整形单元取框。
                var span = new SkiaGradientFactory.LineSpan(ink.Left, ink.Width)
                {
                    GroupBox = new(ink.Left, ink.Top, ink.Right, ink.Bottom),
                };
                foreach (var run in row.Runs)
                    DrawBlockRun(canvas, request.Project.Composition, run, row.OriginX + run.OffsetX, row.BaselineY, span, antialias);
            }
        }
    }

    private void DrawBlockRun(SKCanvas canvas, Composition composition, BlockRun run, float x, float y,
        SkiaGradientFactory.LineSpan lineSpan, bool antialias)
    {
        var style = run.Style;
        if (style.Opacity <= 0) return;
        if (style.Glow is { IsEnabled: true })
        {
            var outline = style.Unsung.Strokes;
            float width = outline.IsEnabled ? outline.TotalWidthPx : 0;
            SkiaOverlayRenderer.DrawGlowLayers(canvas, style, [], null, (surface, expanded, spread) =>
                _geometry.LayoutEngine.DrawOutline(surface, run.Shaped, run.Options, x, y, width + spread,
                    spread > 0 ? SKStrokeJoin.Round : SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin),
                    SKColors.White, antialias, default, expanded ? SKBlendMode.SrcOver : SKBlendMode.DstOut),
                ComputeTextLayerBounds(run.Shaped, x, y, default, width * 4.5f + LayoutDecorationExtent(style) + 8f));
        }
        var fill = style.UnsungFill;
        DrawStyledLine(canvas, run.Shaped, run.Options, x, y, fill.Color, fill.Gradient, style, composition, antialias, lineSpan: lineSpan);
    }
}
