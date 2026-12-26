using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.TestSupport;
using SkiaSharp;
using Fixture = MakoKaraGenerator.Rendering.Tests.V2DirectAndMaterialPackageFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V24ShaderSlotRenderingTests
{
    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 固定图和材质按实际时间连续赋值并可乱序切换包图片(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = Package();
        var snapshot = Fixture.Snapshot(package, [Fixture.Instance(package) with { Parameters = EffectParameterOverrides.Parse("{}") }]);
        var compiled = await Fixture.Compile(snapshot);
        await using var session = await Fixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var red = await Fixture.Prepare(session, snapshot, 1_250_001);
        var blue = await Fixture.Prepare(session, snapshot, 2_250_001);
        var brighter = await Fixture.Prepare(session, snapshot, 1_750_003);
        var replay = await Fixture.Prepare(session, snapshot, 1_250_001);
        var binding = Assert.Single(red.ImageEffects).Binding;
        Assert.Equal(.250001, Assert.Single(binding.Uniforms.Values[("probe", "amount")].Numbers));
        Assert.Equal("images/red.png", binding.Uniforms.Values[("probe", "tex")].Image!.Identity.ExportId);
        Assert.Equal("images/blue.png", Assert.Single(blue.ImageEffects).Binding.Uniforms.Values[("probe", "tex")].Image!.Identity.ExportId);
        Assert.Equal(2, blue.Materials.Length);
        Assert.All(blue.Materials, item =>
        {
            var values = item.Material.Uniforms.Values;
            Assert.Equal(.250001, Assert.Single(values[("probe", "amount")].Numbers));
            Assert.Equal("images/blue.png", values[("probe", "tex")].Image!.Identity.ExportId);
        });
        Assert.Equal(red.ImageEffects.ToArray(), replay.ImageEffects.ToArray());

        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var native = CompiledPackageGraphExports.CompileWithDevice(Assert.Single(compiled.Packages).Definition, null, device);
        var graph = native.Resources.GetGraph("tint");
        var material = native.Resources.GetMaterial("ink");
        var program = native.CreateProgram(graph, new(0, 0, 640, 360));
        var input = native.GetImageInput(program.Graph.Plan.Definition.Inputs.Single(item => item.Id == "picture"),
            new(new(0, 0, 1, 1), GraphCoordinateSpace.Canvas, SceneMatrix.Identity, 1, 1));
        using var surface = input.Surface;
        IReadOnlyDictionary<string, SkiaGraphInput> images = new Dictionary<string, SkiaGraphInput> { ["picture"] = input };
        using var resources = new SceneImageEffectResources([program], [new(graph, images)],
            [native.CreateMaterialProgram(material, new(0, 0, 640, 360))], [new(material, images)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources, false, device, false);
        byte[] Render(PreparedRenderFrame frame)
        {
            using var pixels = renderer.Render(RenderRequest.At(snapshot, frame.TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
            Assert.Equal(0, budget.Usage.ActiveSurfaces);
            Assert.Equal(0, budget.Usage.EstimatedBytes);
            return pixels.PixelMemory.ToArray();
        }
        byte[] a = Render(red), b = Render(blue), c = Render(brighter);
        // 图按半权重覆盖同色材质。任一阶段误用默认红图，蓝帧就会混入红色。
        Assert.True(Peak(a, 2) > 0 && Peak(c, 2) > Peak(a, 2));
        Assert.True(Peak(b, 0) > 0);
        Assert.Equal(0, Peak(b, 2));
        Assert.Equal(0, Peak(a, 0));
        Assert.Equal(a, Render(replay));
    }

    private static byte Peak(byte[] pixels, int channel)
    {
        byte max = 0;
        for (int i = channel; i < pixels.Length; i += 4) max = Math.Max(max, pixels[i]);
        return max;
    }

    private const string Source = """
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;
        public sealed record Data(GraphResource G, FloatSlot Strength, TextureSlot Texture, MaterialResource M,
            FloatSlot Ink, TextureSlot FillTexture, ImageHandle Red, ImageHandle Blue) : PreparedEffect;
        public sealed class PackEffect : IPureKaraokeEffect<Data>
        {
            public Data Declare(DeclareContext c)
            {
                var g = c.Resources.Graph("tint");
                var m = c.Resources.Material("ink");
                return new(g, g.Float("probe", "amount"), g.Texture("probe", "tex"), m, m.Float("probe", "amount"),
                    m.Texture("probe", "tex"), c.Resources.GetImage("images/red.png"), c.Resources.GetImage("images/blue.png"));
            }
            public void Evaluate(in TextFrame f, Data d, TextOutput output)
            {
                var image = f.TimeUs < 2_000_000 ? d.Red : d.Blue;
                double amount = (f.TimeUs % 1_000_000) / 1_000_000d;
                foreach (var token in f.Geometry)
                {
                    var target = token.WithRuby;
                    output.SetFill(target, TextState.Both, d.M.Value);
                    var pending = output.BindMaterial(target, MaterialSlot.UnsungFill, d.M);
                    pending.Set(d.Ink, amount);
                    pending.Set(d.FillTexture, image);
                    var done = output.BindMaterial(target, MaterialSlot.SungFill, d.M);
                    done.Set(d.Ink, amount);
                    done.Set(d.FillTexture, image);
                }
                foreach (var line in f.LineLoads)
                {
                    var b = output.AppendGraph(line.Target, d.G, .25);
                    b.Set(d.Strength, amount);
                    b.Set(d.Texture, image);
                    output.SetGraphWeight(b, .5);
                }
            }
        }
        """;

    private static EffectPackageContents Package()
    {
        var original = MixedEffectPackageFixture.Contents(controllerSource: Source);
        var files = original.Files.ToDictionary(f => f.Path, f => f.Content.ToArray(), StringComparer.Ordinal);
        var manifest = JsonNode.Parse(original.Manifest.AsSpan())!.AsObject();
        var program = JsonNode.Parse(files[EffectPackageShaderFixture.ProgramPath])!.AsObject();
        program["children"]!.AsArray().Add(new JsonObject { ["name"] = "tex", ["type"] = "color" });
        var graph = JsonNode.Parse(files[EffectPackageGraphFixture.GraphPath])!.AsObject();
        var input = EffectPackageGraphFixture.Input("picture", "ResourceImage");
        input.Remove("capture"); input["resource"] = "images/red.png";
        graph["inputs"]!.AsArray().Add(input);
        graph["nodes"]![0]!["children"]!["tex"] = "input:picture";
        files[EffectPackageGraphFixture.GraphPath] = EffectPackageFixture.Bytes(graph);
        files[EffectPackageShaderFixture.ProgramPath] = EffectPackageFixture.Bytes(program);
        files[EffectPackageShaderFixture.SourcePath] = Encoding.UTF8.GetBytes("""
            uniform float amount;
            uniform shader original;
            uniform shader tex;
            half4 main(float2 p) {
                half4 c = original.eval(p);
                half4 t = tex.eval(float2(.5, .5));
                return half4(t.rgb * c.a * amount, c.a);
            }
            """);
        files["images/red.png"] = Png(SKColors.Red);
        files["images/blue.png"] = Png(SKColors.Blue);
        var entries = EffectPackageShaderFixture.Manifest(files)["files"]!.DeepClone().AsArray();
        foreach (var entry in entries)
        {
            string path = entry!["path"]!.GetValue<string>();
            if (path == EffectPackageGraphFixture.GraphPath) entry["role"] = "graph";
            if (path.StartsWith("images/", StringComparison.Ordinal)) entry["role"] = "image";
        }
        manifest["files"] = entries;
        manifest["requires"] = new JsonArray("image.graph", "image.graph.weight", "graph.params.dynamic", "style.fill", "material.uniform");
        manifest["exports"]![0]!["outputs"]!.AsArray().Add(new JsonObject
        {
            ["id"] = "style", ["kind"] = "StyleModulation", ["target"] = "tokenFamily",
            ["requires"] = new JsonArray("style.fill", "material.uniform"), ["dependsOn"] = new JsonArray(),
        });
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
    }

    private static byte[] Png(SKColor color)
    {
        using var bitmap = new SKBitmap(1, 1);
        bitmap.Erase(color);
        using var image = SKImage.FromBitmap(bitmap);
        using var data = image.Encode(SKEncodedImageFormat.Png, 100);
        return data.ToArray();
    }
}
