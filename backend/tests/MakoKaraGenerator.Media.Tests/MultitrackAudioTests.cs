using System.Numerics;
using System.Runtime.InteropServices;
using MakoKaraGenerator.Media;
using MathNet.Numerics.IntegralTransforms;
using Microsoft.ML.OnnxRuntime;
using Xunit;

namespace MakoKaraGenerator.Media.Tests;

public sealed class MultitrackAudioTests
{
    [Fact]
    public void AudioArgumentsFollowTheOutputCodecAndRespectBitrateOverrides()
    {
        var aac = ExportProfile.Get("opaqueMp4Hevc");
        Assert.Equal(["-c:a", "aac", "-b:a", "192k"], AudioExportTools.AudioEncodingArguments(aac));
        Assert.Equal(["-c:a", "aac", "-b:a", "320k"], AudioExportTools.AudioEncodingArguments(aac, 320));
        Assert.Equal(["-c:a", "libopus", "-ar", "48000", "-b:a", "96k"],
            AudioExportTools.AudioEncodingArguments(ExportProfile.Get("transparentWebmVp9"), 96));
        Assert.Equal(["-c:a", "pcm_s16le"],
            AudioExportTools.AudioEncodingArguments(ExportProfile.Get("transparentMovAnimation")));
        Assert.Throws<ArgumentOutOfRangeException>(() => AudioExportTools.AudioEncodingArguments(aac, 321));
        Assert.Throws<ArgumentOutOfRangeException>(() => AudioExportTools.AudioEncodingArguments(aac, 31));
    }

    [Fact]
    public async Task RemuxKeepsVp9AlphaBothOpusTracksAndSelectedDefault()
    {
        using TemporaryDirectory directory = new();
        string pcm = directory.FilePath("source.pcm");
        string silent = directory.FilePath("silent.webm");
        string target = directory.FilePath("result.webm");
        await File.WriteAllBytesAsync(pcm, new byte[4410 * 2 * sizeof(float)]);
        var tools = new AudioExportTools(TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);
        var profile = ExportProfile.Get("transparentWebmVp9");
        await AudioExportTools.RunAsync(TestMediaToolPaths.Ffmpeg,
            ["-v", "error", "-f", "lavfi", "-i", "color=white@0.5:s=64x64:r=30000/1001,format=bgra",
                "-frames:v", "6", "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", silent], CancellationToken.None);
        string audio = await tools.EncodeAsync(pcm, directory.FilePath("track"), profile, 0.2002m, CancellationToken.None, 96);
        await tools.RemuxAsync(silent, [(audio, "原唱"), (audio, "伴奏")], target, profile, CancellationToken.None, defaultTrack: 1);
        var result = await tools.ProbeAsync(target, profile, fullDecode: true, CancellationToken.None);
        Assert.True(result!.Video!.HasAlpha);
        Assert.Equal(6, result.Video.DecodedFrameCount);
        Assert.Equal(30_000, result.Video.FrameRateNumerator);
        Assert.Equal(1_001, result.Video.FrameRateDenominator);
        var tracks = result.Streams.Where(s => s.IsAudio).ToArray();
        Assert.Equal(2, tracks.Length);
        Assert.False(tracks[0].IsDefault);
        Assert.True(tracks[1].IsDefault);
        Assert.All(tracks, track =>
        {
            Assert.Equal("opus", track.CodecName);
            Assert.Equal(48_000, track.SampleRate);
            Assert.InRange(track.DurationUs, 200_175, 200_225);
        });
    }

    [Theory]
    [InlineData(0x1002u, 0x150Eu, OrtHardwareDeviceType.GPU, "WebGPU · AMD GPU (0x1002:0x150E)")]
    [InlineData(0x10DEu, 0x0001u, OrtHardwareDeviceType.GPU, "WebGPU · NVIDIA GPU (0x10DE:0x0001)")]
    [InlineData(0x8086u, 0x0002u, OrtHardwareDeviceType.GPU, "WebGPU · Intel GPU (0x8086:0x0002)")]
    [InlineData(0x1234u, 0x0003u, OrtHardwareDeviceType.GPU, "WebGPU · GPU (0x1234:0x0003)")]
    [InlineData(0u, 0u, OrtHardwareDeviceType.CPU, "WebGPU · CPU")]
    public void WebGpuDeviceNameUsesKnownVendorsAndHardwareIds(uint vendorId, uint deviceId, OrtHardwareDeviceType type, string expected)
        => Assert.Equal(expected, MdxSeparator.FormatWebGpuDevice(vendorId, deviceId, type));

    [Fact]
    public void DirectMlSelectionPrioritizesHighPerformanceDiscreteGpuAndSkipsSoftware()
    {
        DirectMlAdapterCandidate[] adapters =
        [
            new(0, "AMD Radeon(TM) Graphics", 0x1002u, 0x150Eu, 512UL * 1024 * 1024, IsSoftware: false, IsHighPerformancePreferred: false),
            new(1, "NVIDIA GeForce RTX 4060 Laptop GPU", 0x10DEu, 0x28E0u, 8UL * 1024 * 1024 * 1024, IsSoftware: false, IsHighPerformancePreferred: true),
            new(2, "Microsoft Basic Render Driver", 0x1414u, 0x008Cu, 0, IsSoftware: true, IsHighPerformancePreferred: false),
        ];

        var ordered = GpuDeviceSelection.OrderDirectMlAdapters(adapters, overrideDeviceId: null);
        Assert.Equal([1, 0], ordered.Select(a => a.AdapterIndex).ToArray());
        Assert.Equal("DirectML · NVIDIA GeForce RTX 4060 Laptop GPU", GpuDeviceSelection.FormatDirectMlDeviceName(ordered[0]));
    }

    [Fact]
    public void DirectMlSelectionFallsBackToLargestDedicatedVramAndSupportsOverride()
    {
        DirectMlAdapterCandidate[] adapters =
        [
            new(0, "Integrated GPU", 0x1002u, 0x150Eu, 512UL * 1024 * 1024, IsSoftware: false, IsHighPerformancePreferred: false),
            new(1, "Discrete GPU", 0x10DEu, 0x28E0u, 8UL * 1024 * 1024 * 1024, IsSoftware: false, IsHighPerformancePreferred: false),
        ];

        Assert.Equal([1, 0], GpuDeviceSelection.OrderDirectMlAdapters(adapters, null).Select(a => a.AdapterIndex).ToArray());
        Assert.Equal([0, 1], GpuDeviceSelection.OrderDirectMlAdapters(adapters, 0).Select(a => a.AdapterIndex).ToArray());
        Assert.Equal([3, 1, 0], GpuDeviceSelection.OrderDirectMlAdapters(adapters, 3).Select(a => a.AdapterIndex).ToArray());
        Assert.Equal([0], GpuDeviceSelection.OrderDirectMlAdapters([], null).Select(a => a.AdapterIndex).ToArray());
    }

    [Fact]
    public void WebGpuSelectionPrioritizesDiscreteGpuFiltersSoftwareAndSupportsOverride()
    {
        WebGpuDeviceCandidate<string>[] devices =
        [
            new("igpu", 0, OrtHardwareDeviceType.GPU, 0x1002u, 0x150Eu, IsVirtual: false, GpuPhysicalKind.Integrated, "AMD Radeon 880M"),
            new("llvmpipe", 1, OrtHardwareDeviceType.GPU, 0x10005u, 0x0000u, IsVirtual: false, GpuPhysicalKind.Cpu, "llvmpipe"),
            new("virtual-meta", 2, OrtHardwareDeviceType.GPU, 0x1234u, 0x0001u, IsVirtual: true, GpuPhysicalKind.Unknown, null),
            new("vgpu", 3, OrtHardwareDeviceType.GPU, 0x1AF4u, 0x1050u, IsVirtual: false, GpuPhysicalKind.Virtual, "VirtIO GPU"),
            new("dgpu", 4, OrtHardwareDeviceType.GPU, 0x10DEu, 0x28E0u, IsVirtual: false, GpuPhysicalKind.Discrete, "NVIDIA GeForce RTX 4060"),
        ];

        var ordered = GpuDeviceSelection.OrderWebGpuDevices(devices, overrideIndex: null);
        Assert.Equal(["dgpu", "igpu", "vgpu"], ordered.Select(d => d.Device).ToArray());

        var overridden = GpuDeviceSelection.OrderWebGpuDevices(devices, overrideIndex: 2);
        Assert.Equal(["virtual-meta", "dgpu", "igpu", "vgpu"], overridden.Select(d => d.Device).ToArray());
    }

    [Fact]
    public void DeviceOverrideParserValidatesAndLogsInvalidValues()
    {
        List<string> logs = [];
        Assert.Equal(1, GpuDeviceSelection.ParseDeviceOverride(" 1 ", "MAKO_DML_DEVICE_ID", logs.Add));
        Assert.Empty(logs);

        Assert.Null(GpuDeviceSelection.ParseDeviceOverride("-1", "MAKO_DML_DEVICE_ID", logs.Add));
        Assert.Null(GpuDeviceSelection.ParseDeviceOverride("gpu0", "MAKO_DML_DEVICE_ID", logs.Add));
        Assert.Equal(2, logs.Count);
        Assert.All(logs, entry => Assert.StartsWith("MDX_DEVICE_OVERRIDE_IGNORED", entry));
    }

    [Fact]
    public void TryOpenGpuCandidatesFallsBackToNextGpuAndThenCpu()
    {
        List<string> logs = [];
        var fallbackResult = MdxSeparator.TryOpenGpuCandidates(
            ["dgpu", "igpu"],
            "DirectML",
            candidate => candidate == "dgpu"
                ? throw new InvalidOperationException("dGPU unavailable")
                : ("igpu-session", "DirectML · Integrated", "deviceId=0"),
            candidate => $"id={candidate}",
            logs.Add);

        Assert.NotNull(fallbackResult);
        Assert.Equal("igpu-session", fallbackResult.Value.Session);
        Assert.Equal("DirectML · Integrated", fallbackResult.Value.Device);
        Assert.Equal(
            ["MDX_PROVIDER_ATTEMPT_FAILED DirectML id=dgpu reason=InvalidOperationException", "MDX_PROVIDER DirectML deviceId=0"],
            logs);

        logs.Clear();
        var cpuFallback = MdxSeparator.TryOpenGpuCandidates<string, string>(
            ["dgpu", "igpu"],
            "WebGPU",
            _ => throw new DllNotFoundException("missing"),
            candidate => $"id={candidate}",
            logs.Add);

        Assert.Null(cpuFallback);
        Assert.Equal(3, logs.Count);
        Assert.Equal("MDX_PROVIDER_FALLBACK CPU reason=DllNotFoundException", logs[^1]);
    }

    [Fact]
    public void NativeDeviceProbesExecuteWithoutThrowing()
    {
        List<string> logs = [];
        var dml = GpuDeviceSelection.EnumerateDirectMlAdapters(logs.Add);
        var vulkan = GpuDeviceSelection.ProbeLinuxVulkanDevices(logs.Add);
        if (!OperatingSystem.IsWindows()) Assert.Empty(dml);
        Assert.Empty(logs);
        Assert.NotNull(vulkan);
    }

    [Theory]
    [InlineData(0.0, 2.0, null)]
    [InlineData(0.019, 2.0, null)]
    [InlineData(0.02, 2.0, 98.0)]
    [InlineData(0.25, 2.0, 6.0)]
    [InlineData(1.0, 2.0, null)]
    public void EstimatesEtaFromElapsedTimeAndCompletedFraction(double fraction, double elapsedSeconds, double? expected)
        => Assert.Equal(expected, MdxSeparator.EstimateEtaSeconds(fraction, elapsedSeconds));

    [Theory]
    [InlineData(2054)]
    [InlineData(5120)]
    [InlineData(6144)]
    [InlineData(7680)]
    public void CenteredHannStftRoundTripsStereoWithoutSeams(int nfft)
    {
        var model = new MdxModelDefinition("test", "Test", new string('a', 64), nfft, nfft / 2 + 1, 64, 1, "Vocals", "stage1");
        var stft = new MdxSpectrogram(model);
        float[] source = new float[stft.SampleCount * 2];
        for (int i = 0; i < stft.SampleCount; i++)
        {
            source[i * 2] = (float)(Math.Sin(i * 0.17) * 0.7);
            source[i * 2 + 1] = (float)(Math.Cos(i * 0.31) * 0.4);
        }
        float[] restored = stft.Inverse(stft.Forward(source, CancellationToken.None, removeLowBins: false), CancellationToken.None);
        Assert.Equal(source.Length, restored.Length);
        for (int i = 0; i < source.Length; i++) Assert.InRange(Math.Abs(source[i] - restored[i]), 0, 0.000002);
    }

    [Theory]
    [InlineData(1024)]
    [InlineData(2054)]
    [InlineData(5120)]
    [InlineData(6144)]
    [InlineData(7680)]
    [InlineData(16384)]
    public void ForwardMatchesIndependentMathNetTransforms(int nfft)
    {
        var model = new MdxModelDefinition("test", "Test", new string('a', 64), nfft, nfft / 2 + 1, 16, 1, "Vocals", "stage1");
        var stft = new MdxSpectrogram(model);
        var random = new Random(41);
        float[] source = Enumerable.Range(0, stft.SampleCount * 2).Select(_ => random.NextSingle() - 0.5f).ToArray();
        float[] spectrum = stft.Forward(source, CancellationToken.None);
        foreach (int frame in new[] { 0, model.DimT / 2, model.DimT - 1 })
        for (int channel = 0; channel < 2; channel++)
        {
            var reference = new Complex[nfft];
            for (int n = 0; n < nfft; n++)
            {
                int sample = Math.Abs(frame * MdxSpectrogram.Hop - nfft / 2 + n);
                if (sample >= stft.SampleCount) sample = 2 * stft.SampleCount - 2 - sample;
                reference[n] = source[sample * 2 + channel] * (0.5 - 0.5 * Math.Cos(2 * Math.PI * n / nfft));
            }
            Fourier.Forward(reference, FourierOptions.AsymmetricScaling);
            for (int bin = 0; bin < model.DimF; bin++)
            {
                int index = (2 * channel * model.DimF + bin) * model.DimT + frame;
                Complex expected = bin < 3 ? Complex.Zero : reference[bin];
                Assert.InRange(Math.Abs(spectrum[index] - (float)expected.Real), 0, 2e-6f);
                Assert.InRange(Math.Abs(spectrum[index + model.DimF * model.DimT] - (float)expected.Imaginary), 0, 2e-6f);
            }
        }
    }

    [Fact]
    public void MixAppliesOneGainAndPreservesStereoAndCancellation()
    {
        string root = Path.Combine(Path.GetTempPath(), "mako-audio-test-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        try
        {
            string source = Path.Combine(root, "input.pcm");
            float[] samples = [0.8f, -0.4f, 0.2f, -0.1f];
            File.WriteAllBytes(source, MemoryMarshal.AsBytes(samples.AsSpan()).ToArray());
            string target = Path.Combine(root, "output.pcm");
            double gain = AudioExportTools.Mix([(source, 2)], target, CancellationToken.None);
            float[] actual = MemoryMarshal.Cast<byte, float>(File.ReadAllBytes(target)).ToArray();
            Assert.InRange(gain, 0.55, 0.56);
            Assert.InRange(actual[0], 0.89124f, 0.89126f);
            Assert.Equal(actual[0] / -2, actual[1]);
            Assert.Equal(actual[0] / 4, actual[2]);
            using var cancellation = new CancellationTokenSource();
            cancellation.Cancel();
            Assert.Throws<OperationCanceledException>(() => AudioExportTools.Mix([(source, 1)], Path.Combine(root, "cancel.pcm"), cancellation.Token));
        }
        finally { Directory.Delete(root, recursive: true); }
    }
}
