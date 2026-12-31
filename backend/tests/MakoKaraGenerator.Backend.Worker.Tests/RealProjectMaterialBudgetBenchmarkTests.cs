using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Export;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.TestSupport;
using Xunit.Abstractions;

namespace MakoKaraGenerator.Backend.Worker.Tests;

/// <summary>
/// 真实工程 RGBA16F 材质表面预算诊断、像素基线采集、逐像素回归核验与全曲 GPU 导出验证。
/// 仅在设置 MAKO_REAL_PROJ_BENCH=1 且本机存在对应工程时执行，默认跳过不影响 CI。
/// </summary>
[Trait("Category", "PerfBenchmark")]
public sealed class RealProjectMaterialBudgetBenchmarkTests(ITestOutputHelper output)
{
    private const string DefaultProjectPath = "/mnt/Data/MkgProjs/滲色血界、月狂ノ獄 - nayuta/滲色血界、月狂ノ獄 - nayuta.mkgproj";
    private static readonly JsonSerializerOptions IndentedJson = new() { WriteIndented = true };
    private static bool IsEnabled => string.Equals(Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_BENCH"), "1", StringComparison.Ordinal);

    [Fact]
    public async Task RunRealProjectMaterialBudgetVerification()
    {
        if (!IsEnabled) return;

        string projectPath = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_PATH") is { Length: > 0 } p ? p : DefaultProjectPath;
        Assert.True(File.Exists(projectPath), $"真实工程不存在：{projectPath}");

        string mode = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_MODE")?.Trim().ToLowerInvariant() ?? "diagnose";
        string backend = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_BACKEND")?.Trim().ToLowerInvariant() ?? "vulkan";
        string refTag = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_REF_TAG")?.Trim() is { Length: > 0 } rt ? rt : "baseline";
        long? overrideBudgetMiB = long.TryParse(Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_BUDGET_MIB"), out long mib) ? mib : null;

        using TemporaryDirectory unpackDir = new();
        ProjectLoadResult loaded = ProjectStore.LoadContainer(projectPath, unpackDir.Path);
        Assert.NotNull(loaded.Project);
        Project baseProject = loaded.Project!;
        long originalBudgetBytes = baseProject.Effects.Budgets.SurfaceMemoryBytes;
        output.WriteLine($"Loaded project: {baseProject.Name}, {baseProject.Composition.CanvasWidth}x{baseProject.Composition.CanvasHeight} @ {baseProject.Composition.FrameRate.Numerator}/{baseProject.Composition.FrameRate.Denominator}, duration={baseProject.Composition.OutputDurationUs / 1_000_000.0:F3}s, originalBudget={originalBudgetBytes / (1024.0 * 1024.0):F1} MiB");

        Project activeProject = overrideBudgetMiB is { } targetMiB
            ? WithSurfaceBudget(baseProject, targetMiB * 1024L * 1024L)
            : baseProject;

        string repoRoot = FindRepoRoot();
        string benchDir = Path.Combine(repoRoot, ".local", "render-perf-bench");
        string refDir = Path.Combine(benchDir, $"real-proj-ref-{refTag}-{backend}");
        Directory.CreateDirectory(benchDir);

        switch (mode)
        {
            case "diagnose":
                await RunDiagnoseAsync(baseProject, backend);
                break;
            case "baseline-ref":
                await RunCaptureReferenceAsync(activeProject, backend, refDir);
                break;
            case "compare-ref":
                await RunCompareReferenceAsync(activeProject, backend, refDir);
                break;
            case "full-export":
                await RunFullExportAsync(activeProject, backend, benchDir, refTag);
                break;
            case "profile-slice":
                await RunProfileSliceAsync(activeProject, backend);
                break;
            case "latency":
                await MeasureFrameLatencyAsync(activeProject, backend);
                break;
            default:
                throw new InvalidOperationException($"Unknown MAKO_REAL_PROJ_MODE: {mode}");
        }
    }

    private async Task RunDiagnoseAsync(Project project, string backend)
    {
        var snapshot512 = ProjectSnapshot.FromProject(project);
        long frame682Us = FrameTimeUs(project, 682);
        output.WriteLine($"Testing frame 682 (timeUs={frame682Us}, {frame682Us / 1_000_000.0:F6}s) on backend={backend} with 512 MiB budget...");

        var compiler = CreateCompiler();
        using var videos = new FfmpegVideoFrameProvider();
        var factory512 = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);
        await using (var session = await factory512.CreateAsync(snapshot512))
        {
            try
            {
                using var frame = await session.RenderAsync(RenderRequest.At(snapshot512, frame682Us));
                var usage = InspectPeakUsage(session);
                output.WriteLine($"512 MiB SUCCEEDED on frame 682! PeakSurfaces={usage.PeakSurfaces}, PeakBytes={usage.PeakBytes} ({usage.PeakBytes / (1024.0 * 1024.0):F2} MiB)");
            }
            catch (Exception ex)
            {
                var usage = InspectPeakUsage(session);
                output.WriteLine($"512 MiB FAILED on frame 682: {ex.GetType().Name}: {ex.Message}");
                if (ex.InnerException is not null)
                    output.WriteLine($"  Inner: {ex.InnerException.GetType().Name}: {ex.InnerException.Message}");
                output.WriteLine($"  PeakSurfaces={usage.PeakSurfaces}, PeakBytes={usage.PeakBytes} ({usage.PeakBytes / (1024.0 * 1024.0):F2} MiB)");
            }
        }

        // Now run with 2048 MiB and inspect ObjectRenderPlan details on frame 682
        var relaxed = WithSurfaceBudget(project, 2048L * 1024L * 1024L);
        var snapshotRelaxed = ProjectSnapshot.FromProject(relaxed);
        var factoryRelaxed = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);
        await using (var session = await factoryRelaxed.CreateAsync(snapshotRelaxed))
        {
            var plans = new List<SkiaRenderPipeline.ObjectRenderPlan>();
            AttachPlanHook(session, plans.Add);
            var sw = Stopwatch.StartNew();
            using var frame = await session.RenderAsync(RenderRequest.At(snapshotRelaxed, frame682Us));
            sw.Stop();
            var usage = InspectPeakUsage(session);
            output.WriteLine($"2048 MiB frame 682: {sw.Elapsed.TotalMilliseconds:F2} ms, PeakSurfaces={usage.PeakSurfaces}, PeakBytes={usage.PeakBytes} ({usage.PeakBytes / (1024.0 * 1024.0):F2} MiB), sha256={HashPixels(frame.PixelMemory.Span)}");
            output.WriteLine($"ObjectRenderPlans count: {plans.Count}");
            foreach (var plan in plans)
            {
                int matSteps = plan.Parts.Count(p => p.Kind == SkiaRenderPipeline.ObjectPartKind.Material);
                int origSteps = plan.Parts.Count(p => p.Kind == SkiaRenderPipeline.ObjectPartKind.Original);
                int emptySteps = plan.Parts.Count(p => p.Kind == SkiaRenderPipeline.ObjectPartKind.KnownEmpty);
                output.WriteLine($"  Plan target={plan.Target}: WorkBounds=({plan.WorkBounds.Left:F1},{plan.WorkBounds.Top:F1},{plan.WorkBounds.Right:F1},{plan.WorkBounds.Bottom:F1}) [{plan.WorkBounds.Width:F0}x{plan.WorkBounds.Height:F0}], " +
                    $"TargetRegion={(plan.TargetRegion is { } tr ? $"({tr.Left:F1},{tr.Top:F1},{tr.Right:F1},{tr.Bottom:F1}) [{tr.Width:F0}x{tr.Height:F0}]" : "null")}, " +
                    $"TokenTargets={plan.TokenTargets.Length}, Graphs={plan.Graphs.Length}, Materials={plan.Materials.Length}, Parts={plan.Parts.Length} (mat={matSteps}, orig={origSteps}, empty={emptySteps}), ClosedExport={plan.ClosedExport}");
                foreach (var g in plan.Graphs.Take(6))
                    output.WriteLine($"    Graph: target={g.Binding.Binding.Target}, id={g.Program.Graph.Plan.Definition.Id}, targetBounds=[{g.TargetBounds.Width:F0}x{g.TargetBounds.Height:F0}]");
                foreach (var m in plan.Parts.Where(p => p.Kind == SkiaRenderPipeline.ObjectPartKind.Material).Take(8))
                    output.WriteLine($"    MatStep: member={m.Member}, part={m.Part}, sung={m.Sung}, graph={m.MaterialProgram?.Graph.Plan.Definition.Id}, mode={m.MaterialProgram?.Package.GetMaterialDefinition(m.Material!.Material.Handle).CoverageMode}");
            }
        }
    }

    private async Task RunCaptureReferenceAsync(Project project, string backend, string refDir)
    {
        Directory.CreateDirectory(refDir);
        var snapshot = ProjectSnapshot.FromProject(project);
        int[] frames = SelectKeyframes(project);
        var compiler = CreateCompiler();
        using var videos = new FfmpegVideoFrameProvider();
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);

        var records = new List<KeyframeRefRecord>();
        await using var session = await factory.CreateAsync(snapshot);
        long globalPeakBytes = 0;
        int globalPeakSurfaces = 0;

        foreach (int frameIndex in frames)
        {
            long timeUs = FrameTimeUs(project, frameIndex);
            var sw = Stopwatch.StartNew();
            using var frame = await session.RenderAsync(RenderRequest.At(snapshot, timeUs));
            sw.Stop();
            var usage = InspectPeakUsage(session);
            globalPeakBytes = Math.Max(globalPeakBytes, usage.PeakBytes);
            globalPeakSurfaces = Math.Max(globalPeakSurfaces, usage.PeakSurfaces);
            byte[] bytes = frame.PixelMemory.ToArray();
            string sha = HashPixels(bytes);
            string binFile = $"frame_{frameIndex:D5}.bin";
            await File.WriteAllBytesAsync(Path.Combine(refDir, binFile), bytes);
            records.Add(new KeyframeRefRecord(frameIndex, timeUs, frame.Width, frame.Height, sha, binFile,
                Math.Round(sw.Elapsed.TotalMilliseconds, 2), usage.PeakSurfaces, usage.PeakBytes));
            output.WriteLine($"[REF] frame={frameIndex:D5} t={timeUs / 1_000_000.0:F3}s {sw.Elapsed.TotalMilliseconds:F2}ms peak={usage.PeakBytes / (1024.0 * 1024.0):F2} MiB ({usage.PeakSurfaces} surf) sha={sha[..16]}");
        }

        var manifest = new ReferenceManifest(
            DateTimeOffset.UtcNow.ToString("O"),
            backend,
            project.Effects.Budgets.SurfaceMemoryBytes,
            globalPeakSurfaces,
            globalPeakBytes,
            records);
        await File.WriteAllTextAsync(Path.Combine(refDir, "manifest.json"), JsonSerializer.Serialize(manifest, IndentedJson));
        output.WriteLine($"Saved {records.Count} reference keyframes to {refDir}. Global peak={globalPeakBytes / (1024.0 * 1024.0):F2} MiB ({globalPeakSurfaces} surf).");
    }

    private async Task RunCompareReferenceAsync(Project project, string backend, string refDir)
    {
        string manifestPath = Path.Combine(refDir, "manifest.json");
        Assert.True(File.Exists(manifestPath), $"缺少对照基线：{manifestPath}");
        var manifest = JsonSerializer.Deserialize<ReferenceManifest>(await File.ReadAllTextAsync(manifestPath))!;

        var snapshot = ProjectSnapshot.FromProject(project);
        var compiler = CreateCompiler();
        using var videos = new FfmpegVideoFrameProvider();
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);

        int exactMatchCount = 0;
        int diffFrameCount = 0;
        int maxDeltaOverall = 0;
        long totalChangedPixels = 0;
        long globalPeakBytes = 0;
        int globalPeakSurfaces = 0;
        double totalRefMs = 0, totalNewMs = 0;

        await using var session = await factory.CreateAsync(snapshot);
        foreach (var rec in manifest.Frames)
        {
            var sw = Stopwatch.StartNew();
            using var frame = await session.RenderAsync(RenderRequest.At(snapshot, rec.TimeUs));
            sw.Stop();
            var usage = InspectPeakUsage(session);
            globalPeakBytes = Math.Max(globalPeakBytes, usage.PeakBytes);
            globalPeakSurfaces = Math.Max(globalPeakSurfaces, usage.PeakSurfaces);
            totalRefMs += rec.RenderMs;
            totalNewMs += sw.Elapsed.TotalMilliseconds;

            byte[] actual = frame.PixelMemory.ToArray();
            string actualSha = HashPixels(actual);
            if (actualSha == rec.Sha256)
            {
                exactMatchCount++;
                output.WriteLine($"[EXACT] frame={rec.FrameIndex:D5} t={rec.TimeUs / 1_000_000.0:F3}s {rec.RenderMs:F1}->{sw.Elapsed.TotalMilliseconds:F1}ms peak={usage.PeakBytes / (1024.0 * 1024.0):F2} MiB");
                continue;
            }

            byte[] expected = await File.ReadAllBytesAsync(Path.Combine(refDir, rec.BinFile));
            var (maxDelta, changedPixels, firstDiffX, firstDiffY, expPx, actPx) = DiffPixels(expected, actual, frame.Width);
            diffFrameCount++;
            maxDeltaOverall = Math.Max(maxDeltaOverall, maxDelta);
            totalChangedPixels += changedPixels;
            output.WriteLine($"[DIFF!] frame={rec.FrameIndex:D5} t={rec.TimeUs / 1_000_000.0:F3}s maxDelta={maxDelta} changedPixels={changedPixels} first=({firstDiffX},{firstDiffY}) exp={expPx} act={actPx} peak={usage.PeakBytes / (1024.0 * 1024.0):F2} MiB");
        }

        output.WriteLine($"SUMMARY: exact={exactMatchCount}/{manifest.Frames.Count}, diffFrames={diffFrameCount}, maxDelta={maxDeltaOverall}, totalChangedPixels={totalChangedPixels}");
        output.WriteLine($"PEAK: ref={manifest.GlobalPeakBytes / (1024.0 * 1024.0):F2} MiB ({manifest.GlobalPeakSurfaces} surf) -> new={globalPeakBytes / (1024.0 * 1024.0):F2} MiB ({globalPeakSurfaces} surf)");
        output.WriteLine($"TIME: refSum={totalRefMs:F1}ms -> newSum={totalNewMs:F1}ms");

        Assert.Equal(0, diffFrameCount);
    }

    private async Task RunFullExportAsync(Project project, string backend, string benchDir, string label)
    {
        using TemporaryDirectory outDir = new();
        string outputPath = outDir.FilePath("full_export.mp4");
        var compiler = CreateCompiler();
        using var videos = new FfmpegVideoFrameProvider();

        // Track peak surface budget across all created export lanes via wrapped factory
        var innerFactory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);
        var peakTracker = new TrackingRenderSessionFactory(innerFactory);
        var exporter = new VideoExporter(new SkiaRenderPipeline(), new FfmpegMediaProbe(), new FfmpegMediaEncoder(), peakTracker);

        var sw = Stopwatch.StartNew();
        var report = await exporter.ExportAsync(project, new()
        {
            OutputPath = outputPath,
            IncludeAudio = true,
            Quality = ExportQuality.Standard,
            VideoEncoder = ExportVideoEncoder.Auto,
        });
        sw.Stop();

        var peak = peakTracker.GetPeakUsage();
        double fps = report.FramesWritten / Math.Max(0.001, sw.Elapsed.TotalSeconds);
        var summary = new
        {
            timestampUtc = DateTimeOffset.UtcNow.ToString("O"),
            label,
            backend,
            budgetMiB = Math.Round(project.Effects.Budgets.SurfaceMemoryBytes / (1024.0 * 1024.0), 2),
            framesWritten = report.FramesWritten,
            elapsedSeconds = Math.Round(sw.Elapsed.TotalSeconds, 2),
            elapsedMs = Math.Round(sw.Elapsed.TotalMilliseconds, 2),
            effectiveFps = Math.Round(fps, 2),
            videoCodec = report.VideoCodecName,
            audioCodec = report.AudioCodecName,
            encoderSettings = report.EncoderSettings,
            failedFrames = report.FailedFrames,
            outputBytes = new FileInfo(outputPath).Length,
            peakSurfaces = peak.PeakSurfaces,
            peakBytes = peak.PeakBytes,
            peakMiB = Math.Round(peak.PeakBytes / (1024.0 * 1024.0), 2),
        };
        string json = JsonSerializer.Serialize(summary, IndentedJson);
        output.WriteLine(json);
        string outJson = Path.Combine(benchDir, $"real-proj-export-{label}-{backend}-{DateTimeOffset.UtcNow:yyyyMMddTHHmmssZ}.json");
        await File.WriteAllTextAsync(outJson, json);
        output.WriteLine($"Saved full export report: {outJson}");
    }

    // Single-lane final-quality BGRA including effects, real background and synchronous readback.
    // Keep hashes and logging outside the measured calls. Use the exporter's integer timestamps.
    private async Task MeasureFrameLatencyAsync(Project project, string backend)
    {
        var composition = project.Composition;
        long startUs = long.TryParse(Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_START_US"), out long t)
            ? t : project.Lyrics.Lines.First(line => line.Time.HasValue).Time!.Value.StartUs;
        int count = int.TryParse(Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_FRAMES"), out int n) ? n : 90;
        Assert.InRange(count, 3, 10000);
        bool hashAll = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_HASH_ALL") == "1";
        bool skipJumps = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_SKIP_JUMPS") == "1";
        int start = UsToFrame(project, startUs);
        long At(int index) => index * 1_000_000L * composition.FrameRate.Denominator / composition.FrameRate.Numerator;
        Assert.InRange(At(start + count + 4), 0, composition.OutputDurationUs!.Value);
        var snapshot = ProjectSnapshot.FromProject(project);
        if (snapshot.Background.HasMedia) Assert.True(File.Exists(snapshot.Background.Path), "Missing background file");
        using var videos = new FfmpegVideoFrameProvider();
        var factory = new ProjectRenderSessionFactory(CreateCompiler(), videos, renderBackend: backend, graphPixelChecks: false);
        var sw = Stopwatch.StartNew();
        await using var session = await factory.CreateAsync(snapshot);
        double open = sw.Elapsed.TotalMilliseconds;
        List<string> hashes = [];
        async Task<double> Measure(long timeUs, bool hash)
        {
            var request = RenderRequest.At(snapshot, timeUs) with { Quality = RenderQuality.Final };
            sw.Restart();
            using var frame = await session.RenderAsync(request);
            sw.Stop();
            Assert.Equal(timeUs, frame.TimeUs);
            Assert.Equal(PixelFormat.Bgra8888Premultiplied, frame.Format);
            if (hash) hashes.Add(HashPixels(frame.PixelMemory.Span));
            return sw.Elapsed.TotalMilliseconds;
        }

        double first = await Measure(At(start), true);
        for (int i = 1; i <= 4; i++) await Measure(At(start + i), hashAll);
        var events = new System.Collections.Concurrent.ConcurrentQueue<string>();
        PerformanceTelemetry.Configure(events.Enqueue, detailEvery: 1, maxEventsPerSecond: 100);
        var frames = new double[count];
        try
        {
            for (int i = 0; i < count; i++)
                frames[i] = await Measure(At(start + i + 5), hashAll || i == 0 || i == count / 2 || i == count - 1);
        }
        finally { await PerformanceTelemetry.ShutdownAsync(); }

        // Non-monotonic jumps force decoder seeks and script state restoration.
        int[] percentages = [17, 72, 36, 63, 5, 89, 23, 54, 42, 81, 13, 66];
        var jumps = new double[skipJumps ? 0 : percentages.Length];
        for (int i = 0; i < jumps.Length; i++)
            jumps[i] = await Measure(composition.OutputDurationUs.Value * percentages[i] / 100, true);

        static object Stats(double[] times)
        {
            var ordered = times.Order().ToArray();
            return new { count = times.Length, mean = times.Average(), p50 = ordered[(times.Length - 1) / 2],
                p95 = ordered[(int)Math.Ceiling(times.Length * .95) - 1], fps = 1000 / times.Average() };
        }
        output.WriteLine("Summary " + JsonSerializer.Serialize(new
        {
            backend, start, open, first, hashAll, frames = Stats(frames), jumps = skipJumps ? null : Stats(jumps),
        }));
        output.WriteLine("Hashes " + JsonSerializer.Serialize(hashes));
        var samples = events.Where(line => line.StartsWith(PerformanceTelemetry.Prefix, StringComparison.Ordinal))
            .Select(line => JsonSerializer.Deserialize<PerformanceEvent>(line[PerformanceTelemetry.Prefix.Length..])!)
            .Where(e => e.Kind == "frame").ToArray();
        Assert.NotEmpty(samples);
        output.WriteLine("Timing " + JsonSerializer.Serialize(new
        {
            samples = samples.Length, prepare = samples.Average(e => e.PrepareMs), script = samples.Average(e => e.ScriptMs),
            acquire = samples.Average(e => e.BackgroundAcquireMs), copy = samples.Average(e => e.BackgroundCopyMs),
            draw = samples.Average(e => e.DrawMs), material = samples.Average(e => e.MaterialMs),
            graph = samples.Average(e => e.GraphMs), readback = samples.Average(e => e.ReadbackMs),
            allocatedBytes = samples.Average(e => e.ProcessAllocatedBytes),
        }));
    }

    private async Task RunProfileSliceAsync(Project project, string backend)
    {
        var compiler = CreateCompiler();
        using var videos = new FfmpegVideoFrameProvider();
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);

        // 1. 采集 60 帧有字幕片段的 PerformanceTelemetry 拆解（零拷贝 vs 普通导出）
        var events = new List<string>();
        PerformanceTelemetry.Configure(line => { lock (events) events.Add(line); }, detailEvery: 1, intervalSeconds: 10, maxEventsPerSecond: 100);
        try
        {
            var snapshot = ProjectSnapshot.FromProject(project);
            int lyricStartFrame = 620;
            // 自动找第一条歌词行中段，确保对任意真实工程都命中有字幕窗口
            var firstLine = project.Lyrics.Lines.FirstOrDefault(l => l.Time is { } t && t.EndUs > t.StartUs);
            if (firstLine?.Time is { } range)
                lyricStartFrame = UsToFrame(project, range.StartUs + (range.EndUs - range.StartUs) / 4);

            await using var session = await factory.CreateParallelAsync(snapshot, 8);
            bool supportsZeroCopy = (session as IGpuZeroCopyExportRenderSession)?.SupportsGpuZeroCopyExport == true;
            output.WriteLine($"Session created: lanes={(session as IRenderSessionDiagnostics)?.RenderLaneCount}, maxConc={(session as IConcurrentRenderFrameSession)?.MaxConcurrency}, supportsZeroCopy={supportsZeroCopy}, lyricStartFrame={lyricStartFrame}");

            // 热身 3 帧
            for (int i = 0; i < 3; i++)
            {
                using var warm = await session.RenderAsync(RenderRequest.At(snapshot, FrameTimeUs(project, lyricStartFrame + i)) with { Quality = RenderQuality.Final });
            }

            // 测无字幕 60 帧（帧 0..59）
            var swNoLyric = Stopwatch.StartNew();
            for (int i = 0; i < 60; i++)
            {
                using var f = await session.RenderAsync(RenderRequest.At(snapshot, FrameTimeUs(project, i)) with { Quality = RenderQuality.Final, OutputFormat = PixelFormat.Nv12 });
            }
            swNoLyric.Stop();
            output.WriteLine($"Single-session NV12 RenderAsync NO-LYRIC 60f: {swNoLyric.Elapsed.TotalMilliseconds:F1}ms ({60.0 / swNoLyric.Elapsed.TotalSeconds:F1} fps)");

            // 测有字幕 60 帧（串行 RenderAsync）
            lock (events) events.Clear();
            var swLyric = Stopwatch.StartNew();
            for (int i = 0; i < 60; i++)
            {
                using var f = await session.RenderAsync(RenderRequest.At(snapshot, FrameTimeUs(project, lyricStartFrame + i)) with { Quality = RenderQuality.Final, OutputFormat = PixelFormat.Nv12 });
            }
            swLyric.Stop();
            output.WriteLine($"Single-session NV12 RenderAsync WITH-LYRIC 60f: {swLyric.Elapsed.TotalMilliseconds:F1}ms ({60.0 / swLyric.Elapsed.TotalSeconds:F1} fps)");

            // 测有字幕 60 帧（零拷贝通道）
            if (session is IGpuZeroCopyExportRenderSession { SupportsGpuZeroCopyExport: true } zc)
            {
                using TemporaryDirectory td = new();
                string mp4 = td.FilePath("zc_slice.mp4");
                var cfg = new GpuZeroCopyExportConfig(mp4, project.Composition.CanvasWidth, project.Composition.CanvasHeight,
                    project.Composition.FrameRate.Numerator, project.Composition.FrameRate.Denominator, 20, "/dev/dri/renderD128");
                await using var ch = await zc.TryOpenGpuZeroCopyExportAsync(cfg);
                if (ch is not null)
                {
                    var swZc = Stopwatch.StartNew();
                    var q = new Queue<Task<GpuZeroCopyFrameResult>>();
                    int next = 0;
                    for (int i = 0; i < 60; i++)
                    {
                        while (next < 60 && q.Count < ch.MaxConcurrency)
                        {
                            long t = FrameTimeUs(project, lyricStartFrame + next);
                            q.Enqueue(await ch.BeginRenderAndSubmitAsync(RenderRequest.At(snapshot, t) with { Quality = RenderQuality.Final }, next, false));
                            next++;
                        }
                        using var r = await q.Dequeue();
                    }
                    var stats = await ch.FinishAsync();
                    swZc.Stop();
                    output.WriteLine($"ZeroCopy WITH-LYRIC 60f: {swZc.Elapsed.TotalMilliseconds:F1}ms ({60.0 / swZc.Elapsed.TotalSeconds:F1} fps), gpuCopies={stats.GpuCopies}, repeated={stats.FramesRepeated}, cpuReadbacks={stats.CpuReadbacks}");
                }
                else
                {
                    output.WriteLine("ZeroCopy TryOpenGpuZeroCopyExportAsync returned NULL!");
                }
            }
        }
        finally
        {
            await PerformanceTelemetry.ShutdownAsync();
        }

        // 汇总有字幕帧的 PerformanceTelemetry 字段均值
        var parsed = new List<PerformanceEvent>();
        foreach (string line in events)
        {
            int idx = line.IndexOf('{');
            if (idx < 0) continue;
            var ev = JsonSerializer.Deserialize<PerformanceEvent>(line[idx..]);
            if (ev is { Kind: "frame" }) parsed.Add(ev);
        }
        if (parsed.Count > 0)
        {
            output.WriteLine($"Telemetry ({parsed.Count} lyric frames) avg ms: Wall={parsed.Average(e => e.WallMs):F2} | Prepare={parsed.Average(e => e.PrepareMs):F2} | Script={parsed.Average(e => e.ScriptMs):F2} | Graph={parsed.Average(e => e.GraphMs):F2} | Material={parsed.Average(e => e.MaterialMs):F2} | Particle={parsed.Average(e => e.ParticleMs):F2} | Raster={parsed.Average(e => e.RasterMs):F2} | Draw={parsed.Average(e => e.DrawMs):F2} | Readback={parsed.Average(e => e.ReadbackMs):F2} | GpuSubmit={parsed.Average(e => e.GpuSubmitMs):F2} | BgAcq={parsed.Average(e => e.BackgroundAcquireMs):F2} | BgCopy={parsed.Average(e => e.BackgroundCopyMs):F2} | SurfReads={parsed.Average(e => e.SurfaceReads):F1} | ImgReads={parsed.Average(e => e.ImageReads):F1}");
        }
    }

    private static Project WithSurfaceBudget(Project project, long bytes)
        => project with
        {
            Effects = new ProjectEffects(project.Effects.Packages, project.Effects.Instances,
                project.Effects.Budgets with { SurfaceMemoryBytes = bytes }),
        };

    private static int[] SelectKeyframes(Project project)
    {
        long durationUs = project.Composition.OutputDurationUs ?? 300_000_000L;
        int totalFrames = (int)Math.Floor(durationUs * (double)project.Composition.FrameRate.Numerator / (1_000_000.0 * project.Composition.FrameRate.Denominator));
        var set = new SortedSet<int>();
        // Dense window around failing frame 682
        for (int f = 674; f <= 694; f++) set.Add(f);
        // Sample lyric lines (start, 25%, 50%, 75%, near-end) across the whole song
        var lines = project.Lyrics.Lines;
        int stride = Math.Max(1, lines.Length / 15);
        for (int i = 0; i < lines.Length; i += stride)
        {
            var line = lines[i];
            if (line.Time is not { } range || range.EndUs <= range.StartUs) continue;
            long mid = range.StartUs + (range.EndUs - range.StartUs) / 2;
            long q1 = range.StartUs + (range.EndUs - range.StartUs) / 4;
            long q3 = range.StartUs + (range.EndUs - range.StartUs) * 3 / 4;
            set.Add(ClampFrame(UsToFrame(project, q1), totalFrames));
            set.Add(ClampFrame(UsToFrame(project, mid), totalFrames));
            set.Add(ClampFrame(UsToFrame(project, q3), totalFrames));
        }
        return [.. set];
    }

    private static int ClampFrame(int f, int total) => Math.Clamp(f, 0, Math.Max(0, total - 1));
    private static int UsToFrame(Project project, long us)
        => (int)Math.Round(us * (double)project.Composition.FrameRate.Numerator / (1_000_000.0 * project.Composition.FrameRate.Denominator));
    private static long FrameTimeUs(Project project, int frameIndex)
        => (long)Math.Round(frameIndex * 1_000_000.0 * project.Composition.FrameRate.Denominator / project.Composition.FrameRate.Numerator);

    private static (int MaxDelta, long ChangedPixels, int FirstX, int FirstY, string ExpPx, string ActPx) DiffPixels(byte[] expected, byte[] actual, int width)
    {
        Assert.Equal(expected.Length, actual.Length);
        int maxDelta = 0;
        long changed = 0;
        int firstX = -1, firstY = -1;
        string expPx = "", actPx = "";
        for (int i = 0; i < expected.Length; i += 4)
        {
            int d0 = Math.Abs(expected[i] - actual[i]);
            int d1 = Math.Abs(expected[i + 1] - actual[i + 1]);
            int d2 = Math.Abs(expected[i + 2] - actual[i + 2]);
            int d3 = Math.Abs(expected[i + 3] - actual[i + 3]);
            int d = Math.Max(Math.Max(d0, d1), Math.Max(d2, d3));
            if (d > 0)
            {
                changed++;
                if (d > maxDelta) maxDelta = d;
                if (firstX < 0)
                {
                    int px = i / 4;
                    firstX = px % width;
                    firstY = px / width;
                    expPx = $"({expected[i]},{expected[i + 1]},{expected[i + 2]},{expected[i + 3]})";
                    actPx = $"({actual[i]},{actual[i + 1]},{actual[i + 2]},{actual[i + 3]})";
                }
            }
        }
        return (maxDelta, changed, firstX, firstY, expPx, actPx);
    }

    private static ImageSurfaceUsage InspectPeakUsage(object session)
    {
        var lanesField = session.GetType().GetFields(BindingFlags.Instance | BindingFlags.NonPublic)
            .FirstOrDefault(f => f.Name.Contains("lanes", StringComparison.OrdinalIgnoreCase) && typeof(System.Collections.IEnumerable).IsAssignableFrom(f.FieldType));
        int peakSurfaces = 0;
        long peakBytes = 0;
        if (lanesField?.GetValue(session) is System.Collections.IEnumerable lanes)
        {
            foreach (var lane in lanes)
            {
                var budgetProp = lane.GetType().GetProperty("Budget", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                if (budgetProp?.GetValue(lane) is ImageSurfaceBudgetSession budget)
                {
                    var u = budget.Usage;
                    peakSurfaces = Math.Max(peakSurfaces, u.PeakSurfaces);
                    peakBytes = Math.Max(peakBytes, u.PeakBytes);
                }
            }
        }
        return new(0, 0, peakSurfaces, peakBytes);
    }

    private static void AttachPlanHook(object session, Action<SkiaRenderPipeline.ObjectRenderPlan> hook)
    {
        var lanesField = session.GetType().GetFields(BindingFlags.Instance | BindingFlags.NonPublic)
            .FirstOrDefault(f => f.Name.Contains("lanes", StringComparison.OrdinalIgnoreCase) && typeof(System.Collections.IEnumerable).IsAssignableFrom(f.FieldType));
        if (lanesField?.GetValue(session) is System.Collections.IEnumerable lanes)
        {
            foreach (var lane in lanes)
            {
                var rendererProp = lane.GetType().GetProperty("Renderer", BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic);
                if (rendererProp?.GetValue(lane) is SkiaRenderPipeline pipeline)
                    pipeline.ObjectPlanBuilt = hook;
            }
        }
    }

    private sealed class TrackingRenderSessionFactory(ProjectRenderSessionFactory inner) : IRenderFrameSessionFactory
    {
        private readonly List<object> _sessions = [];
        private int _peakSurfaces;
        private long _peakBytes;
        private readonly object _gate = new();

        public async ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
        {
            var session = await inner.CreateAsync(snapshot, cancellationToken);
            lock (_gate) _sessions.Add(session);
            return new TrackingSession(session, this);
        }

        internal void RecordFrom(object session)
        {
            var u = InspectPeakUsage(session);
            lock (_gate)
            {
                _peakSurfaces = Math.Max(_peakSurfaces, u.PeakSurfaces);
                _peakBytes = Math.Max(_peakBytes, u.PeakBytes);
            }
        }

        internal ImageSurfaceUsage GetPeakUsage()
        {
            lock (_gate)
            {
                foreach (var s in _sessions)
                {
                    try
                    {
                        var u = InspectPeakUsage(s);
                        _peakSurfaces = Math.Max(_peakSurfaces, u.PeakSurfaces);
                        _peakBytes = Math.Max(_peakBytes, u.PeakBytes);
                    }
                    catch { }
                }
                return new(0, 0, _peakSurfaces, _peakBytes);
            }
        }

        private sealed class TrackingSession(IRenderFrameSession inner, TrackingRenderSessionFactory owner) : IConcurrentRenderFrameSession
        {
            public int MaxConcurrency => inner is IConcurrentRenderFrameSession c ? c.MaxConcurrency : 1;
            public ValueTask<RenderFrame> RenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
                => inner.RenderAsync(request, cancellationToken);
            public ValueTask<Task<RenderFrame>> BeginRenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
                => inner is IConcurrentRenderFrameSession c
                    ? c.BeginRenderAsync(request, cancellationToken)
                    : new ValueTask<Task<RenderFrame>>(inner.RenderAsync(request, cancellationToken).AsTask());
            public async ValueTask DisposeAsync()
            {
                owner.RecordFrom(inner);
                await inner.DisposeAsync();
            }
        }
    }

    private static ScriptCompiler CreateCompiler()
        => new(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));

    private static string HashPixels(ReadOnlySpan<byte> pixels)
        => Convert.ToHexStringLower(SHA256.HashData(pixels));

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

    private sealed record KeyframeRefRecord(int FrameIndex, long TimeUs, int Width, int Height, string Sha256, string BinFile,
        double RenderMs, int PeakSurfaces, long PeakBytes);
    private sealed record ReferenceManifest(string TimestampUtc, string Backend, long BudgetBytes, int GlobalPeakSurfaces, long GlobalPeakBytes,
        List<KeyframeRefRecord> Frames);
}
