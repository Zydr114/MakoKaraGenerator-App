using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Tests.ShutterPreparationTests;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class ShutterRenderingTests
{
    private sealed class Background : IBackgroundFrameSourceResolver, IBackgroundFrameSource
    {
        private readonly SKBitmap _bitmap = new(64, 32);
        public List<long> Times { get; } = [];
        public IBackgroundFrameSource Resolve(BackgroundSource background) => this;
        public SKBitmap GetFrame(long timeUs)
        {
            Times.Add(timeUs);
            _bitmap.Erase(timeUs >= 50_000 ? SKColors.White : SKColors.Black);
            return _bitmap;
        }
        public void Dispose() => _bitmap.Dispose();
    }

    [Fact]
    public void LinearWholeFrameAverageOnCpu() => CheckAverage(false);

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public void LinearWholeFrameAverageOnVulkan() => CheckAverage(true);

    private static void CheckAverage(bool gpu)
    {
        using var device = new GraphPixelCheckModeTests.CountingDevice(
            SkiaRenderDeviceFactory.Create(SkiaRenderBackendOptions.Parse(gpu ? "vulkan" : "cpu")));
        using var background = new Background();
        using var budget = new ImageSurfaceBudgetSession();
        using var pipeline = new SkiaRenderPipeline(null, background, budget, null, true, device, false);
        var request = Request(transparent: false, background: BackgroundSource.ForVideo("/tmp/shutter.mp4"));
        using var output = pipeline.Render(request);
        Assert.Equal(request.TimeUs, output.TimeUs);
        Assert.Equal([42_500L, 47_500, 52_500, 57_500], background.Times);
        // 半白半黑在线性域平均后编码到 sRGB 为 188；若逐样本先编码，结果只有 128。
        Assert.InRange(output.Pixels[0], 187, 189);
        Assert.Equal(255, output.Pixels[3]);
        Assert.Equal(0, device.ImageReads);
        Assert.Equal(0, device.Rasterizations);
        Assert.Equal(1, budget.Usage.PeakSurfaces);
        Assert.Equal(64 * 32 * 8, budget.Usage.PeakBytes);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        using var repeat = pipeline.Render(request);
        Assert.True(output.Pixels.SequenceEqual(repeat.Pixels));
    }

    [Fact]
    public Task MissingObjectContributesZeroOnCpu() => CheckAlpha(false);

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public Task MissingObjectContributesZeroOnVulkan() => CheckAlpha(true);

    private static async Task CheckAlpha(bool gpu)
    {
        using var device = SkiaRenderDeviceFactory.Create(SkiaRenderBackendOptions.Parse(gpu ? "vulkan" : "cpu"));
        using var background = new Background();
        using var pipeline = new SkiaRenderPipeline(null, background, null, null, true, device, false);
        const long exit = 11_200_000;
        var request = Request(count: 8, background: BackgroundSource.ForVideo("/tmp/shutter.mp4"),
            timeUs: exit, durationUs: 12_000_000) with { Inspect = true };
        await using var source = new Source(request.Project) { Visible = static time => time < exit };
        var prepared = await PreparedShutterExposure.PrepareAsync(request, source);
        Assert.Empty(prepared.PreparedFrame!.OverlayBatches);
        using var output = pipeline.Render(prepared);
        const int offset = (16 * 64 + 32) * 4;
        Assert.Empty(background.Times);
        for (int channel = 0; channel < 4; channel++)
            Assert.InRange(output.Pixels[offset + channel], 127, 129);

        await using var cut = new Source(request.Project) { Visible = static time => time < exit, CutTimesUs = [exit] };
        using var afterCut = pipeline.Render(await PreparedShutterExposure.PrepareAsync(request, cut));
        Assert.Equal(0, afterCut.Pixels[offset + 3]);
        if (gpu)
        {
            using var straight = pipeline.Render(prepared with { OutputFormat = PixelFormat.Bgra8888Straight });
            Assert.InRange(straight.Pixels[offset], 253, 255);
            Assert.InRange(straight.Pixels[offset + 3], 127, 129);
        }
    }

    [Fact]
    public void InsufficientLinearSampleBytesFailWithoutChangingOutputOrBudget()
    {
        using var limits = new ImageSurfaceBudgetSession(new() { MaximumBytes = 64 * 32 * 8 - 1 });
        using var pipeline = new SkiaRenderPipeline(surfaceBudget: limits);
        var failure = Assert.Throws<ImageSurfaceBudgetException>(() => pipeline.Render(Request()));
        Assert.Equal("ShutterSample", failure.Operation);
        Assert.Equal(0, limits.Usage.ActiveSurfaces);
        using var single = pipeline.Render(Request(count: 1));
        Assert.Equal(0, single.Pixels[3]);
    }
}
