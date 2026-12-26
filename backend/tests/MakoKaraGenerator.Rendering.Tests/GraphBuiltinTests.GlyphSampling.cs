using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;
using static MakoKaraGenerator.TestSupport.EffectPackageGraphFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class GraphBuiltinTests
{
    private static JsonObject Output(int padding = 0)
    {
        var node = Node();
        node["id"] = "result";
        node["bounds"] = Bounds(padding);
        return node;
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 归一化采样与当前像素共用自动距离纹理且与局部映射独立(bool gpu)
    {
        var plan = Plan(new(Output()),"""
            uniform float amount;
            half4 main(float2 p) {
                float2 uv=p/16.0;
                float error=abs(sampleGlyphDistance(uv)-mako.glyphDistance)
                    +length(sampleGlyphGradient(uv)-mako.glyphGradient)
                    +length(sampleGlyphNormal(uv)-mako.glyphNormal);
                return half4(0.5+sampleGlyphDistance(uv)*amount*0.25,sampleCoverage(uv),mako.glyphUV.x+error,1);
            }
            """,caps:["material.glyphSdf","graph.space.local"]);
        Assert.Equal(12,plan.Nodes.Length);
        Assert.True(plan.NeedsLocalMapping);
        int calls = 0;
        var pixels = Render(plan,gpu,shaderInputs:new SkiaGraphShaderInputs
        {
            TargetBounds = new(16,16,20,20),
            CreateLocalMap = (_,_) =>
            {
                ++calls;
                using var effect = SKRuntimeEffect.CreateShader("half4 main(float2 p) {return half4(1,2,0.25,1);}",out _);
                return (effect.ToShader(),null);
            },
        });
        Assert.Equal(1,calls);
        Assert.InRange(R(pixels,3),134,136);
        Assert.InRange(R(pixels,4),119,121);
        Assert.Equal(0,pixels[(8*16+3)*4+1]);
        Assert.Equal(255,pixels[(8*16+4)*4+1]);
        for (int i=0; i<pixels.Length; i+=4) Assert.InRange(pixels[i],63,65);
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public void 仅距离按活动输出外扩并保留外侧正距离(bool gpu)
    {
        var plan = Plan(new(Output(2)),"""
            uniform float amount;
            half4 main(float2 p) { return half4(0.5+mako.glyphDistance*amount*0.25,0,0,1); }
            """,caps:["material.glyphSdf"],padding:2);
        Assert.Equal(10,plan.Nodes.Length);
        Assert.False(plan.NeedsLocalMapping);
        var pixels = Render(plan,gpu);
        Assert.Equal(20*20*4,pixels.Length);
        Assert.InRange(pixels[(10*20)*4+2],214,216);
    }

    [Fact]
    public void 未引用距离场不生成额外节点并保持同名旧函数有效()
    {
        const string simple = "uniform float amount; half4 main(float2 p) { return half4(sampleCoverage(p)*amount); }";
        var plain = Plan(new(Output()), simple, caps:["material.glyphSdf"]);
        Assert.Single(plain.Nodes);
        Assert.Equal("GraphShaderCoverageInputMissing",Assert.Throws<EffectPackageException>(
            () => Plan(new(Output()),simple,caps:["material.glyphSdf"],coverage:false)).Code);
        Assert.Equal("PackageCapabilityMissing",Assert.Throws<EffectPackageException>(
            () => Plan(new(Output()),"uniform float amount; half4 main(float2 p){return half4(mako.glyphNormal,amount);}",caps:["shader.stdlib.v1"])).Code);
        var legacy = Plan(new(Output()), "float sampleCoverage(float2 p) {return p.x;}\n" + simple, caps:[],coverage:false);
        Assert.Single(legacy.Nodes);
        Assert.False(legacy.NeedsShaderInputs);
        using var compiled = CompiledImageGraph.Compile(legacy);
    }
}
