using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.TestSupport;
using SkiaSharp;
using static MakoKaraGenerator.TestSupport.EffectPackageGraphFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class GraphBuiltinTests
{
    private static JsonObject Builtin(string op, string input = "input:original", string id = "result") => new()
    {
        ["id"] = id, ["op"] = op, ["input"] = input, ["bounds"] = Bounds(sample:32), ["edge"] = "transparent",
    };

    private static CompiledImageGraphDefinition Plan(JsonArray nodes, string? source = null,
        JsonObject? program = null, string[]? caps = null, bool coverage = true, int padding = 0)
    {
        var graph = Graph();
        graph["nodes"] = nodes;
        graph["bounds"]!["maxExpandPx"] = padding;
        graph["output"] = "node:result";
        if (coverage) graph["inputs"]!.AsArray().Add(Input("shape", "GlyphCoverage", "coverage"));
        var contents = Contents(graph, source: source, program: program, changeManifest: manifest =>
        {
            foreach (string cap in caps ?? ["graph.nodes.v2", "graph.surface.float"]) manifest["requires"]!.AsArray().Add(cap);
        });
        return Assert.Single(EffectPackageImageGraphs.Read(contents)).Value.Plan;
    }

    private static byte[] Render(CompiledImageGraphDefinition plan, bool gpu, bool solid = false, GraphShaderInputs? shaderInputs = null,
        double density = 1, Action<SKCanvas, SKPaint>? drawMask = null)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var graph = CompiledImageGraph.Compile(plan, device);
        var rect = new GraphRect(0,0,16/density,16/density);
        int size = (int)Math.Ceiling(16/density);
        var frame = new ImageGraphFrameContext(0,size,size,rect,density,density,ParameterValues.Empty,false) { ShaderInputs = shaderInputs };
        using var budget = new ImageSurfaceBudgetSession();
        using var resources = budget.BeginFrame();
        using var color = Image(ShaderSurfaceKind.Color);
        using var mask = Image(ShaderSurfaceKind.Coverage);
        var inputs = new Dictionary<string, SkiaGraphInput>
        {
            ["original"] = new(color, GraphInputSource.TargetColor),
            ["shape"] = new(mask, GraphInputSource.GlyphCoverage),
        };
        byte[] pixels;
        using (var output = graph.Execute(frame,inputs,resources))
        {
            pixels = SkiaTestReadback.Pixels(output.Output.Image,linear:true);
            Assert.Equal(1,budget.Usage.ActiveSurfaces);
        }
        Assert.Equal(0,budget.Usage.EstimatedBytes);
        return pixels;

        SkiaGraphSurface Image(ShaderSurfaceKind kind)
        {
            bool isColor = kind == ShaderSurfaceKind.Color;
            using var surface = device.CreateSurface(isColor ? SkiaColorSpaces.LinearColor(16,16)
                : new(16,16,SKColorType.Alpha8,SKAlphaType.Premul));
            surface.Canvas.Clear(SKColors.Transparent);
            using var paint = new SKPaint { Color = SKColors.Red };
            if (!isColor && drawMask != null) drawMask(surface.Canvas, paint);
            else surface.Canvas.DrawRect(isColor && solid ? new(0,0,16,16) : new(4,4,12,12),paint);
            return SkiaGraphSurface.Own(surface.Snapshot(),new(rect,GraphCoordinateSpace.Canvas,SceneMatrix.Identity,density,density),kind,device);
        }
    }

    private static byte R(byte[] pixels, int x, int y = 8) => pixels[(y*16+x)*4+2];

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 发光亮度与颜色操作按线性预乘执行(bool gpu)
    {
        byte[] Result(string op, string options)
        {
            var node = Builtin(op);
            foreach (var (key,value) in JsonNode.Parse(options)!.AsObject()) node.Add(key, value!.DeepClone());
            return Render(Plan(new(node),caps:["graph.nodes.v2"]),gpu);
        }
        Assert.InRange(R(Result("Emission", """{"intensity":0.5}"""),8),127,128);
        Assert.InRange(R(Result("ExtractBrightness", """{"threshold":0.1063}"""),8),126,129);
        Assert.InRange(R(Result("Bloom", """{"threshold":0,"radiusPx":4,"intensity":1}"""),3),1,254);
        Assert.Equal(0,R(Result("ColorMatrix", """{"matrix":[0,1,0,0,0,1,0,0,0,0,0,0,1,0,0,0,0,0,1,0]}"""),8));
        Assert.InRange(R(Result("ColorRamp", """{"startColor":[0,0,0,1],"endColor":[1,0,0,1]}"""),8),53,55);
        Assert.Equal(0,R(Result("Vignette", """{"center":[4,4],"radiusPx":2,"strength":1}"""),8));
        var lut = Node();
        var apply = Builtin("LUT3D");
        apply["lut"] = "node:probe";
        apply["size"] = 2;
        var mapped = Render(Plan(new(lut,apply),"uniform float amount; half4 main(float2 p) {return half4((p.x-0.5)*amount,0,0,1);}"),gpu);
        Assert.InRange(R(mapped,8),63,65);
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 采样与镜头实际改变边缘及采样密度(bool gpu)
    {
        var down = Builtin("Downsample",id:"reduced");
        var up = Builtin("Upsample","node:reduced");
        var pair = Plan(new(down,up),caps:["graph.nodes.v2"]);
        Assert.Equal(0.5,Assert.IsType<ImageGraphNode.RuntimeShader>(pair.Nodes[0]).ResolutionScale);
        Assert.InRange(R(Render(pair,gpu),3),40,80);
        foreach (string op in new[]{"DirectionalBlur","RadialBlur","ZoomBlur"})
        {
            var blur = Builtin(op);
            blur["radiusPx"] = 3;
            if (op == "DirectionalBlur") blur["angleDeg"] = 0;
            else blur["center"] = new JsonArray(8,8);
            Assert.InRange(R(Render(Plan(new(blur)),gpu),4,4),1,254);
        }
        var shift = Builtin("ChromaticAberration");
        shift["offsetPx"] = new JsonArray(2,0);
        Assert.Equal(255,R(Render(Plan(new(shift)),gpu),2));
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 位移按标量或二维向量取样且形态学沿两轴传递覆盖(bool gpu)
    {
        foreach (string op in new[]{"Displacement","VectorDisplacement"})
        {
            var map = Node();
            map["outputType"] = op == "Displacement" ? "scalar" : "vector2";
            var shift = Builtin(op);
            shift["scalePx"] = 2;
            shift["map"] = "node:probe";
            var pixels = Render(Plan(new(map,shift),"uniform float amount; half4 main(float2 p) {return half4(1,0,amount,1);}"),gpu);
            Assert.Equal(255,R(pixels,2));
            Assert.Equal(0,R(pixels,11));
        }
        foreach (string op in new[]{"Dilate","Erode"})
        {
            var shape = Builtin(op,"input:shape","morph");
            shape["radiusPx"] = 1;
            var mask = new JsonObject { ["id"]="result", ["op"]="Mask", ["color"]="input:original",
                ["coverage"]="node:morph", ["edge"]="transparent", ["bounds"]=Bounds() };
            var pixels = Render(Plan(new(shape,mask)),gpu,solid:true);
            int x = op == "Dilate" ? 3 : 5;
            Assert.Equal(255,R(pixels,x,x));
            Assert.Equal(0,R(pixels,x-1,x));
            Assert.Equal(0,R(pixels,x,x-1));
        }
    }

    [Fact]
    public void 内建操作须有权限及足够采样预算且类型固定()
    {
        var node = Builtin("Dilate");
        node["radiusPx"] = 4;
        string Failure(params string[] caps) => Assert.Throws<EffectPackageException>(() => Plan(new(node.DeepClone()),caps:caps)).Code;
        Assert.Equal("PackageCapabilityMissing",Failure());
        Assert.Equal("GraphShaderChildTypeMismatch",Failure("graph.nodes.v2"));
        node["bounds"] = Bounds(sample:3);
        Assert.Equal("GraphBuiltinBoundsInsufficient",Failure("graph.nodes.v2"));
        node["radiusPx"] = 1.2;
        Assert.Equal("GraphBuiltinValueInvalid",Failure("graph.nodes.v2"));
    }
}
