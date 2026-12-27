using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class AudioMixTests
{
    [Theory]
    [InlineData(AudioAvailability.NoAudio)]
    [InlineData(AudioAvailability.NotAnalyzed)]
    [InlineData(AudioAvailability.AnalysisFailed)]
    public void 缺失源等待和失败均保留真实状态(AudioAvailability state)
    {
        var audio = AudioFeatures.Unavailable(state, "unavailable").ForCapabilities(true, true);
        Assert.Equal(state, audio.Mix.Spectrum(0).Availability);
        Assert.Empty(audio.Mix.Spectrum(0).Bins);
        Assert.Null(audio.Mix.Rms(0));
        Assert.Null(audio.Mix.SpectralFlux(0));
        Assert.Equal(state, audio.Rhythm.AvailabilityAt(0));
        Assert.Empty(audio.Rhythm.Beats());
        Assert.Empty(audio.Rhythm.Onsets());
    }

    [Fact]
    public void 旧分析与新轨独立且权限按实例隔离()
    {
        var old = new AudioFeatures("old", 20_000, [new(0, new(.5, .25, null, 0))]);
        Assert.Equal(AudioAvailability.NotAnalyzed, old.ForCapabilities(true, true).Mix.Availability);
        var track = old.WithSpectrum(20_000, 1, (_, bins) => bins[0] = .3f);
        var spectrum = track.ForCapabilities(true, false);
        var rhythm = track.ForCapabilities(false, true);
        Assert.Equal(old.GetAt(1), rhythm.GetAt(1));
        Assert.Equal(.3f, spectrum.Mix.Spectrum(1).Bins[0]);
        Assert.Single(rhythm.Rhythm.Onsets());
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => spectrum.Rhythm).Code);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => rhythm.Mix).Code);
        Assert.Throws<EffectOutputException>(() => track.Mix);
    }

    [Fact]
    public void 频谱和PCM使用同一左端跳且末尾越界不夹值()
    {
        int reads = 0;
        var audio = AudioFeatures.NotAnalyzed.WithSpectrum(40_012, 3, (i, bins) =>
        {
            reads++;
            Array.Clear(bins);
            if (i != 0) bins[i * 64] = i;
        }, i => (i * .5f, i, -i), "main").ForCapabilities(true, false);
        var mix = audio.Mix;
        Assert.Equal(40_012L, mix.DurationUs);
        Assert.Equal(AudioAvailability.Available, mix.AvailabilityAt(0));
        Assert.All(mix.Spectrum(19_999).Bins, value => Assert.Equal(0f, value));
        Assert.Equal(1f, mix.Spectrum(20_000).Bins[64]);
        Assert.Equal(2f, mix.Spectrum(40_011).Bins[128]);
        Assert.Equal(1500, mix.Spectrum(24_000).FrequencyHz(64));
        Assert.Equal(3, reads);
        Assert.Equal(0f, mix.SpectralCentroid(0));
        Assert.Equal(1500f, mix.SpectralCentroid(20_000));
        Assert.Equal(2f / 1025, mix.SpectralFlux(40_000));
        Assert.Equal(6, reads);
        Assert.Equal(1f, mix.Rms(40_011));
        Assert.Equal(2f, mix.Peak(40_011));
        Assert.Equal(-2f, mix.Waveform(40_011));
        foreach (long t in new[] { -1, 40_012, long.MaxValue })
        {
            Assert.Equal(AudioAvailability.OutsideRange, mix.Spectrum(t).Availability);
            Assert.Empty(mix.Spectrum(t).Bins);
            Assert.Null(mix.Rms(t));
            Assert.Null(mix.Peak(t));
            Assert.Null(mix.Waveform(t));
            Assert.Null(mix.SpectralCentroid(t));
            Assert.Null(mix.SpectralFlux(t));
        }
        Assert.Equal(6, reads);
    }

    [Theory]
    [InlineData(FrequencyScale.Linear)]
    [InlineData(FrequencyScale.Logarithmic)]
    [InlineData(FrequencyScale.Mel)]
    public void 各频率刻度覆盖完整单侧谱并保持平坦输入(FrequencyScale scale)
    {
        var mix = AudioFeatures.NotAnalyzed.WithSpectrum(1, 1, (_, bins) => Array.Fill(bins, 1.25f),
            null, "main").ForCapabilities(true, false).Mix;
        foreach (int count in new[] { 2, 64, 1025 })
        {
            var sample = mix.Spectrum(0, scale, count);
            Assert.Equal(count, sample.Bins.Length);
            Assert.Equal(0d, sample.FrequencyHz(0));
            Assert.Equal(24_000d, sample.FrequencyHz(count - 1));
            for (int i = 1; i < count; i++) Assert.True(sample.FrequencyHz(i) > sample.FrequencyHz(i - 1));
            Assert.All(sample.Bins, value => Assert.Equal(1.25f, value, 6));
        }
        Assert.Throws<ArgumentOutOfRangeException>(() => mix.Spectrum(0, scale, 1026));
        Assert.Throws<ArgumentOutOfRangeException>(() => mix.Spectrum(0, scale, 1));
        Assert.Throws<ArgumentOutOfRangeException>(() => mix.Spectrum(0, (FrequencyScale)99));
    }

    [Fact]
    public void 规律脉冲的稳定身份精确一次且分段不改变年龄相位与速度()
    {
        int reads = 0;
        var track = AudioFeatures.NotAnalyzed.WithSpectrum(4_000_000, 200, (i, bins) =>
        {
            reads++;
            bins[80] = i % 25 == 5 && i < 100 ? .8f : 0f;
        }, null, "fixed");
        var rhythm = track.ForCapabilities(false, true).Rhythm;
        Assert.Equal(new long[] { 100_000, 600_000, 1_100_000, 1_600_000 }, rhythm.Beats().Select(e => e.TimeUs));
        Assert.Equal(rhythm.Beats(), rhythm.Beats(0, 600_000).Concat(rhythm.Beats(600_000, 4_000_000)));
        Assert.Equal(rhythm.Onsets(), rhythm.Onsets(0, 1_600_000).Concat(rhythm.Onsets(1_600_000, 4_000_000)));
        Assert.Equal(8, rhythm.Beats().Concat(rhythm.Onsets()).Select(e => e.EventId).Distinct().Count());
        Assert.Null(rhythm.Phase(99_999));
        Assert.Equal(0d, rhythm.Phase(600_000));
        Assert.Equal(.5, rhythm.Phase(1_350_000));
        Assert.Equal(120f, rhythm.Bpm(1_350_000));
        Assert.Equal(1f, rhythm.Confidence(1_350_000));
        Assert.Null(rhythm.Bpm(2_600_000));
        Assert.Null(rhythm.Phase(long.MaxValue));
        Assert.Equal(0f, rhythm.Confidence(2_600_000));
        var second = track.ForCapabilities(true, true);
        Assert.Equal(rhythm.Beats(), second.Rhythm.Beats());
        Assert.Equal(.8f / 1025, second.Mix.SpectralFlux(100_000));
        Assert.Equal(200, reads);
    }

    [Fact]
    public void 取消后可重新预烘且非规律起音不产生拍点()
    {
        using CancellationTokenSource stop = new();
        var track = AudioFeatures.NotAnalyzed.WithSpectrum(4_000_000, 200, (i, bins) =>
        {
            bins[80] = i is 0 or 20 or 50 or 101 ? .8f : 0f;
            if (i == 30) stop.Cancel();
        }, null, "fixed");
        Assert.Throws<OperationCanceledException>(() => track.ForCapabilities(false, true, stop.Token));
        var rhythm = track.ForCapabilities(false, true).Rhythm;
        Assert.Equal(4, rhythm.Onsets().Length);
        Assert.Empty(rhythm.Beats());
    }
}
