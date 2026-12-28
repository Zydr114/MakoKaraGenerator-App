using MakoKaraGenerator.Core.Effects;
using static MakoKaraGenerator.Rendering.Skia.SkiaColors;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    /// <summary>捕获本帧真实基础字／注音彩色部件；不纳入后代，共同合成透明度单独返回，不逐部件烘入。</summary>
    /// <remarks>行和独立元素族复用最终固定 glyph 与逐字裁切。字幕节点只有正文部件，普通组由孩子重组。</remarks>
    public SceneColorPartResult CaptureSceneColorPart(RenderRequest request, SceneCaptureTarget target, SceneColorPart part,
        GraphRect bounds, GraphExecutionBudget budget, ImageSurfaceBudgetFrame? surfaceBudget = null)
    {
        RejectRawMaterialColor(request, target);
        return CaptureColorPart(request, target, part, bounds, budget, surfaceBudget, null);
    }

    private SceneColorPartResult CaptureColorPart(RenderRequest request, SceneCaptureTarget target, SceneColorPart part,
        GraphRect bounds, GraphExecutionBudget budget, ImageSurfaceBudgetFrame? surfaceBudget, HashSet<string>? excludedTokens, bool? sungPass = null,
        CaptureDrawProbe? probe = null, WipeBandProbe? wipeBand = null, StrokeRange? range = null, bool glowEmissionOnly = false,
        BlockMaterialContext? blockMaterials = null)
    {
        ArgumentNullException.ThrowIfNull(request); ArgumentNullException.ThrowIfNull(target); ArgumentNullException.ThrowIfNull(budget);
        ObjectDisposedException.ThrowIf(_disposed, this); request.CancellationToken.ThrowIfCancellationRequested();
        ValidateRequestOnce(request); ValidateNativeOnce(request.PreparedFrame);
        if (!Enum.IsDefined(part)) throw new PreparedFrameException("InvalidSceneColorPart", "部件类别无效。");
        bool ruby = CapturePaint.IsRuby(part);
        var frame = request.PreparedFrame?.HierarchyScene ?? _geometry.GetSceneFrame(request.Project, request.TimeUs, request.LayoutLineId);
        if (target is SceneCaptureTarget.Group group && !frame.TextBlocks.Any(block => block.NodeId == group.Target.NodeId.Value)
            || (target is SceneCaptureTarget.Mark or SceneCaptureTarget.Base or SceneCaptureTarget.Group) && ruby)
            throw new PreparedFrameException("UnsupportedSceneColorPartTarget", "普通组没有自己的字形部件，字幕和文字标记没有注音部件。");
        var recipe = ColorPartRecipe(part);
        var item = SelectCaptureItems(frame, target, recipe).Single();
        _ = CaptureMatrix(item.WorldMatrix);
        double opacity = item.Mark is null ? 1d : MarkOpacity();
        if (!double.IsFinite(opacity) || opacity is < 0 or > 1)
            throw new PreparedFrameException("InvalidSceneColorPartOpacity", "真实共同透明度必须有限且在 [0,1]，不能夹值。");
        byte opacityByte = ToOpacityByte((float)opacity);
        var surface = RasterSceneSurface(request, bounds, budget, ShaderSurfaceKind.Color, surfaceBudget, "CaptureSceneColorPart", (canvas, resources, bytes) =>
        {
            var paint = new CapturePaint(GraphInputSource.TargetColor, recipe, CaptureTokenId(target),
                resources, bytes, part, excludedTokens, RequestedSungPass: sungPass, Probe: probe, WipeBand: wipeBand, Range: range,
                GlowEmissionOnly: glowEmissionOnly);
            DrawSceneTextObject(canvas, request, item, paint, resources, blockMaterials);
        });
        return new(request, target, part, surface, opacity, opacityByte);

        double MarkOpacity()
        {
            var mark = item.Mark!;
            var actual = ((SceneCaptureTarget.Mark)target).Target;
            var style = request.PreparedFrame?.MarkStyles.Any(style => style.Target == actual) == true
                ? request.PreparedFrame.GetMarkDrawingStyle(actual) : mark.Appearance.ToLyricStyle();
            return mark.Opacity * style.Opacity;
        }
    }

    private static SceneCaptureRecipe ColorPartRecipe(SceneColorPart part)
        => new(CapturePaint.IsRuby(part), IsStrokePart(part), part is SceneColorPart.BaseShadow or SceneColorPart.RubyShadow,
            false, SceneCaptureRegion.FillAndStroke, part is SceneColorPart.BaseGlow or SceneColorPart.RubyGlow);

    // 仅替换型材质有独立的下层擦除量。按相同片段顺序重绘该部件的 alpha，普通片段也会遮住前面的擦除区。
    private SkiaGraphSurface CaptureBlockErasure(RenderRequest request, SceneDrawItem item, ObjectPartStep step,
        GraphRect bounds, ImageObjectState state, BlockMaterialContext context)
        => RasterSceneSurface(request, bounds, state.Budget, ShaderSurfaceKind.Coverage, state.Resources,
            "CaptureBlockErasure", (canvas, resources, bytes) =>
            {
                // 蒙版为 BGRA8888，绘制过程的 SaveLinearLayer 仍为 RGBA16F。
                var paint = new CapturePaint(GraphInputSource.TargetColor, ColorPartRecipe(step.Part), null, resources,
                    checked(bytes * 2), step.Part, Range: step.Range);
                DrawTextBlock(canvas, request, item, paint, resources, context with { ErasureOnly = true });
            });
}
