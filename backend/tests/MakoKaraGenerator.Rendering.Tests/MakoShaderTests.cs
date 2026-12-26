using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.TestSupport;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class MakoShaderTests
{
    private static ShaderProgramDefinition Program(string source)
        => MakoShaderPreprocessor.Expand(new("fx/ink.sksl", source, ShaderProgramDefinition.RasterProfile, [], []),
            ["shader.stdlib.v1", "graph.space.local", "sweep.ink"]);

    private static CompiledImageGraph Graph(ISkiaRenderDevice device, string source)
    {
        var node = new ImageGraphNode.RuntimeShader("ink", "program", ShaderSurfaceKind.Color, [], [],
            new(new GraphExpansion.Literal(0), 0, 0, GraphEdgeMode.Transparent));
        var definition = new ImageGraphDefinition("mako", ImageGraphDefinition.CurrentVersion, [], [],
            [node], GraphReference.Node("ink"), GraphCoordinateSpace.Canvas, 0, GraphAnchorMode.ImageOnly, GraphCompositeMode.SourceOver);
        return CompiledImageGraph.Compile(ImageGraphCompiler.Compile(definition, [], [new("program", Program(source))]), device);
    }

    private static ImageGraphFrameContext Frame(GraphShaderInputs? inputs)
        => new(2_500_000, 8, 8, new(0, 0, 8, 8), 1, 1, ParameterValues.Empty, false) { ShaderInputs = inputs };

    private static byte[] Pixels(CompiledImageGraph graph, GraphShaderInputs? inputs)
    {
        using var result = graph.Execute(Frame(inputs), new Dictionary<string, SkiaGraphInput>());
        return SkiaTestReadback.Pixels(result.Output.Image, linear: true);
    }

    [Fact]
    public void 七个标准模块可以组合编译且版本和展开结果参与缓存键()
    {
        var modules = Program("""
            #include <mako/math>
            #include <mako/noise>
            #include <mako/sdf>
            #include <mako/color>
            #include <mako/lighting>
            #include <mako/easing>
            #include <mako/uv>
            half4 main(float2 p) {
                float2 q = mirrorUV(rotate2D(p,1));
                float x = fbm(q)+noise(q)+voronoi(q)+curlNoise(q).x;
                float d = smoothUnion(sdSegment(q,float2(0),p),sdCircle(q,1),0.1)+sdBox(q,p);
                float3 color = oklchToRgb(rgbToOklch(float3(0.1,0.2,0.3)));
                float3 n = normalFromHeight(mako.screenUV, 1);
                float f = fresnel(n,n,0.1)+matcap(n).x;
                return half4(colorRamp(coverageToColor(saturate01(x+d+f)),float4(color,1),easeOutCubic(q.x)));
            }
            """);
        using var shader = CompiledRuntimeShader.Compile(modules);
        using var alternate = CompiledRuntimeShader.Compile(Program("#include <mako/color>\nhalf4 main(float2 p) {return half4(1);}"));
        Assert.NotEqual(shader.ProgramKey, alternate.ProgramKey);
        var expanded = Program("#include <mako/color>\nhalf4 main(float2 p) {return half4(1);}");
        using var raw = CompiledRuntimeShader.Compile(new("same.sksl", expanded.Source, expanded.Profile, [], []));
        Assert.NotEqual(alternate.ProgramKey, raw.ProgramKey);
    }

    [Fact]
    public void 原生错误映射回作者的物理行()
    {
        var program = Program("#include <mako/easing>\n// comment\nhalf4 main(float2 p) {\n    return noSuchFunction(mako.time);\n}");
        var error = Assert.Throws<ShaderProgramException>(() => CompiledRuntimeShader.Compile(program));
        Assert.Equal("ShaderCompilationFailed", error.Code);
        Assert.Contains("fx/ink.sksl:4:", error.Message);
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 真实画布逆仿射与局部表并存且只在有需求时申请(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var graph = Graph(device, """
            float lookup() { return mako.localUV.x; }
            half4 main(float2 arbitrary) { return half4(lookup(), mako.screenUV.x, mako.time/5, 1); }
            """);
        Assert.True(graph.Plan.NeedsLocalMapping);
        var inputs = new SkiaGraphShaderInputs { CanvasToLocal = new(0.5, 0, 0, 1, 1, 0), TargetBounds = new(1, 0, 5, 8) };
        byte[] actual = Pixels(graph, inputs);
        // 画布 x=2.5, 源 x=2.25，参考框 [1,5]。
        Assert.InRange(actual[10], (byte)79, (byte)81);
        Assert.InRange(actual[9], (byte)79, (byte)81);
        Assert.InRange(actual[8], (byte)127, (byte)128);
        int created = 0;
        inputs = inputs with { CreateLocalMap = (_, _) =>
        {
            ++created;
            using var runtime = SKRuntimeEffect.CreateShader("half4 main(float2 p) { return half4(3,p.y,0,1); }", out _);
            return (runtime.ToShader(), null);
        }};
        byte[] warped = Pixels(graph, inputs);
        Assert.InRange(warped[10], (byte)127, (byte)128);
        Assert.Equal(actual[9], warped[9]);
        using var simple = Graph(device, "half4 main(float2 p) { return half4(mako.screenUV,0,1); }");
        Assert.False(simple.Plan.NeedsLocalMapping);
        _ = Pixels(simple, inputs);
        Assert.Equal(1, created);
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 逆向扫字按真实分段求覆盖与年龄且停顿不推进(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var graph = Graph(device, """
            half4 main(float2 p) {
                return half4(mako.sweepCoverage, max(0.0,mako.sweepAge)/2, mako.sweepSpeed, 1);
            }
            """);
        var inputs = new GraphShaderInputs
        {
            SweepPositionX = 4, SweepDirection = -1, SweepStarted = true, SweepSpeed = 0,
            SweepSegments = [new(8, 4, 1_000_000, 2_000_000), new(4, 0, 3_000_000, 4_000_000)],
        };
        byte[] actual = Pixels(graph, inputs);
        Assert.Equal(0, actual[2]);
        Assert.Equal(0, actual[1]);
        Assert.Equal(255, actual[6*4+2]);
        Assert.InRange(actual[6*4+1], (byte)142, (byte)144);
        Assert.Equal(0, actual[6*4]);
        Assert.Equal("ShaderSweepBudgetExceeded", Assert.Throws<ShaderProgramException>(() =>
            Pixels(graph, inputs with { SweepSegments = [.. Enumerable.Repeat(inputs.SweepSegments[0], 17)] })).Code);
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 变形表内读取字簇独立坐标并在域外使用逆仿射(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var graph = Graph(device, """
            half4 main(float2 p) { return half4(mako.glyphUV, mako.originalPosition.x / 8, 1); }
            """);
        var inputs = new SkiaGraphShaderInputs
        {
            CanvasToLocal = new(1, 0, 0, 1, 1, 0),
            GlyphBounds = new(1, 0, 9, 8),
            CreateLocalMap = (_, _) =>
            {
                using var runtime = SKRuntimeEffect.CreateShader("""
                    half4 main(float2 p) {
                        return p.x<4 ? half4(3,2,0.25,0.5) : half4(-65504.0,0,0,0);
                    }
                    """, out _);
                return (runtime.ToShader(), null);
            },
        };
        var pixels = Pixels(graph, inputs);
        Assert.InRange(pixels[2], (byte)63, (byte)65);
        Assert.InRange(pixels[1], (byte)127, (byte)128);
        Assert.InRange(pixels[0], (byte)95, (byte)97);
        Assert.InRange(pixels[18], (byte)142, (byte)145);
        Assert.InRange(pixels[16], (byte)174, (byte)176);
    }

    [Fact]
    public void 所有自动输入可共同编译且保留浮点预算()
    {
        var program = Program("""
            half4 main(float2 p) {
                float2 a = mako.lineLocal+mako.tokenLocal+mako.glyphLocal+mako.localUV+mako.lineUV+mako.glyphUV;
                float2 b = mako.screenUV+mako.canvasPx+mako.originalPosition+mako.projectedPosition+mako.targetSize;
                float c = mako.time+mako.fontSize+mako.visualIndex+mako.clusterCount+mako.seed+mako.inkBounds.x
                    +mako.revealProgress+mako.exitProgress+mako.singingProgress+mako.sweepProgress+mako.sweepDistance
                    +mako.sweepCoverage+mako.sweepAge+mako.sweepSpeed+mako.sweepDirection;
                return half4(a+b,c,mako.coverage+mako.fillCoverage+mako.strokeCoverage);
            }
            """);
        Assert.InRange(program.ScalarCount, 1, ShaderProgramDefinition.DefaultScalarBudget);
        using var shader = CompiledRuntimeShader.Compile(program);
        Assert.Equal("ShaderUniformBudgetExceeded", Assert.Throws<ShaderProgramException>(() =>
            CompiledRuntimeShader.Compile(program, 1)).Code);
    }

    [Fact]
    public void 图与材质逐导出核对权限且自动覆盖沿用图捕获约束()
    {
        static EffectPackageDefinition Package(bool material, bool capture) => EffectPackageDefinition.Read(
            MixedEffectPackageFixture.Contents(pure: true, manifestChange: manifest =>
            {
                var requires = manifest["requires"]!.AsArray();
                requires.Add("shader.stdlib.v1");
                requires.Add("graph.space.local");
                if (material) requires.Add("material.localUV");
            }, graphChange: graph =>
            {
                if (capture) graph["inputs"]!.AsArray().Add(EffectPackageGraphFixture.Input("shape", "GlyphCoverage", "coverage"));
            }, shaderSource: """
                #include <mako/math>
                uniform float amount;
                uniform shader original;
                half4 main(float2 p) { return original.eval(p)*saturate01(mako.fillCoverage*mako.glyphUV.x*amount); }
                """));
        Assert.Equal("PackageCapabilityMissing", Assert.Throws<EffectPackageException>(() => Package(false, true)).Code);
        Assert.Equal("GraphShaderCoverageInputMissing", Assert.Throws<EffectPackageException>(() => Package(true, false)).Code);
        var definition = Package(true, true);
        using var exports = CompiledPackageGraphExports.Compile(definition);
        var graph = Assert.Single(definition.ImageGraphs).Value.Plan;
        Assert.True(graph.NeedsShaderInputs);
        Assert.Contains(GraphReference.Input("shape"), ImageGraphCompiler.References(Assert.Single(graph.Nodes)));
    }
}
