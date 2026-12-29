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
