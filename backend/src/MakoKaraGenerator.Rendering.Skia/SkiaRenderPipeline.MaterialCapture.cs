using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    /// <summary>用生产固定 glyph、最终变换及互补演唱裁切生成真实材质输入；fallback 来自已验证的材质定义。</summary>
    /// <remarks>part 须是基础字或注音的填充／外描边；sungPass 为 null 时取完整区域，否则只取已唱／未唱的一侧。
    /// 不纳入源填充、阴影、入场或组 alpha，调用方在生产对象合成时应用它们。</remarks>
    public SceneMaterialRegionCapture CaptureSceneMaterialRegion(RenderRequest request, SceneCaptureTarget target, SceneColorPart part,
        EffectMaterialFallback fallback, bool? sungPass, GraphRect bounds, GraphExecutionBudget budget,
        ImageSurfaceBudgetFrame? surfaceBudget = null)
        => CaptureSceneMaterialRegion(request, target, part, fallback, sungPass, bounds, budget, surfaceBudget, null);

    private SceneMaterialRegionCapture CaptureSceneMaterialRegion(RenderRequest request, SceneCaptureTarget target, SceneColorPart part,
        EffectMaterialFallback fallback, bool? sungPass, GraphRect bounds, GraphExecutionBudget budget,
        ImageSurfaceBudgetFrame? surfaceBudget, WipeBandProbe? wipeBand, int strokeIndex = 0, bool weightClusters = false)
    {
        var captured = CaptureSceneMaterialRegionCore(request, target, part, fallback, sungPass, bounds, budget, surfaceBudget, wipeBand, strokeIndex, captureFallbackColor: true, weightClusters: weightClusters);
        return new(captured.Region, captured.TargetColor!) { WeightedRegion = captured.WeightedRegion };
    }

    private MaterialRegionCaptureResult CaptureSceneMaterialRegionCore(RenderRequest request, SceneCaptureTarget target, SceneColorPart part,
        EffectMaterialFallback fallback, bool? sungPass, GraphRect bounds, GraphExecutionBudget budget,
        ImageSurfaceBudgetFrame? surfaceBudget, WipeBandProbe? wipeBand, int strokeIndex, bool captureFallbackColor,
        CaptureDrawProbe? coverageProbe = null, bool weightClusters = false, bool transparentMaterialBypass = false)
    {
        ArgumentNullException.ThrowIfNull(request); ArgumentNullException.ThrowIfNull(target); ArgumentNullException.ThrowIfNull(fallback);
        ArgumentNullException.ThrowIfNull(budget); ObjectDisposedException.ThrowIf(_disposed, this);
        request.CancellationToken.ThrowIfCancellationRequested(); ValidateRequestOnce(request); ValidateNativeOnce(request.PreparedFrame);
        bool stroke = part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke;
        bool ruby = part is SceneColorPart.RubyFill or SceneColorPart.RubyStroke;
        if (part is not (SceneColorPart.BaseFill or SceneColorPart.BaseStroke or SceneColorPart.RubyFill or SceneColorPart.RubyStroke)
            || target is SceneCaptureTarget.Group || (target is SceneCaptureTarget.Mark or SceneCaptureTarget.Base) && ruby)
            throw new PreparedFrameException("InvalidMaterialRegionTarget", "材质只绑定真实填充／外描边；组和阴影不是材质区域。");
        if (fallback is EffectMaterialFallback.Gradient gradient && !GradientSupport.IsSupported(gradient.Value))
            throw new PreparedFrameException("PackageMaterialFallbackUnsupported", GradientSupport.UnsupportedReason(gradient.Value)!);
        var recipe = new SceneCaptureRecipe(ruby, stroke, false, false, stroke ? SceneCaptureRegion.Stroke : SceneCaptureRegion.Fill, IncludeGlow: false);
        var frame = request.PreparedFrame?.HierarchyScene ?? _geometry.GetSceneFrame(request.Project, request.TimeUs, request.LayoutLineId);
        var item = SelectCaptureItems(frame, target, recipe).Single();
        _ = CaptureMatrix(item.Line?.Geometry?.WorldMatrix ?? item.Mark!.Geometry.WorldMatrix!.Value);
        using var ownFrame = surfaceBudget is null ? _surfaceBudget.BeginFrame() : null;
        var sharedBudget = surfaceBudget ?? ownFrame!;
        SkiaGraphSurface? region = null, weighted = null;
        try
        {
            // 仅在透明输出已确定跳过作者图时启用。全不透明描边的 alpha 正是该圈的几何覆盖，
            // 在 GPU 上独立绘制两遍内外轮廓可能选中不同的抗锯齿子样本。借用视图只供回退读取 alpha。
            if (transparentMaterialBypass && stroke && !weightClusters && captureFallbackColor && IsOpaque(fallback))
            {
                var strokeColor = Capture(GraphInputSource.TargetColor, ShaderSurfaceKind.Color, fallback, null);
                return new(strokeColor.BorrowAs(ShaderSurfaceKind.Coverage), strokeColor, null);
            }
            region = Capture(GraphInputSource.TargetRegionCoverage, ShaderSurfaceKind.Coverage, null, coverageProbe);
            if (weightClusters && coverageProbe?.Drew != false) weighted = Capture(GraphInputSource.TargetRegionCoverage, ShaderSurfaceKind.Coverage, null, null, true);
            var color = captureFallbackColor && coverageProbe?.Drew != false
                ? Capture(GraphInputSource.TargetColor, ShaderSurfaceKind.Color, fallback, null)
                : null;
            return new(region, color, weighted);
        }
        catch { region?.Dispose(); weighted?.Dispose(); throw; }

        static bool IsOpaque(EffectMaterialFallback appearance) => appearance switch
        {
            EffectMaterialFallback.Solid solid => solid.Color.Alpha == 255,
            EffectMaterialFallback.Gradient gradient => !gradient.Value.ContainsExpressions
                && gradient.Value.Stops.All(static stop => stop.Color.Alpha == 255),
            _ => false,
        };

        SkiaGraphSurface Capture(GraphInputSource source, ShaderSurfaceKind kind, EffectMaterialFallback? appearance, CaptureDrawProbe? probe, bool attenuate = false)
            => RasterSceneSurface(request, bounds, budget, kind, sharedBudget, "CaptureMaterialRegion", (canvas, resources, bytes) =>
            {
                // 加权蒙版本体为 BGRA8888，分簇 SaveLinearLayer 使用 RGBA16F；层预算按后者计算。
                long layerBytes = attenuate ? checked(bytes * 2) : bytes;
                var paint = new CapturePaint(source, recipe, CaptureTokenId(target),
                    resources, layerBytes, part, MaterialFallback: appearance, RequestedSungPass: sungPass, MaterialOperation: true,
                    Probe: probe, WipeBand: wipeBand,
                    Range: stroke ? new(strokeIndex, strokeIndex) : null) { WeightClusters = attenuate };
                if (item.Line is { } line) DrawSceneLine(canvas, request, request.Project.Composition, line, paint);
            });
    }

    private SkiaGraphSurface CaptureSceneMaterialFallbackColor(RenderRequest request, SceneCaptureTarget target, SceneColorPart part,
        EffectMaterialFallback fallback, bool? sungPass, GraphRect bounds, GraphExecutionBudget budget,
        ImageSurfaceBudgetFrame surfaceBudget, WipeBandProbe? wipeBand, int strokeIndex)
    {
        bool stroke = part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke;
        bool ruby = part is SceneColorPart.RubyFill or SceneColorPart.RubyStroke;
        var recipe = new SceneCaptureRecipe(ruby, stroke, false, false, stroke ? SceneCaptureRegion.Stroke : SceneCaptureRegion.Fill, IncludeGlow: false);
        var frame = request.PreparedFrame?.HierarchyScene ?? _geometry.GetSceneFrame(request.Project, request.TimeUs, request.LayoutLineId);
        var item = SelectCaptureItems(frame, target, recipe).Single();
        return RasterSceneSurface(request, bounds, budget, ShaderSurfaceKind.Color, surfaceBudget, "CaptureMaterialRegion", (canvas, resources, bytes) =>
        {
            var paint = new CapturePaint(GraphInputSource.TargetColor, recipe, CaptureTokenId(target),
                resources, bytes, part, MaterialFallback: fallback, RequestedSungPass: sungPass, MaterialOperation: true, WipeBand: wipeBand,
                Range: stroke ? new(strokeIndex, strokeIndex) : null);
            if (item.Line is { } line) DrawSceneLine(canvas, request, request.Project.Composition, line, paint);
        });
    }

    private readonly struct MaterialRegionCaptureResult(SkiaGraphSurface region, SkiaGraphSurface? targetColor, SkiaGraphSurface? weightedRegion) : IDisposable
    {
        internal SkiaGraphSurface Region { get; } = region;
        internal SkiaGraphSurface? TargetColor { get; } = targetColor;
        internal SkiaGraphSurface? WeightedRegion { get; } = weightedRegion;
        public void Dispose() { TargetColor?.Dispose(); Region.Dispose(); WeightedRegion?.Dispose(); }
    }
}
