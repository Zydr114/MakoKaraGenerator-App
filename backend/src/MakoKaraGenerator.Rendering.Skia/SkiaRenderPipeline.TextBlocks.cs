using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private sealed record BlockMaterialContext(ImageSceneRun Run, SKSurface Main, ImageObjectState? State = null,
        SkiaGraphSurface? Below = null);

    // 同一字形、绘制单元子集、基线和最终变换同时用于直接绘制、组捕获、材质覆盖及基础外观。
    private readonly record struct BlockPaintUnit(BlockRun Run, LyricStyle Style, float X, float Y,
        SkiaGradientFactory.LineSpan LineSpan, SceneMatrix World, SKRect Bounds);

    private void DrawTextBlock(SKCanvas canvas, RenderRequest request, SceneDrawItem item, CapturePaint? paint,
        ImageSurfaceBudgetFrame resources, BlockMaterialContext? blockMaterials = null)
    {
        if (paint is { SungOnly: true } or { RequestedSungPass: true } || paint?.IncludesGlyph(false) == false) return;
        var layout = _geometry.GetBlockLayout(item.Block!);
        var world = item.WorldMatrix * SceneMatrix.RotateScale(0, layout.Fit);
        using var materials = PrepareBlockMaterials(request, item, layout, paint, resources, blockMaterials);
        foreach (var row in layout.Rows)
        {
            request.CancellationToken.ThrowIfCancellationRequested();
            var ink = row.Ink;
            ink.Offset(row.OriginX, row.BaselineY);
            var span = new SkiaGradientFactory.LineSpan(ink.Left, ink.Width)
            {
                GroupBox = new(ink.Left, ink.Top, ink.Right, ink.Bottom),
            };
            foreach (var run in row.Runs)
            {
                if (run.Style.Opacity <= 0 && paint?.RawGeometry != true) continue;
                var seed = StaticStyleProjection.DrawingSeed(run.Style);
                var unit = new BlockPaintUnit(run, seed, row.OriginX + run.OffsetX, row.BaselineY, span, world, layout.Bounds);
                if (materials is null || ReferenceEquals(seed, run.Style))
                    PaintBlockUnit(canvas, request, unit, paint);
                else DrawBlockAppearance(canvas, request, unit, paint, materials);
            }
        }
    }

    private void PaintBlockUnit(SKCanvas canvas, RenderRequest request, BlockPaintUnit unit, CapturePaint? paint)
    {
        var (run, style, x, y, lineSpan, world, _) = unit;
        bool antialias = request.Quality != RenderQuality.Draft;
        using var state = new SKAutoCanvasRestore(canvas, true);
        canvas.Concat(CaptureMatrix(world));
        if (style.Glow is { IsEnabled: true })
        {
            var outline = style.Unsung.Strokes;
            float width = outline.IsEnabled ? outline.TotalWidthPx : 0;
            SkiaOverlayRenderer.DrawGlowLayers(canvas, style, [], paint, (surface, expanded, spread) =>
                _geometry.LayoutEngine.DrawOutline(surface, run.Shaped, run.Options, x, y, width + spread,
                    spread > 0 ? SKStrokeJoin.Round : SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin),
                    SKColors.White, antialias, run.DrawUnitIndices, expanded ? SKBlendMode.SrcOver : SKBlendMode.DstOut),
                ComputeTextLayerBounds(run.Shaped, x, y, run.DrawUnitIndices, width * 4.5f + LayoutDecorationExtent(style) + 8f));
        }
        var fill = style.UnsungFill;
        DrawStyledLine(canvas, run.Shaped, run.Options, x, y, fill.Color, fill.Gradient, style, request.Project.Composition,
            antialias, run.DrawUnitIndices, paint, lineSpan: lineSpan);
    }

    private void DrawBlockAppearance(SKCanvas canvas, RenderRequest request, BlockPaintUnit unit, CapturePaint? paint,
        BlockMaterialPass materials)
    {
        var run = unit.Run;
        if (paint is null or { Part: null, Recipe.IncludeGlow: true } && unit.Style.Glow is { IsEnabled: true })
            PaintBlockUnit(canvas, request, unit, Part(SceneColorPart.BaseGlow));
        if (paint is null or { Part: null, Recipe.IncludeShadow: true } && unit.Style.Shadow is { IsEnabled: true })
            PaintBlockUnit(canvas, request, unit, Part(SceneColorPart.BaseShadow));
        var strokes = run.Style.Unsung.Strokes;
        if (strokes.IsEnabled && (paint is null || paint.Recipe.IncludeStroke))
        {
            var strokePaint = paint?.StrokeOnly == true ? paint : Part(SceneColorPart.BaseStroke);
            int first = strokePaint.FirstStroke, last = strokePaint.LastStroke(strokes.Count);
            if (!strokes.Any(layer => layer.Material is MaterialSpec.PackageMaterial))
                PaintBlockUnit(canvas, request, unit, strokePaint);
            else if (last >= first)
            {
                // 相邻描边圈共享抗锯齿边缘。先在透明层中相加，再整体叠到文字阴影上。
                using var budget = last > first ? strokePaint.Layer("BlockStrokeRings") : null;
                int saved = last > first ? canvas.SaveLinearLayer() : -1;
                using var plus = last > first ? new SKPaint { BlendMode = SKBlendMode.Plus } : null;
                try
                {
                    for (int index = last; index >= first; --index)
                    {
                        if (run.Resolution.MaterialReference(LyricStyleProperty.UnsungStrokes, index) is { } material)
                            DrawBlockMaterial(canvas, request, unit, strokePaint, materials, material, plus?.BlendMode ?? SKBlendMode.SrcOver);
                        else
                        {
                            using var layerBudget = plus is null ? null : strokePaint.Layer("BlockStrokeRing");
                            int layer = plus is null ? -1 : canvas.SaveLinearLayer(plus);
                            try { PaintBlockUnit(canvas, request, unit, strokePaint with { Range = new(index, index) }); }
                            finally { if (layer >= 0) canvas.RestoreToCount(layer); }
                        }
                    }
                }
                finally { if (saved >= 0) canvas.RestoreToCount(saved); }
            }
        }
        if (paint?.StrokeOnly == true) return;
        var fillPaint = paint?.Part == SceneColorPart.BaseFill ? paint : Part(SceneColorPart.BaseFill);
        if (run.Resolution.MaterialReference(LyricStyleProperty.UnsungFill) is { } fill)
            DrawBlockMaterial(canvas, request, unit, fillPaint, materials, fill, SKBlendMode.SrcOver);
        else PaintBlockUnit(canvas, request, unit, fillPaint);

        CapturePaint Part(SceneColorPart part)
        {
            var output = request.ResolveTarget();
            return new(GraphInputSource.TargetColor, new(false, IsStrokePart(part), part == SceneColorPart.BaseShadow,
                false, SceneCaptureRegion.FillAndStroke, part == SceneColorPart.BaseGlow), null, materials.State.Resources,
                paint?.PixelBytes ?? checked((long)output.PixelWidth * output.PixelHeight * 8), part, Probe: paint?.Probe);
        }
    }
}
