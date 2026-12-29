using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaTextWarpRenderer;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 合批只改变绘制调用数。不同注音即使共用整形结果，也有各自的原点。
    private static IEnumerable<TextRun> MergeGlowContours(IEnumerable<TextRun> runs)
    {
        foreach (var group in runs.GroupBy(run => (run.Ruby?.Id, run.Matrix, run.Mapping, run.FontOptions)))
        {
            var first = group.First();
            yield return group.Count() == 1 || first.Units.IsDefault ? first
                : first with { Units = [.. group.SelectMany(run => run.Units).Distinct().Order()] };
        }
    }

    private void DrawGlowContour(SKCanvas canvas, RenderRequest request, TextRun run, ShapedLine shaped,
        TextLayoutOptions options, float origin, float baseline, bool antialias, ImageSurfaceBudgetFrame? resources,
        CapturePaint capture, StrokeLayers outline, bool expanded, float spread)
    {
        var blend = expanded ? SKBlendMode.SrcOver : SKBlendMode.DstOut;
        float reach = outline.IsEnabled ? outline.TotalWidthPx : 0;
        var join = spread > 0 ? SKStrokeJoin.Round : SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin);
        // 网格先在透明源面绘制白色轮廓，投影到共享画布时才扣除内部。
        ProjectTextRun(canvas, request, run, shaped, origin, baseline, resources, capture, (surface, _) =>
            _geometry.LayoutEngine.DrawOutline(surface, run.Ruby?.Shaped ?? shaped, run.Ruby?.Options ?? run.FontOptions ?? options,
                origin + (run.Ruby?.X ?? 0), baseline + (run.Ruby?.Baseline ?? 0), reach + spread, join,
                SKColors.White, antialias, run.Units, HasEffectiveWarp(run.Mapping) ? SKBlendMode.SrcOver : blend), blend);
    }
}
