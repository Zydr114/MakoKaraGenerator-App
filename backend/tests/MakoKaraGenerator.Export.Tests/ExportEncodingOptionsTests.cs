using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Export.Tests;

public sealed class ExportEncodingOptionsTests
{
    [Theory]
    [InlineData(ExportVideoFormat.OpaqueMp4, 21, "-preset", "slow")]
    [InlineData(ExportVideoFormat.OpaqueMp4Hevc, 19, "-preset", "slow")]
    [InlineData(ExportVideoFormat.OpaqueWebmVp9, 63, "-cpu-used", "1")]
    [InlineData(ExportVideoFormat.TransparentWebmVp9, 0, "-cpu-used", "1")]
    public void SoftwareOverridesChooseOneRateControl(ExportVideoFormat format, int quality, string speedFlag, string speed)
    {
        var request = Request(format, new(quality, "slow"));
        var args = FfmpegCommandLine.BuildVideoEncoding(request);
        Assert.Equal(quality.ToString(System.Globalization.CultureInfo.InvariantCulture), Value(args, "-crf"));
        Assert.Equal(speed, Value(args, speedFlag));
        if (format.Profile().VideoCodec == "vp9") Assert.Equal("0", Value(args, "-b:v"));
        else Assert.DoesNotContain("-b:v", args);

        args = FfmpegCommandLine.BuildVideoEncoding(request with { EncodingOptions = new(VideoBitrateKbps: 3500) });
        Assert.DoesNotContain("-crf", args);
        Assert.Equal("3500k", Value(args, "-b:v"));
    }

    [Theory]
    [InlineData(ExportVideoEncoder.Nvenc, "-cq", "-preset", "p3")]
    [InlineData(ExportVideoEncoder.Qsv, "-global_quality", "-preset", "veryfast")]
    [InlineData(ExportVideoEncoder.Vaapi, "-qp", null, null)]
    [InlineData(ExportVideoEncoder.Amf, "-qp_i", "-quality", "speed")]
    public void HardwareMapsQualityAndSpeedIndependentlyOfBitrate(ExportVideoEncoder encoder, string qualityFlag,
        string? speedFlag, string? speed)
    {
        foreach (var format in new[] { ExportVideoFormat.OpaqueMp4, ExportVideoFormat.OpaqueMp4Hevc })
        {
            var options = new ExportEncodingOptions(17, speedFlag is null ? null : "fast");
            var request = Request(format, options) with { VideoEncoder = encoder };
            var args = FfmpegCommandLine.BuildVideoEncoding(request);
            Assert.Equal("17", Value(args, qualityFlag));
            if (encoder == ExportVideoEncoder.Amf) Assert.Equal("17", Value(args, "-qp_p"));
            if (speedFlag is not null) Assert.Equal(speed, Value(args, speedFlag));

            args = FfmpegCommandLine.BuildVideoEncoding(request with
            {
                EncodingOptions = options with { QualityValue = null, VideoBitrateKbps = 5000 },
            });
            Assert.Equal("5000k", Value(args, "-b:v"));
            Assert.DoesNotContain(qualityFlag, args);
            Assert.DoesNotContain("-qp_p", args);
            if (speedFlag is not null) Assert.Equal(speed, Value(args, speedFlag));
        }
    }

    [Theory]
    [InlineData(ExportVideoFormat.OpaqueMp4, "aac")]
    [InlineData(ExportVideoFormat.OpaqueMp4Hevc, "aac")]
    [InlineData(ExportVideoFormat.OpaqueWebmVp9, "libopus")]
    [InlineData(ExportVideoFormat.TransparentWebmVp9, "libopus")]
    public void AudioBitrateForcesReencodingEvenWithCopyableSource(ExportVideoFormat format, string expectedEncoder)
    {
        var request = Request(format, new(AudioBitrateKbps: 160)) with
        {
            AudioPath = "audio.dat", AudioPlan = AudioEncodingPlan.Decide(format.Profile().AudioCodec),
        };
        Assert.True(request.AudioPlan.Copy);
        VerifyAudio(FfmpegCommandLine.BuildVideoEncoding(request));
        if (format.Profile().SupportsZeroCopy)
        {
            var args = FfmpegCommandLine.BuildAudioRemux(request, "video.mp4");
            Assert.Equal("copy", Value(args, "-c:v"));
            VerifyAudio(args);
        }

        void VerifyAudio(IReadOnlyList<string> args)
        {
            Assert.Equal(expectedEncoder, Value(args, "-c:a"));
            Assert.Equal("160k", Value(args, "-b:a"));
            if (expectedEncoder == "libopus") Assert.Equal("48000", Value(args, "-ar"));
        }
    }

    [Fact]
    public async Task InvalidOptionsFailBeforeLaunchingAnEncoder()
    {
        var encoder = new FfmpegMediaEncoder("unreachable");
        VideoEncodingRequest[] invalid =
        [
            Request(ExportVideoFormat.TransparentProRes4444, new(21)),
            Request(ExportVideoFormat.TransparentMovAnimation, new(SpeedPreset: "fast")),
            Request(ExportVideoFormat.OpaqueMp4, new(0)),
            Request(ExportVideoFormat.OpaqueMp4Hevc, new(52)),
            Request(ExportVideoFormat.TransparentWebmVp9, new(64)),
            Request(ExportVideoFormat.OpaqueWebmVp9, new(25, VideoBitrateKbps: 5000)),
            Request(ExportVideoFormat.OpaqueMp4, new(SpeedPreset: "-other")),
            Request(ExportVideoFormat.OpaqueMp4Hevc, new(SpeedPreset: "slow")) with { VideoEncoder = ExportVideoEncoder.Vaapi },
            Request(ExportVideoFormat.OpaqueMp4, new(VideoBitrateKbps: 99)),
            Request(ExportVideoFormat.OpaqueMp4Hevc, new(VideoBitrateKbps: 200_001)),
            Request(ExportVideoFormat.OpaqueMp4, new(AudioBitrateKbps: 160)),
            Request(ExportVideoFormat.OpaqueWebmVp9, new(AudioBitrateKbps: 321)) with { AudioPath = "audio.wav" },
        ];
        foreach (var request in invalid)
            await Assert.ThrowsAsync<ArgumentException>(() => encoder.StartAsync(request));
    }

    [Fact]
    public async Task NativeH264CannotIgnoreVideoOverrides()
    {
        var encoder = new FfmpegMediaEncoder("unreachable");
        ExportEncodingOptions[] overrides = [new(20), new(SpeedPreset: "slow"), new(VideoBitrateKbps: 3000)];
        foreach (var options in overrides)
        {
            var request = Request(ExportVideoFormat.OpaqueMp4, options);
            Assert.Null(await encoder.TryPlanGpuZeroCopyAsync(request with { VideoEncoder = ExportVideoEncoder.Auto }));
        }
    }

    [Theory]
    [InlineData(1_000_000L, 1_065_536L)]
    [InlineData(long.MaxValue - 66_559L, long.MaxValue - 1_023L)]
    [InlineData(long.MaxValue - 65_537L, null)]
    [InlineData(long.MaxValue - 65_536L, null)]
    [InlineData(long.MaxValue, null)]
    public void RemuxSizeMarginCannotOverflow(long maximum, long? expected)
    {
        var request = Request(ExportVideoFormat.OpaqueMp4, new()) with
        {
            AudioPath = "source.wav", MaximumOutputBytes = maximum,
        };
        foreach (var args in new[] { FfmpegCommandLine.BuildAudioRemux(request, "video.mp4"),
                     FfmpegCommandLine.BuildVideoEncoding(request) })
        {
            if (expected is { } limit)
                Assert.Equal(limit.ToString(System.Globalization.CultureInfo.InvariantCulture), Value(args, "-fs"));
            else Assert.DoesNotContain("-fs", args);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task RemuxReleasesFinishedGpuArtifactOnArgumentFailureOrCancellation(bool cancel)
    {
        using var temp = new MakoKaraGenerator.TestSupport.TemporaryDirectory();
        string video = temp.FilePath(".candidate.gpuenc.mp4"), target = temp.FilePath("candidate.mp4");
        await File.WriteAllTextAsync(video, "temporary");
        await File.WriteAllTextAsync(target, "original");
        var request = Request(ExportVideoFormat.OpaqueMp4, new()) with
        {
            AudioPath = "source.wav", OutputPath = target,
            FrameRate = cancel ? FrameRate.Fps30 : default, // 构造 -t 时即失败，尚未启动 FFmpeg。
        };
        var plan = new GpuZeroCopyEncoderPlan(request, "/dev/dri/renderD128", video, 20, null);
        Task Remux() => new FfmpegMediaEncoder("unreachable").FinalizeGpuZeroCopyAsync(
            plan, new(1, 9, 1, 0, 0), "test", new CancellationToken(cancel));
        if (cancel) await Assert.ThrowsAnyAsync<OperationCanceledException>(Remux);
        else await Assert.ThrowsAsync<DivideByZeroException>(Remux);
        Assert.False(File.Exists(video));
        Assert.Equal("original", await File.ReadAllTextAsync(target));
        Assert.Single(Directory.GetFiles(temp.Path));
    }

    private static string Value(IReadOnlyList<string> args, string name)
    {
        int index = Assert.Single(Enumerable.Range(0, args.Count), index => args[index] == name);
        return args[index + 1];
    }

    private static VideoEncodingRequest Request(ExportVideoFormat format, ExportEncodingOptions options) => new()
    {
        Format = format, EncodingOptions = options, OutputPath = "out" + format.DefaultExtension(),
        Width = 320, Height = 180, FrameRate = FrameRate.Fps30, TotalFrames = 1,
    };
}
