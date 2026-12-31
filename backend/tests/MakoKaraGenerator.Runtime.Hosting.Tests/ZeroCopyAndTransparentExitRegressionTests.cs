using System.Globalization;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using CoreTimeRange = MakoKaraGenerator.Core.Time.TimeRange;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

// 原生编码通道使用同一硬件队列，且部分用例临时切换进程级 MAKO_EXPORT_VULKAN_LANES。
[CollectionDefinition(nameof(GpuExportTestGroup), DisableParallelization = true)]
public sealed class GpuExportTestGroup { }

[Collection(nameof(GpuExportTestGroup))]
public sealed partial class ZeroCopyAndTransparentExitRegressionTests : IDisposable
{
    private readonly TemporaryDirectory _directory = new();

    public void Dispose() => _directory.Dispose();

    [Fact]
    public async Task IsDefinitelyEmptyTransparentFrame_RejectsPreparedFramesWithClusterExitReplicas()
    {
        Project project = await CreateClusterExitProjectAsync();
        ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var compiled = await CompiledProjectEffects.CompileAsync(snapshot, compiler, new PackageImageValidator());
        Assert.True(compiled.Succeeded);
        await using var source = await compiled.CreateFactory(static () => new Rendering.Skia.SkiaRenderPipeline()).CreateAsync(snapshot);

        var target = RenderTarget.FromComposition(snapshot.Composition);
        // 第 1 行结束于 2.0s，退场期 [2.0s, 2.6s)：原始采样场景为空，但 PreparedRenderFrame 含有 ExitReplica。
        foreach (long exitTime in new long[] { 2_000_000, 2_000_001, 2_300_000, 2_599_999, 4_800_000 })
        {
            PreparedRenderFrame prepared = await source.PrepareAsync(exitTime, Scripting.OutputMode.Transparent, target);
            var req = new RenderRequest
            {
                Project = snapshot,
                TimeUs = exitTime,
                TransparentBackground = true,
                OutputFormat = PixelFormat.Bgra8888Premultiplied,
            };
            Assert.False(
                ProjectRenderSession.IsDefinitelyEmptyTransparentFrame(req, prepared, sampledSceneEmpty: true),
                $"timeUs={exitTime} 退场期存在 ExitReplica，绝不可走透明空帧快路径。");
        }

        // 退场结束后 [2.6s, 3.2s) 以及 5.1s 后，最终准备场景彻底为空，允许走透明空帧快路径。
        foreach (long emptyTime in new long[] { 2_600_000, 2_900_000, 5_100_000 })
        {
            PreparedRenderFrame prepared = await source.PrepareAsync(emptyTime, Scripting.OutputMode.Transparent, target);
            var req = new RenderRequest
            {
                Project = snapshot,
                TimeUs = emptyTime,
                TransparentBackground = true,
                OutputFormat = PixelFormat.Bgra8888Premultiplied,
            };
            Assert.True(
                ProjectRenderSession.IsDefinitelyEmptyTransparentFrame(req, prepared, sampledSceneEmpty: true),
                $"timeUs={emptyTime} 退场完全结束后应允许走透明空帧快路径。");
        }
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task TransparentEmptyFrameOptimization_PreservesClusterExitReplicas_SingleAndParallel()
    {
        if (!OperatingSystem.IsLinux())
            return;

        Project project = await CreateClusterExitProjectAsync();
        ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false);

        // 第 1 行 [0, 2.0s]，退场 duration = 0.6s => 退场期 [2.0s, 2.6s)；第 2 行 [3.2s, 4.5s]，退场期 [4.5s, 5.1s)。
        // 2_599_999 为退场结束前 1us 边界，透明度已量化为 0，仅校验与完整渲染逐像素完全一致。
        long[] visiblyActiveExitTimes = [1_999_999, 2_000_000, 2_000_001, 2_300_000, 2_500_000, 4_800_000];
        long[] boundaryAndEmptyTimes = [2_599_999, 2_600_000, 2_900_000, 5_100_000];
        long[] allTimes = [.. visiblyActiveExitTimes, .. boundaryAndEmptyTimes];

        foreach (int concurrency in new[] { 1, 4 })
        {
            await using var session = await factory.CreateParallelAsync(snapshot, concurrency);
            foreach (long timeUs in allTimes)
            {
                using RenderFrame inspected = await session.RenderAsync(new RenderRequest
                {
                    Project = snapshot,
                    TimeUs = timeUs,
                    Quality = RenderQuality.Final,
                    TransparentBackground = true,
                    OutputFormat = PixelFormat.Bgra8888Premultiplied,
                    Inspect = true,
                });
                using RenderFrame normal = await session.RenderAsync(new RenderRequest
                {
                    Project = snapshot,
                    TimeUs = timeUs,
                    Quality = RenderQuality.Final,
                    TransparentBackground = true,
                    OutputFormat = PixelFormat.Bgra8888Premultiplied,
                    Inspect = false,
                });

                long inspectedAlpha = SumAlpha(inspected.PixelMemory.Span);
                long normalAlpha = SumAlpha(normal.PixelMemory.Span);
                Assert.True(
                    normal.PixelMemory.Span.SequenceEqual(inspected.PixelMemory.Span),
                    $"concurrency={concurrency}, timeUs={timeUs} 透明空帧优化改变了像素结果（normalAlpha={normalAlpha}, inspectedAlpha={inspectedAlpha}）。");

                if (visiblyActiveExitTimes.Contains(timeUs))
                {
                    Assert.True(
                        normalAlpha > 0,
                        $"concurrency={concurrency}, timeUs={timeUs} 退场期歌词不应丢失（normalAlpha={normalAlpha}）。");
                }
                else if (timeUs >= 2_600_000)
                {
                    Assert.Equal(0, normalAlpha);
                }
            }
        }
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task TransparentEmptyFrameOptimization_VulkanStraightAndPremul_PreservesExitReplicas()
    {
        if (!OperatingSystem.IsLinux())
            return;

        Project project = await CreateClusterExitProjectAsync();
        ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false);

        long[] checkTimes = [1_999_999, 2_000_001, 2_300_000, 2_600_000];
        PixelFormat[] formats = [PixelFormat.Bgra8888Premultiplied, PixelFormat.Bgra8888Straight];

        await using var session = await factory.CreateParallelAsync(snapshot, 1);
        foreach (PixelFormat format in formats)
        {
            foreach (long timeUs in checkTimes)
            {
                using RenderFrame inspected = await session.RenderAsync(new RenderRequest
                {
                    Project = snapshot,
                    TimeUs = timeUs,
                    Quality = RenderQuality.Final,
                    TransparentBackground = true,
                    OutputFormat = format,
                    Inspect = true,
                });
                using RenderFrame normal = await session.RenderAsync(new RenderRequest
                {
                    Project = snapshot,
                    TimeUs = timeUs,
                    Quality = RenderQuality.Final,
                    TransparentBackground = true,
                    OutputFormat = format,
                    Inspect = false,
                });

                Assert.True(
                    normal.PixelMemory.Span.SequenceEqual(inspected.PixelMemory.Span),
                    $"Vulkan {format} timeUs={timeUs} 透明输出与完整渲染逐像素不一致。");
                if (timeUs < 2_600_000)
                    Assert.True(SumAlpha(normal.PixelMemory.Span) > 0, $"Vulkan {format} timeUs={timeUs} 丢失退场像素。");
                else
                    Assert.Equal(0, SumAlpha(normal.PixelMemory.Span));
            }
        }
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task SingleLaneZeroCopy_OutOfOrderPrepare_Frame0Delayed_DoesNotDeadlock()
    {
        if (!OperatingSystem.IsLinux())
            return;

        string? previousEnv = Environment.GetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES");
        Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", "1");
        try
        {
            Project project = await CreateClusterExitProjectAsync();
            ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
            using var videos = new FfmpegVideoFrameProvider();
            var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
            var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false)
            {
                PrepareHookForTests = async (timeUs, ct) =>
                {
                    if (timeUs == 0)
                        await Task.Delay(350, ct);
                },
            };

            await using var baseSession = await factory.CreateParallelAsync(snapshot, 3);
            var session = Assert.IsAssignableFrom<IGpuZeroCopyExportRenderSession>(baseSession);
            Assert.True(session.SupportsGpuZeroCopyExport, "当前 Linux Vulkan 环境应支持零拷贝导出。");
            string outPath = Path.Combine(_directory.Path, "single-lane-ooo-3.mp4");
            await using IGpuZeroCopyExportChannel? channel = await session.TryOpenGpuZeroCopyExportAsync(
                new GpuZeroCopyExportConfig(outPath, 320, 180, 30, 1, 20, null, null));
            Assert.NotNull(channel);

            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            long[] frameTimes = [0, 33_333, 66_666];
            var tasks = new List<Task<GpuZeroCopyFrameResult>>(frameTimes.Length);
            for (int i = 0; i < frameTimes.Length; i++)
            {
                var task = await channel.BeginRenderAndSubmitAsync(
                    new RenderRequest { Project = snapshot, TimeUs = frameTimes[i], Quality = RenderQuality.Final },
                    frameIndex: i,
                    capturePreviewBgra: false,
                    timeout.Token);
                tasks.Add(task);
            }

            for (int i = 0; i < tasks.Count; i++)
            {
                using GpuZeroCopyFrameResult result = await tasks[i].WaitAsync(timeout.Token);
                Assert.Equal(frameTimes[i], result.TimeUs);
            }

            GpuZeroCopyExportStats stats = await channel.FinishAsync(timeout.Token);
            Assert.Equal(3, stats.FramesWritten);
            Assert.Equal(3, stats.GpuCopies);
            Assert.Equal(0, stats.CpuReadbacks);
        }
        finally
        {
            Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", previousEnv);
        }
    }

    [Theory]
    [Trait("Category", "RequiresVulkan")]
    [InlineData(1, 8)]
    [InlineData(2, 4)]
    public async Task ZeroCopy_OutOfOrderAndUnevenPrepare_CompletesAllFramesWithoutDeadlock(int vulkanLanes, int maxConcurrency)
    {
        if (!OperatingSystem.IsLinux())
            return;

        string? previousEnv = Environment.GetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES");
        Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", vulkanLanes.ToString(CultureInfo.InvariantCulture));
        try
        {
            Project project = await CreateClusterExitProjectAsync();
            ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
            using var videos = new FfmpegVideoFrameProvider();
            var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
            var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false)
            {
                PrepareHookForTests = async (timeUs, ct) =>
                {
                    int delayMs = timeUs switch
                    {
                        0 => 220,
                        100_000 => 180,
                        200_000 => 140,
                        _ => 0,
                    };
                    if (delayMs > 0)
                        await Task.Delay(delayMs, ct);
                },
            };

            await using var baseSession = await factory.CreateParallelAsync(snapshot, maxConcurrency);
            var session = Assert.IsAssignableFrom<IGpuZeroCopyExportRenderSession>(baseSession);
            string outPath = Path.Combine(_directory.Path, $"zerocopy-ooo-lanes{vulkanLanes}.mp4");
            await using IGpuZeroCopyExportChannel? channel = await session.TryOpenGpuZeroCopyExportAsync(
                new GpuZeroCopyExportConfig(outPath, 320, 180, 30, 1, 20, null, null));
            Assert.NotNull(channel);

            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            const int totalFrames = 12;
            var window = new Queue<Task<GpuZeroCopyFrameResult>>();
            int next = 0;
            for (int written = 0; written < totalFrames; written++)
            {
                while (next < totalFrames && window.Count < channel.MaxConcurrency)
                {
                    long timeUs = next * 33_333L;
                    var t = await channel.BeginRenderAndSubmitAsync(
                        new RenderRequest { Project = snapshot, TimeUs = timeUs, Quality = RenderQuality.Final },
                        frameIndex: next,
                        capturePreviewBgra: false,
                        timeout.Token);
                    window.Enqueue(t);
                    next++;
                }
                using GpuZeroCopyFrameResult res = await window.Dequeue().WaitAsync(timeout.Token);
                Assert.Equal(written * 33_333L, res.TimeUs);
            }

            GpuZeroCopyExportStats stats = await channel.FinishAsync(timeout.Token);
            Assert.Equal(totalFrames, stats.FramesWritten);
            Assert.Equal(0, stats.CpuReadbacks);
        }
        finally
        {
            Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", previousEnv);
        }
    }

    [Theory]
    [Trait("Category", "RequiresVulkan")]
    [InlineData("1")]
    [InlineData("2")]
    public async Task ZeroCopy_CancelOrPrepareFailure_ExitsPromptlyWithoutHanging(string lanes)
    {
        if (!OperatingSystem.IsLinux())
            return;

        string? previousEnv = Environment.GetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES");
        Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", lanes);
        try
        {
            Project project = await CreateClusterExitProjectAsync();
            ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
            using var videos = new FfmpegVideoFrameProvider();
            var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));

            // 1. 准备阻塞期间取消导出
            var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var thirdPreparing = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var cancelFactory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false)
            {
                PrepareHookForTests = async (timeUs, ct) =>
                {
                    if (timeUs == 0)
                        await gate.Task.WaitAsync(ct);
                    else if (timeUs == 66_666)
                        thirdPreparing.TrySetResult();
                },
            };
            try
            {
                await using var baseSession = await cancelFactory.CreateParallelAsync(snapshot, 3);
                var session = Assert.IsAssignableFrom<IGpuZeroCopyExportRenderSession>(baseSession);
                string outPath = Path.Combine(_directory.Path, "single-lane-cancel.mp4");
                await using IGpuZeroCopyExportChannel? channel = await session.TryOpenGpuZeroCopyExportAsync(
                    new GpuZeroCopyExportConfig(outPath, 320, 180, 30, 1, 20, null, null));
                Assert.NotNull(channel);

                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                var t0 = await channel.BeginRenderAndSubmitAsync(
                    new RenderRequest { Project = snapshot, TimeUs = 0, Quality = RenderQuality.Final }, 0, false, cts.Token);
                var t1 = await channel.BeginRenderAndSubmitAsync(
                    new RenderRequest { Project = snapshot, TimeUs = 33_333, Quality = RenderQuality.Final }, 1, false, cts.Token);
                var t2 = await channel.BeginRenderAndSubmitAsync(
                    new RenderRequest { Project = snapshot, TimeUs = 66_666, Quality = RenderQuality.Final }, 2, false, cts.Token);

                // 第二帧归还求值槽后，第三帧能开始准备。首帧仍在阻塞，后续帧不得越序入队。
                await thirdPreparing.Task.WaitAsync(TimeSpan.FromSeconds(5));
                Assert.Equal(0, channel.FramesWritten);
                cts.Cancel();

                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => t0.WaitAsync(TimeSpan.FromSeconds(5)));
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => t1.WaitAsync(TimeSpan.FromSeconds(5)));
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => t2.WaitAsync(TimeSpan.FromSeconds(5)));
            }
            finally
            {
                gate.TrySetCanceled();
            }

            // 2. PrepareAsync 抛出异常后，通道不死锁且资源安全释放
            var failFactory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false)
            {
                PrepareHookForTests = (timeUs, _) =>
                {
                    if (timeUs == 33_333)
                        throw new InvalidOperationException("injected prepare failure");
                    return Task.CompletedTask;
                },
            };
            await using (var baseSession = await failFactory.CreateParallelAsync(snapshot, 3))
            {
                var session = Assert.IsAssignableFrom<IGpuZeroCopyExportRenderSession>(baseSession);
                string outPath = Path.Combine(_directory.Path, "single-lane-fail.mp4");
                await using IGpuZeroCopyExportChannel? channel = await session.TryOpenGpuZeroCopyExportAsync(
                    new GpuZeroCopyExportConfig(outPath, 320, 180, 30, 1, 20, null, null));
                Assert.NotNull(channel);

                var t0 = await channel.BeginRenderAndSubmitAsync(
                    new RenderRequest { Project = snapshot, TimeUs = 0, Quality = RenderQuality.Final }, 0, false);
                var t1 = await channel.BeginRenderAndSubmitAsync(
                    new RenderRequest { Project = snapshot, TimeUs = 33_333, Quality = RenderQuality.Final }, 1, false);
                var t2 = await channel.BeginRenderAndSubmitAsync(
                    new RenderRequest { Project = snapshot, TimeUs = 66_666, Quality = RenderQuality.Final }, 2, false);

                using (await t0.WaitAsync(TimeSpan.FromSeconds(5))) { }
                await Assert.ThrowsAsync<InvalidOperationException>(() => t1.WaitAsync(TimeSpan.FromSeconds(5)));
                await Assert.ThrowsAnyAsync<Exception>(() => t2.WaitAsync(TimeSpan.FromSeconds(5)));
            }
        }
        finally
        {
            Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", previousEnv);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    [Trait("Category", "RequiresVulkan")]
    public async Task ZeroCopy_CancelledLastFrame_DisposeWaitsForEarlierPrepare(bool disposeDuringAdmission)
    {
        if (!OperatingSystem.IsLinux())
            return;

        var snapshot = ProjectSnapshot.FromProject(await CreateClusterExitProjectAsync());
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var firstPreparing = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var lastPreparing = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseFirst = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false)
        {
            PrepareHookForTests = async (timeUs, ct) =>
            {
                if (timeUs == 0)
                {
                    firstPreparing.TrySetResult();
                    await releaseFirst.Task.WaitAsync(ct);
                }
                else
                {
                    lastPreparing.TrySetResult();
                    await Task.Delay(Timeout.Infinite, ct);
                }
            },
        };
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        using var admissionToken = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
        using var lastToken = CancellationTokenSource.CreateLinkedTokenSource(timeout.Token);
        await using var session = await factory.CreateParallelAsync(snapshot, 2);
        var export = Assert.IsAssignableFrom<IGpuZeroCopyExportRenderSession>(session);
        await using var channel = await export.TryOpenGpuZeroCopyExportAsync(
            new(Path.Combine(_directory.Path, "cancel-last.mp4"), 320, 180, 30, 1, 20, null), timeout.Token);
        Assert.NotNull(channel);
        try
        {
            var first = await channel.BeginRenderAndSubmitAsync(RenderRequest.At(snapshot, 0), 0, false, timeout.Token);
            await firstPreparing.Task.WaitAsync(timeout.Token);
            var last = await channel.BeginRenderAndSubmitAsync(RenderRequest.At(snapshot, 33_333), 1, false, lastToken.Token);
            await lastPreparing.Task.WaitAsync(timeout.Token);
            Task? dispose = null;
            if (disposeDuringAdmission)
            {
                // 两个求值槽均被占用，Dispose 已经观察到了仍在等待准入的第三帧。
                var pending = channel.BeginRenderAndSubmitAsync(RenderRequest.At(snapshot, 66_666), 2, false, admissionToken.Token).AsTask();
                Assert.False(pending.IsCompleted);
                dispose = channel.DisposeAsync().AsTask();
                admissionToken.Cancel();
                await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending.WaitAsync(TimeSpan.FromSeconds(5)));
            }
            lastToken.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => last.WaitAsync(TimeSpan.FromSeconds(5)));

            // 末帧可先向调用方报告取消，但队尾必须等仍在 Prepare 的首帧归还资源。
            dispose ??= channel.DisposeAsync().AsTask();
            Assert.False(dispose.IsCompleted);
            releaseFirst.TrySetResult();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => first.WaitAsync(TimeSpan.FromSeconds(5)));
            await dispose.WaitAsync(TimeSpan.FromSeconds(5));
        }
        finally
        {
            releaseFirst.TrySetResult();
            lastToken.Cancel();
        }
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task ZeroCopy_FailedInitOrFinish_RemovesTemporaryOutputFile()
    {
        if (!OperatingSystem.IsLinux())
            return;

        Project project = await CreateClusterExitProjectAsync();
        ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false);

        await using var baseSession = await factory.CreateParallelAsync(snapshot, 1);
        var session = Assert.IsAssignableFrom<IGpuZeroCopyExportRenderSession>(baseSession);

        // 1. 初始化失败（无效 VAAPI 路径）：返回 null 且不遗留临时输出文件。
        string failedInitPath = Path.Combine(_directory.Path, "failed-init.mp4");
        IGpuZeroCopyExportChannel? failedChannel = await session.TryOpenGpuZeroCopyExportAsync(
            new GpuZeroCopyExportConfig(failedInitPath, 320, 180, 30, 1, 20, "/dev/dri/renderD999", null));
        Assert.Null(failedChannel);
        Assert.False(File.Exists(failedInitPath));

        // 1b. 若目标路径在初始化之前就已存在，初始化失败后绝不能误删已有文件。
        string existingPath = Path.Combine(_directory.Path, "existing-before-init.mp4");
        byte[] sentinelBytes = [0xDE, 0xAD, 0xBE, 0xEF];
        await File.WriteAllBytesAsync(existingPath, sentinelBytes);
        IGpuZeroCopyExportChannel? failedExistingChannel = await session.TryOpenGpuZeroCopyExportAsync(
            new GpuZeroCopyExportConfig(existingPath, 320, 180, 30, 1, 20, "/dev/dri/renderD999", null));
        Assert.Null(failedExistingChannel);
        Assert.True(File.Exists(existingPath), "初始化失败绝不能删除会话之前已存在的文件。");
        Assert.Equal(sentinelBytes, await File.ReadAllBytesAsync(existingPath));

        // 2. Finish 失败（极小字节上限）：抛异常且 DisposeAsync 后删除失败的临时输出文件。
        string failedFinishPath = Path.Combine(_directory.Path, "failed-finish.mp4");
        await using (IGpuZeroCopyExportChannel? channel = await session.TryOpenGpuZeroCopyExportAsync(
            new GpuZeroCopyExportConfig(failedFinishPath, 320, 180, 30, 1, 20, null, 16)))
        {
            Assert.NotNull(channel);
            var t0 = await channel.BeginRenderAndSubmitAsync(
                new RenderRequest { Project = snapshot, TimeUs = 0, Quality = RenderQuality.Final }, 0, false);
            using (await t0.WaitAsync(TimeSpan.FromSeconds(5))) { }
            await Assert.ThrowsAsync<IOException>(() => channel.FinishAsync().AsTask());
        }
        Assert.False(File.Exists(failedFinishPath), "Finish 失败的零拷贝临时输出文件必须在 Dispose 后被删除。");
    }

    private static async Task<Project> CreateClusterExitProjectAsync()
    {
        var package = await EffectPackageStorage.ReadSupportedDirectoryAsync(
            Path.Combine(AppContext.BaseDirectory, "effect-packages-v2", "ClusterExit"));
        var line1 = LyricLine.Create(
            "l1",
            "HELLO",
            new CoreTimeRange(0, 2_000_000),
            TimingStatus.Edited,
            [
                LyricToken.Create("t1", "HEL", new CoreTimeRange(0, 1_000_000), TimingStatus.Edited),
                LyricToken.Create("t2", "LO", new CoreTimeRange(1_000_000, 2_000_000), TimingStatus.Edited),
            ]);
        var line2 = LyricLine.Create(
            "l2",
            "WORLD",
            new CoreTimeRange(3_200_000, 4_500_000),
            TimingStatus.Edited,
            [
                LyricToken.Create("t3", "WOR", new CoreTimeRange(3_200_000, 3_800_000), TimingStatus.Edited),
                LyricToken.Create("t4", "LD", new CoreTimeRange(3_800_000, 4_500_000), TimingStatus.Edited),
            ]);
        Project project = Project.Create(
            "cluster-exit-regression",
            Composition.Create(320, 180, FrameRate.Fps30, outputDurationUs: 5_200_000),
            LyricsDocument.Create([line1, line2]),
            styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            {
                FontFamilyName = "DejaVu Sans",
                FontSizePx = 40,
                SungColor = RgbaColor.White,
                UnsungColor = RgbaColor.White,
                Stroke = null,
                Shadow = null,
                Glow = null,
            }));
        return project with
        {
            Effects = new([package], [new()
            {
                Id = "exit",
                Name = "exit",
                PackageId = package.PackageId,
                Revision = package.Revision,
                ExportId = Assert.Single(EffectPackageDefinition.Read(package).Controllers).Id,
                Seed = 7,
            }]),
        };
    }

    private static long SumAlpha(ReadOnlySpan<byte> bgra)
    {
        long sum = 0;
        for (int i = 3; i < bgra.Length; i += 4)
            sum += bgra[i];
        return sum;
    }
}
