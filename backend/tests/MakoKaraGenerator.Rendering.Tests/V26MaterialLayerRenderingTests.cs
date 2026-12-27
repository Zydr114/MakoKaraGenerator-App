using System.Text.Json;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.TestSupport;
using Fixture = MakoKaraGenerator.Rendering.Tests.BaseMaterialPackageFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V26MaterialLayerRenderingTests
{
    private static EffectPackageContents Package(bool replace = false) => MixedEffectPackageFixture.MaterialContents(manifest =>
    {
        manifest["requires"] = new JsonArray("material.layer.transient", "style.fill", "style.stroke", "style.wipe",
            "graph.params.dynamic", "material.uniform", "image.graph", "image.graph.weight");
        var output = MixedEffectPackageFixture.Output("line");
        output.Remove("bypass");
        manifest["exports"]![0]!["outputs"]!.AsArray().Add(output);
        manifest["exports"]![0]!["outputs"]!.AsArray().Add(new JsonObject
        {
            ["id"] = "base", ["kind"] = "StyleModulation", ["target"] = "baseToken",
            ["requires"] = new JsonArray("material.layer.transient"), ["dependsOn"] = new JsonArray(),
        });
    }, controllerSource: Source, graphChange: graph =>
    {
        if (!replace) return;
        graph["inputs"]!.AsArray().Add(EffectPackageGraphFixture.Input("region", "TargetRegionCoverage", "coverage"));
        graph["composite"] = new JsonObject { ["mode"] = "replaceCoveredBackdrop", ["coverage"] = "input:region" };
    });

    private static ProjectEffectInstance Instance(EffectPackageContents package, double amount, string id = "layer")
        => Fixture.Instance(package, id) with { Parameters = EffectParameterOverrides.Parse(JsonSerializer.Serialize(new { amount })) };

    private const string Source = """
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;
        public sealed record Data(MaterialResource Ink, FloatSlot Amount, GraphResource Tint, double Mode) : PreparedEffect;
        public sealed class PackEffect : IPureKaraokeEffect<Data>
        {
            public Data Declare(DeclareContext c)
            {
                var m = c.Resources.Material("ink");
                return new Data(m, m.Float("probe", "amount"), c.Resources.Graph("tint"), c.Parameters.GetNumber("amount"));
            }
            public void Evaluate(in TextFrame f, Data d, TextOutput o)
            {
                foreach (var t in f.Geometry)
                {
                    var target = t.WithRuby;
                    var red = MaterialValue.Solid(new ColorRgba(1,0,0,1));
                    if (d.Mode == .375)
                    {
                        o.AddMaterialLayer(target, TextState.Both, MaterialPart.Fill, red);
                        continue;
                    }
                    o.SetWipe(target, new WipeValue(.5));
                    if (d.Mode == 0)
                    {
                        var layer = o.AddMaterialLayer(target, TextState.Both, MaterialPart.Fill, red, BlendMode.Screen, .25);
                        o.SetLayerBlendMode(layer, BlendMode.Normal);
                        o.SetLayerOpacity(layer, 1);
                    }
                    else if (d.Mode == .125)
                    {
                        o.SetFill(target, TextState.Both, d.Ink.Value);
                        var gradient = MaterialValue.Gradient(new GradientValue([new(0, new(1,0,0,1)), new(1, new(0,0,1,1))]));
                        o.AddMaterialLayer(target, TextState.Both, MaterialPart.Fill, gradient);
                        o.AddMaterialLayer(target, TextState.Sung, MaterialPart.Fill, d.Ink, BlendMode.Screen, .5);
                    }
                    else if (d.Mode == .25)
                    {
                        o.AddMaterialLayer(target, TextState.Both, MaterialPart.Fill, red);
                        var ink = o.AddMaterialLayer(t.BaseOnly, TextState.Both, MaterialPart.Fill, d.Ink);
                        o.SetLayerUniform(ink, "probe", "amount", UniformValue.Float(.9));
                        ink.Set(d.Amount, f.TimeUs < 2_000_000 ? .25 : .75);
                    }
                    else if (d.Mode == .5)
                    {
                        o.SetStrokes(t.BaseOnly, TextState.Both, new StrokeValue(5, red));
                        o.AddMaterialLayer(t.BaseOnly, TextState.Sung, MaterialPart.Stroke, MaterialValue.Solid(new ColorRgba(0,0,1,1)));
                    }
                    else if (d.Mode == .75)
                    {
                        var layer = o.AddMaterialLayer(target, TextState.Both, MaterialPart.Fill, d.Ink);
                        o.SetLayerUniform(layer, "missing", "amount", UniformValue.Float(.5));
                    }
                    else
                    {
                        o.SetFill(target, TextState.Both, MaterialValue.Solid(new ColorRgba(.5,.5,.5,1)));
                        o.AddMaterialLayer(target, TextState.Both, MaterialPart.Fill, MaterialValue.Solid(new ColorRgba(.7,.7,.7,1)),
                            (BlendMode)(int)(f.TimeUs / 1_000_000));
                    }
                }
                if (d.Mode == .125)
                    foreach (var line in f.LineLoads) o.AppendGraph(line.Target, d.Tint, .5);
            }
        }
        """;

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 逐字材质层按成员保留像素且不会为每个字存一份整行(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = Package();
        const string text = "ABABABABAB";
        var tokens = text.Select((c,i) => LyricToken.Create($"t{i}", c.ToString(),
            new(1_000_000 + i*200_000, 1_200_000 + i*200_000), TimingStatus.Confirmed));
        var line = LyricLine.Create("line", text, new(0, 4_000_000), TimingStatus.Confirmed, tokens) with
        { RubyAnnotations = [RubyAnnotation.Create("ruby", "t4", "xy")] };
        var snapshot = Fixture.Snapshot(package, [Instance(package, .375)]) with { Lyrics = LyricsDocument.Create([line]) };
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await Fixture.Prepare(session, snapshot, 1_900_000);
        Assert.Equal(text.Length, frame.MaterialLayers.Length);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var fullBudget = new ImageSurfaceBudgetSession();
        using var full = new SkiaRenderPipeline(null, null, fullBudget, null, false, device, false) { TightObjectRegions = false };
        using var reference = BaseMaterialRuntimeTests.Render(full, snapshot, frame);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false);
        using var actual = BaseMaterialRuntimeTests.Render(renderer, snapshot, frame);
        BaseMaterialRuntimeTests.Compare(reference, actual, 2);
        Assert.Equal(255, Peak(actual, 2));
        // 固定 640×360 十字试样。整行临时层约 5.2 MiB，紧致临时层约 2.1 MiB。
        Assert.True(budget.Usage.PeakBytes < 4 * 1024 * 1024 && budget.Usage.PeakBytes < fullBudget.Usage.PeakBytes / 2,
            $"tight={budget.Usage.PeakBytes}, full={fullBudget.Usage.PeakBytes}");
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 只追加材质层时读取装载源样式无需额外外观写入(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = Package();
        var snapshot = Fixture.Snapshot(package, [Instance(package, .375)]);
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await Fixture.Prepare(session, snapshot, 2_000_000);
        Assert.Empty(frame.TokenStyles);
        Assert.Single(frame.MaterialLayers);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        using var result = BaseMaterialRuntimeTests.Render(renderer, snapshot, frame);
        Assert.Equal(255, Peak(result, 2));
        Assert.InRange(Peak(result, 1), 0, 2);
        Assert.InRange(Peak(result, 0), 0, 2);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 同色两态在扫字过渡带只应用一次字形覆盖(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = Package();
        var snapshot = Fixture.Snapshot(package, [Instance(package, 0)]);
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        var middle = await Fixture.Prepare(session, snapshot, 2_000_000);
        var start = await Fixture.Prepare(session, snapshot, 500_000);
        var end = await Fixture.Prepare(session, snapshot, 3_500_000);
        var opaque = await session.PrepareAsync(2_000_000, OutputMode.Opaque, target);
        var write = Assert.Single(middle.MaterialLayers).Write;
        Assert.Equal(BlendMode.Normal, write.BlendMode);
        Assert.Equal(1, write.Opacity);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false);
        using var a = BaseMaterialRuntimeTests.Render(renderer, snapshot, start);
        using var b = BaseMaterialRuntimeTests.Render(renderer, snapshot, middle);
        using var c = BaseMaterialRuntimeTests.Render(renderer, snapshot, end);
        using var reference = BaseMaterialRuntimeTests.Render(renderer, snapshot, middle.WithMaterialLayers([]));
        using var dark = renderer.Render(RenderRequest.At(snapshot, opaque.TimeUs) with { PreparedFrame = opaque, TransparentBackground = false });
        // 不同时间点的硬切裁剪会让 CPU 文字抗锯齿改变少量边缘像素。
        // 两端直接比较，过渡带逐像素对照同一时刻去掉层的原始字形覆盖。
        BaseMaterialRuntimeTests.Compare(a, c, 2);
        Assert.Equal(255, Peak(b, 2));
        Assert.Equal(255, Peak(dark, 2));
        Assert.InRange(Peak(b, 1), 0, 2);
        Assert.InRange(Peak(b, 0), 0, 2);
        for (int i = 3; i < b.PixelMemory.Length; i += 4)
            Assert.InRange(Math.Abs(b.PixelMemory.Span[i] - reference.PixelMemory.Span[i]), 0, 2);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        using var tiny = new ImageSurfaceBudgetSession(new() { MaximumSurfaces = 1 });
        using var constrained = new SkiaRenderPipeline(null, null, tiny, null, false, device, false);
        var failure = Assert.Throws<EffectFailureException>(() => BaseMaterialRuntimeTests.Render(constrained, snapshot, middle));
        Assert.Equal("layer", failure.InstanceId.Value);
        Assert.Equal("ImageSurfaceBudgetExceeded", failure.Code);
        Assert.Equal(0, tiny.Usage.ActiveSurfaces);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 多实例私有层与连续参数乱序重播并按真实作者诊断(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = Package();
        var snapshot = Fixture.Snapshot(package, [Instance(package, 0, "first"), Instance(package, .25, "later")]);
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var early = await Fixture.Prepare(session, snapshot, 1_500_000);
        var late = await Fixture.Prepare(session, snapshot, 2_500_000);
        var replay = await Fixture.Prepare(session, snapshot, 1_500_000);
        Assert.Equal(3, early.MaterialLayers.Length);
        Assert.Equal("first", early.MaterialLayers[0].Owner.InstanceId.Value);
        Assert.Equal("later", early.MaterialLayers[1].Owner.InstanceId.Value);
        Assert.Equal(early.MaterialLayers[0].Write.Id, early.MaterialLayers[1].Write.Id);
        var material = Assert.IsType<MaterialValue.PackageMaterial>(early.MaterialLayers[2].Write.Material);
        Assert.Equal(.25, Assert.Single(material.Uniforms.Values[("probe", "amount")].Numbers));
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var noResources = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var failure = Assert.Throws<EffectFailureException>(() => BaseMaterialRuntimeTests.Render(noResources, snapshot, early));
        Assert.Equal("later", failure.InstanceId.Value);
        Assert.Equal("MaterialResourcesRequired", failure.Code);
        using var native = CompiledPackageGraphExports.CompileWithDevice(Assert.Single(compiled.Packages).Definition, null, device);
        using var resources = new SceneImageEffectResources([], null,
            [native.CreateMaterialProgram(native.Resources.GetMaterial("ink"), Fixture.Bounds)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources, false, device, false);
        using var a = BaseMaterialRuntimeTests.Render(renderer, snapshot, early);
        using var b = BaseMaterialRuntimeTests.Render(renderer, snapshot, late);
        using var c = BaseMaterialRuntimeTests.Render(renderer, snapshot, replay);
        BaseMaterialRuntimeTests.Compare(a, c, 0);
        Assert.True(Peak(a, 0) > 0 && Peak(a, 0) < Peak(b, 0));
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        Assert.Equal(0, budget.Usage.EstimatedBytes);
    }

    [Fact]
    public async Task 层参数失败保留作者和时间()
    {
        var package = Package();
        var snapshot = Fixture.Snapshot(package, [Instance(package, .75)]);
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var failure = await Assert.ThrowsAsync<EffectFailureException>(async () => await Fixture.Prepare(session, snapshot));
        Assert.Equal("layer", failure.InstanceId.Value);
        Assert.Equal("ComposeOutputs", failure.Stage);
        Assert.Equal("MaterialUniformNodeInvalid", failure.Code);
        Assert.Equal(Fixture.TimeUs, failure.TimeUs);
    }

    [Fact]
    public async Task 六种混合按线性光计算且不累加透明度()
    {
        var package = Package();
        var snapshot = Fixture.Snapshot(package, [Instance(package, 1)]);
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
        // 输入 sRGB 128 和 179 转线性，按各混合公式求值后转回 sRGB。
        int[] expected = [179, 213, 199, 88, 122, 123];
        for (int mode = 0; mode < expected.Length; mode++)
        {
            var frame = await Fixture.Prepare(session, snapshot, (mode * 1_000_000L) + 500_000);
            using var image = BaseMaterialRuntimeTests.Render(renderer, snapshot, frame);
            Assert.InRange(Math.Abs(expected[mode] - Peak(image, 2)), 0, 2);
            Assert.Equal(255, Peak(image, 3));
        }
    }

    [Fact]
    public async Task 只改变已唱描边且基础字层不外溢至注音()
    {
        var package = Package();
        var snapshot = Fixture.Snapshot(package, [Instance(package, .5)]);
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
        var early = await Fixture.Prepare(session, snapshot, 500_000);
        var late = await Fixture.Prepare(session, snapshot, 3_500_000);
        using var red = BaseMaterialRuntimeTests.Render(renderer, snapshot, early);
        using var blue = BaseMaterialRuntimeTests.Render(renderer, snapshot, late);
        using var reference = BaseMaterialRuntimeTests.Render(renderer, snapshot, early.WithMaterialLayers([]));
        BaseMaterialRuntimeTests.Compare(reference, red, 2);
        Assert.False(red.PixelMemory.Span.SequenceEqual(blue.PixelMemory.Span));
        for (int i = 3; i < red.PixelMemory.Length; i += 4)
            Assert.InRange(Math.Abs(red.PixelMemory.Span[i] - blue.PixelMemory.Span[i]), 0, 2);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 包底色渐变及单态包层先混合再供后续行图读取(bool replace)
    {
        var package = Package(replace);
        var snapshot = Fixture.Snapshot(package, [Instance(package, .125)]);
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await Fixture.Prepare(session, snapshot, 2_000_000);
        using var native = CompiledPackageGraphExports.Compile(Assert.Single(compiled.Packages).Definition);
        using var resources = new SceneImageEffectResources([native.CreateProgram(native.Resources.GetGraph("tint"), Fixture.Bounds)], null,
            [native.CreateMaterialProgram(native.Resources.GetMaterial("ink"), Fixture.Bounds)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        using var mixed = BaseMaterialRuntimeTests.Render(renderer, snapshot, frame);
        using var plain = BaseMaterialRuntimeTests.Render(renderer, snapshot, frame.WithMaterialLayers([]));
        Assert.False(plain.PixelMemory.Span.SequenceEqual(mixed.PixelMemory.Span));
        Assert.True(Peak(mixed, 2) > 0 && Peak(mixed, 0) > 0);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }

    private static byte Peak(RenderFrame frame, int channel)
    {
        byte value = 0;
        for (int i = channel; i < frame.PixelMemory.Length; i += 4) value = Math.Max(value, frame.PixelMemory.Span[i]);
        return value;
    }
}
