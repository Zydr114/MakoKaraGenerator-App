using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

// 词元图捕获辉光时，将整行共享辉光按各成员未扣除内部的发光强度做逐像素归属拆分（互不重叠，顺序无关）；
// 当词元图为恒等或权重趋近于 0 时，各成员层经 SrcOver 重组与未拆分整行共享辉光精确等价。
internal sealed class SceneGlowPartitionProgram : IDisposable
{
    private const int IndexRadix = 1024;
    private static readonly Lazy<CompiledRuntimeShader> SharedSeed = new(
        static () => CompiledRuntimeShader.Compile(new("host/glow-partition-seed.sksl",
            "uniform shader member; uniform float low; uniform float high; "
            + "half4 main(float2 p) { float a = max(0.0, float(member.eval(p).a)); return a > 0.0 ? half4(half(a), half(low), half(high), 1.0) : half4(0.0, 0.0, 0.0, 1.0); }",
            ShaderProgramDefinition.RasterProfile,
            [new("low", ShaderUniformKind.Float), new("high", ShaderUniformKind.Float)],
            [new("member", ShaderSurfaceKind.Color)])),
        LazyThreadSafetyMode.ExecutionAndPublication);

    private static readonly Lazy<CompiledRuntimeShader> SharedChoose = new(
        static () => CompiledRuntimeShader.Compile(new("host/glow-partition-choose.sksl",
            "uniform shader best; uniform shader member; uniform float low; uniform float high; "
            + "half4 main(float2 p) { half4 prev = best.eval(p); float cand = max(0.0, float(member.eval(p).a)); "
            + "return cand > float(prev.r) ? half4(half(cand), half(low), half(high), 1.0) : prev; }",
            ShaderProgramDefinition.RasterProfile,
            [new("low", ShaderUniformKind.Float), new("high", ShaderUniformKind.Float)],
            [new("best", ShaderSurfaceKind.Color), new("member", ShaderSurfaceKind.Color)])),
        LazyThreadSafetyMode.ExecutionAndPublication);

    private static readonly Lazy<CompiledRuntimeShader> SharedExtract = new(
        static () => CompiledRuntimeShader.Compile(new("host/glow-partition-extract.sksl",
            "uniform shader whole; uniform shader winner; uniform float low; uniform float high; uniform int isFallback; "
            + "half4 main(float2 p) { half4 g = whole.eval(p); if (float(g.a) <= 0.0) return half4(0.0); "
            + "half4 w = winner.eval(p); if (float(w.r) <= 0.0) return isFallback == 1 ? g : half4(0.0); "
            + "return abs(float(w.g) - low) < 0.25 && abs(float(w.b) - high) < 0.25 ? g : half4(0.0); }",
            ShaderProgramDefinition.RasterProfile,
            [new("low", ShaderUniformKind.Float), new("high", ShaderUniformKind.Float), new("isFallback", ShaderUniformKind.Int)],
            [new("whole", ShaderSurfaceKind.Color), new("winner", ShaderSurfaceKind.Color)])),
        LazyThreadSafetyMode.ExecutionAndPublication);

    private readonly CompiledRuntimeShader _seed;
    private readonly CompiledRuntimeShader _choose;
    private readonly CompiledRuntimeShader _extract;
    private bool _disposed;

    internal SceneGlowPartitionProgram()
    {
        _seed = SharedSeed.Value;
        _choose = SharedChoose.Value;
        _extract = SharedExtract.Value;
    }

    internal SKShader CreateSeedShader(SkiaGraphSurface member, int index, ISkiaRenderDevice device, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var m = Shader(member, device);
        return _seed.CreateShader(IndexUniforms(index),
            new Dictionary<string, RuntimeShaderInput> { ["member"] = new(m, ShaderSurfaceKind.Color) }, cancellationToken);
    }

    internal SKShader CreateChooseShader(SkiaGraphSurface best, SkiaGraphSurface member, int index, ISkiaRenderDevice device, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var b = Shader(best, device); using var m = Shader(member, device);
        return _choose.CreateShader(IndexUniforms(index),
            new Dictionary<string, RuntimeShaderInput>
            {
                ["best"] = new(b, ShaderSurfaceKind.Color),
                ["member"] = new(m, ShaderSurfaceKind.Color),
            }, cancellationToken);
    }

    internal SKShader CreateExtractShader(SkiaGraphSurface whole, SkiaGraphSurface winner, int index, bool isFallback,
        ISkiaRenderDevice device, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var w = Shader(whole, device); using var win = Shader(winner, device);
        return _extract.CreateShader(new([
                new("low", UniformValue.Float(index % IndexRadix)),
                new("high", UniformValue.Float(index / IndexRadix)),
                new("isFallback", UniformValue.Int(isFallback ? 1 : 0)),
            ]),
            new Dictionary<string, RuntimeShaderInput>
            {
                ["whole"] = new(w, ShaderSurfaceKind.Color),
                ["winner"] = new(win, ShaderSurfaceKind.Color),
            }, cancellationToken);
    }

    private static UniformValues IndexUniforms(int index) => new([
        new("low", UniformValue.Float(index % IndexRadix)),
        new("high", UniformValue.Float(index / IndexRadix)),
    ]);

    private static SKShader Shader(SkiaGraphSurface surface, ISkiaRenderDevice device)
    {
        var d = surface.Descriptor;
        var image = surface.ImageForDevice(device, out var raster);
        try
        {
            return image.ToShader(SKShaderTileMode.Decal, SKShaderTileMode.Decal,
                new SKSamplingOptions(SKFilterMode.Nearest, SKMipmapMode.None),
                new SKMatrix((float)(1 / d.DensityX), 0, (float)d.Bounds.Left, 0, (float)(1 / d.DensityY), (float)d.Bounds.Top, 0, 0, 1));
        }
        finally { if (raster is not null && !ReferenceEquals(raster, surface.Image)) raster.Dispose(); }
    }

    public void Dispose() { _disposed = true; }
}
