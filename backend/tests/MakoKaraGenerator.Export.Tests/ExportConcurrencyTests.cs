using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Export.Tests;

public sealed class ExportConcurrencyTests
{
    private const long GiB = 1024L * 1024 * 1024;

    [Theory]
    [InlineData(1, 64, 720, 1)]
    [InlineData(4, 64, 720, 4)]
    [InlineData(24, 64, 720, 16)]
    [InlineData(24, 64, 48, 2)]
    [InlineData(24, 2, 720, 6)]
    public void AutomaticLimitRespectsCpuMemoryAndDuration(int cores, int gib, int frames, int expected)
        => Assert.Equal(expected, ExportConcurrencyController.AutoParallelism(1920, 1080, frames, cores, gib * GiB));

    [Theory]
    [InlineData(1920, 1080, PixelFormat.Bgra8888Premultiplied, 16, 12)]
    [InlineData(3840, 2160, PixelFormat.Bgra8888Premultiplied, 16, 3)]
    [InlineData(3840, 2160, PixelFormat.Nv12, 16, 6)]
    [InlineData(3840, 2160, PixelFormat.Nv12, 2, 3)]
    [InlineData(7680, 4320, PixelFormat.Bgra8888Premultiplied, 16, 1)]
    public void FrameQueueIncludesRoundedArrayPoolBuckets(int width, int height, PixelFormat format, int gib, int expected)
        => Assert.Equal(expected, ExportConcurrencyController.EncoderQueueCapacity(width, height, format, gib * GiB));

    [Fact]
    public void BackpressureReducesWindowAndFasterConsumptionRestoresIt()
    {
        var controller = Start();
        Sample(controller, waitMs: 25);
        Assert.Equal(6, controller.Limit);
        Sample(controller, waitMs: 25);
        Sample(controller);
        Sample(controller);
        Assert.Equal(7, controller.Limit);
        for (int i = 0; i < 15; i++) Sample(controller);
        Assert.Equal(8, controller.Limit);
    }

    [Fact]
    public void SlowerProbeRollsBackAndCoolsDown()
    {
        var controller = Start();
        Sample(controller, gpu: 97);
        Assert.Equal(8, controller.Limit);
        Sample(controller, gpu: 97);
        Assert.Equal(6, controller.Limit);
        Sample(controller, frameMs: 90, gpu: 97);
        Assert.Equal(8, controller.Limit);
        Sample(controller, cpu: 99);
        Assert.Equal(8, controller.Limit);
    }

    [Theory]
    [InlineData(50, 8)]
    [InlineData(40, 6)]
    public void LowerContentionProbeMustShowMeasurableGainWithoutTelemetry(int frameMs, int expected)
    {
        var controller = Start();
        for (int i = 0; i < 4; i++) Sample(controller);
        Assert.Equal(6, controller.Limit);
        Sample(controller, frameMs);
        Sample(controller, frameMs);
        Assert.Equal(expected, controller.Limit);
    }

    [Fact]
    public void ExplicitLimitIsStableWithOrWithoutHardwareCounters()
    {
        var controller = Start(automatic: false);
        for (int i = 0; i < 15; i++) Sample(controller, waitMs: 45, cpu: 98);
        Assert.Equal(8, controller.Limit);
        var automatic = Start();
        for (int i = 0; i < 15; i++) Sample(automatic, waitMs: 45);
        Assert.Equal(2, automatic.Limit);
    }

    private TimeSpan _now;
    private ExportConcurrencyController Start(bool automatic = true)
    {
        _now = TimeSpan.FromSeconds(10);
        var controller = new ExportConcurrencyController(8, automatic);
        controller.Observe(_now, TimeSpan.Zero, null, null);
        return controller;
    }

    private void Sample(ExportConcurrencyController controller, int frameMs = 50, int waitMs = 0, int? cpu = null, int? gpu = null)
    {
        for (int frame = 0; frame < 16; frame++)
        {
            _now += TimeSpan.FromMilliseconds(frameMs);
            controller.Observe(_now, TimeSpan.FromMilliseconds(waitMs), cpu, gpu);
        }
    }
}
