using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Rendering.Skia;

// 进程级共享固定宿主程序；不在求值、Render 或每次会话创建时重复编译 SkSL。
internal sealed class CompositionPayloadPrograms : IDisposable
{
    private static readonly Lazy<CompositionPayloadPrograms> SharedInstance = new(
        static () => new CompositionPayloadPrograms(compileOwn: true, CancellationToken.None),
        LazyThreadSafetyMode.ExecutionAndPublication);

    internal static CompositionPayloadPrograms Shared => SharedInstance.Value;

    internal CompiledRuntimeShader WeightedColor { get; }
    internal CompiledRuntimeShader WeightedCoverage { get; }
    internal CompiledRuntimeShader Extract { get; }
    internal CompiledRuntimeShader Color { get; }
    internal CompiledRuntimeShader Erasure { get; }
    internal CompiledRuntimeShader CoverageProduct { get; }
    internal CompiledRuntimeShader CoverageRatio { get; }
    internal CompiledRuntimeShader OpacityColor { get; }
    internal CompiledRuntimeShader OpacityErasure { get; }
    /// <summary>扫字两侧前景按遮罩插值；m 取已唱覆盖 ÷ 字形覆盖（P3 设计 §10.2 第 2 条）。</summary>
    internal CompiledRuntimeShader WipeColor { get; }
    /// <summary>扫字两侧擦除量按同一遮罩插值。</summary>
    internal CompiledRuntimeShader WipeErasure { get; }

    internal CompositionPayloadPrograms(CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var shared = Shared;
        WeightedColor = shared.WeightedColor;
        WeightedCoverage = shared.WeightedCoverage;
        Extract = shared.Extract;
        Color = shared.Color;
        Erasure = shared.Erasure;
        CoverageProduct = shared.CoverageProduct;
        CoverageRatio = shared.CoverageRatio;
        OpacityColor = shared.OpacityColor;
        OpacityErasure = shared.OpacityErasure;
        WipeColor = shared.WipeColor;
        WipeErasure = shared.WipeErasure;
    }

    private CompositionPayloadPrograms(bool compileOwn, CancellationToken cancellationToken)
    {
        _ = compileOwn;
        CompiledRuntimeShader? extract = null, color = null, erasure = null, coverageProduct = null, coverageRatio = null, opacityColor = null, opacityErasure = null,
            wipeColor = null, wipeErasure = null, weightedColor = null, weightedCoverage = null;
        try
        {
            const string mix = "uniform shader original; uniform shader result; uniform float weight; ";
            weightedColor = CompiledRuntimeShader.Compile(new("host/graph-weight.sksl", mix +
                "half4 main(float2 p) { return mix(original.eval(p),result.eval(p),weight); }",
                ShaderProgramDefinition.RasterProfile, [new("weight", ShaderUniformKind.Float)],
                [new("original", ShaderSurfaceKind.Color), new("result", ShaderSurfaceKind.Color)]), cancellationToken: cancellationToken);
            weightedCoverage = CompiledRuntimeShader.Compile(new("host/graph-weight-coverage.sksl", mix +
                "half4 main(float2 p) { return half4(0,0,0,mix(original.eval(p).a,result.eval(p).a,weight)); }",
                ShaderProgramDefinition.RasterProfile, [new("weight", ShaderUniformKind.Float)],
                [new("original", ShaderSurfaceKind.Color), new("result", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            WeightedColor = weightedColor; WeightedCoverage = weightedCoverage;
            extract = CompiledRuntimeShader.Compile(new("host/payload-extract.sksl",
                "uniform shader color; uniform shader coverage; uniform int sourceOver; uniform float opacity; half4 main(float2 p) { return half4(0,0,0,max(coverage.eval(p).a,sourceOver==1 ? color.eval(p).a : half(0))*opacity); }",
                ShaderProgramDefinition.RasterProfile, [new("sourceOver", ShaderUniformKind.Int), new("opacity", ShaderUniformKind.Float)],
                [new("color", ShaderSurfaceKind.Color), new("coverage", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            // 8 位擦除量可能向下量化。前景至少遮住自身的 F16 alpha，同时保留更大的显式擦除范围。
            color = CompiledRuntimeShader.Compile(new("host/payload-color.sksl",
                "uniform shader first; uniform shader next; uniform shader erase; half4 main(float2 p) { half4 c=next.eval(p); return c+first.eval(p)*(1-max(erase.eval(p).a,c.a)); }",
                ShaderProgramDefinition.RasterProfile, [], [new("first", ShaderSurfaceKind.Color), new("next", ShaderSurfaceKind.Color), new("erase", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            erasure = CompiledRuntimeShader.Compile(new("host/payload-erasure.sksl",
                "uniform shader first; uniform shader next; half4 main(float2 p) { half a=first.eval(p).a; half b=next.eval(p).a; return half4(0,0,0,b+a*(1-b)); }",
                ShaderProgramDefinition.RasterProfile, [], [new("first", ShaderSurfaceKind.Coverage), new("next", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            coverageProduct = CompiledRuntimeShader.Compile(new("host/coverage-product.sksl",
                "uniform shader first; uniform shader region; half4 main(float2 p) { return half4(0,0,0,first.eval(p).a*region.eval(p).a); }",
                ShaderProgramDefinition.RasterProfile, [], [new("first", ShaderSurfaceKind.Coverage), new("region", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            coverageRatio = CompiledRuntimeShader.Compile(new("host/coverage-ratio.sksl",
                "uniform shader weighted; uniform shader region; half4 main(float2 p) { float a=region.eval(p).a; return half4(0,0,0,a>0 ? clamp(weighted.eval(p).a/a,0,1) : 0); }",
                ShaderProgramDefinition.RasterProfile, [], [new("weighted", ShaderSurfaceKind.Coverage), new("region", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            CoverageRatio = coverageRatio;
            const string opacitySource = "uniform shader source; uniform shader suffix; uniform float opacity; half4 main(float2 p) { float t=1-suffix.eval(p).a; float denominator=(1-opacity)+opacity*t; float factor=denominator==0 ? 0 : opacity*t/denominator; return source.eval(p)*factor; }";
            opacityColor = CompiledRuntimeShader.Compile(new("host/payload-opacity-color.sksl", opacitySource,
                ShaderProgramDefinition.RasterProfile, [new("opacity", ShaderUniformKind.Float)],
                [new("source", ShaderSurfaceKind.Color), new("suffix", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            opacityErasure = CompiledRuntimeShader.Compile(new("host/payload-opacity-erasure.sksl", opacitySource,
                ShaderProgramDefinition.RasterProfile, [new("opacity", ShaderUniformKind.Float)],
                [new("source", ShaderSurfaceKind.Coverage), new("suffix", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            // 遮罩 m = 已唱覆盖 ÷ 字形覆盖，两张覆盖与两侧部件用同一字形绘制。字形覆盖为 0 处两侧本不重叠（GPU 上直绘与离屏字形
            // 栅格原点可能差一点，边缘可能只有一侧有像素），直接相加。
            const string wipeInputs = "uniform shader unsungSide; uniform shader sungSide; uniform shader glyph; uniform shader sung; ";
            wipeColor = CompiledRuntimeShader.Compile(new("host/payload-wipe-color.sksl", wipeInputs
                    + "half4 main(float2 p) { half4 u=unsungSide.eval(p); half4 s=sungSide.eval(p); float g=glyph.eval(p).a; "
                    + "return g>0 ? mix(u, s, half(clamp(sung.eval(p).a/g, 0, 1))) : u+s; }",
                ShaderProgramDefinition.RasterProfile, [], [new("unsungSide", ShaderSurfaceKind.Color), new("sungSide", ShaderSurfaceKind.Color),
                    new("glyph", ShaderSurfaceKind.Coverage), new("sung", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            wipeErasure = CompiledRuntimeShader.Compile(new("host/payload-wipe-erasure.sksl", wipeInputs
                    + "half4 main(float2 p) { half u=unsungSide.eval(p).a; half s=sungSide.eval(p).a; float g=glyph.eval(p).a; "
                    + "return half4(0, 0, 0, g>0 ? mix(u, s, half(clamp(sung.eval(p).a/g, 0, 1))) : min(u+s, 1)); }",
                ShaderProgramDefinition.RasterProfile, [], [new("unsungSide", ShaderSurfaceKind.Coverage), new("sungSide", ShaderSurfaceKind.Coverage),
                    new("glyph", ShaderSurfaceKind.Coverage), new("sung", ShaderSurfaceKind.Coverage)]), cancellationToken: cancellationToken);
            Extract = extract; Color = color; Erasure = erasure; CoverageProduct = coverageProduct;
            OpacityColor = opacityColor; OpacityErasure = opacityErasure; WipeColor = wipeColor; WipeErasure = wipeErasure;
        }
        catch
        {
            weightedColor?.Dispose(); weightedCoverage?.Dispose();
            extract?.Dispose(); color?.Dispose(); erasure?.Dispose(); coverageProduct?.Dispose(); coverageRatio?.Dispose(); opacityColor?.Dispose(); opacityErasure?.Dispose();
            wipeColor?.Dispose(); wipeErasure?.Dispose(); throw;
        }
    }
    public void Dispose() { }
}
