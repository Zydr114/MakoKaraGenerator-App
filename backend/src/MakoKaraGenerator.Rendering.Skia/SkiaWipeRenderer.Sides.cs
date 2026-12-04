using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

// 图场景中按两态拆开的填充部件在过渡带内的合并（P3 设计 §10.2）。
internal sealed partial class SkiaWipeRenderer
{
    /// <summary>扫字遮罩用的一张部件覆盖（字形覆盖或已唱覆盖），只含该部件的字形，范围是对象工作框。</summary>
    /// <remarks>
    /// 描边部件取各态最内层一圈的覆盖。两态最内层描边形状不同时，m 是两态覆盖之比的近似：
    /// 过渡带内两种形状的差异部分按各自一侧的覆盖淡入淡出，带外与两侧单独绘制相同。
    /// </remarks>
    internal static ImageCompositionPayload MixSides(SceneCompositionProgram program, ImageSurfaceBudgetFrame resources,
        ImageGraphFrameContext context,
        (SkiaGraphSurface Surface, ImmutableArray<ImageGraphResult> History) unsung,
        (SkiaGraphSurface Surface, ImmutableArray<ImageGraphResult> History) sung, SceneColorPart part,
        Func<GraphInputSource, SceneCaptureRecipe, SkiaGraphSurface> captureCoverage, CancellationToken cancellationToken)
    {
        bool stroke = part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke;
        var recipe = new SceneCaptureRecipe(CapturePaint.IsRuby(part), stroke, false, false,
            stroke ? SceneCaptureRegion.Stroke : SceneCaptureRegion.Fill, IncludeGlow: false);
        using var glyph = captureCoverage(GraphInputSource.GlyphCoverage, recipe);
        using var sungCoverage = captureCoverage(GraphInputSource.SungCoverage, recipe);
        using var unsungPair = SidePayload(unsung);
        using var sungPair = SidePayload(sung);
        return program.MixWipePayloads(unsungPair, sungPair, glyph, sungCoverage, resources, cancellationToken);

        ImageCompositionPayload SidePayload((SkiaGraphSurface Surface, ImmutableArray<ImageGraphResult> History) layer)
            => layer.History.IsEmpty
                ? program.CaptureCompositionPayload(layer.Surface, context, resources, cancellationToken: cancellationToken)
                : program.CaptureCompositionPayload(layer.History, resources, cancellationToken: cancellationToken);
    }
}
