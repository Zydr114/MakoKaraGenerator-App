using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.TestSupport;
using CountingDevice = MakoKaraGenerator.Rendering.Tests.GraphPixelCheckModeTests.CountingDevice;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class AudioGraphTextureTests : MainCanvasImageEffectsTestBase
{
    private const long TextureBytes = (1 + 64) * AudioSpectrumTrack.BinCount * 8;
    private static readonly Dictionary<string, SkiaGraphInput> Empty = [];

    private static AudioSpectrumTrack Track(float gain = 1)
    {
        string hash = new('a', 64);
        var stream = new MemoryStream();
        using var writer = new AudioSpectrumTrackWriter(stream, hash);
        float[] row = new float[AudioSpectrumTrack.RowValues];
        for (int hop = 0; hop < 65; hop++)
        {
            row[0] = (hop + 1) / 80f * gain;
            row[10] = (hop + 1) / 40f * gain;
            row[1024] = (70 - hop) / 80f * gain;
            writer.Append(row);
        }
        writer.Complete(hash, 64 * AudioAnalysisProfile.HopSamples + 480);
        return AudioSpectrumTrack.Open(stream, hash);
    }

    private static CompiledImageGraphDefinition Plan(bool active = true, GraphExecutionBudget? limit = null,
        bool required = true, bool floating = true, string sdk = "2.7.0")
    {
        static JsonObject Audio(string id, string source, bool required)
        {
            var input = EffectPackageGraphFixture.Input(id, source, "scalar");
            input.Remove("capture");
            input["availability"] = required ? "required" : "optional";
            return input;
        }
        var graph = EffectPackageGraphFixture.Graph();
        graph["inputs"] = new JsonArray(Audio("bins", "AudioSpectrum", required), Audio("repeatBins", "AudioSpectrum", required),
            Audio("history", "AudioSpectrogram", required));
        var program = EffectPackageShaderFixture.Program();
        if (active)
        {
            foreach (string id in new[] { "bins", "repeatBins", "history" })
            {
                graph["nodes"]![0]!["children"]![id] = "input:" + id;
                program["children"]!.AsArray().Add(new JsonObject { ["name"] = id, ["type"] = "scalar" });
            }
        }
        var contents = EffectPackageGraphFixture.Contents(graph, program, active ? """
            uniform float amount;
            uniform shader bins;
            uniform shader repeatBins;
            uniform shader history;
            half4 main(float2 p) {
                return half4(bins.eval(float2(1024.5,0.5)).r, history.eval(float2(0.5,0.5)).r,
                    history.eval(float2(10.5,1.5)).r*0.5, 1.0-abs(repeatBins.eval(float2(0.5,0.5)).r-history.eval(float2(0.5,0.5)).r)*amount);
            }
            """ : null, changeManifest: manifest =>
        {
            manifest["sdkVersion"] = sdk;
            manifest["requires"]!.AsArray().Add("audio.gpuTexture");
            if (floating) manifest["requires"]!.AsArray().Add("graph.surface.float");
        });
        var parsed = Assert.Single(EffectPackageImageGraphs.Read(contents, limit)).Value;
        Assert.Empty(parsed.Captures);
        return parsed.Plan;
    }

    private static ImageGraphFrameContext Context(AudioSpectrumTrack? track, long timeUs = 20_000)
        => new(timeUs, 640, 360, new(100, 40, 108, 48), .5, .5, ParameterValues.Empty, true)
        { ShaderInputs = new SkiaGraphShaderInputs { AudioSpectrum = track } };

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void 同帧多图共享当前频谱与历史且乱序跳转逐行对齐(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var track = Track();
        using var device = new CountingDevice(BaseMaterialRuntimeTests.Device(gpu));
        using var budget = new ImageSurfaceBudgetSession();
        using var first = CompiledImageGraph.Compile(Plan(), device, pixelChecks: false);
        using var second = CompiledImageGraph.Compile(Plan(), device, pixelChecks: false);
        float[] now = new float[AudioSpectrumTrack.BinCount], past = new float[AudioSpectrumTrack.BinCount];
        int frames = 0;
        foreach (long time in new[] { 0L, 19_999, 20_000, track.DurationUs - 1, track.DurationUs, 20_000, 0, 4_000_000 })
        {
            using var frame = budget.BeginFrame();
            var context = Context(track, time);
            first.ValidateScenePreflight(context, Empty, _ => throw new InvalidOperationException(), default);
            Assert.Equal(0, budget.Usage.ActiveSurfaces);
            if (!track.TryReadAt(time, now)) Array.Clear(now);
            if (!track.TryReadAt(time - AudioAnalysisProfile.HopUs, past)) Array.Clear(past);
            frames++;
            foreach (var graph in new[] { first, second })
            {
                using var result = graph.Execute(context, Empty, frame);
                Assert.Equal(TextureBytes + 4 * 4 * 8, result.PeakBytes);
                Assert.Equal(result.PeakBytes, budget.Usage.EstimatedBytes);
                Assert.Equal(3, budget.Usage.ActiveSurfaces);
                Assert.Equal(gpu ? frames * 2 : 0, device.TextureUploads);
                Assert.Equal(0, device.ImageReads + device.Rasterizations + device.Submits);
                // 只在测试验收时读取最终结果，分量按线性 BGRA8 比较。
                byte[] pixel = SkiaTestReadback.Pixel(result.Output.Image, 1, 1, linear: true);
                Assert.InRange(Math.Abs(pixel[2] - now[1024] * 255), 0, 1);
                Assert.InRange(Math.Abs(pixel[1] - now[0] * 255), 0, 1);
                Assert.InRange(Math.Abs(pixel[0] - past[10] * 127.5), 0, 1);
                Assert.Equal(255, pixel[3]);
            }
        }
        Assert.Equal(0, budget.Usage.EstimatedBytes);
    }

    [Fact]
    public void 版本类型授权和空组预检与实际峰值一致()
    {
        Assert.Equal("PackageCapabilityUnsupported", Assert.Throws<EffectPackageException>(() => Plan(sdk: "2.6.0")).Code);
        Assert.Equal("PackageCapabilityMissing", Assert.Throws<EffectPackageException>(() => Plan(active: false, floating: false)).Code);
        using var device = new CountingDevice();
        using var track = Track();
        using var budget = new ImageSurfaceBudgetSession();
        using var frame = budget.BeginFrame();
        foreach (var (limit, code) in new[]
        {
            (new GraphExecutionBudget { MaximumBytes = TextureBytes + 4 * 4 * 8 - 1 }, "GraphSurfaceBudgetExceeded"),
            (new GraphExecutionBudget { MaximumPixelDimension = 1024 }, "GraphSurfaceDimensionExceeded"),
        })
        {
            using var graph = CompiledImageGraph.Compile(Plan(limit: limit), device, pixelChecks: false);
            Assert.Equal(code, Assert.Throws<ImageGraphException>(() => graph.ValidateScenePreflight(Context(track), Empty,
                _ => throw new InvalidOperationException(), default)).Code);
            Assert.Equal(code, Assert.Throws<ImageGraphException>(() => graph.Execute(Context(track), Empty, frame)).Code);
        }
        Assert.Equal(0, budget.Usage.PeakSurfaces);
    }

    [Fact]
    public void 缺失和静音独立且未激活不分配外部输入不可覆盖()
    {
        using var device = new CountingDevice();
        using var budget = new ImageSurfaceBudgetSession();
        using var frame = budget.BeginFrame();
        using var track = Track(0);
        using var unused = CompiledImageGraph.Compile(Plan(active: false), device, pixelChecks: false);
        using var graph = CompiledImageGraph.Compile(Plan(), device, pixelChecks: false);
        using var optional = CompiledImageGraph.Compile(Plan(required: false), device, pixelChecks: false);
        Assert.Equal("GraphRequiredInputUnavailable", Assert.Throws<ImageGraphException>(() => graph.Execute(Context(null), Empty, frame)).Code);
        Assert.Equal("GraphOptionalInputPolicyPending", Assert.Throws<ImageGraphException>(() => optional.Execute(Context(null), Empty, frame)).Code);
        using (var original = unused.Execute(Context(track), Empty, frame))
        {
            Assert.Equal(1, budget.Usage.PeakSurfaces);
            using var zero = graph.ExecuteWeighted(Context(null), Empty, frame, 0, () => original.Output, default);
            var forged = new Dictionary<string, SkiaGraphInput> { ["bins"] = new(original.Output, GraphInputSource.AudioSpectrum) };
            Assert.Equal("AudioInputOverrideForbidden", Assert.Throws<ImageGraphException>(() => graph.Execute(Context(track), forged, frame)).Code);
        }
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        using var silent = graph.Execute(Context(track), Empty, frame);
        Assert.Equal(new byte[] { 0, 0, 0, 255 }, SkiaTestReadback.Pixel(silent.Output.Image, 0, 0, linear: true));
    }
}
