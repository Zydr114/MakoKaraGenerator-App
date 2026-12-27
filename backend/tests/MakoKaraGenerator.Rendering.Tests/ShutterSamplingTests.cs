using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class ShutterSamplingTests
{
    [Fact]
    public void CenteredExposureUsesTheRationalFrameRateAndNotTheExportRange()
    {
        var times = ShutterSampling.Uniform(100_000, FrameRate.NtscVideo, null, [], 180, 4);
        Assert.Equal([93_744L, 97_915, 102_085, 106_256], times.Select(s => s.TimeUs));
        Assert.All(times, sample => Assert.Equal(.25, sample.Weight));
        Assert.Equal(times.ToArray(), ShutterSampling.Uniform(100_000, FrameRate.NtscVideo, 200_000, [0, 80_000, 110_000], 180, 4).ToArray());
    }

    [Theory]
    [InlineData(0, 1_250, 8_750)]
    [InlineData(99_999, 91_249, 98_750)]
    [InlineData(100_000, 101_250, 108_750)]
    [InlineData(199_999, 191_249, 198_750)]
    [InlineData(200_000, 191_249, 198_750)]
    public void ExposureStaysInsideTheSameShotAndProject(long center, long first, long last)
    {
        var times = ShutterSampling.Uniform(center, FrameRate.Fps25, 200_000, [100_000], 180, 4);
        Assert.Equal(first, times[0].TimeUs);
        Assert.Equal(last, times[^1].TimeUs);
        Assert.Equal(1, times.Sum(s => s.Weight));
    }

    [Fact]
    public void QuantizedSamplesAreMergedAndNormalizedWithoutCrossingCut()
    {
        var narrow = ShutterSampling.Uniform(4, FrameRate.Fps30, 20, [4, 6], 360, 16);
        Assert.Equal([new ShutterSample(4, .25), new ShutterSample(5, .75)], narrow.ToArray());
        Assert.Equal(new(3, 1), Assert.Single(ShutterSampling.Uniform(3, FrameRate.Fps30, 4, [3], 360, 16)));
        Assert.Equal(new(7, 1), Assert.Single(ShutterSampling.Uniform(7, FrameRate.Fps30, null, [], 180, 1)));
        Assert.Equal(new(7, 1), Assert.Single(ShutterSampling.Uniform(7, FrameRate.Fps30, null, [], 0, 8)));
        var extreme = ShutterSampling.Uniform(long.MaxValue, FrameRate.Fps30, null, [], 360, 16);
        Assert.True(extreme[^1].TimeUs > long.MaxValue - 2_000);
        Assert.Equal(1, extreme.Sum(s => s.Weight));
    }

    [Fact]
    public void InvalidLimitsAreRejectedBeforeSampling()
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => ShutterSampling.Uniform(0, FrameRate.Fps30, null, [], double.NaN, 8));
        Assert.Throws<ArgumentOutOfRangeException>(() => ShutterSampling.Uniform(0, FrameRate.Fps30, null, [], 180, 17));
        Assert.Throws<ArgumentOutOfRangeException>(() => ShutterSampling.Uniform(0, FrameRate.Fps30, null, [], 180, 0));
    }
}
