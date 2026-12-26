namespace MakoKaraGenerator.Media.Tests;

public sealed class AudioSpectrumBuilderTests
{
    [Fact]
    public void 对齐频带的正弦恢复原始线性幅值且保留周期Hann旁瓣()
    {
        // 1500 Hz 恰好是第 64 个频带，超过 1 的有限峰值也应原样保留。
        float[] samples = Signal(4800, i => 1.25 * Math.Sin(Math.Tau * 1500 * i / 48_000));
        float[] bins = Analyze(samples)[2];
        Assert.Equal(1028, bins.Length);
        Assert.Equal(64, Array.IndexOf(bins, bins[..1025].Max()));
        Assert.Equal(1.25f, bins[64], 6);
        Assert.Equal(.625f, bins[63], 6);
        Assert.Equal(.625f, bins[65], 6);
        Assert.InRange(bins[66], 0f, 1e-7f);
    }

    [Fact]
    public void 直流和奈奎斯特频率不重复计入镜像()
    {
        float[] bins = Analyze(Signal(4800, i => .25 + (i % 2 == 0 ? .5 : -.5)))[2];
        Assert.Equal(.25f, bins[0], 6);
        Assert.Equal(.5f, bins[1024], 6);
    }

    [Fact]
    public void 线性扫频的峰值随每跳起点移动()
    {
        float[] samples = Signal(48_000, i =>
        {
            double time = i / 48_000d;
            return Math.Sin(Math.Tau * (450 * time + 3000 * time * time));
        });
        var frames = Analyze(samples);
        Assert.Equal(50, frames.Count);
        for (int i = 2; i < frames.Count - 1; i++)
        {
            int peak = Array.IndexOf(frames[i], frames[i][..1025].Max());
            double expected = 450 + 6000 * i * .02;
            Assert.InRange(Math.Abs(peak * 48_000d / 2048 - expected), 0, 12);
        }
    }

    [Fact]
    public void 统计保留波形符号和短尾实际样本数()
    {
        var samples = new float[962];
        samples[0] = -.5f;
        samples[960] = -.75f;
        samples[961] = 1;
        var frames = Analyze(samples, 61);
        Assert.Equal((float)Math.Sqrt(.25 / 960), frames[0][1025]);
        Assert.Equal(.5f, frames[0][1026]);
        Assert.Equal(-.5f, frames[0][1027]);
        Assert.Equal((float)Math.Sqrt(1.5625 / 2), frames[1][1025]);
        Assert.Equal(1f, frames[1][1026]);
        Assert.Equal(-.75f, frames[1][1027]);
    }

    [Theory]
    [InlineData(1, 1)]
    [InlineData(959, 1)]
    [InlineData(960, 1)]
    [InlineData(961, 2)]
    [InlineData(1024, 2)]
    [InlineData(1920, 2)]
    [InlineData(1921, 3)]
    [InlineData(48_624, 51)]
    public void 静音和最后一个短步长与旧分析计数一致(int count, int expected)
    {
        var frames = Analyze(new float[count]);
        Assert.Equal(expected, frames.Count);
        foreach (var frame in frames)
        {
            Assert.Equal(1028, frame.Length);
            Assert.All(frame, value => Assert.Equal(0f, value));
        }
    }

    [Fact]
    public void 首尾脉冲按窗中心对齐并补零且每跳输出独立()
    {
        var samples = new float[961];
        samples[0] = 1;
        samples[960] = .5f;
        var frames = Analyze(samples);
        Assert.Equal(2, frames.Count);
        Assert.NotSame(frames[0], frames[1]);
        double edge = .5 + .5 * Math.Cos(Math.Tau * 960 / 2048);
        Assert.Equal((float)((1 + .5 * edge) / 1024), frames[0][0], 9);
        Assert.Equal((float)((.5 + edge) / 1024), frames[1][0], 9);
    }

    [Fact]
    public void 解码中即发出完整窗且分块不改变任何频带()
    {
        float[] samples = Signal(10_003, i => Math.Sin(i * .04) + .2 * Math.Cos(i * .17));
        List<float[]> frames = [];
        AudioSpectrumBuilder builder = new(frames.Add);
        builder.Append(samples.AsSpan(0, 1023), CancellationToken.None);
        Assert.Empty(frames);
        builder.Append(samples.AsSpan(1023, 1), CancellationToken.None);
        Assert.Single(frames);
        builder.Append(samples.AsSpan(1024), CancellationToken.None);
        builder.Complete(CancellationToken.None);
        foreach (int chunk in new[] { 1, 959, 960, 2048, samples.Length })
        {
            var actual = Analyze(samples, chunk);
            Assert.Equal(frames.Count, actual.Count);
            for (int i = 0; i < frames.Count; i++) Assert.Equal(frames[i], actual[i]);
        }
    }

    [Fact]
    public void 拒绝空音轨非有限采样与频带溢出()
    {
        Assert.Equal("AudioEmptyDecodedStream", Assert.Throws<AudioAnalysisException>(() => Analyze([])).Code);
        foreach (float invalid in new[] { float.NaN, float.PositiveInfinity, float.NegativeInfinity })
            Assert.Equal("NonFiniteAudioSample", Assert.Throws<AudioAnalysisException>(() => Analyze([invalid])).Code);
        float[] overflow = Signal(4800, i => i % 4 < 2 ? float.MaxValue : -float.MaxValue);
        Assert.Equal("NonFiniteAudioSpectrum", Assert.Throws<AudioAnalysisException>(() => Analyze(overflow)).Code);
    }

    [Fact]
    public void 解码中途或补尾前取消均不再发出新窗()
    {
        using CancellationTokenSource stop = new();
        int emitted = 0;
        AudioSpectrumBuilder builder = new(_ => { emitted++; stop.Cancel(); });
        Assert.Throws<OperationCanceledException>(() => builder.Append(new float[4800], stop.Token));
        Assert.Equal(1, emitted);
        AudioSpectrumBuilder tail = new(_ => emitted++);
        tail.Append([1f], CancellationToken.None);
        Assert.Throws<OperationCanceledException>(() => tail.Complete(stop.Token));
        Assert.Equal(1, emitted);
    }

    private static float[] Signal(int count, Func<int, double> value)
        => Enumerable.Range(0, count).Select(i => (float)value(i)).ToArray();

    private static List<float[]> Analyze(float[] samples, int chunk = 4096)
    {
        List<float[]> frames = [];
        AudioSpectrumBuilder builder = new(frames.Add);
        for (int i = 0; i < samples.Length; i += chunk)
            builder.Append(samples.AsSpan(i, Math.Min(chunk, samples.Length - i)), CancellationToken.None);
        builder.Complete(CancellationToken.None);
        return frames;
    }
}
