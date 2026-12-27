using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SceneCompositionProgram
{
    // 两个输入已沿同一字形抗锯齿。只将 alpha 归一到部件内部，混合式中的
    // 每个颜色项都保留恰好一份覆盖。普通材质的输入只有 raw 覆盖，包材质
    // 已由材质执行器附加局部透明度、字簇权重和层不透明度。
    private static CompiledRuntimeShader CompileMaterialBlend(CancellationToken token)
        => CompiledRuntimeShader.Compile(new("host/material-layer.sksl", """
            uniform shader bottom;
            uniform shader top;
            uniform shader raw;
            uniform shader weighted;
            uniform int mode;
            uniform int packageLayer;
            uniform float opacity;
            uniform float amount;

            float soft(float d, float s) {
                float k = d <= 0.25 ? ((16*d-12)*d+4)*d : sqrt(max(d,0));
                return s <= 0.5 ? d-(1-2*s)*d*(1-d) : d+(2*s-1)*(k-d);
            }
            float overlay(float d, float s) {
                return d <= 0.5 ? 2*d*s : 1-2*(1-d)*(1-s);
            }
            half4 main(float2 p) {
                float4 d = bottom.eval(p);
                float g = weighted.eval(p).a * opacity;
                if (g <= 0) return half4(d);
                float4 s = top.eval(p);
                if (packageLayer == 0) {
                    float a = raw.eval(p).a;
                    s *= a > 0 ? amount * g / a : 0;
                }
                float sa = clamp(s.a / g, 0, 1);
                float da = clamp(d.a / g, 0, 1);
                float3 c = s.rgb + d.rgb * (1-sa);
                if (mode == 1) c = s.rgb + d.rgb;
                if (mode >= 2 && sa > 0 && da > 0) {
                    float3 x = d.rgb / d.a;
                    float3 y = s.rgb / s.a;
                    float3 b = x * y;
                    if (mode == 2) b = x+y-b;
                    if (mode == 4) b = float3(overlay(x.r,y.r),overlay(x.g,y.g),overlay(x.b,y.b));
                    if (mode == 5) b = float3(soft(x.r,y.r),soft(x.g,y.g),soft(x.b,y.b));
                    c = d.rgb * (1-sa) + s.rgb * (1-da) + b * (g*sa*da);
                }
                return half4(max(c,float3(0)), min(1, d.a + s.a*(1-da)));
            }
            """, ShaderProgramDefinition.RasterProfile,
            [new("mode", ShaderUniformKind.Int), new("packageLayer", ShaderUniformKind.Int),
                new("opacity", ShaderUniformKind.Float), new("amount", ShaderUniformKind.Float)],
            [new("bottom", ShaderSurfaceKind.Color), new("top", ShaderSurfaceKind.Color),
                new("raw", ShaderSurfaceKind.Coverage), new("weighted", ShaderSurfaceKind.Coverage)]), cancellationToken: token);

    internal SkiaGraphSurface BlendMaterialLayer(SkiaGraphSurface bottom, SceneMaterialRegionCapture capture,
        ImageGraphResult? package, TextWrite.MaterialLayer write, double opacity, ImageGraphFrameContext frame,
        ImageSurfaceBudgetFrame resources, CancellationToken token)
    {
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            token.ThrowIfCancellationRequested();
            var top = package?.Output ?? capture.TargetColor;
            var weighted = capture.WeightedRegion ?? capture.Region;
            var inputs = new[] { bottom, top, capture.Region, weighted }.DistinctBy(input => input.Image.Handle).ToArray();
            using var borrowed = resources.BorrowInputs(inputs);
            var bounds = capture.Region.Descriptor.Bounds;
            CheckBudget(inputs.Length + 1, checked(inputs.Sum(Bytes) + SizeBytes(bounds, frame)));
            using var first = InputShader(bottom, GraphEdgeMode.Transparent);
            using var next = InputShader(top, GraphEdgeMode.Transparent);
            using var raw = InputShader(capture.Region, GraphEdgeMode.Transparent);
            using var weight = InputShader(weighted, GraphEdgeMode.Transparent);
            using var shader = _blendMaterial.CreateShader(new([new("mode", UniformValue.Int((int)write.BlendMode)),
                new("packageLayer", UniformValue.Int(package is null ? 0 : 1)), new("opacity", UniformValue.Float(opacity)),
                new("amount", UniformValue.Float(write.Opacity))]), new Dictionary<string, RuntimeShaderInput>
            {
                ["bottom"] = new(first, ShaderSurfaceKind.Color), ["top"] = new(next, ShaderSurfaceKind.Color),
                ["raw"] = new(raw, ShaderSurfaceKind.Coverage), ["weighted"] = new(weight, ShaderSurfaceKind.Coverage),
            }, token);
            return Raster(bounds, frame, ShaderSurfaceKind.Color, canvas => Draw(canvas, bounds, shader), resources, token);
        }
    }
}
