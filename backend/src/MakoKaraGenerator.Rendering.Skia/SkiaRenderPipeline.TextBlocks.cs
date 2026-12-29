using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private sealed record BlockMaterialContext(ImageSceneRun Run, SKSurface Main, ImageObjectState? State = null,
        SkiaGraphSurface? Below = null)
    {
        internal bool NeedsErasure { get; set; }
        internal bool ErasureOnly { get; init; }
    }

    // 同一字形、绘制单元子集、基线和最终变换同时用于直接绘制、组捕获、材质覆盖及基础外观。
    private readonly record struct BlockPaintUnit(BlockRun Run, LyricStyle Style, float X, float Y,
        SkiaGradientFactory.LineSpan LineSpan, SceneMatrix World, SKRect Bounds);

    private static SkiaGradientFactory.LineSpan CaptionGradientSpan(BlockRow row)
    {
        var ink = row.Ink;
        ink.Offset(row.OriginX, row.BaselineY);
        return new(ink.Left, ink.Width) { GroupBox = new(ink.Left, ink.Top, ink.Right, ink.Bottom) };
    }

    private void DrawTextBlock(SKCanvas canvas, RenderRequest request, SceneDrawItem item, CapturePaint? paint,
        ImageSurfaceBudgetFrame resources, BlockMaterialContext? blockMaterials = null)
    {
        if (paint is { SungOnly: true } or { RequestedSungPass: true } || paint?.IncludesGlyph(false) == false) return;
        var layout = _geometry.GetBlockLayout(item.Block!);
        var world = item.WorldMatrix * SceneMatrix.RotateScale(0, layout.Fit);
        using var materials = PrepareBlockMaterials(request, item, layout, paint, resources, blockMaterials);
        // 直接绘制和组图捕获遵循同一层序，避免后一个片段的外描边或辉光挡住前一个片段的填充。
        if (paint?.Part is not null || paint?.RawGeometry == true ||
            materials is null && layout.Rows is [{ Runs.Length: 1 }])
        {
            DrawPart(paint);
            return;
        }

        bool glow = false, shadow = false, stroke = false;
        foreach (var row in layout.Rows)
        foreach (var run in row.Runs)
        {
            glow |= run.Style.Glow is { IsEnabled: true };
            shadow |= run.Style.Shadow is { IsEnabled: true };
            stroke |= run.Style.Unsung.Strokes.IsEnabled;
        }
        var output = request.ResolveTarget();
        long bytes = paint?.PixelBytes ?? checked((long)output.PixelWidth * output.PixelHeight * 8);
        if (glow && paint?.Recipe.IncludeGlow != false) DrawPart(Part(SceneColorPart.BaseGlow));
        if (shadow && paint?.Recipe.IncludeShadow != false) DrawPart(Part(SceneColorPart.BaseShadow));
        if (stroke && paint?.Recipe.IncludeStroke != false) DrawPart(Part(SceneColorPart.BaseStroke));
        DrawPart(Part(SceneColorPart.BaseFill));

        CapturePaint Part(SceneColorPart part) => new(GraphInputSource.TargetColor,
            new(false, IsStrokePart(part), part == SceneColorPart.BaseShadow, false,
                SceneCaptureRegion.FillAndStroke, part == SceneColorPart.BaseGlow),
            null, resources, bytes, part, Probe: paint?.Probe);

        void DrawPart(CapturePaint? part)
        {
            foreach (var row in layout.Rows)
            {
                request.CancellationToken.ThrowIfCancellationRequested();
                var span = CaptionGradientSpan(row);
                foreach (var run in row.Runs)
                {
                    if (run.Style.Opacity <= 0 && part?.RawGeometry != true) continue;
                    if (part?.GlowOnly == true && run.Style.Glow is not { IsEnabled: true }
                        || part?.ShadowOnly == true && run.Style.Shadow is not { IsEnabled: true }
                        || part?.StrokeOnly == true && !run.Style.Unsung.Strokes.IsEnabled) continue;
                    var seed = StaticStyleProjection.DrawingSeed(run.Style);
                    var unit = new BlockPaintUnit(run, seed, row.OriginX + run.OffsetX, row.BaselineY, span, world, layout.Bounds);
                    if (materials is not null && part?.Part == SceneColorPart.BaseFill
                        && run.Resolution.MaterialReference(LyricStyleProperty.UnsungFill) is { } fill)
                        DrawBlockMaterial(canvas, request, unit, part, materials, fill, SKBlendMode.SrcOver);
                    else if (materials is not null && part?.StrokeOnly == true
                        && run.Style.Unsung.Strokes.Any(layer => layer.Material is MaterialSpec.PackageMaterial))
                        DrawBlockStrokes(canvas, request, unit, part, materials);
                    else PaintBlockUnit(canvas, request, unit, part);
                }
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

    private void DrawBlockStrokes(SKCanvas canvas, RenderRequest request, BlockPaintUnit unit, CapturePaint paint,
        BlockMaterialPass materials)
    {
        int first = paint.FirstStroke, last = paint.LastStroke(unit.Style.Unsung.Strokes.Count);
        if (last < first) return;
        if (last == first)
        {
            DrawRing(first, null, false);
            return;
        }

        // 相邻描边圈共享抗锯齿边缘。先在透明层中相加，再整体叠到文字阴影上。
        bool replace = false;
        for (int i = first; i <= last; ++i)
            if (unit.Run.Resolution.MaterialReference(LyricStyleProperty.UnsungStrokes, i) is { } source
                && materials.Programs[source].Program.Graph.Plan.Definition.Composite == GraphCompositeMode.ReplaceCoveredBackdrop)
                replace = true;
        using var plus = new SKPaint { BlendMode = SKBlendMode.Plus };
        if (replace && materials.Context?.ErasureOnly != true)
        {
            // 整组描边的擦除量也是相加，不能让某一层的擦除操作抹去已画的相邻圈。
            using var erase = new SKPaint { BlendMode = SKBlendMode.DstOut };
            DrawRings(erase, true);
            DrawRings(plus, false);
        }
        else DrawRings(null, false);

        void DrawRings(SKPaint? blend, bool erase)
        {
            using var budget = paint.Layer("BlockStrokeRings");
            int saved = canvas.SaveLinearLayer(blend);
            try
            {
                for (int index = last; index >= first; --index) DrawRing(index, plus, erase);
            }
            finally { canvas.RestoreToCount(saved); }
        }

        void DrawRing(int index, SKPaint? blend, bool erase)
        {
            if (unit.Run.Resolution.MaterialReference(LyricStyleProperty.UnsungStrokes, index) is { } material)
                DrawBlockMaterial(canvas, request, unit, paint, materials, material, blend?.BlendMode ?? SKBlendMode.SrcOver, erase);
            else
            {
                using var layerBudget = blend is null ? null : paint.Layer("BlockStrokeRing");
                int layer = blend is null ? -1 : canvas.SaveLinearLayer(blend);
                try { PaintBlockUnit(canvas, request, unit, paint with { Range = new(index, index) }); }
                finally { if (layer >= 0) canvas.RestoreToCount(layer); }
            }
        }
    }
}
