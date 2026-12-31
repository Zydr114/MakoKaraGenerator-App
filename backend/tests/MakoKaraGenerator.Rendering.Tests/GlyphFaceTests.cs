using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class GlyphFaceTests
{
    private static readonly ImageHandle Atlas = new ResourceCatalog("art", "sha256:" + new string('b', 64),
        [], [], ["glyphs.png"]).GetImage("glyphs.png");

    [Fact]
    public void 固定图集按来源和裁片复用且有界释放()
    {
        using var device = BaseMaterialRuntimeTests.Device(false);
        using var pixels = new SKBitmap(256, 8);
        pixels.Erase(SKColors.White);
        using var image = SKImage.FromBitmap(pixels);
        var descriptor = new GraphSurfaceDescriptor(new(0, 0, 256, 8), GraphCoordinateSpace.Canvas, SceneMatrix.Identity, 1, 1);
        using var first = SkiaGraphSurface.Borrow(image, descriptor, ShaderSurfaceKind.Color, device);
        using var other = SkiaGraphSurface.Borrow(image, descriptor, ShaderSurfaceKind.Color, device);
        using var cache = new GlyphAtlasCropCache();
        var cell = new Rect2(0, 0, 1d / 256, 1);
        var shader = cache.Borrow(first, cell);
        Assert.Same(shader, cache.Borrow(first, cell));
        Assert.NotSame(shader, cache.Borrow(other, cell));
        for (int i = 1; i < GlyphAtlasCropCache.Capacity; i++)
            cache.Borrow(first, new(i / 256d, 0, (i + 1) / 256d, 1));
        Assert.Equal(IntPtr.Zero, shader.Handle);
        var last = cache.Borrow(first, cell);
        Assert.NotEqual(IntPtr.Zero, last.Handle);
        cache.Dispose();
        Assert.Equal(IntPtr.Zero, last.Handle);
        Assert.NotEqual(IntPtr.Zero, image.Handle);
        Assert.Throws<ObjectDisposedException>(() => cache.Borrow(first, cell));
    }

    [SkippableTheory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public void 图集保持字位并按同一词元的扫字路径分层着色(bool gpu, bool fixedAtlas)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var pixels = new SKBitmap(16, 8);
        pixels.Erase(SKColors.Red);
        for (int y = 0; y < 8; y++)
            for (int x = 8; x < 16; x++) pixels.SetPixel(x, y, y < 2 ? SKColors.Transparent : SKColors.Blue);
        using var image = SKImage.FromBitmap(pixels);
        var descriptor = new GraphSurfaceDescriptor(new(0, 0, 16, 8), GraphCoordinateSpace.Canvas, SceneMatrix.Identity, 1, 1);
        using var input = fixedAtlas
            ? SkiaGraphSurface.Borrow(image, descriptor, ShaderSurfaceKind.Color, device)
            : SkiaGraphSurface.Borrow(image, descriptor, ShaderSurfaceKind.Color);
        using SceneImageEffectResources resources = new([], null, [], null, [KeyValuePair.Create(Atlas, input)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources, false, device, false);
        var line = LyricLine.Create("line", "日日", new(0, 4_000_000), TimingStatus.Confirmed,
            [LyricToken.Create("token", "日日", new(0, 4_000_000), TimingStatus.Confirmed)])
            with { RubyAnnotations = [RubyAnnotation.Create("ruby", "token", "ひ")] };
        var snapshot = ProjectSnapshot.FromProject(Project.Create("图集", new()
        {
            CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 4_000_000,
        }, LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
        {
            FontFamilyName = TestFonts.Cjk, FontSizePx = 64, Shadow = null, Glow = null, Stroke = null,
            UnsungColor = RgbaColor.White, SungColor = RgbaColor.White,
        })));
        var scene = renderer.GetSceneFrame(snapshot, 2_000_000);
        var token = Assert.Single(scene.TokenGeometries);
        var request = RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true };
        var frame = new PreparedRenderFrame(snapshot, scene.TimeUs, OutputMode.Transparent, request.ResolveTarget(), scene, []);
        var body = GlyphShape.FromMask(Atlas, new(.5, 0, 1, 1), baseline: .8);
        var red = GlyphShape.FromMask(Atlas, new(0, 0, .5, 1), baseline: .8, colorMode: GlyphColorMode.Original);
        var blue = GlyphShape.FromMask(Atlas, new(.5, 0, 1, 1), baseline: .8, colorMode: GlyphColorMode.Multiply);
        var face = new GlyphFace(body, [GlyphLayer.Behind(red), GlyphLayer.Above(blue, coverage: SweepRegion.Sung)]);
        var units = token.Clusters.Where(c => c.Target.RubyId is null).ToArray();
        Assert.Equal(2, units.Length);
        var changed = frame.WithGlyphFaces(units.ToImmutableDictionary(c => c.Target, _ => face));
        Assert.Equal(token.Ruby[0].Geometry.Baseline, changed.FinalGeometry[0].Ruby[0].Geometry.Baseline);
        using var result = renderer.Render(request with { PreparedFrame = changed });
        for (int i = 0; i < units.Length; i++)
        {
            var g = units[i].Geometry;
            var center = g.MapPoint(new(g.AdvanceBounds.Center.X, g.Baseline.Y - 16));
            var top = g.MapPoint(new(g.AdvanceBounds.Center.X, g.Baseline.Y - 46));
            Assert.True(result.TryGetPixel((int)center.X, (int)center.Y, out var fill));
            Assert.True(result.TryGetPixel((int)top.X, (int)top.Y, out var shell));
            Assert.True(shell.Red > 245 && shell.Blue < 10, shell.ToString());
            Assert.True(fill.Blue > 245 && (i == 0 ? fill.Red < 10 : fill.Red > 245), fill.ToString());
        }
        using var captured = renderer.CaptureSceneTarget(request with { PreparedFrame = changed },
            new SceneCaptureTarget.Token(token.WithRuby), new(false, false, false, false, SceneCaptureRegion.Fill),
            GraphInputSource.GlyphCoverage, new(0, 0, 640, 360), GraphExecutionBudget.Default);
        var coverage = SkiaTestReadback.Pixels(captured.Image);
        var first = units[0].Geometry;
        var area = first.MapPoint(new(first.AdvanceBounds.Center.X, first.Baseline.Y - 46));
        Assert.Equal(0, coverage[4 * ((int)area.Y * 640 + (int)area.X) + 3]);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 字身由包材质着色时仍合成前后装饰且不污染材质覆盖(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = BaseMaterialPackageFixture.Package();
        var snapshot = BaseMaterialPackageFixture.Snapshot(package);
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var native = CompiledPackageGraphExports.CompileWithDevice(Assert.Single(compiled.Packages).Definition, null, device);
        using var resources = BaseMaterialRuntimeTests.Resources(native);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources, false, device, false);
        var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot, 2_000_000);
        var unit = Assert.Single(frame.FinalGeometry).Clusters.First(c => c.Target.RubyId is null);
        static GlyphShape Bar(double top, double bottom) => GlyphShape.FromPath(
            new Path2Builder().MoveTo(new(.3, top)).LineTo(new(.7, top))
                .LineTo(new(.7, bottom)).LineTo(new(.3, bottom)).Close().Build(), baseline: .8);
        var body = Bar(.3, .8);
        var decorated = new GlyphFace(body, [GlyphLayer.Behind(Bar(.1, .4), new(1, 0, 0, 1)),
            GlyphLayer.Above(Bar(.6, .8), new(0, 1, 0, 1))]);
        using var plain = Render(new GlyphFace(body, []));
        using var result = Render(decorated);
        var g = unit.Geometry;
        var top = g.MapPoint(new(g.AdvanceBounds.Center.X, g.Baseline.Y - 38));
        var mid = g.MapPoint(new(g.AdvanceBounds.Center.X, g.Baseline.Y - 22));
        var low = g.MapPoint(new(g.AdvanceBounds.Center.X, g.Baseline.Y - 6));
        Assert.True(result.TryGetPixel((int)top.X, (int)top.Y, out var behind));
        Assert.True(result.TryGetPixel((int)low.X, (int)low.Y, out var above));
        Assert.True(behind.Red > 245 && behind.Green < 10, behind.ToString());
        Assert.True(above.Green > 245 && above.Red < 10, above.ToString());
        Assert.True(result.TryGetPixel((int)mid.X, (int)mid.Y, out var center));
        Assert.True(plain.TryGetPixel((int)mid.X, (int)mid.Y, out var expected));
        Assert.Equal(expected, center);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);

        RenderFrame Render(GlyphFace face) => BaseMaterialRuntimeTests.Render(renderer, snapshot,
            frame.WithGlyphFaces(ImmutableDictionary<TextClusterTarget, GlyphFace>.Empty.Add(unit.Target, face)));
    }

    [Fact]
    public void 图层和图集边界严格校验()
    {
        var mask = GlyphShape.FromMask(Atlas);
        Assert.Throws<ArgumentException>(() => GlyphShape.FromMask(Atlas, new(-.1, 0, 1, 1)));
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphLayer.Above(mask, widthPx: 0));
        Assert.Throws<ArgumentException>(() => new GlyphFace(mask, [.. Enumerable.Repeat(GlyphLayer.Behind(mask), 9)]));
    }
}
