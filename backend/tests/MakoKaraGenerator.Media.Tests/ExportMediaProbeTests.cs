namespace MakoKaraGenerator.Media.Tests;

public sealed class ExportMediaProbeTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WebmAlphaRequiresDecodedPlaneEvenWhenTheContainerClaimsAlpha(bool fullDecode)
    {
        using TemporaryDirectory directory = new();
        var profile = ExportProfile.Get("transparentWebmVp9");
        var probe = new FfmpegMediaProbe(TestMediaToolPaths.Ffprobe);
        foreach (bool withAlpha in new[] { false, true })
        {
            string path = directory.FilePath(withAlpha ? "alpha.webm" : "metadata-only.webm");
            await AudioExportTools.RunAsync(TestMediaToolPaths.Ffmpeg,
                ["-v", "error", "-f", "lavfi", "-i", "color=white@0.5:s=64x64:r=30:d=0.2,format=bgra",
                    "-c:v", "libvpx-vp9", "-pix_fmt", withAlpha ? "yuva420p" : "yuv420p",
                    "-metadata:s:v:0", "alpha_mode=1", path], CancellationToken.None);
            if (!withAlpha)
            {
                await Assert.ThrowsAsync<IOException>(() => probe.ProbeExportAsync(path, TestMediaToolPaths.Ffmpeg, profile, fullDecode));
                continue;
            }
            var result = await probe.ProbeExportAsync(path, TestMediaToolPaths.Ffmpeg, profile, fullDecode);
            var video = Assert.Single(result!.Streams);
            Assert.Equal("yuva420p", video.PixelFormat);
            Assert.True(video.HasAlpha);
            Assert.Equal(6L, video.PacketCount);
            Assert.Equal(fullDecode ? 6L : (long?)null, video.DecodedFrameCount);
            await Assert.ThrowsAsync<IOException>(() => probe.ProbeExportAsync(path, TestMediaToolPaths.Ffmpeg,
                ExportProfile.Get("opaqueWebmVp9"), fullDecode));
        }
    }

    [Fact]
    public async Task FullDecodeRejectsWebmWhenOnlyTheFirstSectionHasAlpha()
    {
        using TemporaryDirectory directory = new();
        foreach (string pixelFormat in new[] { "yuva420p", "yuv420p" })
            await AudioExportTools.RunAsync(TestMediaToolPaths.Ffmpeg,
                ["-v", "error", "-f", "lavfi", "-i", "color=white@0.5:s=64x64:r=30:d=0.2,format=bgra",
                    "-c:v", "libvpx-vp9", "-pix_fmt", pixelFormat, directory.FilePath(pixelFormat + ".webm")], CancellationToken.None);
        string list = directory.FilePath("clips.txt");
        await File.WriteAllTextAsync(list, "file yuva420p.webm\nfile yuv420p.webm\n");
        string path = directory.FilePath("partial.webm");
        await AudioExportTools.RunAsync(TestMediaToolPaths.Ffmpeg,
            ["-v", "error", "-f", "concat", "-i", list, "-c", "copy", path], CancellationToken.None);
        var profile = ExportProfile.Get("transparentWebmVp9");
        var probe = new FfmpegMediaProbe(TestMediaToolPaths.Ffprobe);
        var fast = await probe.ProbeExportAsync(path, TestMediaToolPaths.Ffmpeg, profile, fullDecode: false);
        Assert.Equal(12, fast!.Video!.PacketCount);
        Assert.Null(fast.Video.DecodedFrameCount);
        await Assert.ThrowsAsync<IOException>(() => probe.ProbeExportAsync(path, TestMediaToolPaths.Ffmpeg, profile, fullDecode: true));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task WebmReadsEachOpusTrackDurationIndependentlyAndCountsEffectiveSamples(bool fullDecode)
    {
        using TemporaryDirectory directory = new();
        string path = directory.FilePath("two-tracks.webm");
        await AudioExportTools.RunAsync(TestMediaToolPaths.Ffmpeg,
            ["-v", "error", "-f", "lavfi", "-i", "color=white:s=64x64:r=30:d=1",
                "-f", "lavfi", "-i", "anullsrc=r=48000:d=0.25",
                "-f", "lavfi", "-i", "anullsrc=r=48000:d=0.75",
                "-map", "0:v", "-map", "1:a", "-map", "2:a", "-disposition:a:0", "0", "-disposition:a:1", "default",
                "-c:v", "libvpx-vp9", "-pix_fmt", "yuv420p", "-c:a", "libopus", path], CancellationToken.None);
        var result = await new FfmpegMediaProbe(TestMediaToolPaths.Ffprobe).ProbeExportAsync(
            path, TestMediaToolPaths.Ffmpeg, ExportProfile.Get("opaqueWebmVp9"), fullDecode);
        Assert.False(result!.Video!.HasAlpha);
        var tracks = result.Streams.Where(s => s.IsAudio).ToArray();
        Assert.Equal(2, tracks.Length);
        Assert.False(tracks[0].IsDefault);
        Assert.True(tracks[1].IsDefault);
        for (int i = 0; i < tracks.Length; i++)
        {
            Assert.Equal(48_000, tracks[i].SampleRate);
            long expected = i == 0 ? 250_000 : 750_000;
            Assert.InRange(Math.Abs(tracks[i].DurationUs - expected), 0, fullDecode ? 0 : 20_000);
        }
    }
}
