using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class CompiledImageGraph
{
    // 在本级原输入还存活时混合，绝不从背景或重画的源文字推断上游颜色。
    internal ImageGraphResult ExecuteWeighted(ImageGraphFrameContext frame, IReadOnlyDictionary<string, SkiaGraphInput> inputs,
        ImageSurfaceBudgetFrame resources, double weight, Func<SkiaGraphSurface> original, CancellationToken token)
    {
        if (weight == 1) return Execute(frame, inputs, resources, token);
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            ValidateCompositionOpacity(weight);
            ValidateFrameBindings(frame, token);
            var source = original();
            ValidateSurface(source, ShaderSurfaceKind.Color, "weight.input", token);
            if (weight == 0)
                return new(Plan, source, null, false, false, frame, [], 1, Bytes(source),
                    resources.BorrowInputs([source]), AcquireDeviceLease());

            var result = Execute(frame, inputs, resources, token);
            if (!result.Diagnostics.IsEmpty) return result;
            using (result)
            {
                var bounds = Aligned(PayloadUnion(source.Descriptor.Bounds, result.Output.Descriptor.Bounds), frame);
                if (result.Coverage is { } mask) bounds = Aligned(PayloadUnion(bounds, mask.Descriptor.Bounds), frame);
                var live = new[] { source, result.Output, result.Coverage }.OfType<SkiaGraphSurface>()
                    .DistinctBy(item => item.Image.Handle).ToArray();
                using var borrowed = resources.BorrowInputs(live);
                int count = result.Coverage is null ? 1 : 2;
                long bytes = checked(SizeBytes(bounds, frame) + (count == 1 ? 0 : SizeBytes(bounds, frame, ShaderSurfaceKind.Coverage)));
                CheckBudget(live.Length + count, checked(live.Sum(Bytes) + bytes));
                resources.CheckAdditional(count, bytes, "GraphWeight");
                using var upstream = InputShader(source, GraphEdgeMode.Transparent);
                SkiaGraphSurface? color = null, coverage = null;
                try
                {
                    color = Mix(result.Output, _payloadPrograms.WeightedColor);
                    if (result.Coverage is { } erase) coverage = Mix(erase, _payloadPrograms.WeightedCoverage);
                    var mixed = new ImageGraphResult(Plan, color, coverage, true, coverage is not null, frame, [],
                        Math.Max(result.PeakSurfaces, live.Length + count), Math.Max(result.PeakBytes, live.Sum(Bytes) + bytes),
                        releaseDeviceLease: AcquireDeviceLease());
                    color = coverage = null;
                    return mixed;
                }
                finally { color?.Dispose(); coverage?.Dispose(); }

                SkiaGraphSurface Mix(SkiaGraphSurface output, CompiledRuntimeShader program)
                {
                    using var next = InputShader(output, GraphEdgeMode.Transparent);
                    using var shader = program.CreateShader(new([new("weight", UniformValue.Float(weight))]),
                        new Dictionary<string, RuntimeShaderInput>
                        {
                            ["original"] = new(upstream, ShaderSurfaceKind.Color),
                            ["result"] = new(next, output.Kind),
                        }, token);
                    return Raster(bounds, frame, output.Kind, canvas => Draw(canvas, bounds, shader), resources, token);
                }
            }
        }
    }
}
