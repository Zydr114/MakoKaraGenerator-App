using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Core.Tests;

public sealed class MakoShaderPreprocessorTests
{
    private static ShaderProgramDefinition Definition(string source)
        => new("shader/probe.sksl", source, ShaderProgramDefinition.RasterProfile, [], []);

    [Fact]
    public void 只读白名单模块去重且忽略注释()
    {
        var program = Definition("""
            /* #include <mako/sdf>
               mako.notAllowed */
            #include <mako/math>
            # include <mako/math> // mako.time
            half4 main(float2 p) { return half4(saturate01(mako.screenUV.x)); }
            """);
        var expanded = MakoShaderPreprocessor.Expand(program, ["shader.stdlib.v1"]);
        Assert.Equal(2, expanded.Source.Split("float saturate01(").Length);
        Assert.DoesNotContain("sdBox", expanded.Source);
        Assert.Equal("screenUV", Assert.Single(expanded.AutomaticInputs));
        Assert.Empty(expanded.Uniforms);
        Assert.Equal(2, expanded.ScalarCount);
    }

    [Theory]
    [InlineData("#include <mako/../noise>")]
    [InlineData("#include <mako/random>")]
    [InlineData("#include <mako/lighting> extra")]
    [InlineData("#include <file:///tmp/secret>")]
    [InlineData("#define main hacked")]
    [InlineData("#include <mako/color>\n#include <mako/noise>\n#include <mako/foo>")]
    public void 禁止白名单外路径未知模块与额外指令(string source)
    {
        var error = Assert.Throws<EffectPackageException>(() =>
            MakoShaderPreprocessor.Expand(Definition(source), ["shader.stdlib.v1"]));
        Assert.Equal("PackageShaderIncludeInvalid", error.Code);
        Assert.Equal("shader/probe.sksl", error.Path);
    }

    [Theory]
    [InlineData("mako.time", "PackageCapabilityMissing", "graph.space.local")]
    [InlineData("mako.glyphUV", "PackageCapabilityMissing", "shader.stdlib.v1")]
    [InlineData("mako.sweepSpeed", "PackageCapabilityMissing", "material.localUV")]
    [InlineData("mako.oops", "PackageShaderInputUnknown", "shader.stdlib.v1")]
    [InlineData("mkgTime + mako.time", "PackageShaderReservedName", "shader.stdlib.v1")]
    public void 按功能核对权限且保留真实源行(string value, string code, string granted)
    {
        var error = Assert.Throws<EffectPackageException>(() =>
            MakoShaderPreprocessor.Expand(Definition("\n\n" + value), [granted]));
        Assert.Equal(code, error.Code);
        Assert.Contains("shader/probe.sksl:3:", error.Message);
    }

    [Fact]
    public void 只声明局部坐标时按需注入并复用矩阵()
    {
        var shader = MakoShaderPreprocessor.Expand(Definition("""
            half4 main(float2 uv) { return half4(mako.localUV, mako.glyphUV); }
            """), ["material.localUV"]);
        Assert.Equal(18, shader.ScalarCount);
        Assert.Equal(["localUV", "glyphUV"], shader.AutomaticInputs.AsEnumerable());
        Assert.DoesNotContain("mkgSweep", shader.Source);
    }

    [Fact]
    public void 原始独立程序和纯注释字节保持不变()
    {
        var shader = Definition("/* mako.time */ half4 main(float2 p) { return half4(1); }");
        Assert.Same(shader, MakoShaderPreprocessor.Expand(shader, []));
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        Assert.Throws<OperationCanceledException>(() => MakoShaderPreprocessor.Expand(shader, [], cancellation.Token));
    }

    [Fact]
    public void 限制展开总量与引用次数()
    {
        foreach (string source in new[] { string.Concat(Enumerable.Repeat("#include <mako/math>\n", 33)),
            new string(' ', 1024*1024)+"mako.time", string.Concat(Enumerable.Repeat("mako.time + ", 4097)) })
            Assert.Equal("PackageShaderExpansionBudgetExceeded", Assert.Throws<EffectPackageException>(
                () => MakoShaderPreprocessor.Expand(Definition(source), ["shader.stdlib.v1"])).Code);
    }
}
