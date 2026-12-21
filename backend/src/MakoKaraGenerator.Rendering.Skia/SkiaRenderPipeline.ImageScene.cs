using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 层序与直接绘制一致：辉光 → 阴影 → 外圈描边 → 描边 → 填充（D-P3-9；外圈描边只在描边槽有材质时单独成部件）。
    private static readonly SceneColorPart[] ColorPartOrder = [SceneColorPart.BaseGlow, SceneColorPart.BaseShadow, SceneColorPart.BaseOuterStroke,
        SceneColorPart.BaseStroke, SceneColorPart.BaseFill,
        SceneColorPart.RubyGlow, SceneColorPart.RubyShadow, SceneColorPart.RubyOuterStroke, SceneColorPart.RubyStroke, SceneColorPart.RubyFill];
    private const int MaxRetainedAlphaReadbackBytes = 16 * 1024 * 1024;
    private readonly OriginalAlphaReadbackBuffer _alphaReadback = new();
    private sealed record PartSource(ImageEffectTarget Member, SceneColorPart Part);
    internal sealed record SceneEffectOwner(PreparedMaterialOwner Origin, string Stage = "RenderImageEffects", Scripting.V2.TextTarget? TextTarget = null)
    {
        public SceneEffectOwner(PreparedImageEffectBinding binding)
            : this(new PreparedMaterialOwner.Script(binding.InstanceId, binding.ArtifactHash) { PackageIdentity = binding.PackageIdentity }) { }
    }
    private sealed record ColorLayer(int Order, ImmutableHashSet<PartSource> Sources, SkiaGraphSurface Surface,
        ImmutableArray<ImageGraphResult> History, CompiledImageGraph? Graph, SceneEffectOwner? Owner)
    {
        // ClosedPayload and InheritedPayload borrow from this state's Owned list.
        // Child exports clear History/Graph/ChainTarget; only this target's live chain
        // may retain History and the original independent-child inheritance floor.
        // 对象内的扫字两侧合并层（P3 设计 §10.2）同时带 ClosedPayload 与两侧材质历史：合成与导出用闭合对，历史只供后续图读取替换范围。
        internal ImageCompositionPayload? ClosedPayload { get; init; }
        internal ImageEffectTarget? ChainTarget { get; init; }
        internal ImageCompositionPayload? InheritedPayload { get; init; }
    }
    private sealed class ImageObjectState(GraphRect bounds, GraphExecutionBudget budget, ImageSurfaceBudgetFrame resources) : IDisposable
    {
        internal GraphRect Bounds { get; } = bounds;
        internal GraphExecutionBudget Budget { get; } = budget;
        internal ImageSurfaceBudgetFrame Resources { get; } = resources;
        internal List<ColorLayer> Layers { get; } = [];
        internal List<ClosedLayerRange> ExactRanges { get; } = [];
        internal List<IDisposable> Owned { get; } = [];
        internal double Opacity { get; set; }
        internal bool Changed { get; set; }
        internal GroupCompositionBudget? ScopeBudget { get; init; }
        internal SceneBackdropFrame? Backdrop { get; init; }
        internal SceneCompositionPrefix? OutsidePrefix { get; init; }
        /// <summary>本帧对象实际区域（O7），材质据此执行；null 时沿用程序框。</summary>
        internal GraphRect? TargetRegion { get; init; }
        /// <summary>各图绑定本次执行的目标框（第 12 条）；缺项时沿用程序框。</summary>
        internal IReadOnlyDictionary<PreparedImageEffectBinding, GraphRect>? GraphTargets { get; init; }
        /// <summary>无历史层的组装方式，取自对象计划（F4）。</summary>
        internal ObjectLayerAssembly Assembly { get; init; }
        internal Dictionary<string, SkiaGraphSurface> ResolvedBelow { get; } = new(StringComparer.Ordinal);
        internal SceneEffectOwner? CompositionOwner { get; init; }
        private int _accountedLayers;
        internal void SetLayerBudget(int count) => ScopeBudget?.ActiveLayers(ref _accountedLayers, count);
        internal SkiaGraphSurface? Empty { get; set; }
        internal MaterialAuthorGraphCache AuthorGraphs { get; } = new(resources);
        internal ObjectBackgroundCache Backgrounds { get; } = new(resources);
        internal T Own<T>(T value) where T : IDisposable { Owned.Add(value); return value; }
        internal void Release(IDisposable value) { if (Owned.Remove(value)) value.Dispose(); }
        internal void ReleaseOriginal(SkiaGraphSurface surface)
        {
            if (ReferenceEquals(surface, Empty) || Layers.Any(layer => ReferenceEquals(layer.Surface, surface))) return;
            var captured = Owned.OfType<SceneColorPartResult>().FirstOrDefault(value => ReferenceEquals(value.Surface, surface));
            if (captured is not null) Release(captured);
        }
        public void Dispose() { try { Backgrounds.Dispose(); AuthorGraphs.Dispose(); for (int i = Owned.Count - 1; i >= 0; i--) Owned[i].Dispose(); } finally { SetLayerBudget(0); } }
    }

    internal sealed class OriginalAlphaReadbackBuffer : IDisposable
    {
        private byte[]? _retained;
        internal byte[] Get(int length)
        {
            ArgumentOutOfRangeException.ThrowIfNegativeOrZero(length);
            if (length > MaxRetainedAlphaReadbackBytes)
            {
                _retained = null;
                return new byte[length];
            }
            // 固定在 POH 上：保留的 readback 缓冲在多次读取间地址恒定，避免并发 GC 压缩移动 SOH 数组。
            if (_retained is null || _retained.Length < length) _retained = GC.AllocateArray<byte>(length, pinned: true);
            return _retained;
        }
        public void Dispose() => _retained = null;
    }

    private ImmutableArray<RenderImageEffectDiagnostic> ExecuteFramePlan(RenderFramePlan plan, SKSurface main, RenderRequest request, ImageSurfaceBudgetFrame resources, SceneBackdropFrame? backdropFrame, out ImmutableArray<RuntimeDiagnostic> sceneDiagnostics, out ImmutableArray<RenderMaterialDiagnostic> materialDiagnostics)
    {
        var run = new ImageSceneRun(request, resources, backdropFrame, main, plan);
        var sceneWarnings = ImmutableArray.CreateBuilder<RuntimeDiagnostic>();
        // 两个调度器只决定对象的先后、隔离与下层来源；每个对象怎么画由 DrawSceneObject 建计划并执行（见 ObjectPlan）。
        if (backdropFrame is not null)
            DrawGroupCompositionScene(plan, main, request, resources, backdropFrame, (surface, item, export, prefix) => DrawSceneObject(run, surface, item, export, prefix),
                run.Consumed, run.Diagnostics, sceneWarnings);
        else DrawIsolatedScene(plan, main, request, resources, (surface, item) => DrawSceneObject(run, surface, item), sceneWarnings);
        sceneDiagnostics = sceneWarnings.ToImmutable();
        materialDiagnostics = run.MaterialWarnings.Count <= 1 ? run.MaterialWarnings.ToImmutable() : run.MaterialWarnings.Distinct().ToImmutableArray();
        foreach (var missingMaterial in plan.Materials)
            if (!run.MaterialConsumed.Contains(missingMaterial))
                throw missingMaterial.Owner.Failure("RenderMaterials", request.TimeUs,
                "MaterialSceneTargetUnavailable", MaterialTargetError(new PreparedFrameException("MaterialSceneTargetUnavailable", "材质目标未参与实际绘制。"), missingMaterial.TextTarget, "MaterialSceneTargetUnavailable"));
        foreach (var unavailable in plan.Bindings)
            if (!run.Consumed.Contains(unavailable))
                throw new EffectFailureException(unavailable.InstanceId, unavailable.ArtifactHash, "RenderImageEffects", request.TimeUs,
                "ImageEffectSceneTargetUnavailable", new PreparedFrameException("ImageEffectSceneTargetUnavailable", "图目标未参与本帧绘制，不能悄悄丢弃绑定。"), unavailable.PackageIdentity);
        return run.Diagnostics.ToImmutable();
    }
    private static bool HasOriginalGlow(RenderRequest request, SceneDrawItem item)
    {
        var prepared = request.PreparedFrame!;
        if (item.Mark is { } mark)
        {
            var target = prepared.FinalMarkGeometry.Single(value => value.Target.NodeId.Value == mark.NodeId && value.Target.CueId.Value == mark.CueId
                && value.Target.BindingId.Value == mark.Geometry.BindingId).Target;
            return (prepared.MarkStyles.Any(output => output.Target == target) ? prepared.GetMarkDrawingStyle(target) : mark.Appearance.ToLyricStyle())
                .ForState(mark.IsElapsed).Glow is { IsEnabled: true }
                || prepared.GetTransientGlows(new TextTarget.Mark(target)).Any(static value => value.Write.Weight > 0 && value.Spec.IsEnabled);
        }
        if (item.Line?.LeadIn?.ResolvedStyle is { } hintStyle && HasGlow(hintStyle)) return true;
        foreach (var token in prepared.FinalGeometry)
        {
            if (token.WithRuby.BindingId.Value != item.Line!.BindingId) continue;
            var familyTarget = new TextTarget.Family(token.WithRuby);
            var baseTarget = new TextTarget.Base(token.BaseOnly);
            if (prepared.GetTransientGlows(familyTarget).Any(static value => value.Write.Weight > 0 && value.Spec.IsEnabled)
                || prepared.GetTransientGlows(baseTarget).Any(static value => value.Write.Weight > 0 && value.Spec.IsEnabled)) return true;
            if (HasGlow(prepared.GetEffectiveTokenDrawingStyle(token.WithRuby)) || prepared.BaseAppearances.ContainsKey(token.BaseOnly)
                && HasGlow(prepared.GetBaseDrawingStyle(token.BaseOnly))) return true;
        }
        return false;
    }
    private GraphRect IncludeOriginalGlowBounds(RenderRequest request, SceneDrawItem item, GraphRect bounds, ImageSurfaceBudgetFrame resources)
    {
        var prepared = request.PreparedFrame!;
        var projection = _textWarp.ProjectionBudget(resources);
        if (item.Line is { } line)
        {
            if (line.LeadIn is not null && ObjectInkRegion(request, item, resources) is { } decorated)
                bounds = Union(bounds, decorated);
            foreach (var token in prepared.FinalGeometry)
            {
                if (token.WithRuby.BindingId.Value != line.BindingId) continue;
                request.CancellationToken.ThrowIfCancellationRequested();
                var family = prepared.GetEffectiveTokenDrawingStyle(token.WithRuby);
                var basic = prepared.BaseAppearances.ContainsKey(token.BaseOnly) ? prepared.GetBaseDrawingStyle(token.BaseOnly) : family;
                if (token.Clusters.IsEmpty)
                {
                    Add(basic, token.BaseGeometry, new TextTarget.Family(token.WithRuby), new TextTarget.Base(token.BaseOnly));
                    foreach (var ruby in token.Ruby) Add(RubyStyle(family, line, ruby.RubyId), ruby.Geometry, new TextTarget.Family(token.WithRuby));
                }
                else foreach (var cluster in token.Clusters) Add(cluster.Target.RubyId is { } rubyId ? RubyStyle(family, line, rubyId) : basic,
                    cluster.Geometry, new TextTarget.Family(token.WithRuby), cluster.Target.RubyId is null ? new TextTarget.Base(token.BaseOnly) : null);
            }
        }
        else
        {
            var mark = item.Mark!;
            var final = prepared.FinalMarkGeometry.Single(value => value.Target.NodeId.Value == mark.NodeId
                && value.Target.CueId.Value == mark.CueId && value.Target.BindingId.Value == mark.Geometry.BindingId);
            var style = prepared.MarkStyles.Any(output => output.Target == final.Target)
                ? prepared.GetMarkDrawingStyle(final.Target) : mark.Appearance.ToLyricStyle();
            Add(style.ForState(mark.IsElapsed), final.Geometry, new TextTarget.Mark(final.Target));
        }
        return bounds;

        void Add(MakoKaraGenerator.Core.Projects.LyricStyle style, GeometrySample geometry, TextTarget familyTarget, TextTarget? baseTarget = null)
        {
            // 两态辉光不同时按较大的外扩计（P3 设计 §4）。
            double? unsung = GlowExtent(style), sung = style.GlowDiffersByState ? GlowExtent(style.ForState(true)) : null;
            if (geometry.InkBounds is not { } ink) return;
            if (unsung is not null || sung is not null)
            {
                double extent = Math.Max(unsung ?? 0, sung ?? 0);
                Rect2 decorated = new(ink.Left - extent, ink.Top - extent, ink.Right + extent, ink.Bottom + extent);
                bounds = Union(bounds, MappedBounds(geometry, decorated, projection));
            }
            AddTransient(familyTarget);
            if (baseTarget is not null) AddTransient(baseTarget);

            void AddTransient(TextTarget target)
            {
                foreach (var contribution in prepared.GetTransientGlows(target))
                {
                    if (contribution.Write.Weight <= 0 || !contribution.Spec.IsEnabled) continue;
                    var stateStyle = contribution.Write.State == TextState.Sung ? style.ForState(true) : style.ForState(false);
                    double transientExtent = OutlineExtent(stateStyle.Unsung.Strokes) + ValidateGlow(contribution.Spec);
                    Rect2 expanded = new(ink.Left - transientExtent, ink.Top - transientExtent,
                        ink.Right + transientExtent, ink.Bottom + transientExtent);
                    bounds = Union(bounds, MappedBounds(geometry, expanded, projection));
                }
            }
        }
        // 辉光从整体轮廓起算（D-P3-9）。
        static double? GlowExtent(MakoKaraGenerator.Core.Projects.LyricStyle style) => style.Glow is { IsEnabled: true } glow
            ? OutlineExtent(style.Unsung.Strokes) + ValidateGlow(glow) : null;
    }
    private static bool Belongs(ImageEffectTarget target, SceneDrawItem item) => target switch
    {
        ImageEffectTarget.Line line => item.Line?.Frame.Line?.Id == line.Target.LineId.Value && item.Line.BindingId == line.Target.BindingId.Value,
        ImageEffectTarget.Token token => item.Line?.BindingId == token.Target.BindingId.Value,
        ImageEffectTarget.Mark mark => item.Mark?.NodeId == mark.Target.NodeId.Value && item.Mark.CueId == mark.Target.CueId.Value
            && item.Mark.Geometry.BindingId == mark.Target.BindingId.Value,
        _ => false,
    };
    private static SceneCaptureTarget CaptureTarget(ImageEffectTarget target) => target switch
    {
        ImageEffectTarget.Line line => new SceneCaptureTarget.Line(line.Target),
        ImageEffectTarget.Token token => new SceneCaptureTarget.Token(token.Target),
        ImageEffectTarget.Mark mark => new SceneCaptureTarget.Mark(mark.Target),
        _ => throw new PreparedFrameException("InvalidPreparedImageEffectTarget", "没有此目标的真实字形部件。"),
    };
    private static GraphRect Union(GraphRect a, GraphRect b) => new(Math.Min(a.Left, b.Left), Math.Min(a.Top, b.Top), Math.Max(a.Right, b.Right), Math.Max(a.Bottom, b.Bottom));
    private static bool IsStrokePart(SceneColorPart part) => part is SceneColorPart.BaseStroke or SceneColorPart.RubyStroke
        or SceneColorPart.BaseOuterStroke or SceneColorPart.RubyOuterStroke;
    private unsafe bool IsEmptyOriginalSurface(SkiaGraphSurface surface, CancellationToken cancellationToken)
    {
        var image = surface.Image;
        int rowBytes = checked(image.Width * 4);
        int length = checked(rowBytes * image.Height);
        byte[] pixels = _alphaReadback.Get(length);
        var device = surface.Device ?? _device;
        fixed (byte* destination = pixels)
        {
            var info = new SKImageInfo(image.Width, image.Height, SKColorType.Bgra8888, SKAlphaType.Premul);
            bool read = surface.HasOwnedImageOn(device) ? device.ReadOwnedImagePixels(image, info, (IntPtr)destination, rowBytes)
                : device.ReadPixels(image, info, (IntPtr)destination, rowBytes);
            if (!read)
                throw new InvalidOperationException($"Skia {device.Info.Backend} 图像 readback 失败（{device.Info}）。");
        }
        return IsEmptyOriginalPixels(pixels.AsSpan(0, length), rowBytes, image.Height, cancellationToken);
    }

    internal static bool IsEmptyOriginalPixels(ReadOnlySpan<byte> pixels, int rowBytes, int height, CancellationToken cancellationToken)
    {
        for (int y = 0; y < height; y++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var row = pixels.Slice(y * rowBytes, rowBytes);
            for (int x = 3; x < row.Length; x += 4) if (row[x] != 0) return false;
        }
        return true;
    }
    private void DrawGraphSurface(SKCanvas canvas, SkiaGraphSurface surface, SKBlendMode mode)
    {
        var b = surface.Descriptor.Bounds;
        using var paint = new SKPaint { BlendMode = mode, IsAntialias = false };
        var image = surface.ImageForDevice(_device, out var raster);
        try { canvas.DrawImage(image, new SKRect((float)b.Left, (float)b.Top, (float)b.Right, (float)b.Bottom), paint); }
        finally { if (raster is not null && !ReferenceEquals(raster, surface.Image)) raster.Dispose(); }
    }
}
