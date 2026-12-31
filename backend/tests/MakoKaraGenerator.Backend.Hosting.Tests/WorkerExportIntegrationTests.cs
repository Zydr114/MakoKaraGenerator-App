using MakoKaraGenerator.Scripting.Compilation;
using System.Buffers.Binary;
using System.Globalization;
using System.Security.Cryptography;
using CliWrap;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.TestSupport;
using Xunit.Abstractions;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class WorkerExportIntegrationTests(ITestOutputHelper output)
{
    [Theory]
    [InlineData("opaqueMp4", 1, 30, 1, null, false, "draft")]
    [InlineData("transparentProRes4444", 2, 30000, 1001, null, false, "high")]
    [InlineData("opaqueMp4", 1, 30, 1, "mp3", false, "high")]
    [InlineData("opaqueMp4", 2, 30, 1, "mp3", true, "draft")]
    [InlineData("opaqueMp4", 2, 30, 1, "flac", false, "standard")]
    [InlineData("transparentProRes4444", 2, 30000, 1001, "flac", false, "standard")]
    public async Task 独立真实Worker普通或透明短片保实际歌词像素与完整固定来源音轨(string format, int channels, int numerator, int denominator,
        string? compressed, bool variable, string quality)
    {
        using TemporaryDirectory temp = new(); string wav = temp.FilePath("audio.wav");
        await File.WriteAllBytesAsync(wav, Wave(channels, 3));
        string source = wav;
        if (compressed is not null)
        {
            source = temp.FilePath("audio." + compressed);
            List<string> arguments = ["-v", "error", "-i", wav, "-c:a", compressed == "mp3" ? "libmp3lame" : "flac"];
            if (compressed == "mp3") arguments.AddRange(variable ? ["-q:a", "4"] : ["-b:a", "128k"]);
            arguments.Add(source); Assert.Equal(0, (await Cli.Wrap(TestMediaToolPaths.Ffmpeg).WithArguments(arguments).ExecuteAsync()).ExitCode);
        }
        var grant = new BackendExportAudioGrant(source, new FileInfo(source).Length, Convert.ToHexStringLower(SHA256.HashData(await File.ReadAllBytesAsync(source))),
            compressed == "mp3" ? BackendAudioInputProfiles.Mp3 : compressed == "flac" ? BackendAudioInputProfiles.Flac : BackendAudioInputProfiles.Pcm16Wave);
        var snapshot = Snapshot(new(numerator, denominator), audio: true);
        var plan = CompositionFramePlan.Create(2_000_000, snapshot.Composition.FrameRate);
        string candidate = temp.FilePath(format == "opaqueMp4" ? "candidate.mp4" : "candidate.mov");
        var executor = Executor(); var capabilities = await executor.ProbeAsync();
        Assert.True(capabilities.GuardAvailable); Assert.True(format == "opaqueMp4" ? capabilities.OpaqueMp4 : capabilities.TransparentProRes4444);
        List<BackendJobProgressDto> progress = [];
        ExportReportDto report;
        try { report = await executor.ExecuteAsync(snapshot, new(format, true, candidate, grant, quality), new InlineProgress(progress.Add)); }
        catch (RenderSessionFailureException failure) { output.WriteLine($"Real {format} failed code={failure.Code}; stages={string.Join(',', progress.Select(value => value.Stage))}"); throw; }
        Assert.False(report.StrictlyVerified); Assert.True(report.IsVerified);
        Assert.Equal(WorkerExportContract.FastVerificationMode, report.VerificationMode);
        Assert.Equal(quality, report.RequestedQuality); Assert.Equal(quality, report.ActualQuality); Assert.Equal(plan.TotalFrames, report.ExpectedFrames);
        Assert.Null(report.DecodedFrames); Assert.Equal(plan.TotalFrames, report.VerifiedPackets); Assert.Equal(plan.TotalFrames, report.FramesWritten);
        long sourceSamples = await new FfmpegPcmReader(TestMediaToolPaths.Ffmpeg).ReadMonoSamplesAtRateAsync(source, 44100, _ => ValueTask.CompletedTask);
        Assert.Equal((sourceSamples * 1_000_000 / 44100).ToString(CultureInfo.InvariantCulture), report.AudioDurationUs);
        Assert.Equal(0, report.FailedFrames); Assert.Equal(0, report.DroppedFrames); Assert.True(report.AudioIncluded);
        Assert.Contains(report.Warnings, value => value.Contains("尾部已截断", StringComparison.Ordinal));
        Assert.Equal(format != "opaqueMp4", report.HasAlpha); Assert.Equal(new FileInfo(candidate).Length, report.MediaSize);
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(await File.ReadAllBytesAsync(candidate))), report.Sha256);
        Assert.Empty(report.Diagnostics); Assert.DoesNotContain(report.Warnings, value => value.Contains(temp.Path, StringComparison.Ordinal));
        Assert.Equal("prepared", progress[^1].Stage); Assert.DoesNotContain(progress, value => value.Stage == "committing");
        Assert.Equal(plan.TotalFrames, progress[^1].CompletedFrames);
        byte[] actual = await FrameAsync(candidate, 15);
        var factory = new ProjectRenderSessionFactory(new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"), temp.FilePath("unused-cache")),
            new FfmpegVideoFrameProvider());
        await using var session = await factory.CreateAsync(snapshot);
        using var expected = await session.RenderAsync(RenderRequest.At(snapshot, plan.FrameTimeUs(15)) with
        { Quality = RenderQuality.Final, TransparentBackground = format != "opaqueMp4" });
        Assert.Equal(expected.PixelMemory.Length, actual.Length);
        int glyph = 0, matching = 0, transparent = 0, semi = 0;
        ReadOnlyMemory<byte> reference = expected.PixelMemory;
        for (int i = 0; i < actual.Length; i += 4)
        {
            if (format != "opaqueMp4")
            {
                if (actual[i + 3] == 0) transparent++;
                if (actual[i + 3] is > 50 and < 230) semi++;
                if (reference.Span[i + 3] > 50) { glyph++; if (Math.Abs(actual[i + 3] - reference.Span[i + 3]) <= 8) matching++; }
            }
            else if (reference.Span[i + 2] > 100) { glyph++; if (actual[i + 2] > 100) matching++; }
        }
        Assert.True(glyph > 100); Assert.True(matching > glyph * .9, $"Native glyph coverage mismatch {matching}/{glyph}");
        if (format != "opaqueMp4") { Assert.True(transparent > 1000); Assert.True(semi > 100); }
        double energy = 0; long samples = 0;
        long decodedSamples = await new FfmpegPcmReader(TestMediaToolPaths.Ffmpeg).ReadMonoSamplesAtRateAsync(candidate, 44100, data =>
        { foreach (float value in data.Span) energy += value * value; samples += data.Length; return ValueTask.CompletedTask; });
        Assert.Equal(samples, decodedSamples); Assert.True(Math.Sqrt(energy / samples) > .08, "Decoded actual output audio was silent.");
        long expectedSamples = plan.VideoDurationUs * 44100 / 1_000_000;
        Assert.InRange(decodedSamples, expectedSamples - 1024, expectedSamples + 1024);
        Assert.False(Directory.Exists(temp.FilePath("unused-cache")));
        output.WriteLine($"Real {format}: decodedFrames={report.DecodedFrames}, audioSamples={decodedSamples}, glyph={matching}/{glyph}, alpha={report.HasAlpha}, bytes={report.MediaSize}");
    }
    [Theory]
    [InlineData("opaqueMp4Hevc", "hevc", "aac", false, "fullDecode")]
    [InlineData("opaqueWebmVp9", "vp9", "opus", false, "fast")]
    [InlineData("transparentWebmVp9", "vp9", "opus", true, "fast")]
    [InlineData("transparentWebmVp9", "vp9", "opus", true, "fullDecode")]
    [InlineData("transparentMovAnimation", "qtrle", "pcm_s16le", true, "fullDecode")]
    public async Task 真实Worker按已探测预设编码并验证透明度音轨和分数帧率(
        string format, string codec, string audioCodec, bool alpha, string verification)
    {
        using TemporaryDirectory temp = new();
        var executor = Executor();
        var deployment = await executor.ProbeAsync();
        var capability = Assert.Single(deployment.FormatCapabilities!, item => item.Format == format);
        Assert.True(capability.SupportsAudio);
        Assert.Contains("software", capability.VideoEncoders);
        if (codec != "hevc") Assert.Equal(["software"], capability.VideoEncoders);
        var profile = ExportProfile.Get(format);
        var snapshot = Snapshot(new(30000, 1001), audio: true);
        string source = temp.FilePath("short.wav");
        await File.WriteAllBytesAsync(source, Wave(2, 1));
        var grant = new BackendExportAudioGrant(source, new FileInfo(source).Length,
            WorkerProtocol.ComputeSha256(await File.ReadAllBytesAsync(source)));
        string candidate = temp.FilePath("result" + profile.Extension);
        ExportEncodingOptionsDto? options = codec switch
        {
            "hevc" => new(SpeedPreset: "fast", VideoBitrateKbps: 800, AudioBitrateKbps: 128),
            "vp9" => new(18, "fast", AudioBitrateKbps: 160),
            _ => null,
        };
        var report = await executor.ExecuteAsync(snapshot, new(format, true, candidate, grant,
            VideoEncoder: "software", VerificationMode: verification, EncodingOptions: options));
        Assert.Equal(codec, report.VideoCodec);
        Assert.Equal(audioCodec, report.AudioCodec);
        Assert.Equal(profile.PixelFormat, report.PixelFormat);
        Assert.Equal(alpha, report.HasAlpha);
        Assert.Equal(60, report.FramesWritten);
        Assert.Equal(verification == "fullDecode", report.StrictlyVerified);
        Assert.Equal(verification == "fullDecode" ? 60 : (int?)null, report.DecodedFrames);
        Assert.Equal(verification == "fast" ? 60 : (int?)null, report.VerifiedPackets);
        Assert.InRange(long.Parse(report.ActualAudioDurationUs!, CultureInfo.InvariantCulture), 1_952_000, 2_052_000);
        Assert.True(report.IsVerified);
        var pixels = await FrameAsync(candidate, 15, alpha && codec == "vp9");
        Assert.Equal(320 * 180 * 4, pixels.Length);
        if (alpha)
        {
            Assert.Equal(0, pixels[3]);
            Assert.True(Enumerable.Range(0, pixels.Length / 4).Count(index => pixels[index * 4 + 3] is > 50 and < 230) > 100);
        }
        else Assert.Equal(255, pixels[3]);
    }

    [Fact]
    public async Task 显式纯视频不会读取音频声明且取消真实导出后同执行器可再次工作()
    {
        using TemporaryDirectory temp = new(); var executor = Executor();
        var snapshot = Snapshot(FrameRate.Fps60, audio: false) with { Composition = Snapshot(FrameRate.Fps60, false).Composition with
            { CanvasWidth = 1920, CanvasHeight = 1080, OutputDurationUs = 10_000_000 } };
        using CancellationTokenSource cancellation = new(); int completed = 0;
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => executor.ExecuteAsync(snapshot,
            new("opaqueMp4", false, temp.FilePath("canceled.mp4"), null), new InlineProgress(value =>
            { if (value.Stage == "rendering") { completed = value.CompletedFrames; cancellation.Cancel(); } }), cancellation.Token));
        Assert.InRange(completed, 1, 599); Assert.False(File.Exists(temp.FilePath("canceled.mp4")));
        var pure = Snapshot(FrameRate.Fps30, audio: false);
        var report = await executor.ExecuteAsync(pure, new("opaqueMp4", false, temp.FilePath("pure.mp4"), null, VerificationMode: WorkerExportContract.FullDecodeVerificationMode));
        Assert.True(report.StrictlyVerified); Assert.Equal(WorkerExportContract.FullDecodeVerificationMode, report.VerificationMode);
        Assert.Equal(60, report.DecodedFrames); Assert.False(report.AudioIncluded); Assert.Null(report.AudioCodec); Assert.Null(report.ActualAudioDurationUs);
    }
    [Fact]
    public async Task 真实Worker静态导出拒绝仅音轨内容改变的同长WAV且不写候选()
    {
        using TemporaryDirectory temp = new();
        string wav = temp.FilePath("source.wav"), candidate = temp.FilePath("changed.mp4");
        byte[] content = Wave(1, 1);
        var grant = new BackendExportAudioGrant(wav, content.Length, WorkerProtocol.ComputeSha256(content));
        content[^1] ^= 1;
        await File.WriteAllBytesAsync(wav, content);
        var exception = await Assert.ThrowsAsync<RenderSessionFailureException>(() => Executor().ExecuteAsync(
            Snapshot(FrameRate.Fps30, true), new("opaqueMp4", true, candidate, grant)));
        Assert.Equal("WorkerExportAudioMismatch", exception.Code);
        Assert.False(File.Exists(candidate));
    }
    [Fact]
    public async Task 短音轨由真实Worker补静音但音频SHA错配仍必须失败()
    {
        using TemporaryDirectory temp = new(); string wav = temp.FilePath("short.wav"); await File.WriteAllBytesAsync(wav, Wave(1, 1));
        var grant = new BackendExportAudioGrant(wav, new FileInfo(wav).Length, Convert.ToHexStringLower(SHA256.HashData(await File.ReadAllBytesAsync(wav))));
        var report = await Executor().ExecuteAsync(Snapshot(FrameRate.Fps30, true), new("opaqueMp4", true, temp.FilePath("short.mp4"), grant));
        Assert.True(report.IsVerified); Assert.False(report.StrictlyVerified); Assert.Equal("1000000", report.AudioDurationUs); Assert.Null(report.DecodedFrames); Assert.Equal(60, report.VerifiedPackets);
        Assert.InRange(long.Parse(report.ActualAudioDurationUs!, CultureInfo.InvariantCulture), 1_950_000, 2_050_000);
        long count = 0; double tailEnergy = 0;
        await new FfmpegPcmReader(TestMediaToolPaths.Ffmpeg).ReadMonoSamplesAtRateAsync(temp.FilePath("short.mp4"), 44100, samples =>
        {
            foreach (float sample in samples.Span) { if (count >= 55_125) tailEnergy += sample * sample; count++; }
            return ValueTask.CompletedTask;
        });
        Assert.True(count > 80_000); Assert.InRange(tailEnergy / (count - 55_125), 0, .000001);
        var corrupt = grant with { Size = grant.Size + 1 };
        var exception = await Assert.ThrowsAsync<RenderSessionFailureException>(() => Executor().ExecuteAsync(Snapshot(FrameRate.Fps30, true),
            new("opaqueMp4", true, temp.FilePath("changed.mp4"), corrupt)));
        Assert.Equal("WorkerExportAudioMismatch", exception.Code); Assert.False(File.Exists(temp.FilePath("changed.mp4")));
    }
    [Fact]
    public async Task 已验证导出封包隔离可变来源并且只能执行一次()
    {
        using TemporaryDirectory temp = new();
        var snapshot = Snapshot(FrameRate.Fps30, audio: false);
        byte[] source = ProjectSnapshotSourceProfile.Encode(snapshot);
        var worker = Executor();
        var input = new BackendExportExecutionInput("opaqueMp4", false, temp.FilePath("fixed.mp4"), null,
            RuntimeSource: source);
        var prepared = worker.PrepareExecution(snapshot, input);
        source.AsSpan().Clear();
        var report = await prepared.ExecuteAsync(null, null, CancellationToken.None);
        Assert.True(report.IsVerified);
        Assert.Equal(60, report.VerifiedPackets);
        await Assert.ThrowsAsync<InvalidOperationException>(() => prepared.ExecuteAsync(null, null, CancellationToken.None));
    }

    private static WorkerBackendExportExecutor Executor()
    {
        string dll = WorkerBinaryLocator.LocateBackendWorkerDll();
        return new(new WorkerProcessOptions("dotnet", [dll]), TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe,
            exportOptions: new BackendExportOptions { MaxMediaBytes = WorkerExportContract.MaximumMediaBytes });
    }
    private static ProjectSnapshot Snapshot(FrameRate rate, bool audio)
    {
        var lyrics = LyricsDocument.Create([LyricLine.Create("line", "KARAOKE", new(0, 2_000_000), TimingStatus.Edited,
            [LyricToken.Create("token", "KARAOKE", new(0, 2_000_000), TimingStatus.Edited)])]);
        var project = Project.Create("real export", Composition.Create(320, 180, rate, new(20, 40, 130, 255), 2_000_000), lyrics,
            styleOverride: new() { FontFamilyName = "Noto Sans CJK SC", FontSizePx = 30,
                UnsungColor = new(240, 240, 240, 160), SungColor = new(240, 240, 240, 160) },
            audioPath: audio ? "/declarative-source-not-authorized.wav" : "/pure-video-must-not-read.wav");
        return ProjectSnapshot.FromProject(project);
    }
    private static byte[] Wave(int channels, int seconds)
    {
        const int rate = 44100; int length = rate * seconds * channels * 2; byte[] bytes = new byte[44 + length];
        "RIFF"u8.CopyTo(bytes); BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(4, 4), bytes.Length - 8); "WAVEfmt "u8.CopyTo(bytes.AsSpan(8));
        BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(16, 4), 16); BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(20, 2), 1);
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(22, 2), (ushort)channels); BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(24, 4), rate);
        BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(28, 4), rate * channels * 2); BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(32, 2), (ushort)(channels * 2));
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(34, 2), 16); "data"u8.CopyTo(bytes.AsSpan(36)); BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(40, 4), length);
        for (int sample = 0; sample < rate * seconds; sample++) for (int channel = 0; channel < channels; channel++)
            BinaryPrimitives.WriteInt16LittleEndian(bytes.AsSpan(44 + (sample * channels + channel) * 2, 2), (short)(Math.Sin(sample * 2 * Math.PI * 440 / rate) * 10000));
        return bytes;
    }
    private static readonly string[] Vp9AlphaDecoder = ["-c:v", "libvpx-vp9"];
    private static async Task<byte[]> FrameAsync(string path, int index, bool vp9Alpha = false)
    {
        using MemoryStream data = new(); using CancellationTokenSource deadline = new(TimeSpan.FromSeconds(30));
        var result = await Cli.Wrap(TestMediaToolPaths.Ffmpeg).WithArguments(["-v", "error", .. vp9Alpha ? Vp9AlphaDecoder : Array.Empty<string>(), "-i", path, "-vf", $"select=eq(n\\,{index.ToString(CultureInfo.InvariantCulture)})",
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "bgra", "pipe:1"]).WithStandardOutputPipe(PipeTarget.ToStream(data))
            .ExecuteAsync(deadline.Token);
        Assert.Equal(0, result.ExitCode); return data.ToArray();
    }
    private sealed class InlineProgress(Action<BackendJobProgressDto> report) : IProgress<BackendJobProgressDto>
    { public void Report(BackendJobProgressDto value) => report(value); }
}
