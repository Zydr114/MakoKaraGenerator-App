using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Export;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using Xunit.Abstractions;

namespace MakoKaraGenerator.Backend.Worker.Tests;

/// <summary>真实工程渲染 + 编码。使用原快照和绝对帧号，在独立临时目录输出 MP4。</summary>
[Trait("Category", "PerfBenchmark")]
public sealed class RealProjectExportBenchmarkTests(ITestOutputHelper output)
{
    [Fact]
    public async Task ExportWindowAsync()
    {
        if (Environment.GetEnvironmentVariable("MAKO_EXPORT_BENCH") != "1") return;

        string? path = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_PATH");
        Assert.True(File.Exists(path), $"需要 MAKO_REAL_PROJ_PATH 指向真实工程：{path}");
        string backend = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_BACKEND") ?? "vulkan";
        int first = ReadInt("MAKO_EXPORT_START_FRAME", 0);
        bool full = Environment.GetEnvironmentVariable("MAKO_EXPORT_BENCH_FULL") == "1";
        bool audio = Environment.GetEnvironmentVariable("MAKO_EXPORT_BENCH_AUDIO") == "1";
        Assert.True(first == 0 || !full && !audio, "整曲导出或含音轨的基准必须从第 0 帧开始。");
        int parallelism = ReadInt("MAKO_EXPORT_PARALLELISM", 0);
        bool preview = Environment.GetEnvironmentVariable("MAKO_EXPORT_BENCH_PREVIEW") != "0";
        var encoder = Enum.Parse<ExportVideoEncoder>(Environment.GetEnvironmentVariable("MAKO_EXPORT_ENCODER") ?? "auto", true);

        using TemporaryDirectory unpack = new();
        using TemporaryDirectory temp = new();
        var loaded = ProjectStore.LoadContainer(path, unpack.Path);
        Assert.True(loaded.CanExport, string.Join('\n', loaded.Report.Issues.Select(i => i.Message)));
        var project = loaded.Project!;
        if (project.Background.HasMedia) Assert.True(File.Exists(project.Background.Path));
        var rate = project.Composition.FrameRate;
        var timeline = CompositionFramePlan.Create(project.Composition.OutputDurationUs!.Value, rate);
        int count = full ? timeline.TotalFrames : ReadInt("MAKO_EXPORT_FRAMES", 240);
        if (audio) Assert.True(File.Exists(project.AudioPath), "需要可用的工程音频。");
        Assert.InRange(count, 4, timeline.TotalFrames);
        Assert.InRange(first, 0, timeline.TotalFrames - count);
        long durationUs = checked((long)count * 1_000_000 * rate.Denominator / rate.Numerator);
        var clip = full ? project : project with { Composition = project.Composition with { OutputDurationUs = durationUs } };

        // 绝对路径会选择外部工具通道。只有显式覆盖 FFmpeg 时才偏离实际 Worker 的默认解码路径。
        using var videos = string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("MAKO_BACKEND_FFMPEG_PATH"))
            ? new FfmpegVideoFrameProvider()
            : new FfmpegVideoFrameProvider(TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new WindowFactory(new ProjectRenderSessionFactory(compiler, videos,
            renderBackend: backend, graphPixelChecks: false), ProjectSnapshot.FromProject(project), timeline, first);
        using var pipeline = new SkiaRenderPipeline();
        var probe = new FfmpegMediaProbe(TestMediaToolPaths.Ffprobe);
        var outputEncoder = new MeasuringEncoder(new FfmpegMediaEncoder(TestMediaToolPaths.Ffmpeg),
            Environment.GetEnvironmentVariable("MAKO_EXPORT_BENCH_RAW_HASH") == "1");
        var exporter = new VideoExporter(pipeline, probe, outputEncoder, factory);
        string outputPath = temp.FilePath("window.mp4");
        int previewCount = 0;
        var progress = new ProgressLog();
        long beforeCopies = VulkanNv12Readback.CompletedCopies;
        var timer = Stopwatch.StartNew();
        var report = await exporter.ExportAsync(clip, new()
        {
            OutputPath = outputPath, IncludeAudio = audio, NormalizeAudioDuration = audio, Overwrite = false, VideoEncoder = encoder,
            MaxRenderParallelism = parallelism, RenderQuality = RenderQuality.Final, Quality = ExportQuality.Standard,
            OnPreviewSample = preview ? _ => Interlocked.Increment(ref previewCount) : null,
        }, progress);
        timer.Stop();
        Assert.True(report.IsVerified);
        Assert.Equal(count, report.FramesWritten);
        Assert.Equal(0, report.FailedFrames);
        Assert.Equal(0, report.DroppedFrames);
        if (preview) Assert.True(previewCount > 0);
        if (outputEncoder.Hashes is { } hashes)
        {
            Assert.Equal(count, hashes.Count);
            output.WriteLine("EXPORT_RAW_HASH " + JsonSerializer.Serialize(hashes));
        }
        var file = await probe.ProbeFileAsync(outputPath, countFrames: true, forcedInputFormat: null);
        Assert.Equal(count, file?.Video?.DecodedFrameCount);
        Assert.Equal(audio, file!.HasAudio);
        Assert.Equal(project.Composition.CanvasWidth, file?.Video?.Width);
        Assert.Equal(project.Composition.CanvasHeight, file?.Video?.Height);

        // 跳过最初四分之一。计时至编码器完成封装，避免把队列中尚未写出的帧也计作吞吐。
        var frames = progress.Items.Where(p => p.Stage == ExportStage.Rendering).ToArray();
        var start = frames.First(p => p.FramesWritten >= count / 4);
        var completed = progress.Items.First(p => p.Stage == ExportStage.Verifying);
        var warm = frames.Where(p => p.Elapsed >= start.Elapsed).ToArray();
        output.WriteLine("EXPORT_BENCH " + JsonSerializer.Serialize(new
        {
            project.Name, backend, first, count, full, audio, audioCodec = file!.Audio?.CodecName,
            startUs = timeline.FrameTimeUs(first),
            width = file!.Video!.Width, height = file.Video.Height, fps = rate.Value,
            completed.RenderDeviceName, completed.RenderLanes, completed.ActualVideoEncoder, report.EncoderSettings,
            factory.ZeroCopyOpened, asyncNv12Copies = VulkanNv12Readback.CompletedCopies - beforeCopies,
            pipeFormat = outputEncoder.PipeFormat, pipeWriteMs = outputEncoder.PipeWriteTime?.TotalMilliseconds,
            finishMs = (completed.Elapsed - frames[^1].Elapsed).TotalMilliseconds,
            verifyAndRetireMs = (timer.Elapsed - completed.Elapsed).TotalMilliseconds,
            previewCount, gpuPreviewRequests = factory.PreviewRequests, elapsedMs = timer.Elapsed.TotalMilliseconds,
            firstProgressMs = frames[0].Elapsed.TotalMilliseconds, report.OutputByteSize,
            totalFps = count / timer.Elapsed.TotalSeconds,
            steadyFps = (count - start.FramesWritten) / (completed.Elapsed - start.Elapsed).TotalSeconds,
            cpuPercent = warm.Average(p => p.CpuUtilizationPercent),
            gpuPercent = warm.Average(p => p.GpuUtilizationPercent),
            cpuLoad = Load(warm, p => p.CpuUtilizationPercent),
            gpuLoad = Load(warm, p => p.GpuUtilizationPercent),
        }));
    }

    // 进度通知的间隔随帧率变化。用相邻通知间隔给前一个已知采样加权，缺失值不当作空闲。
    private static object? Load(ExportProgress[] samples, Func<ExportProgress, double?> read)
    {
        double observed = 0, weighted = 0, saturated = 0, peak = 0;
        for (int i = 1; i < samples.Length; i++)
        {
            if (read(samples[i - 1]) is not { } percent) continue;
            double ms = (samples[i].Elapsed - samples[i - 1].Elapsed).TotalMilliseconds;
            if (ms <= 0) continue;
            observed += ms;
            weighted += ms * percent;
            if (percent >= 95) saturated += ms;
            peak = Math.Max(peak, percent);
        }
        return observed > 0 ? new { observedMs = observed, mean = weighted / observed, peak,
            percentOfTimeAtLeast95 = saturated / observed * 100 } : null;
    }

    private static int ReadInt(string variable, int fallback) =>
        Environment.GetEnvironmentVariable(variable) is { Length: > 0 } text
            ? int.Parse(text, CultureInfo.InvariantCulture) : fallback;

    // 保留实际零拷贝协商。仅显式逐帧哈希时走管道，避免为 DMA-BUF 额外读回。
    private sealed class MeasuringEncoder(FfmpegMediaEncoder inner, bool hash) : IMediaEncoder, IGpuZeroCopyEncoderBridge
    {
        internal List<string>? Hashes { get; } = hash ? [] : null;
        internal string? PipeFormat { get; private set; }
        internal TimeSpan? PipeWriteTime { get; private set; }
        public bool SupportsFastPixelFormats => ((IMediaEncoder)inner).SupportsFastPixelFormats;
        public Task<GpuZeroCopyEncoderPlan?> TryPlanGpuZeroCopyAsync(VideoEncodingRequest request, CancellationToken cancellationToken = default)
            => Hashes is null ? inner.TryPlanGpuZeroCopyAsync(request, cancellationToken) : Task.FromResult<GpuZeroCopyEncoderPlan?>(null);
        public Task<VideoEncodingResult> FinalizeGpuZeroCopyAsync(GpuZeroCopyEncoderPlan plan,
            GpuZeroCopyExportStats stats, string hardwareEncoderSettings, CancellationToken cancellationToken = default)
            => inner.FinalizeGpuZeroCopyAsync(plan, stats, hardwareEncoderSettings, cancellationToken);

        public async Task<IVideoEncodingSession> StartAsync(VideoEncodingRequest request, CancellationToken cancellationToken = default)
        {
            PipeFormat = request.InputPixelFormat.ToString();
            PipeWriteTime = TimeSpan.Zero;
            return new MeasuringSession(await inner.StartAsync(request, cancellationToken), this);
        }

        private sealed class MeasuringSession(IVideoEncodingSession session, MeasuringEncoder owner) : IVideoEncodingSession
        {
            public int FramesWritten => session.FramesWritten;
            public string? ActualVideoEncoder => session.ActualVideoEncoder;
            public long CurrentOutputBytes => session.CurrentOutputBytes;
            public async Task WriteFrameAsync(RenderFrame frame, CancellationToken cancellationToken = default)
            {
                try { owner.Hashes?.Add(Convert.ToHexStringLower(SHA256.HashData(frame.Pixels))); }
                catch { frame.Dispose(); throw; }
                long started = Stopwatch.GetTimestamp();
                await session.WriteFrameAsync(frame, cancellationToken).ConfigureAwait(false);
                owner.PipeWriteTime += Stopwatch.GetElapsedTime(started);
            }

            public Task<VideoEncodingResult> CompleteAsync(CancellationToken cancellationToken = default)
                => session.CompleteAsync(cancellationToken);
            public ValueTask DisposeAsync() => session.DisposeAsync();
        }
    }

    private sealed class ProgressLog : IProgress<ExportProgress>
    {
        public List<ExportProgress> Items { get; } = [];
        public void Report(ExportProgress value) => Items.Add(value);
    }

    // 仅缩短编码计划。传给实际运行时的快照仍包含原工程时长、视频、歌词与全部效果。
    private sealed class WindowFactory(ProjectRenderSessionFactory inner, ProjectSnapshot original, CompositionFramePlan timeline, int first)
        : IParallelRenderFrameSessionFactory
    {
        public int PreviewRequests { get; private set; }
        public bool ZeroCopyOpened { get; private set; }

        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
            => CreateParallelAsync(snapshot, 1, cancellationToken);

        public async ValueTask<IRenderFrameSession> CreateParallelAsync(
            ProjectSnapshot snapshot, int maxConcurrency, CancellationToken cancellationToken = default)
        {
            var session = await inner.CreateParallelAsync(original, maxConcurrency, cancellationToken);
            return new WindowSession((IConcurrentRenderFrameSession)session, this);
        }

        private RenderRequest Translate(RenderRequest request, int index)
            => request with { Project = original, TimeUs = timeline.FrameTimeUs(checked(first + index)) };

        private sealed class WindowSession(IConcurrentRenderFrameSession innerSession, WindowFactory owner)
            : IConcurrentRenderFrameSession, IRenderSessionDiagnostics, IFastPixelFormatSupport, IGpuZeroCopyExportRenderSession
        {
            private int _index;
            public int MaxConcurrency => innerSession.MaxConcurrency;
            public string? RenderDeviceName => ((IRenderSessionDiagnostics)innerSession).RenderDeviceName;
            public uint? RenderVendorId => (innerSession as IRenderSessionDiagnostics)?.RenderVendorId;
            public int RenderLaneCount => ((IRenderSessionDiagnostics)innerSession).RenderLaneCount;
            public bool SupportsNv12Output => ((IFastPixelFormatSupport)innerSession).SupportsNv12Output;
            public bool SupportsGpuZeroCopyExport => ((IGpuZeroCopyExportRenderSession)innerSession).SupportsGpuZeroCopyExport;
            public ValueTask<RenderFrame> RenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
                => innerSession.RenderAsync(owner.Translate(request, _index++), cancellationToken);
            public ValueTask<Task<RenderFrame>> BeginRenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
                => innerSession.BeginRenderAsync(owner.Translate(request, _index++), cancellationToken);
            public async ValueTask<IGpuZeroCopyExportChannel?> TryOpenGpuZeroCopyExportAsync(
                GpuZeroCopyExportConfig config, CancellationToken cancellationToken = default)
            {
                var channel = await ((IGpuZeroCopyExportRenderSession)innerSession).TryOpenGpuZeroCopyExportAsync(config, cancellationToken);
                if (channel is not null) owner.ZeroCopyOpened = true;
                return channel is null ? null : new WindowChannel(channel, owner);
            }
            public ValueTask DisposeAsync() => innerSession.DisposeAsync();
        }

        private sealed class WindowChannel(IGpuZeroCopyExportChannel channel, WindowFactory owner) : IGpuZeroCopyExportChannel
        {
            public int MaxConcurrency => channel.MaxConcurrency;
            public string ActualVideoEncoder => channel.ActualVideoEncoder;
            public string HardwareEncoderSettings => channel.HardwareEncoderSettings;
            public long CurrentOutputBytes => channel.CurrentOutputBytes;
            public int FramesWritten => channel.FramesWritten;
            public ValueTask<Task<GpuZeroCopyFrameResult>> BeginRenderAndSubmitAsync(
                RenderRequest request, long frameIndex, bool capturePreviewBgra, CancellationToken cancellationToken = default)
            {
                if (capturePreviewBgra) owner.PreviewRequests++;
                return channel.BeginRenderAndSubmitAsync(owner.Translate(request, checked((int)frameIndex)), frameIndex,
                    capturePreviewBgra, cancellationToken);
            }
            public ValueTask<GpuZeroCopyExportStats> FinishAsync(CancellationToken cancellationToken = default)
                => channel.FinishAsync(cancellationToken);
            public ValueTask DisposeAsync() => channel.DisposeAsync();
        }
    }
}
