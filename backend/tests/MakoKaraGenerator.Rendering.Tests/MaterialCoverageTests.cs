using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class ImageGraphCompositionChainTests
{
    [Theory]
    [InlineData(.5)] [InlineData(1)] [InlineData(2)]
    public void 未覆盖材质的颜色和独立替换覆盖各应用一次区域(double density)
    {
        using var color = new Surface(new(255, 0, 0, 128), density: density);
        using var erase = new Surface(new(0, 0, 0, 204), ShaderSurfaceKind.Coverage, density);
        using var region = new Surface(new(0, 0, 0, 128), ShaderSurfaceKind.Coverage, density);
        using var below = new Surface(SKColors.Blue, density: density); using var graph = UnmaskedReplacementGraph();
        using var raw = graph.Execute(Frame(density), Inputs(color.Value, erase.Value));
        using var bounded = graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Unmasked);
        Assert.Equal(new byte[] { 0, 0, 64, 64 }, Pixel(bounded.Output, (int)(8 * density), (int)(8 * density)));
        Assert.InRange(Pixel(bounded.Coverage!, (int)(8 * density), (int)(8 * density))[3], 102, 103);
        using var composite = graph.Composite(bounded, below.Value);
        Assert.InRange(Pixel(composite, (int)(8 * density), (int)(8 * density))[0], 152, 153);
    }

    [Theory]
    [InlineData(.5)] [InlineData(1)] [InlineData(2)]
    public void 已覆盖材质复制原边缘而不使抗锯齿二次变淡(double density)
    {
        using var color = new Surface(new(255, 0, 0, 64), density: density);
        using var mask = new Surface(new(0, 0, 0, 128), ShaderSurfaceKind.Coverage, density);
        using var graph = Graph(true); using var raw = graph.Execute(Frame(density), Inputs(color.Value, mask.Value));
        using var bounded = graph.ApplyMaterialCoverage(raw, mask.Value, EffectMaterialCoverageMode.Masked);
        Assert.Equal(Bytes(raw.Output), Bytes(bounded.Output)); Assert.Equal(Bytes(raw.Coverage!), Bytes(bounded.Coverage!));
        using var wrong = graph.ApplyMaterialCoverage(raw, mask.Value, EffectMaterialCoverageMode.Unmasked);
        Assert.InRange(Pixel(wrong.Output, (int)(8 * density), (int)(8 * density))[3], 15, 17);
    }

    [Theory]
    [InlineData(false)] [InlineData(true)]
    public void 已覆盖声明超出真实颜色或替换区域明确失败(bool coverage)
    {
        using var color = new Surface(coverage ? SKColors.Transparent : SKColors.Red);
        using var erase = new Surface(SKColors.White, ShaderSurfaceKind.Coverage);
        using var region = new Surface(new(0, 0, 0, 128), ShaderSurfaceKind.Coverage);
        using var graph = Graph(coverage); using var raw = graph.Execute(Frame(), Inputs(color.Value, coverage ? erase.Value : null));
        var error = Assert.Throws<ImageGraphException>(() => graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Masked));
        Assert.Equal("MaterialOutputOutsideRegion", error.Code);
        Assert.Equal(coverage ? "material.coverage" : "material.output", error.Field);
    }

    [Theory]
    [InlineData(0)] [InlineData(1)]
    public void 已覆盖模式不能在零区域泄漏一个像素字节(int alpha)
    {
        using var color = new Surface(new(255, 0, 0, (byte)alpha)); using var region = new Surface(SKColors.Transparent, ShaderSurfaceKind.Coverage);
        using var graph = Graph(); using var raw = graph.Execute(Frame(), Inputs(color.Value));
        if (alpha == 0) { using var result = graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Masked); Assert.Equal(new byte[4], Pixel(result.Output)); }
        else Assert.Equal("MaterialOutputOutsideRegion", Assert.Throws<ImageGraphException>(() => graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Masked)).Code);
    }

    [Theory]
    [InlineData(0.0016975403, 1)]
    [InlineData(0.0015640259, 2)]
    public void 仅宿主回退允许半个量化单位内的差异并将零区域的浮点颜色清零(double alpha, double density)
    {
        // 工坊前奏的填充和描边边缘在 F16 中有微量覆盖，同一字形的 8 位区域已舍入为零。
        using var source = new Surface(SKColors.White, density: density);
        using var region = new Surface(SKColors.Transparent, ShaderSurfaceKind.Coverage, density);
        using var graph = Graph(amount: alpha);
        var frame = Frame(density);
        using var raw = graph.Execute(frame, Inputs(source.Value));
        Assert.Equal(SKColorType.RgbaF16, raw.Output.Image.ColorType);
        Assert.Equal("MaterialOutputOutsideRegion", Assert.Throws<ImageGraphException>(() =>
            graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Masked)).Code);
        using var output = graph.MaterialFallback(frame, raw.Output, region.Value, [], null, default);
        // 直接检查半浮点数据，转换为 8 位后读取会掩盖残留颜色。
        using var readback = GraphPixelValidation.ReadImagePixels(output.Output, output.Output.Device!, "chain", "fallback");
        Assert.True(readback.Buffer.AsSpan(0, readback.Length).IndexOfAnyExcept((byte)0) < 0);
        // 实际区域表面之外不存在量化误差，仍须拒绝。
        using var smaller = new Surface(SKColors.White, ShaderSurfaceKind.Coverage, density, bounds: new(0, 0, 8, 16));
        Assert.Equal("MaterialOutputOutsideRegion", Assert.Throws<ImageGraphException>(() =>
            graph.MaterialFallback(frame, raw.Output, smaller.Value, [], null, default)).Code);
    }

    [Theory]
    [InlineData(0.002)]
    [InlineData(1d / 255)]
    public void 宿主回退仍拒绝零区域的实质泄漏(double alpha)
    {
        using var source = new Surface(SKColors.White);
        using var region = new Surface(SKColors.Transparent, ShaderSurfaceKind.Coverage);
        using var graph = Graph(amount: alpha);
        using var raw = graph.Execute(Frame(), Inputs(source.Value));
        Assert.Equal("MaterialOutputOutsideRegion", Assert.Throws<ImageGraphException>(() =>
            graph.MaterialFallback(Frame(), raw.Output, region.Value, [], null, default)).Code);
    }

    [Theory]
    [InlineData(false, 64)]
    [InlineData(true, 32)]
    public void 宿主回退保留抗锯齿颜色且只施加一次字簇权重和局部透明度(bool weightClusters, int expected)
    {
        using var source = new Surface(SKColors.Red);
        using var region = new Surface(new(0, 0, 0, 128), ShaderSurfaceKind.Coverage);
        using var weighted = new Surface(new(0, 0, 0, 64), ShaderSurfaceKind.Coverage);
        using var graph = Graph(amount: .5);
        using var raw = graph.Execute(Frame(), Inputs(source.Value));
        using var output = graph.MaterialFallback(Frame(), raw.Output, region.Value, [], null, default,
            opacity: .5, weightedRegion: weightClusters ? weighted.Value : null);
        Assert.Equal(new byte[] { 0, 0, (byte)expected, (byte)expected }, Pixel(output.Output));
    }

    [Fact]
    public void 区域产物独立拥有并在原图结果释放后保持可用()
    {
        using var color = new Surface(SKColors.Red); using var region = new Surface(new(0, 0, 0, 128), ShaderSurfaceKind.Coverage);
        using var graph = Graph(); var raw = graph.Execute(Frame(), Inputs(color.Value));
        using var result = graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Unmasked);
        raw.Dispose(); graph.Dispose(); Assert.Equal(new byte[] { 0, 0, 128, 128 }, Pixel(result.Output));
        result.Dispose(); result.Dispose(); Assert.True(color.Value.Image.Handle != nint.Zero);
    }

    [Fact]
    public void 区域代次密度和取消保持严格错误语义()
    {
        using var color = new Surface(SKColors.Red); using var region = new Surface(SKColors.White, ShaderSurfaceKind.Coverage);
        using var dense = new Surface(SKColors.White, ShaderSurfaceKind.Coverage, 2);
        using var graph = Graph(); using var other = Graph(); using var raw = graph.Execute(Frame(), Inputs(color.Value));
        Assert.Equal("GraphResultMismatch", Assert.Throws<ImageGraphException>(() => other.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Masked)).Code);
        Assert.Equal("MaterialRegionGeometryMismatch", Assert.Throws<ImageGraphException>(() => graph.ApplyMaterialCoverage(raw, dense.Value, EffectMaterialCoverageMode.Unmasked)).Code);
        Assert.Equal("InvalidMaterialCoverageMode", Assert.Throws<ImageGraphException>(() => graph.ApplyMaterialCoverage(raw, region.Value, (EffectMaterialCoverageMode)99)).Code);
        using var cancel = new CancellationTokenSource(); cancel.Cancel();
        Assert.Throws<OperationCanceledException>(() => graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Unmasked, cancellationToken: cancel.Token));
    }

    [Fact]
    public void 区域限制计入真实共享峰值且预算失败回收()
    {
        using var color = new Surface(SKColors.Red); using var region = new Surface(SKColors.White, ShaderSurfaceKind.Coverage);
        using var graph = Graph(); using var raw = graph.Execute(Frame(), Inputs(color.Value));
        using var tight = new ImageSurfaceBudgetSession(new() { MaximumSurfaces = 2 }); using var frame = tight.BeginFrame();
        Assert.Equal("ImageSurfaceBudgetExceeded", Assert.Throws<ImageSurfaceBudgetException>(() => graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Unmasked, frame)).Code);
        Assert.Equal(0, tight.Usage.ActiveSurfaces);
        using var budget = new ImageSurfaceBudgetSession(); using var resources = budget.BeginFrame();
        using var result = graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Unmasked, resources);
        Assert.Equal(1, budget.Usage.ActiveSurfaces); Assert.True(budget.Usage.PeakSurfaces >= 3);
        result.Dispose(); Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }
    private static CompiledImageGraph UnmaskedReplacementGraph() => CompiledImageGraph.Compile(ImageGraphCompiler.Compile(
        new("unmasked", ImageGraphDefinition.CurrentVersion,
            [new("target", GraphInputSource.TargetColor, ShaderSurfaceKind.Color, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas),
                new("mask", GraphInputSource.GlyphCoverage, ShaderSurfaceKind.Coverage, true, GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas)],
            [], [], GraphReference.Input("target"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ColorOnly,
            GraphCompositeMode.ReplaceCoveredBackdrop, GraphReference.Input("mask")), [], []));

    [Fact]
    public void 区域限制也服从原图局部预算且已覆盖验证拒绝不同像素网格()
    {
        using var color = new Surface(SKColors.Red); using var region = new Surface(SKColors.White, ShaderSurfaceKind.Coverage);
        using var shifted = new Surface(SKColors.White, ShaderSurfaceKind.Coverage, bounds: new(.25, 0, 16.25, 16));
        using var graph = Graph(budget: new() { MaximumSurfaces = 2 }); using var raw = graph.Execute(Frame(), Inputs(color.Value));
        Assert.Equal("GraphSurfaceBudgetExceeded", Assert.Throws<ImageGraphException>(() => graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Unmasked)).Code);
        Assert.Equal("MaterialRegionGeometryMismatch", Assert.Throws<ImageGraphException>(() => graph.ApplyMaterialCoverage(raw, shifted.Value, EffectMaterialCoverageMode.Masked)).Code);
    }

    [Theory]
    [InlineData(EffectMaterialCoverageMode.Unmasked, 1)]
    [InlineData(EffectMaterialCoverageMode.Unmasked, 2)]
    [InlineData(EffectMaterialCoverageMode.Masked, 1)]
    [InlineData(EffectMaterialCoverageMode.Masked, 2)]
    public void 输出框收紧保留合成像素语义且校验模式仍拒绝框外泄漏(EffectMaterialCoverageMode mode, double density)
    {
        int w = (int)(16 * density), h = (int)(16 * density);
        int x0 = (int)(4 * density), y0 = (int)(4 * density), x1 = (int)(10 * density), y1 = (int)(10 * density);
        var outputBounds = new GraphRect(4, 4, 10, 10);
        using var below = new Surface(SKColors.Blue, density: density);
        using var regionImg = new RectSurface(w, h, x0, y0, x1, y1, new SKColor(0, 0, 0, 180), ShaderSurfaceKind.Coverage, density);
        using var colorImg = new RectSurface(w, h, x0, y0, x1, y1, new SKColor(220, 60, 30, 140), ShaderSurfaceKind.Color, density);
        using var graph = Graph();
        using var raw = graph.Execute(Frame(density), Inputs(colorImg.Value));
        using var full = graph.ApplyMaterialCoverage(raw, regionImg.Value, mode, opacity: 0.75);
        using var tight = graph.ApplyMaterialCoverage(raw, regionImg.Value, mode, opacity: 0.75, surfaceBudget: null, outputBounds: outputBounds);
        Assert.Equal(outputBounds, tight.Output.Descriptor.Bounds);
        Assert.True(tight.Output.Image.Width < full.Output.Image.Width);
        using var fullComposite = graph.Composite(full, below.Value);
        using var tightComposite = graph.Composite(tight, below.Value);
        Assert.Equal(Bytes(fullComposite), Bytes(tightComposite));

        if (mode == EffectMaterialCoverageMode.Masked)
        {
            // 像素泄漏发生在 outputBounds 之外，开启像素检查时仍必须在收紧前报错。
            using var leakedImg = new RectSurface(w, h, 0, 0, (int)(2 * density), (int)(2 * density), new SKColor(255, 0, 0, 255), ShaderSurfaceKind.Color, density);
            using var leakedRaw = graph.Execute(Frame(density), Inputs(leakedImg.Value));
            var error = Assert.Throws<ImageGraphException>(() =>
                graph.ApplyMaterialCoverage(leakedRaw, regionImg.Value, EffectMaterialCoverageMode.Masked, opacity: 1, surfaceBudget: null, outputBounds: outputBounds));
            Assert.Equal("MaterialOutputOutsideRegion", error.Code);
        }
    }

    [Fact]
    public void 输出框与图结果框不相交时回退最小透明像素框()
    {
        using var color = new Surface(SKColors.Red, bounds: new(0, 0, 8, 8));
        using var region = new Surface(SKColors.White, ShaderSurfaceKind.Coverage, bounds: new(0, 0, 16, 16));
        using var below = new Surface(SKColors.Blue, bounds: new(0, 0, 16, 16));
        using var graph = Graph();
        using var raw = graph.Execute(new(0, 16, 16, new(0, 0, 8, 8), 1, 1, MakoKaraGenerator.Scripting.ParameterValues.Empty, false), Inputs(color.Value));
        using var tight = graph.ApplyMaterialCoverage(raw, region.Value, EffectMaterialCoverageMode.Unmasked, opacity: 1, surfaceBudget: null, outputBounds: new(10, 10, 14, 14));
        Assert.Equal(1, tight.Output.Image.Width);
        Assert.Equal(1, tight.Output.Image.Height);
        Assert.Equal(new byte[4], Pixel(tight.Output, 0, 0));
        using var composite = graph.Composite(tight, below.Value);
        Assert.Equal(Bytes(below.Value), Bytes(composite));
    }

    private sealed class RectSurface : IDisposable
    {
        private readonly SKImage _image;
        public SkiaGraphSurface Value { get; }
        public RectSurface(int width, int height, int left, int top, int right, int bottom, SKColor color, ShaderSurfaceKind kind, double density)
        {
            var info = kind == ShaderSurfaceKind.Color
                ? SkiaColorSpaces.LinearColor(width, height)
                : new SKImageInfo(width, height, SKColorType.Bgra8888, SKAlphaType.Premul);
            using var surface = SKSurface.Create(info);
            surface.Canvas.Clear(SKColors.Transparent);
            using var paint = new SKPaint { Color = color, BlendMode = SKBlendMode.Src, IsAntialias = false };
            surface.Canvas.DrawRect(new SKRect(left, top, right, bottom), paint);
            _image = surface.Snapshot();
            Value = SkiaGraphSurface.Borrow(_image, new(new(0, 0, width / density, height / density), GraphCoordinateSpace.Canvas, MakoKaraGenerator.Core.Projects.SceneMatrix.Identity, density, density), kind);
        }
        public void Dispose() { Value.Dispose(); _image.Dispose(); }
    }
}
