using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering.Skia;

namespace MakoKaraGenerator.Export.Tests;

public sealed class MultiFormatExportTests
{
    [Fact]
    public void EveryPresetHasAnExactStableIdAndMuxer()
    {
        Assert.Equal(ExportProfile.All.Length, Enum.GetValues<ExportVideoFormat>().Length);
        foreach (var profile in ExportProfile.All)
        {
            var format = ExportVideoFormatExtensions.FromId(profile.Id);
            Assert.Same(profile, format.Profile());
            Assert.Equal(profile.Extension, format.DefaultExtension());
            string[] args = [.. FfmpegCommandLine.BuildVideoEncoding(Request(format))];
            Assert.Equal(profile.Muxer, args[Array.LastIndexOf(args, "-f") + 1]);
            Assert.Equal(profile.SoftwareEncoder, args[Array.IndexOf(args, "-c:v") + 1]);
            Assert.Equal(profile.PixelFormat, args[Array.LastIndexOf(args, "-pix_fmt") + 1]);
            Assert.Equal(profile.SupportsFastStart, args.Contains("+faststart"));
            Assert.Equal(profile.SupportsQuality, args.Contains("-crf"));
        }
        Assert.Throws<ArgumentException>(() => ExportVideoFormatExtensions.FromId("OpaqueMp4"));
        Assert.Throws<ArgumentException>(() => ExportVideoFormatExtensions.FromId("1"));
        Assert.Throws<ArgumentOutOfRangeException>(() => ((ExportVideoFormat)100).Profile());
    }

    [Theory]
    [InlineData(ExportVideoEncoder.Nvenc, "hevc_nvenc")]
    [InlineData(ExportVideoEncoder.Qsv, "hevc_qsv")]
    [InlineData(ExportVideoEncoder.Vaapi, "hevc_vaapi")]
    [InlineData(ExportVideoEncoder.Amf, "hevc_amf")]
    public async Task HevcSelectsItsOwnHardwareEncoderAndCannotUseNativeH264(ExportVideoEncoder encoder, string codec)
    {
        var request = Request(ExportVideoFormat.OpaqueMp4Hevc) with { VideoEncoder = encoder };
        var args = FfmpegCommandLine.BuildVideoEncoding(request);
        Assert.Contains(codec, args);
        Assert.Contains("hvc1", args);
        Assert.Contains(codec, HardwareEncoderProbe.BuildProbeArguments(encoder, format: request.Format));
        Assert.Null(await new FfmpegMediaEncoder().TryPlanGpuZeroCopyAsync(request));
    }

    [Theory]
    [InlineData(ExportVideoFormat.OpaqueMp4Hevc, 320, 180, false)]
    [InlineData(ExportVideoFormat.OpaqueWebmVp9, 321, 181, false)]
    [InlineData(ExportVideoFormat.TransparentWebmVp9, 321, 181, false)]
    [InlineData(ExportVideoFormat.TransparentMovAnimation, 321, 181, false)]
    [InlineData(ExportVideoFormat.OpaqueMp4, 320, 180, true)]
    [InlineData(ExportVideoFormat.OpaqueMp4Hevc, 320, 180, true)]
    [InlineData(ExportVideoFormat.TransparentWebmVp9, 321, 181, true)]
    public async Task RealExportPreservesFramePlanAlphaAndAudio(ExportVideoFormat format, int width, int height, bool custom)
    {
        using TemporaryDirectory directory = new();
        var profile = format.Profile();
        var path = directory.FilePath("output" + profile.Extension);
        string audio = directory.FilePath("source.wav");
        WavWriter.Write(audio, new float[4410], 44100);
        var project = Project.Create("Export", Composition.Create(width, height, FrameRate.NtscVideo, outputDurationUs: 200_000),
            LyricsDocument.Create([LyricLine.Create("line", "A", new(0, 200_000), TimingStatus.Edited,
                [LyricToken.Create("token", "A", new(0, 200_000), TimingStatus.Edited)])]), audioPath: audio);
        using SkiaRenderPipeline pipeline = new();
        var probe = new FfmpegMediaProbe();
        var report = await new VideoExporter(pipeline, probe, new FfmpegMediaEncoder()).ExportAsync(project,
            new()
            {
                OutputPath = path, Format = format, NormalizeAudioDuration = true,
                VideoEncoder = custom ? ExportVideoEncoder.Auto : ExportVideoEncoder.Software,
                EncodingOptions = custom ? new(SpeedPreset: "fast", VideoBitrateKbps: 2500, AudioBitrateKbps: 160) : null,
            });
        Assert.True(report.IsVerified);
        Assert.Equal(6, report.FramesWritten);
        Assert.Contains(profile.SoftwareEncoder, report.EncoderSettings, StringComparison.Ordinal);
        if (custom)
        {
            Assert.Contains("2500 kb/s", report.EncoderSettings, StringComparison.Ordinal);
            Assert.Contains(report.Warnings, warning => warning.Contains("160 kb/s", StringComparison.Ordinal));
        }
        Assert.False(report.AudioCopied);
        Assert.Equal(profile.HasAlpha, report.Warnings.Any(w => w.Contains("透明输出已确认", StringComparison.Ordinal)));
        var info = await probe.ProbeExportAsync(path, FfmpegMediaEncoder.DefaultExecutableName, profile, fullDecode: true);
        Assert.NotNull(info?.Video);
        Assert.Equal(profile.VideoCodec, info.Video.CodecName);
        Assert.Equal(width, info.Video.Width);
        Assert.Equal(height, info.Video.Height);
        Assert.Equal(6, info.Video.DecodedFrameCount);
        Assert.Equal(profile.PixelFormat, info.Video.PixelFormat);
        Assert.Equal(profile.HasAlpha, info.Video.HasAlpha);
        Assert.NotNull(info.Audio);
        Assert.Equal(profile.AudioCodec, info.Audio.CodecName);
        Assert.InRange(Math.Abs(info.Audio.DurationUs - 200_200), 0, 50_000);
        if (profile.AudioCodec == "opus") Assert.Equal(48_000, info.Audio.SampleRate);
    }

    private static VideoEncodingRequest Request(ExportVideoFormat format) => new()
    {
        Format = format,
        OutputPath = "out" + format.DefaultExtension(),
        Width = 320, Height = 180, FrameRate = FrameRate.Fps30, TotalFrames = 1,
    };
}
