using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using static MakoKaraGenerator.Rendering.Tests.BaseMaterialRuntimeTests;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V2ClusterStylePackageTests
{
    [Fact]
    public async Task 同一词元两簇按同一时钟先后变色且注音独立()
    {
        var package = BaseMaterialPackageFixture.Package(clusterController: Source);
        var snapshot = BaseMaterialPackageFixture.Snapshot(package);
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact!.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
        foreach (long time in new long[] { 500_000, 2_000_000, 3_500_000, 2_000_000 })
        {
            var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot, time);
            var family = Assert.Single(frame.FinalGeometry);
            var basic = family.Clusters.Where(c => c.Target.RubyId is null).ToArray();
            var ruby = family.Clusters.Where(c => c.Target.RubyId is not null).ToArray();
            Assert.Equal(2, basic.Length);
            Assert.Equal(2, ruby.Length);
            Assert.Equal(3, frame.ClusterStyles.Count);
            Assert.Empty(frame.ConflictDiagnostics);
            using var pixels = Render(renderer, snapshot, frame);
            AssertColor(pixels, basic[0], time < 2_000_000 ? 0x0000ff : 0xff0000);
            AssertColor(pixels, basic[1], time <= 2_000_000 ? 0x0000ff : 0x00ff00);
            AssertColor(pixels, ruby[0], 0xff00ff);
            AssertColor(pixels, ruby[1], 0xffffff);
            var warp = new GridWarp(new(-100, -200, 800, 600), 1, 1, [new(-95, -197), new(805, -197), new(-95, 603), new(805, 603)]);
            var warped = frame.WithTextWarps([new(new("warp"), "warp", null, family.BaseOnly, warp)]);
            using var mapped = Render(renderer, snapshot, warped);
            AssertColor(mapped, basic[0], time < 2_000_000 ? 0x0000ff : 0xff0000);
            AssertColor(mapped, basic[1], time <= 2_000_000 ? 0x0000ff : 0x00ff00);
        }
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public async Task 包材质与原生覆盖在单字及父层之间按状态隔离并释放图像预算(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = BaseMaterialPackageFixture.Package(clusterController: Source);
        var snapshot = BaseMaterialPackageFixture.Snapshot(package,
            [BaseMaterialPackageFixture.Instance(package, "first", 1), BaseMaterialPackageFixture.Instance(package, "last", 2)]);
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded);
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var device = Device(gpu);
        using var native = CompiledPackageGraphExports.CompileWithDevice(Assert.Single(compiled.Packages).Definition, null, device);
        using var resources = Resources(native);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources, false, device, false);
        foreach (long time in new long[] { 500_000, 3_500_000, 500_000 })
        {
            var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot, time);
            var family = Assert.Single(frame.FinalGeometry);
            var basic = family.Clusters.Where(c => c.Target.RubyId is null).ToArray();
            var conflict = Assert.Single(frame.ConflictDiagnostics);
            Assert.Equal("first", conflict.Previous.InstanceId.Value);
            Assert.Equal("last", conflict.Effective.InstanceId.Value);
            Assert.Equal(2, frame.ClusterMaterials.Length);
            using var pixels = Render(renderer, snapshot, frame);
            byte[] ink = BaseMaterialPixelOracle.Tint([255, 255, 255, 255], .5, 1);
            if (time == 500_000)
            {
                AssertColor(pixels, basic[0], 0xff0000);
                Assert.True(MatchingPixels(pixels, basic[1], ink) > 200);
            }
            else
            {
                AssertColor(pixels, basic[1], 0x00ff00);
                Assert.True(MatchingPixels(pixels, basic[0], ink) > 200);
                Assert.True(MatchingPixels(pixels, basic[1], ink) > 50); // B 的独立外描边。
            }
            // 已唱 B 的描边可能进入注音外接框。未唱态可做整框逐像素回归。
            if (time == 500_000)
            {
                using var parent = Render(renderer, snapshot, BaseMaterialPackageFixture.Parent(frame));
                RubyEqual(parent, pixels, family);
            }
            foreach (var ruby in family.Clusters.Where(c => c.Target.RubyId is not null)) AssertColor(pixels, ruby, 0xffffff);
            Assert.Equal(0, budget.Usage.ActiveSurfaces);
            Assert.Equal(0, budget.Usage.EstimatedBytes);
        }
    }

    [Fact]
    public async Task 仅字簇安装材质时底字与注音可选同名槽且同组其他字沿用原色()
    {
        var package = BaseMaterialPackageFixture.Package(clusterController: Source);
        var snapshot = BaseMaterialPackageFixture.Snapshot(package, [BaseMaterialPackageFixture.Instance(package, mode: 3)]);
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded);
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var device = Device(false);
        using var native = CompiledPackageGraphExports.CompileWithDevice(Assert.Single(compiled.Packages).Definition, null, device);
        using var resources = Resources(native);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources, false, device, false);
        foreach (long time in new long[] { 500_000, 2_000_000, 3_500_000 })
        {
            var frame = await BaseMaterialPackageFixture.Prepare(source, snapshot, time);
            Assert.Empty(frame.BaseMaterials);
            Assert.Empty(frame.Materials);
            Assert.Equal(4, frame.ClusterMaterials.Length);
            var family = Assert.Single(frame.FinalGeometry);
            using var pixels = Render(renderer, snapshot, frame);
            byte[] ink = BaseMaterialPixelOracle.Tint([255, 255, 255, 255], .5, 1);
            foreach (var cluster in family.Clusters)
            {
                if (cluster.Target.UnitIndex == (cluster.Target.RubyId is null ? 1 : 0))
                {
                    Assert.True(MatchingPixels(pixels, cluster, ink) > 20);
                    Assert.Equal(0, MatchingPixels(pixels, cluster, [255, 255, 255, 255]));
                }
                else
                {
                    AssertColor(pixels, cluster, 0xffffff);
                    Assert.Equal(0, MatchingPixels(pixels, cluster, ink));
                }
            }
            Assert.Equal(0, budget.Usage.ActiveSurfaces);
            Assert.Equal(0, budget.Usage.EstimatedBytes);
        }
    }

    private static void AssertColor(RenderFrame pixels, TextClusterGeometrySample cluster, int rgb)
    {
        int matched = MatchingPixels(pixels, cluster, [(byte)rgb, (byte)(rgb >> 8), (byte)(rgb >> 16), 255]);
        Assert.True(matched > 20, $"unit={cluster.Target}, rgb={rgb:x6}, matched={matched}");
    }

    private static int MatchingPixels(RenderFrame pixels, TextClusterGeometrySample cluster, byte[] expected)
    {
        var corners = cluster.Geometry.WorldInkCorners;
        int matched = 0;
        for (int y = (int)Math.Floor(corners.Min(p => p.Y)); y < Math.Ceiling(corners.Max(p => p.Y)); y++)
        for (int x = (int)Math.Floor(corners.Min(p => p.X)); x < Math.Ceiling(corners.Max(p => p.X)); x++)
        {
            var bgra = pixels.PixelMemory.Span.Slice(y * pixels.Stride + x * 4, 4);
            if (Math.Abs(bgra[3] - expected[3]) <= 2 && Math.Abs(bgra[2] - expected[2]) <= 2
                && Math.Abs(bgra[1] - expected[1]) <= 2 && Math.Abs(bgra[0] - expected[0]) <= 2) matched++;
        }
        return matched;
    }

    private const string Source = """
        using System.Collections.Generic;
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;
        public sealed record Data(int Mode) : PreparedEffect;
        public sealed class PackEffect : IPureKaraokeEffect
        {
            public PreparedEffect Declare(DeclareContext c) => new Data((int)c.Parameters.GetNumber("mode"));
            public void Evaluate(in TextFrame f, PreparedEffect data, TextOutput o)
            {
                foreach (var token in f.Geometry)
                {
                    var red = MaterialValue.Solid(new(1,0,0,1));
                    var green = MaterialValue.Solid(new(0,1,0,1));
                    var blue = MaterialValue.Solid(new(0,0,1,1));
                    var parameters = new ParameterValues(new[] { KeyValuePair.Create<string, ParameterValue>("amount", new ParameterValue.Number(.5)) });
                    var ink = MaterialValue.PackageExport(f.Resources.GetMaterial("ink"), parameters);
                    int mode = ((Data)data).Mode;
                    if (mode == 1)
                    {
                        o.SetFill(new TextTarget.Base(token.BaseOnly), TextState.Unsung, ink);
                        o.SetFill(new TextTarget.Base(token.BaseOnly), TextState.Sung, green);
                    }
                    foreach (var cluster in token.Clusters)
                    {
                        var target = cluster.Target;
                        if (mode == 3)
                        {
                            if (target.UnitIndex == (target.RubyId == null ? 1 : 0)) o.SetClusterFill(target, TextState.Both, ink);
                            continue;
                        }
                        if (target.RubyId != null)
                        {
                            if (mode == 0 && target.UnitIndex == 0) o.SetClusterFill(target, TextState.Both, MaterialValue.Solid(new(1,0,1,1)));
                            continue;
                        }
                        if (mode == 0)
                        {
                            o.SetClusterFill(target, TextState.Unsung, blue);
                            o.SetClusterFill(target, TextState.Sung, target.UnitIndex == 0 ? red : green);
                        }
                        else if (target.UnitIndex == 0)
                        {
                            if (mode == 1)
                            {
                                o.SetClusterFill(target, TextState.Unsung, ink);
                                o.SetClusterFill(target, TextState.Sung, ink);
                            }
                            if (mode == 2) o.SetClusterFill(target, TextState.Unsung, red);
                        }
                        else if (mode == 1)
                        {
                            o.SetClusterStrokes(target, TextState.Sung, new StrokeValue(3, ink));
                        }
                    }
                }
            }
        }
        """;
}
