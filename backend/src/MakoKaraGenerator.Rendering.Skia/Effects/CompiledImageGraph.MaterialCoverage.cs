using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class CompiledImageGraph
{
    // 命中只省略确定性的 native 作者节点；固定帧、参数、uniform、形状和原图峰值准入照常执行。
    // 当前缓存仍占真实账，保守地额外检查完整原峰值；不足则调用方释放它并走原 Execute。
    internal bool CanReuseMaterialAuthorResult(ImageGraphFrameContext frame, ImageGraphResult result,
        ImageSurfaceBudgetFrame resources, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this); cancellationToken.ThrowIfCancellationRequested();
            if (!ReferenceEquals(result.Plan, Plan) || !MaterialAuthorGraphCache.MatchesFrame(this, result.Context, frame) || !Plan.Definition.Inputs.IsEmpty
                || Plan.Definition.CompositeCoverage is not null || result.Coverage is not null || !result.Diagnostics.IsEmpty)
                return false;
            ValidateFrame(frame); ImageGraphBindings.ValidateParameters(Plan, frame.Parameters);
            MaterialUniformValidation.Validate(Plan, frame.Uniforms);
            var ordered = _activeNodes;
            var transforms = ResolveTransforms(frame, ordered, cancellationToken);
            var shapes = Shapes(frame, ordered, transforms, cancellationToken);
            var peaks = Preflight(frame, [], ordered, shapes, _useCounts, transforms, null, cancellationToken);
            try { resources.CheckAdditional(peaks.Surfaces, peaks.Bytes, "ExecuteImageGraphPeak"); }
            catch (ImageSurfaceBudgetException) { return false; }
            return true;
        }
    }

    internal ImageGraphResult MaterialFallback(ImageGraphFrameContext frame, SkiaGraphSurface fallback, SkiaGraphSurface region,
        System.Collections.Immutable.ImmutableArray<ImageGraphBypassDiagnostic> diagnostics, ImageSurfaceBudgetFrame? resources, CancellationToken cancellationToken,
        double opacity = 1, GraphRect? outputBounds = null, SkiaGraphSurface? weightedRegion = null)
    {
        using var original = new ImageGraphResult(Plan, fallback, null, false, false, frame, diagnostics, 1, Bytes(fallback), releaseDeviceLease: AcquireDeviceLease());
        // 宿主基础外观已经覆盖，与被跳过材质的声明模式无关。
        return ApplyMaterialCoverageCore(original, region, EffectMaterialCoverageMode.Masked, opacity, resources, outputBounds, cancellationToken, weightedRegion,
            hostFallback: true);
    }
    /// <summary>按材质导出的明确模式约束颜色与替换覆盖；返回独立产物，不夺取输入／原结果所有权。</summary>
    /// <remarks>unmasked 各乘一次 raw 区域；masked 验证实际像素后复制，绝不二次覆盖或修正作者输出。</remarks>
    public ImageGraphResult ApplyMaterialCoverage(ImageGraphResult result, SkiaGraphSurface region,
        EffectMaterialCoverageMode mode, ImageSurfaceBudgetFrame? surfaceBudget = null, CancellationToken cancellationToken = default)
        => ApplyMaterialCoverage(result, region, mode, 1, surfaceBudget, cancellationToken);
    /// <summary>在严格区域验证后各一次应用局部样式alpha；不以alpha隐藏越界输出。</summary>
    public ImageGraphResult ApplyMaterialCoverage(ImageGraphResult result, SkiaGraphSurface region,
        EffectMaterialCoverageMode mode, double opacity, ImageSurfaceBudgetFrame? surfaceBudget = null, CancellationToken cancellationToken = default)
        => ApplyMaterialCoverageCore(result, region, mode, opacity, surfaceBudget, null, cancellationToken);

    internal ImageGraphResult ApplyMaterialCoverage(ImageGraphResult result, SkiaGraphSurface region,
        EffectMaterialCoverageMode mode, double opacity, ImageSurfaceBudgetFrame? surfaceBudget, GraphRect? outputBounds, SkiaGraphSurface? weightedRegion = null, CancellationToken cancellationToken = default)
        => ApplyMaterialCoverageCore(result, region, mode, opacity, surfaceBudget, outputBounds, cancellationToken, weightedRegion);

    private ImageGraphResult ApplyMaterialCoverageCore(ImageGraphResult result, SkiaGraphSurface region,
        EffectMaterialCoverageMode mode, double opacity, ImageSurfaceBudgetFrame? surfaceBudget, GraphRect? outputBounds, CancellationToken cancellationToken,
        SkiaGraphSurface? weightedRegion = null, bool hostFallback = false)
    {
        if (!double.IsFinite(opacity) || opacity is < 0 or > 1 || opacity != 0 && (float)opacity == 0)
            throw new PreparedFrameException("InvalidMaterialOpacity", "材质局部透明度必须是后端可表示的[0,1]。");
        ArgumentNullException.ThrowIfNull(result); ArgumentNullException.ThrowIfNull(region);
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this); cancellationToken.ThrowIfCancellationRequested();
            if (!ReferenceEquals(result.Plan, Plan)) throw Error("GraphResultMismatch", "material", "材质产物不属于固定图代次。");
            if (!Enum.IsDefined(mode)) throw Error("InvalidMaterialCoverageMode", "material.coverageMode", "覆盖模式无效。");
            ValidateFrame(result.Context); ValidateSurface(region, ShaderSurfaceKind.Coverage, "material.region", cancellationToken);
            ValidateSurface(result.Output, ShaderSurfaceKind.Color, "material.output", cancellationToken);
            ValidateDensity(region); ValidateDensity(result.Output);
            if (result.Coverage is { } coverage)
            { ValidateSurface(coverage, ShaderSurfaceKind.Coverage, "material.coverage", cancellationToken); ValidateDensity(coverage); }
            // 同一字形的 F16 回退颜色可保留在 8 位区域中已舍入为零的微量抗锯齿覆盖。作者输出仍严格校验。
            bool quantizedFallback = hostFallback && result.Output.Image.ColorType == SKColorType.RgbaF16 && region.Image.ColorType == SKColorType.Bgra8888;
            if (mode == EffectMaterialCoverageMode.Masked && _pixelChecks)
            {
                ValidateInsideRegion(result.Output, region, "material.output", cancellationToken, quantizedFallback);
                if (result.Coverage is { } mask) ValidateInsideRegion(mask, region, "material.coverage", cancellationToken);
            }
            var regionBounds = Aligned(region.Descriptor.Bounds, result.Context);
            var bounds = ResolveMaterialOutputBounds(regionBounds, result, outputBounds);
            using var ownFrame = surfaceBudget is null ? _surfaceBudget.BeginFrame() : null;
            var resources = surfaceBudget ?? ownFrame!;
            var inputs = (result.Coverage is { } erase ? new[] { result.Output, region, erase } : [result.Output, region])
                .DistinctBy(surface => surface.Image.Handle).ToArray();
            if (weightedRegion is not null) inputs = [.. inputs, weightedRegion];
            using var borrowed = resources.BorrowInputs(inputs);
            int count = inputs.Length + (result.Coverage is null ? 1 : 2);
            long newBytes = result.Coverage is null ? SizeBytes(bounds, result.Context)
                : checked(SizeBytes(bounds, result.Context) + SizeBytes(bounds, result.Context, ShaderSurfaceKind.Coverage));
            long bytes = checked(inputs.Sum(Bytes) + newBytes);
            CheckBudget(count, bytes); resources.CheckAdditional(result.Coverage is null ? 1 : 2,
                newBytes, "MaterialCoveragePeak");
            SkiaGraphSurface? color = null, finalCoverage = null;
            try
            {
                using var source = InputShader(result.Output, GraphEdgeMode.Transparent);
                using var area = InputShader(region, GraphEdgeMode.Transparent);
                // 已覆盖材质先用原区域验证，之后只乘字簇权重比；未覆盖材质直接使用加权区域。
                using var weighted = weightedRegion is null ? null : InputShader(weightedRegion, GraphEdgeMode.Transparent);
                // 回退也在同一遍输出中归零区域外的 RGBA。无字簇权重时 region / region 在非零处为 1，不会二次乘覆盖。
                using var ratio = (weighted is not null || quantizedFallback) && mode == EffectMaterialCoverageMode.Masked
                    ? _payloadPrograms.CoverageRatio.CreateShader(UniformValues.Empty, new Dictionary<string, RuntimeShaderInput>
                        { ["weighted"] = new(weighted ?? area, ShaderSurfaceKind.Coverage), ["region"] = new(area, ShaderSurfaceKind.Coverage) }, cancellationToken)
                    : null;
                var maskArea = ratio ?? weighted ?? area;
                if (mode == EffectMaterialCoverageMode.Unmasked || ratio is not null)
                {
                    using var shader = _mask.CreateShader(UniformValues.Empty, new Dictionary<string, RuntimeShaderInput>
                        { ["color"] = new(source, ShaderSurfaceKind.Color), ["coverage"] = new(maskArea, ShaderSurfaceKind.Coverage) }, cancellationToken);
                    color = Raster(bounds, result.Context, ShaderSurfaceKind.Color, canvas => Draw(canvas, bounds, shader, opacity: opacity), resources, cancellationToken);
                }
                else color = Raster(bounds, result.Context, ShaderSurfaceKind.Color, canvas => Draw(canvas, bounds, source, opacity: opacity), resources, cancellationToken);
                if (result.Coverage is { } originalCoverage)
                {
                    using var original = InputShader(originalCoverage, GraphEdgeMode.Transparent);
                    if (mode == EffectMaterialCoverageMode.Unmasked || weighted is not null)
                    {
                        using var shader = _payloadPrograms.CoverageProduct.CreateShader(UniformValues.Empty, new Dictionary<string, RuntimeShaderInput>
                            { ["first"] = new(original, ShaderSurfaceKind.Coverage), ["region"] = new(maskArea, ShaderSurfaceKind.Coverage) }, cancellationToken);
                        finalCoverage = Raster(bounds, result.Context, ShaderSurfaceKind.Coverage, canvas => Draw(canvas, bounds, shader, opacity: opacity), resources, cancellationToken);
                    }
                    else finalCoverage = Raster(bounds, result.Context, ShaderSurfaceKind.Coverage, canvas => Draw(canvas, bounds, original, opacity: opacity), resources, cancellationToken);
                }
                var output = new ImageGraphResult(Plan, color, finalCoverage, true, finalCoverage is not null, result.Context,
                    result.Diagnostics, Math.Max(count, result.PeakSurfaces), Math.Max(bytes, result.PeakBytes), releaseDeviceLease: AcquireDeviceLease());
                color = null; finalCoverage = null; return output;
            }
            finally { color?.Dispose(); finalCoverage?.Dispose(); }

            void ValidateDensity(SkiaGraphSurface surface)
            {
                if (surface.Descriptor.DensityX != result.Context.DensityX || surface.Descriptor.DensityY != result.Context.DensityY)
                    throw Error("MaterialRegionGeometryMismatch", "material.region", "区域与材质帧必须使用同一真实密度。");
            }
        }
    }

    /// <summary>
    /// 在保留完整输入捕获、着色器坐标与采样语义的前提下，将最终材质产物的像素存储收紧至成员几何范围与图输出框的交集。
    /// 交集之外的像素在 Decal 采样下恒为透明，不会改变任何合成或读回结果。
    /// </summary>
    private GraphRect ResolveMaterialOutputBounds(GraphRect regionBounds, ImageGraphResult result, GraphRect? outputBounds)
    {
        if (outputBounds is not { } requested) return regionBounds;
        var target = IntersectRect(Aligned(requested, result.Context), regionBounds);
        if (!target.IsValid) target = regionBounds;
        var resultBounds = result.Coverage is { } coverage
            ? PayloadUnion(result.Output.Descriptor.Bounds, coverage.Descriptor.Bounds)
            : result.Output.Descriptor.Bounds;
        var clipped = IntersectRect(target, Aligned(resultBounds, result.Context));
        if (clipped.IsValid) return clipped;
        // 成员输出框与图结果框无交集时，在 target 内取 1×1 物理像素（必然落在图结果框外，Decal 采样恒透明）。
        double right = Math.Min(target.Left + 1d / result.Context.DensityX, target.Right);
        double bottom = Math.Min(target.Top + 1d / result.Context.DensityY, target.Bottom);
        return right > target.Left && bottom > target.Top
            ? Aligned(new(target.Left, target.Top, right, bottom), result.Context)
            : target;

        static GraphRect IntersectRect(GraphRect a, GraphRect b)
            => new(Math.Max(a.Left, b.Left), Math.Max(a.Top, b.Top), Math.Min(a.Right, b.Right), Math.Min(a.Bottom, b.Bottom));
    }

    private void ValidateInsideRegion(SkiaGraphSurface surface, SkiaGraphSurface region, string field, CancellationToken cancellationToken,
        bool quantizedFallback = false)
    {
        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Validation);
        using var pixels = GraphPixelValidation.ReadImagePixels(surface, _device, Plan.Definition.Id, field);
        using var mask = GraphPixelValidation.ReadImagePixels(region, _device, Plan.Definition.Id, "material.region");
        var d = surface.Descriptor; var r = region.Descriptor;
        double offsetX = (d.Bounds.Left - r.Bounds.Left) * r.DensityX, offsetY = (d.Bounds.Top - r.Bounds.Top) * r.DensityY;
        if (!double.IsFinite(offsetX) || !double.IsFinite(offsetY) || Math.Abs(offsetX - Math.Round(offsetX)) > 1e-6 || Math.Abs(offsetY - Math.Round(offsetY)) > 1e-6)
            throw Error("MaterialRegionGeometryMismatch", field, "区域与输出须共享像素网格，不能重新采样来掩盖越界。");
        int pixelBpp = surface.Image.Info.BytesPerPixel, maskBpp = region.Image.Info.BytesPerPixel;
        int pixelRowBytes = checked(surface.Image.Width * pixelBpp), maskRowBytes = checked(region.Image.Width * maskBpp);
        ReadOnlySpan<byte> pixelBytes = pixels.Buffer.AsSpan(0, checked(pixelRowBytes * surface.Image.Height));
        ReadOnlySpan<byte> maskBytes = mask.Buffer.AsSpan(0, checked(maskRowBytes * region.Image.Height));
        for (int y = 0; y < surface.Image.Height; y++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            double my = y + Math.Round(offsetY);
            for (int x = 0; x < surface.Image.Width; x++)
            {
                double mx = x + Math.Round(offsetX);
                bool inside = mx >= 0 && mx < region.Image.Width && my >= 0 && my < region.Image.Height;
                float allowed = inside
                    ? Alpha(maskBytes, checked((int)my * maskRowBytes + (int)mx * maskBpp), region.Image.ColorType) : 0;
                float alpha = Alpha(pixelBytes, y * pixelRowBytes + x * pixelBpp, surface.Image.ColorType);
                if (alpha > (allowed == 0 ? 0 : allowed + 1f / 255f)
                    && !(quantizedFallback && inside && alpha < .5f / 255f))
                    throw Error("MaterialOutputOutsideRegion", field, "已覆盖材质超出实际绑定区域；请修正覆盖声明或图输出，不能二次乘蒙版。");
            }
        }

        static float Alpha(ReadOnlySpan<byte> bytes, int offset, SKColorType colorType)
            => colorType == SKColorType.RgbaF16
                ? GraphPixelValidation.HalfValue(bytes, offset + 6)
                : bytes[colorType == SKColorType.Alpha8 ? offset : offset + 3] / 255f;
    }
}
