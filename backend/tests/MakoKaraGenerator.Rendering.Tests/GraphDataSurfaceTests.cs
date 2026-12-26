using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class GraphDataSurfaceTests
{
    private static readonly ImageGraphFrameContext Frame = new(0,8,8,new(0,0,8,8),1,1,ParameterValues.Empty,false);

    private static CompiledImageGraphDefinition Plan(string kind, string format, bool granted = true,
        double scale = 0.5, string? childKind = null, long maxBytes = 1024)
    {
        var node = EffectPackageGraphFixture.Node();
        node["outputType"] = kind;
        node["format"] = format;
        node["resolutionScale"] = scale;
        var graph = EffectPackageGraphFixture.Graph();
        graph["inputs"] = new JsonArray();
        var read = EffectPackageGraphFixture.Node();
        read["id"] = "read";
        read["program"] = "shaders/read.program.json";
        read["children"] = new JsonObject { ["data"] = "node:probe" };
        graph["nodes"] = new JsonArray(node, read);
        graph["output"] = "node:read";
        var reader = EffectPackageShaderFixture.Program();
        reader["source"] = "shaders/read.sksl";
        reader["children"] = new JsonArray(new JsonObject { ["name"]="data", ["type"]=childKind ?? kind });
        string expression = kind switch
        {
            "coverage" => "v.a",
            "scalar" or "distance" => "-v.r*2",
            "vector2" => "-v.r*v.g",
            _ => "-v.r*v.g-v.b",
        };
        string output = kind == "coverage" ? "half4(0,0,0,amount*2)" : "half4(-amount,2,-0.25,0.125)";
        var contents = EffectPackageGraphFixture.Contents(graph,
            source:$"uniform float amount; half4 main(float2 p) {{ return {output}; }}",
            changeManifest: manifest => { if (granted) manifest["requires"]!.AsArray().Add("graph.surface.float"); },
            extraFiles:new()
            {
                ["shaders/read.program.json"] = EffectPackageFixture.Bytes(reader),
                ["shaders/read.sksl"] = Encoding.UTF8.GetBytes("uniform float amount; uniform shader data; half4 main(float2 p) { half4 v=data.eval(p); return half4("+expression+",amount,0,1); }"),
            });
        return Assert.Single(EffectPackageImageGraphs.Read(contents, new GraphExecutionBudget { MaximumBytes = maxBytes })).Value.Plan;
    }

    [SkippableTheory]
    [InlineData("coverage","R8",false)] [InlineData("coverage","R8",true)]
    [InlineData("distance","R16F",false)] [InlineData("distance","R16F",true)]
    [InlineData("scalar","R16F",false)] [InlineData("scalar","R16F",true)]
    [InlineData("vector2","RG16F",false)] [InlineData("vector2","RG16F",true)]
    [InlineData("normal","RGBA16F",false)] [InlineData("normal","RGBA16F",true)]
    public void 有符号分量和超白数据按物理通道往返且预算精确(string kind, string format, bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var graph = CompiledImageGraph.Compile(Plan(kind, format), device);
        using var budget = new ImageSurfaceBudgetSession();
        using var frame = budget.BeginFrame();
        var inputs = new Dictionary<string, SkiaGraphInput>();
        long peak = 8*8*8 + 4*4*(kind == "coverage" ? 1 : gpu || kind == "normal" ? 8 : 4);
        using (var result = graph.Execute(Frame, inputs, frame))
        {
            byte[] pixels = SkiaTestReadback.Pixels(result.Output.Image, linear:true);
            Assert.InRange(Math.Abs(pixels[(4*8+4)*4+2]-(kind=="normal" ? 191 : 128)),0,1);
            Assert.Equal(peak,result.PeakBytes);
            Assert.Equal(peak,budget.Usage.PeakBytes);
            Assert.Equal(1,budget.Usage.ActiveSurfaces);
        }
        Assert.Equal(0,budget.Usage.EstimatedBytes);
        using var narrow = CompiledImageGraph.Compile(Plan(kind,format,maxBytes:peak-1),device);
        Assert.Equal("GraphSurfaceBudgetExceeded", Assert.Throws<ImageGraphException>(() => narrow.Execute(Frame,inputs,frame)).Code);
        Assert.Equal(0,budget.Usage.EstimatedBytes);
    }

    [Fact]
    public void 子端口语义格式分辨率及版本授权分别校验()
    {
        Assert.Equal("PackageCapabilityMissing", Assert.Throws<EffectPackageException>(() => Plan("distance","R16F",false)).Code);
        Assert.Equal("GraphSurfaceFormatInvalid", Assert.Throws<EffectPackageException>(() => Plan("normal","RG16F")).Code);
        Assert.Equal("GraphResolutionInvalid", Assert.Throws<EffectPackageException>(() => Plan("vector2","RG16F",scale:0.6)).Code);
        Assert.Equal("GraphShaderChildTypeMismatch", Assert.Throws<EffectPackageException>(() => Plan("distance","R16F",childKind:"scalar")).Code);
    }
}
