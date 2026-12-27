using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Compilation;
using SkiaSharp;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed partial class ZeroCopyAndTransparentExitRegressionTests
{
    private static async Task<ProjectSnapshot> ShutterProject(bool withEffects = true)
    {
        var project = await CreateClusterExitProjectAsync();
        return ProjectSnapshot.FromProject(project with
        {
            Effects = withEffects ? project.Effects : new([], []),
            Composition = project.Composition with { MotionBlur = new() { Enabled = true, SampleCount = 4, ShutterAngle = 360 } },
        });
    }

    [Fact]
    public async Task Shutter_TransparentFastPathCannotSkipEarlierVisibleLyricsOrReuseStaticCenter()
    {
        var snapshot = await ShutterProject(withEffects: false);
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "cpu", graphPixelChecks: false);
        await using var session = await factory.CreateAsync(snapshot);
        var request = RenderRequest.At(snapshot, 2_000_000) with { TransparentBackground = true };
        Assert.False(ProjectRenderSession.IsDefinitelyEmptyTransparentFrame(request, null, true));
        using var empty = await session.RenderAsync(request with { TimeUs = 2_100_000 });
        Assert.Equal(0, SumAlpha(empty.Pixels));
        using var tail = await session.RenderAsync(request);
        Assert.True(SumAlpha(tail.Pixels) > 0);
        using var measured = await ((ISceneMeasurementSession)session).MeasureAsync(request, layoutReference: false);
        Assert.Empty(measured.Scene.Lines);
        Assert.True(tail.Pixels.SequenceEqual(measured.Frame.Pixels));
    }

    [Fact]
    public Task Shutter_CpuSequentialAndMultipleLanesMatch() => CheckShutterLanes("cpu");

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public Task Shutter_VulkanSingleDeviceWithMultiplePreparationsAndMultipleLanesMatch() => CheckShutterLanes("vulkan");

    private static async Task CheckShutterLanes(string backend)
    {
        // SDK 脚本由生产 Vulkan 会话执行；CPU 会话在相同的歌词离场边界验证多路静态场景。
        var snapshot = await ShutterProject(withEffects: backend == "vulkan");
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);
        var request = RenderRequest.At(snapshot, backend == "vulkan" ? 2_300_000 : 2_000_000) with { TransparentBackground = true };
        string? previous = Environment.GetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES");
        try
        {
            byte[]? expected = null;
            foreach (var (lanes, preparations) in new[] { (1, 1), (1, 3), (2, 2) })
            {
                if (backend == "cpu" && preparations != lanes) continue;
                if (backend == "vulkan") Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", lanes.ToString(System.Globalization.CultureInfo.InvariantCulture));
                await using var session = await factory.CreateParallelAsync(snapshot, preparations);
                var concurrent = (IConcurrentRenderFrameSession)session;
                var first = await concurrent.BeginRenderAsync(request);
                var second = await concurrent.BeginRenderAsync(request with { TimeUs = backend == "vulkan" ? 2_050_000 : 1_850_000 });
                using var output = await first;
                using var earlier = await second;
                Assert.True(SumAlpha(output.Pixels) > 0);
                Assert.True(SumAlpha(earlier.Pixels) > SumAlpha(output.Pixels));
                expected ??= output.Pixels.ToArray();
                Assert.True(output.Pixels.SequenceEqual(expected));
                using var measured = await ((ISceneMeasurementSession)session).MeasureAsync(request, layoutReference: false);
                Assert.Equal(request.TimeUs, measured.Scene.TimeUs);
                Assert.True(measured.Frame.Pixels.SequenceEqual(expected));
                using var repeated = await session.RenderAsync(request with { Inspect = true });
                Assert.True(repeated.Pixels.SequenceEqual(expected));
            }
        }
        finally
        {
            if (backend == "vulkan") Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", previous);
        }
    }

    private sealed class ShutterBackground : IBackgroundFrameSourceResolver, IBackgroundFrameSource
    {
        public List<long> Times { get; } = [];
        public IBackgroundFrameSource Resolve(BackgroundSource background) => this;
        public SKBitmap? GetFrame(long timeUs) { Times.Add(timeUs); return null; }
        public void Dispose() { }
    }

    [Fact]
    public async Task Shutter_ContinuousPreviewUsesIndependentBackgroundTimes()
    {
        var snapshot = ProjectSnapshot.FromProject(Project.Create("preview",
            Composition.Create(320, 180, FrameRate.Fps25, outputDurationUs: 100_000) with
            { MotionBlur = new() { Enabled = true, SampleCount = 4 } }, background: BackgroundSource.ForVideo("/tmp/shutter.mp4")));
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        using var resolver = new ShutterBackground();
        var factory = new ProjectRenderSessionFactory(compiler, videos, () => resolver,
            renderBackend: "cpu", enableGpuPreview: true, previewTransport: PreviewTransportKind.Shm, graphPixelChecks: false);
        await using var session = (ProjectRenderSession)await factory.CreateAsync(snapshot);
        RenderTarget target = new() { PixelWidth = 160, PixelHeight = 90 };
        var pool = await session.InitializePreviewOutputAsync(target, 16UL * 1024 * 1024,
            new PreviewOutputOptions(PreviewTransportKind.Shm, PreviewPixelFormat.Bgra8888));
        using var frame = await session.RenderPreviewAsync(RenderRequest.At(snapshot, 50_000) with { Target = target });
        Assert.Equal(50_000, frame.TimeUs);
        Assert.Equal(pool.PoolGeneration, frame.Lease.Token.PoolGeneration);
        Assert.Equal([42_500L, 47_500, 52_500, 57_500], resolver.Times);
    }

    [SkippableTheory]
    [Trait("Category", "RequiresVulkan")]
    [InlineData("1")]
    [InlineData("2")]
    public async Task Shutter_ZeroCopySubmitsOneOutputPerExposureWithoutCpuReadbacks(string lanes)
    {
        Skip.IfNot(OperatingSystem.IsLinux(), "Linux DMA-BUF only");
        string? previous = Environment.GetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES");
        try
        {
            Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", lanes);
            var snapshot = await ShutterProject();
            using var videos = new FfmpegVideoFrameProvider();
            var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
            var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false);
            await using var session = await factory.CreateParallelAsync(snapshot, 3);
            var output = Path.Combine(_directory.Path, "shutter.mp4");
            var export = (IGpuZeroCopyExportRenderSession)session;
            Skip.IfNot(export.SupportsGpuZeroCopyExport, "Vulkan DMA-BUF or native encoder unavailable.");
            await using var channel = await export.TryOpenGpuZeroCopyExportAsync(
                new GpuZeroCopyExportConfig(output, 320, 180, 30, 1, 20, null, null));
            Assert.NotNull(channel);
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
            var first = await channel.BeginRenderAndSubmitAsync(RenderRequest.At(snapshot, 2_300_000), 0, false, timeout.Token);
            var second = await channel.BeginRenderAndSubmitAsync(RenderRequest.At(snapshot, 2_333_333), 1, false, timeout.Token);
            using var a = await first.WaitAsync(timeout.Token);
            using var b = await second.WaitAsync(timeout.Token);
            var stats = await channel.FinishAsync(timeout.Token);
            Assert.Equal(2, stats.FramesWritten);
            Assert.Equal(2, stats.GpuCopies);
            Assert.Equal(0, stats.CpuReadbacks);
        }
        finally { Environment.SetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES", previous); }
    }
}
