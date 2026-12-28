using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private sealed record BlockMaterialPass(ImageObjectState State, BlockMaterialContext? Context, SkiaGraphSurface? Below,
        Dictionary<SourceMaterialReference, (ObjectMaterialBinding Binding, SceneMaterialProgram Program)> Programs) : IDisposable
    {
        public void Dispose() => State.Dispose();
    }

    // 字幕没有 SDK 逐字目标。按当前布局实际使用的来源准备一次程序和下层快照，未显示的字段只保留资源依赖。
    private BlockMaterialPass? PrepareBlockMaterials(RenderRequest request, SceneDrawItem item, BlockLayout layout, CapturePaint? paint,
        ImageSurfaceBudgetFrame resources, BlockMaterialContext? context)
    {
        if (paint is { RawGeometry: true } or { GlowOnly: true } or { ShadowOnly: true }
            || request.PreparedFrame?.SourceMaterials is not { } sources) return null;
        Dictionary<SourceMaterialReference, (ObjectMaterialBinding Binding, SceneMaterialProgram Program)>? programs = null;
        bool readsBelow = false;
        foreach (var row in layout.Rows)
        foreach (var run in row.Runs)
        {
            if (run.Style.Opacity <= 0) continue;
            if (paint?.StrokeOnly != true && run.Resolution.MaterialReference(LyricStyleProperty.UnsungFill) is { } fill) Add(fill);
            if (paint?.Recipe.IncludeStroke == false) continue;
            var strokes = run.Style.Unsung.Strokes;
            for (int index = paint?.FirstStroke ?? 0; index <= (paint?.LastStroke(strokes.Count) ?? strokes.Count - 1); ++index)
                if (run.Resolution.MaterialReference(LyricStyleProperty.UnsungStrokes, index) is { } stroke) Add(stroke);
        }
        if (programs is null) return null;

        var region = ObjectTargetRegion(request, item, resources);
        var bounds = programs.Values.Select(pair => MaterialWorkBounds(region, pair.Program, GraphSampleReachPx(pair.Program.Graph)))
            .Aggregate(Union);
        var state = new ImageObjectState(bounds, _surfaceBudget.Limits, resources)
        {
            TargetRegion = region, ScopeBudget = context?.State?.ScopeBudget, Backdrop = context?.State?.Backdrop,
            OutsidePrefix = context?.State?.OutsidePrefix,
        };
        try
        {
            // 独立绘制在任何片段落笔前固定真实下层。组导出时沿用调度器的前缀，不能读到自身。
            var below = context?.Below;
            if (readsBelow && state.Backdrop is null && context is not null && resources.DrawTextSurface is null)
                below = state.Own(SnapshotSceneBelow(context.Main, request, bounds, state));
            return new(state, context, below, programs);
        }
        catch { state.Dispose(); throw; }

        void Add(SourceMaterialReference reference)
        {
            programs ??= [];
            if (programs.ContainsKey(reference)) return;
            var owner = new PreparedMaterialOwner.Source(reference, PreparedMaterialSlots.Of(reference));
            try
            {
                var material = sources.ResolveReference(reference);
                var program = _imageEffects?.GetMaterial(material.Handle)
                    ?? throw new PreparedFrameException("MaterialResourcesRequired", "字幕材质需要当前工程固定的包程序。");
                var target = item.Target;
                programs.Add(reference, (new(owner, target, CaptureTarget(target), owner.Slot, material), program));
                var inputs = program.Graph.ActiveInputs(CompositionContext(request, program.Bounds) with
                    { Transparent = false, Parameters = material.Parameters, Uniforms = material.Uniforms });
                if ((!request.TransparentBackground || inputs.All(input => input.BackgroundRequirement == GraphBackgroundRequirement.None))
                    && inputs.Any(input => SelectedInputSource(input, material.Parameters) == GraphInputSource.BackdropBelow))
                    readsBelow = true;
            }
            catch (Exception error) when (error is not OperationCanceledException)
            { throw owner.Failure("RenderMaterials", request.TimeUs, SceneBackdropCode(error), error); }
        }
    }

    private void DrawBlockMaterial(SKCanvas canvas, RenderRequest request, BlockPaintUnit unit, CapturePaint paint,
        BlockMaterialPass materials, SourceMaterialReference reference, SKBlendMode mode, bool eraseRing = false)
    {
        var (binding, program) = materials.Programs[reference];
        try
        {
            materials.State.ScopeBudget?.Result();
            using var result = ExecuteObjectMaterial(request, binding, program, paint.Part!.Value, null,
                materials.State, materials.Below, block: unit);
            if (result is null) return;
            foreach (var diagnostic in result.Diagnostics)
                materials.Context?.Run.MaterialWarnings.Add(new(binding.Owner, binding.Material.Handle, diagnostic.InputId, diagnostic.Reason));
            paint.MarkDrawn(canvas);
            if (IsReplacementResult(result))
            {
                if (materials.Context is { } context) context.NeedsErasure = true;
                // 覆盖与输出 alpha 可以不同。与歌词一样取二者较大值；独立部件在导出时另传此擦除量。
                if (eraseRing || materials.Context?.ErasureOnly == true || mode != SKBlendMode.Plus)
                {
                    using var pair = _compositionProgram.CaptureCompositionPayload([result], materials.State.Resources,
                        cancellationToken: request.CancellationToken);
                    if (eraseRing || materials.Context?.ErasureOnly == true)
                    {
                        DrawGraphSurface(canvas, pair.Erasure, mode);
                        return;
                    }
                    DrawGraphSurface(canvas, pair.Erasure, SKBlendMode.DstOut);
                    mode = SKBlendMode.Plus;
                }
            }
            DrawGraphSurface(canvas, result.Output, mode);
        }
        catch (Exception error) when (error is not (OperationCanceledException or SourceMaterialFailureException or EffectFailureException))
        { throw binding.Owner.Failure("RenderMaterials", request.TimeUs, SceneBackdropCode(error), error); }
    }

    private static ImageGraphFrameContext BindBlockCoordinates(RenderRequest request, ImageGraphFrameContext frame,
        CompiledImageGraphDefinition plan, BlockPaintUnit unit)
    {
        if (plan.Definition.Space == GraphCoordinateSpace.Token)
            throw new PreparedFrameException("GraphSpaceTargetMismatch", "文本块没有歌词元素坐标空间。");
        if (plan.Definition.Space == GraphCoordinateSpace.Canvas && !plan.NeedsShaderInputs && !plan.NeedsAudioSpectrum)
            return frame;
        if (!unit.World.TryInverse(out var inverse))
            throw new PreparedFrameException("InvalidGraphTransform", "字幕局部参考矩阵不可逆。");
        var box = unit.LineSpan.GroupBox!.Value;
        var row = new GraphRect(box.Left, box.Top, box.Right, box.Bottom);
        var bounds = unit.Bounds;
        var node = new GraphRect(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom);
        var indices = unit.Run.DrawUnitIndices;
        return frame with
        {
            ShaderInputs = new SkiaGraphShaderInputs
            {
                AudioSpectrum = plan.NeedsAudioSpectrum ? request.Project.AudioSpectrum : null,
                CanvasToLocal = inverse, LineBounds = row, InkBounds = row,
                TargetBounds = plan.Definition.Space == GraphCoordinateSpace.Line ? row : node,
                FontSize = unit.Style.FontSizePx, ClusterCount = indices.IsDefault ? unit.Run.Shaped.DrawUnits.Length : indices.Length,
            },
        };
    }

    private static CapturePaint BlockRegionPaint(SceneColorPart part, int strokeIndex, EffectMaterialFallback? fallback)
    {
        bool stroke = IsStrokePart(part);
        return new(fallback is null ? GraphInputSource.TargetRegionCoverage : GraphInputSource.TargetColor,
            new(false, stroke, false, false, stroke ? SceneCaptureRegion.Stroke : SceneCaptureRegion.Fill, false),
            null, Part: part, MaterialFallback: fallback, MaterialOperation: true, Range: stroke ? new(strokeIndex, strokeIndex) : null);
    }

    private MaterialRegionCaptureResult CaptureBlockMaterialRegion(RenderRequest request, BlockPaintUnit unit, ImageObjectState state,
        SceneColorPart part, int strokeIndex, EffectMaterialFallback fallback, bool needsTargetColor, CaptureDrawProbe? probe)
    {
        var region = CaptureBlockSurface(request, unit, state, BlockRegionPaint(part, strokeIndex, null) with { Probe = probe });
        try
        {
            var color = needsTargetColor && probe?.Drew != false
                ? CaptureBlockSurface(request, unit, state, BlockRegionPaint(part, strokeIndex, fallback)) : null;
            return new(region, color, null);
        }
        catch { region.Dispose(); throw; }
    }

    private SkiaGraphSurface CaptureBlockSurface(RenderRequest request, BlockPaintUnit unit, ImageObjectState state, CapturePaint paint)
        => RasterSceneSurface(request, state.Bounds, state.Budget, paint.IsCoverage ? ShaderSurfaceKind.Coverage : ShaderSurfaceKind.Color,
            state.Resources, "CaptureBlockMaterial", (canvas, resources, bytes) =>
                PaintBlockUnit(canvas, request, unit, paint with { Budget = resources, PixelBytes = bytes }));
}
