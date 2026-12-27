using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Export;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.TestSupport;
using Xunit.Abstractions;

namespace MakoKaraGenerator.Backend.Worker.Tests;

/// <summary>
/// Phase 0 性能基准套件（通过环境变量 MAKO_PERF_BENCH=1 触发，默认跳过不影响日常 CI）。
/// 输出结构化 JSON 至 .local/render-perf-bench/ 与测试日志，同时计算关键帧 SHA-256 用于回归核验。
/// </summary>
[Trait("Category", "PerfBenchmark")]
public sealed class RenderPipelinePerfBenchmarkTests(ITestOutputHelper output)
{
    private static readonly JsonSerializerOptions IndentedJson = new() { WriteIndented = true };
    private static bool IsEnabled => string.Equals(Environment.GetEnvironmentVariable("MAKO_PERF_BENCH"), "1", StringComparison.Ordinal);

    [Fact]
    public async Task RunPhase0PerfBenchmarkSuite()
    {
        if (!IsEnabled) return;

        string backend = Environment.GetEnvironmentVariable("MAKO_PERF_BACKEND")?.Trim().ToLowerInvariant() is { Length: > 0 } value
            ? value
            : "cpu";
        string label = Environment.GetEnvironmentVariable("MAKO_PERF_LABEL")?.Trim() is { Length: > 0 } tag
            ? tag
            : "run";

        var results = new Dictionary<string, object>(StringComparer.Ordinal)
        {
            ["timestampUtc"] = DateTimeOffset.UtcNow.ToString("O"),
            ["label"] = label,
            ["backend"] = backend,
            ["processorCount"] = Environment.ProcessorCount,
            ["os"] = Environment.OSVersion.ToString(),
        };

        results["S1_BasicSolidExport"] = await RunBasicSolidExportAsync(backend);
        results["S2_RichStyledSingleFrames"] = await RunRichStyledFramesAsync(backend);
        results["S3_V2ParticlesPrepareAndRender"] = await RunV2ParticlesBenchAsync(backend);
        results["S4_VideoBackgroundWorkerExport"] = await RunVideoBackgroundWorkerExportAsync(backend);
        results["S5_PreviewShmStreamFrames"] = await RunPreviewShmBenchAsync(backend);

        string json = JsonSerializer.Serialize(results, IndentedJson);
        output.WriteLine(json);

        string repoRoot = FindRepoRoot();
        string outDir = Path.Combine(repoRoot, ".local", "render-perf-bench");
        Directory.CreateDirectory(outDir);
        string outPath = Path.Combine(outDir, $"bench-{label}-{backend}-{DateTimeOffset.UtcNow:yyyyMMddTHHmmssZ}.json");
        await File.WriteAllTextAsync(outPath, json);
        output.WriteLine($"Saved benchmark report: {outPath}");
    }

    private static async Task<object> RunBasicSolidExportAsync(string backend)
    {
        using TemporaryDirectory directory = new();
        var project = CreateMultiLineProject(1920, 1080, FrameRate.Fps60, durationUs: 2_000_000, lineCount: 8, richStyle: false);
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiler = CreateCompiler();
        using var videos = new FfmpegVideoFrameProvider();
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);

        string keyframeHash = await CaptureKeyframeHashAsync(factory, snapshot, 900_000);

        string outputPath = directory.FilePath("s1_basic.mp4");
        var exporter = new VideoExporter(new SkiaRenderPipeline(), new FfmpegMediaProbe(), new FfmpegMediaEncoder(), factory);
        var sw = Stopwatch.StartNew();
        var report = await exporter.ExportAsync(project, new()
        {
            OutputPath = outputPath,
            IncludeAudio = false,
            Quality = ExportQuality.Draft,
            VideoEncoder = ExportVideoEncoder.Software,
        });
        sw.Stop();
        Assert.Equal(120, report.FramesWritten);

        return new
        {
            frames = report.FramesWritten,
            totalMs = Math.Round(sw.Elapsed.TotalMilliseconds, 2),
            effectiveFps = Math.Round(report.FramesWritten / Math.Max(0.001, sw.Elapsed.TotalSeconds), 2),
            keyframeSha256 = keyframeHash,
        };
    }

    private static async Task<object> RunRichStyledFramesAsync(string backend)
    {
        var project = CreateMultiLineProject(1920, 1080, FrameRate.Fps60, durationUs: 3_000_000, lineCount: 10, richStyle: true);
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiler = CreateCompiler();
        using var videos = new FfmpegVideoFrameProvider();
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);

        await using var session = await factory.CreateAsync(snapshot);
        for (int i = 0; i < 2; i++)
        {
            using var warmup = await session.RenderAsync(RenderRequest.At(snapshot, 500_000 + i * 16_667));
        }

        const int frameCount = 30;
        double[] frameMs = new double[frameCount];
        string keyframeHash = "";
        for (int i = 0; i < frameCount; i++)
        {
            long t = 600_000 + i * 16_667;
            var sw = Stopwatch.StartNew();
            using var frame = await session.RenderAsync(RenderRequest.At(snapshot, t));
            sw.Stop();
            frameMs[i] = sw.Elapsed.TotalMilliseconds;
            if (i == 15) keyframeHash = HashPixels(frame.PixelMemory.Span);
        }

        return SummarizeLatencies(frameMs, keyframeHash);
    }

    private static async Task<object> RunV2ParticlesBenchAsync(string backend)
    {
        var package = await EffectPackageStorage.ReadSupportedDirectoryAsync(
            Path.Combine(AppContext.BaseDirectory, "effect-packages-v2", "CursorTrail"));
        var project = CreateMultiLineProject(1920, 1080, FrameRate.Fps60, durationUs: 8_000_000, lineCount: 16, richStyle: false);
        var exportId = EffectPackageDefinition.Read(package).Controllers.Single().Id;
        var paramOverrides = EffectParameterOverrides.Parse("""{"rate":180,"lifeUs":500000,"trailUs":100000,"sizePx":6}""");
        project = project with
        {
            Effects = new([package], [new()
            {
                Id = "cursor-particles",
                Name = "cursor-particles",
                PackageId = package.PackageId,
                Revision = package.Revision,
                ExportId = exportId,
                Seed = 42,
                Parameters = paramOverrides,
            }]),
        };
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiler = CreateCompiler();
        var compiled = await CompiledProjectEffects.CompileAsync(snapshot, compiler, new PackageImageValidator(),
            new PackageShaderValidator(), new PackageImageGraphValidator(), new PackageMaterialValidator(), new PackageSvgValidator());
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));

        var target = RenderTarget.FromComposition(snapshot.Composition);
        var pureFactory = compiled.CreateFactory(() => new SkiaSceneGeometry());
        var loadSw = Stopwatch.StartNew();
        await using var source = await pureFactory.CreateAsync(snapshot);
        loadSw.Stop();

        // Warmup at 5.4s (full 5-second birth window populated: ~900 births in window, ~90 alive, ~810 dead)
        _ = await source.PrepareAsync(5_400_000, OutputMode.Opaque, target);

        const int frameCount = 30;
        double[] prepareMs = new double[frameCount];
        PreparedRenderFrame? keyPrepared = null;
        for (int i = 0; i < frameCount; i++)
        {
            long t = 5_500_000 + i * 16_667;
            var sw = Stopwatch.StartNew();
            var prepared = await source.PrepareAsync(t, OutputMode.Opaque, target);
            sw.Stop();
            prepareMs[i] = sw.Elapsed.TotalMilliseconds;
            if (i == 15) keyPrepared = prepared;
        }

        const int renderCount = 15;
        double[] renderMs = new double[renderCount];
        string keyframeHash = "";
        if (string.Equals(backend, "vulkan", StringComparison.OrdinalIgnoreCase))
        {
            using var videos = new FfmpegVideoFrameProvider();
            var sessionFactory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);
            await using var session = await sessionFactory.CreateAsync(snapshot);
            using (var _ = await session.RenderAsync(RenderRequest.At(snapshot, 5_500_000))) { }

            for (int i = 0; i < renderCount; i++)
            {
                long t = 5_500_000 + i * 16_667;
                var sw = Stopwatch.StartNew();
                using var frame = await session.RenderAsync(RenderRequest.At(snapshot, t));
                sw.Stop();
                renderMs[i] = sw.Elapsed.TotalMilliseconds;
                if (i == 7) keyframeHash = HashPixels(frame.PixelMemory.Span);
            }
        }
        else
        {
            using var pipeline = new SkiaRenderPipeline();
            var warmPrep = await source.PrepareAsync(5_500_000, OutputMode.Opaque, target);
            using (var _ = pipeline.Render(RenderRequest.At(snapshot, 5_500_000) with { PreparedFrame = warmPrep })) { }

            for (int i = 0; i < renderCount; i++)
            {
                long t = 5_500_000 + i * 16_667;
                var sw = Stopwatch.StartNew();
                var prep = await source.PrepareAsync(t, OutputMode.Opaque, target);
                using var frame = pipeline.Render(RenderRequest.At(snapshot, t) with { PreparedFrame = prep });
                sw.Stop();
                renderMs[i] = sw.Elapsed.TotalMilliseconds;
                if (i == 7) keyframeHash = HashPixels(frame.PixelMemory.Span);
            }
        }

        return new
        {
            sessionLoadMs = Math.Round(loadSw.Elapsed.TotalMilliseconds, 2),
            aliveParticlesAtKeyFrame = keyPrepared is null ? 0 : keyPrepared.V2Particles.Length,
            prepare = SummarizeLatencies(prepareMs, ""),
            endToEndRender = SummarizeLatencies(renderMs, keyframeHash),
        };
    }

    private static async Task<object> RunVideoBackgroundWorkerExportAsync(string backend)
    {
        using TemporaryDirectory directory = new();
        string bgVideo = directory.FilePath("bg_1080p60.mp4");
        string audioMp3 = directory.FilePath("audio.mp3");
        await GenerateSyntheticVideoAsync(bgVideo, 1920, 1080, 60, 2);
        await GenerateSyntheticAudioAsync(audioMp3, 2);

        long bgSize = new FileInfo(bgVideo).Length;
        string bgSha = await HashFileAsync(bgVideo);
        long audioSize = new FileInfo(audioMp3).Length;
        string audioSha = await HashFileAsync(audioMp3);

        var baseProject = CreateMultiLineProject(1920, 1080, FrameRate.Fps60, durationUs: 2_000_000, lineCount: 6, richStyle: false);
        var bgMedia = new MediaFileRevision(bgSha, bgSize, "bg_1080p60.mp4");
        var bgSource = BackgroundSource.ForVideo(bgMedia.RelativePath, BackgroundFit.Cover, BackgroundPlaybackMode.Loop) with
        {
            Media = bgMedia,
        };
        var project = baseProject with
        {
            AudioPath = audioMp3,
            AudioMedia = new(audioSha, audioSize, "audio.mp3"),
            Background = bgSource,
        };
        var snapshot = ProjectSnapshot.FromProject(project);
        var grant = new ProjectRuntimeBackgroundGrant(BackgroundKind.Video, bgMedia.RelativePath, bgVideo, bgSha, bgSize,
            "bg_1080p60.mp4", BackgroundFit.Cover, BackgroundPlaybackMode.Loop);
        byte[] runtimeBytes = ProjectRuntimeInputCodec.Encode(snapshot, grant);
        string sourceSha = WorkerProtocol.ComputeSha256(runtimeBytes);

        string keyframeHash;
        using (var rt = await ProjectRuntimeInput.OpenAsync(runtimeBytes, CancellationToken.None, CreateCompiler()))
        {
            await using var session = await rt.CreateFactory(renderBackend: backend, graphPixelChecks: false).CreateAsync(rt.Snapshot);
            using var kf = await session.RenderAsync(RenderRequest.At(rt.Snapshot, 500_000));
            keyframeHash = HashPixels(kf.PixelMemory.Span);
        }

        string candidatePath = directory.FilePath("s4_video_bg_out.mp4");
        var audioGrant = new WorkerExportAudioGrant(audioMp3, audioSize, audioSha, BackendAudioInputProfiles.Mp3);
        var metadata = new WorkerExportMetadata(
            WorkerExportContract.CompressedExecutionProfile, ProjectRuntimeInputCodec.Profile,
            "opaqueMp4", true, candidatePath, audioGrant, TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe,
            Quality: "draft", VideoEncoder: "software");
        Guid taskId = Guid.NewGuid();
        byte[] payload = WorkerExportContract.EncodeInput(taskId, metadata, runtimeBytes);
        var message = new WorkerMessage(
            WorkerExportContract.RequestKind, "bench-req", WorkerProtocol.ComputeSha256(payload), payload,
            sourceSha256: sourceSha, taskId: taskId.ToString("N"), exportFormat: "opaqueMp4", exportIncludeAudio: true);

        var sw = Stopwatch.StartNew();
        var result = await StaticExportTask.ExecuteAsync(message, guards: true, _ => Task.CompletedTask,
            CancellationToken.None, renderBackend: backend);
        sw.Stop();

        var report = WorkerExportContract.DecodeReport(result.Payload,
            new("opaqueMp4", true, 1920, 1080, 60, 1, 120, 2_000_000, audioGrant.AudioProfile, Quality: "draft"));
        Assert.Equal(120, report.FramesWritten);

        return new
        {
            frames = report.FramesWritten,
            totalMs = Math.Round(sw.Elapsed.TotalMilliseconds, 2),
            effectiveFps = Math.Round(report.FramesWritten / Math.Max(0.001, sw.Elapsed.TotalSeconds), 2),
            keyframeSha256 = keyframeHash,
        };
    }

    private static async Task<object> RunPreviewShmBenchAsync(string backend)
    {
        var project = CreateMultiLineProject(1920, 1080, FrameRate.Fps60, durationUs: 3_000_000, lineCount: 8, richStyle: true);
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiler = CreateCompiler();
        using var videos = new FfmpegVideoFrameProvider();
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend,
            enableGpuPreview: true, graphPixelChecks: false, previewTransport: PreviewTransportKind.Shm);
        await using var rawSession = await factory.CreateAsync(snapshot);
        var session = Assert.IsAssignableFrom<IPreviewRenderSession>(rawSession);

        var target = RenderTarget.FromComposition(snapshot.Composition);
        string shmToken = Guid.NewGuid().ToString("N");
        var poolInfo = await session.InitializePreviewOutputAsync(
            target,
            64UL * 1024 * 1024,
            new PreviewOutputOptions(PreviewTransportKind.Shm, PreviewPixelFormat.Bgra8888, 0, null, shmToken),
            CancellationToken.None);

        for (int i = 0; i < 2; i++)
        {
            using var warm = await session.RenderPreviewAsync(RenderRequest.At(snapshot, 500_000 + i * 16_667), CancellationToken.None);
            _ = warm.Lease.ExportForDelivery();
            warm.Lease.ReleaseAfterConsumerCompletion(warm.Lease.Token);
        }

        const int frameCount = 40;
        double[] frameMs = new double[frameCount];
        double[] renderPartMs = new double[frameCount];
        double[] capturePartMs = new double[frameCount];
        for (int i = 0; i < frameCount; i++)
        {
            long t = 600_000 + i * 16_667;
            var sw = Stopwatch.StartNew();
            using var rendered = await session.RenderPreviewAsync(RenderRequest.At(snapshot, t), CancellationToken.None);
            sw.Stop();
            frameMs[i] = sw.Elapsed.TotalMilliseconds;
            renderPartMs[i] = rendered.Timings.RenderDurationUs / 1000.0;
            capturePartMs[i] = rendered.Timings.PortCaptureDurationUs / 1000.0;
            _ = rendered.Lease.ExportForDelivery();
            rendered.Lease.ReleaseAfterConsumerCompletion(rendered.Lease.Token);
        }

        return new
        {
            transport = poolInfo.TransportKind.ToString(),
            backendApi = poolInfo.BackendApi,
            stats = SummarizeLatencies(frameMs, ""),
            renderMeanMs = Math.Round(renderPartMs.Average(), 2),
            captureMeanMs = Math.Round(capturePartMs.Average(), 2),
        };
    }

    private static Project CreateMultiLineProject(int width, int height, FrameRate fps, long durationUs, int lineCount, bool richStyle)
    {
        var lines = new List<LyricLine>(lineCount);
        long slice = durationUs / Math.Max(1, lineCount);
        for (int i = 0; i < lineCount; i++)
        {
            long start = i * slice;
            long end = Math.Min(durationUs, start + slice);
            const int tokenCount = 8;
            long step = Math.Max(1, (end - start) / tokenCount);
            var tokens = new List<LyricToken>(tokenCount);
            string[] words = ["星", "空", "の", "下", "で", "歌", "う", "よ"];
            for (int t = 0; t < tokenCount; t++)
            {
                long ts = start + t * step;
                long te = t == tokenCount - 1 ? end : Math.Min(end, ts + step);
                tokens.Add(LyricToken.Create($"l{i}_t{t}", words[t], new(ts, te), TimingStatus.Edited));
            }
            var line = LyricLine.Create($"line_{i}", string.Concat(words), new(start, end), TimingStatus.Edited, tokens);
            if (richStyle)
            {
                line = line with
                {
                    RubyAnnotations =
                    [
                        RubyAnnotation.Create($"r{i}_0", $"l{i}_t0", "ほし"),
                        RubyAnnotation.Create($"r{i}_1", $"l{i}_t1", "ぞら"),
                        RubyAnnotation.Create($"r{i}_5", $"l{i}_t5", "うた"),
                    ],
                };
            }
            lines.Add(line);
        }

        var style = richStyle
            ? LyricStyle.Default with
            {
                FontFamilyName = "DejaVu Sans",
                FontSizePx = 64,
                SungColor = new RgbaColor(255, 220, 120),
                UnsungColor = new RgbaColor(235, 240, 255),
                Stroke = StrokeSpec.Create(new RgbaColor(20, 30, 60), 4f),
                Shadow = ShadowSpec.Create(new RgbaColor(0, 0, 0), 0.7f, 45d, 6f, 8f),
                Glow = GlowSpec.Create(new RgbaColor(120, 200, 255), 0.85f, 12f, 2f),
            }
            : LyricStyle.Default with
            {
                FontFamilyName = "DejaVu Sans",
                FontSizePx = 56,
                Stroke = StrokeSpec.Create(new RgbaColor(10, 10, 20), 3f),
                Shadow = null,
                Glow = null,
            };

        return Project.Create("PerfBenchmark", Composition.Create(width, height, fps, outputDurationUs: durationUs),
            LyricsDocument.Create(lines), styleOverride: LyricStyleOverride.FromStyle(style));
    }

    private static ScriptCompiler CreateCompiler()
        => new(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));

    private static async Task<string> CaptureKeyframeHashAsync(ProjectRenderSessionFactory factory, ProjectSnapshot snapshot, long timeUs)
    {
        await using var session = await factory.CreateAsync(snapshot);
        using var frame = await session.RenderAsync(RenderRequest.At(snapshot, timeUs));
        return HashPixels(frame.PixelMemory.Span);
    }

    private static string HashPixels(ReadOnlySpan<byte> pixels)
        => Convert.ToHexStringLower(SHA256.HashData(pixels));

    private static async Task<string> HashFileAsync(string path)
    {
        await using var stream = File.OpenRead(path);
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(stream));
    }

    private static object SummarizeLatencies(double[] values, string keyframeHash)
    {
        double[] sorted = [.. values];
        Array.Sort(sorted);
        double mean = sorted.Average();
        double p50 = sorted[sorted.Length / 2];
        double p95 = sorted[Math.Min(sorted.Length - 1, (int)Math.Ceiling(sorted.Length * 0.95) - 1)];
        return new
        {
            samples = values.Length,
            meanMs = Math.Round(mean, 2),
            p50Ms = Math.Round(p50, 2),
            p95Ms = Math.Round(p95, 2),
            minMs = Math.Round(sorted[0], 2),
            maxMs = Math.Round(sorted[^1], 2),
            effectiveFps = Math.Round(1000.0 / Math.Max(0.001, mean), 2),
            keyframeSha256 = keyframeHash,
        };
    }

    private static async Task GenerateSyntheticVideoAsync(string path, int width, int height, int fps, int seconds)
    {
        await RunFfmpegAsync(["-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", $"testsrc2=size={width}x{height}:rate={fps}:duration={seconds}",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path]);
    }

    private static async Task GenerateSyntheticAudioAsync(string path, int seconds)
    {
        await RunFfmpegAsync(["-hide_banner", "-loglevel", "error", "-y",
            "-f", "lavfi", "-i", $"sine=frequency=440:sample_rate=48000:duration={seconds}",
            "-c:a", "libmp3lame", "-b:a", "192k", path]);
    }

    private static async Task RunFfmpegAsync(string[] args)
    {
        var psi = new ProcessStartInfo(TestMediaToolPaths.Ffmpeg) { RedirectStandardError = true };
        foreach (string arg in args) psi.ArgumentList.Add(arg);
        using var process = Process.Start(psi) ?? throw new InvalidOperationException("Failed to start ffmpeg.");
        string stderr = await process.StandardError.ReadToEndAsync();
        await process.WaitForExitAsync();
        Assert.True(process.ExitCode == 0, $"ffmpeg failed ({process.ExitCode}): {stderr}");
    }

    private static string FindRepoRoot()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            if (Directory.Exists(Path.Combine(dir.FullName, ".git"))) return dir.FullName;
            dir = dir.Parent;
        }
        return AppContext.BaseDirectory;
    }
}
