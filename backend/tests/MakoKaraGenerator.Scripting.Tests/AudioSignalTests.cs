using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class AudioSignalTests
{
    private static AudioFeatures Track(Action? read = null) => AudioFeatures.NotAnalyzed.WithSpectrum(80_001, 5,
        (i, bins) =>
        {
            read?.Invoke();
            bins[3] = i is 1 or 2 ? 1 : 0;
            bins[4] = .25f;
            bins[64] = .75f;
            bins[1024] = .5f;
        }, i => (i * .25f, i, 1 - i), "main");

    [Fact]
    public void 预烘结果可跳转倒序和跨实例读取且相同频带只扫描一遍()
    {
        int reads = 0;
        var track = Track(() => reads++);
        var view = track.ForCapabilities(true, false);
        var mix = view.Mix;
        var bass = mix.Band(20, 120).Smooth(40).Remap(0, 1, 1, 1.5);
        Assert.Same(bass, mix.Band(20, 120).Smooth(40).Remap(0, 1, 1, 1.5));
        var other = track.ForCapabilities(true, false).Mix.Band(20, 120).Smooth(40).Remap(0, 1, 1, 1.5);
        view.CloseDeclarations();
        Assert.Throws<EffectOutputException>(() => mix.Band(20, 120));
        Assert.Throws<EffectOutputException>(() => bass.Integral());
        foreach (long timeUs in new long[] { 40_550, 19_999, 60_000, 80_000, 20_000, 0, 20_000 })
            Assert.Equal(other.Sample(timeUs), bass.Sample(timeUs));
        Assert.Equal(1.125f, bass.Sample(0));
        Assert.Equal(1.3125f, bass.Sample(20_000));
        Assert.Equal(1.5f, bass.Sample(40_000));
        Assert.Equal(1.3125f, bass.Sample(60_000));
        Assert.Equal(1.125f, bass.Sample(80_000));
        Assert.Null(bass.Sample(80_001));
        Assert.Equal(AudioAvailability.OutsideRange, bass.AvailabilityAt(-1));
        Assert.Equal(5, reads);
    }

    [Fact]
    public void 单侧频带按半开Hz取峰并包含奈奎斯特点()
    {
        var mix = Track().ForCapabilities(true, false).Mix;
        Assert.Equal(0f, mix.Band(1000, 1500).Sample(0));
        Assert.Equal(.75f, mix.Band(1500, 1510).Sample(0));
        Assert.Equal(.5f, mix.Band(23_999, 24_000).Sample(0));
        Assert.Throws<ArgumentOutOfRangeException>(() => mix.Band(50, 50));
        Assert.Throws<ArgumentOutOfRangeException>(() => mix.Band(-1, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => mix.Band(0, 24_001));
    }

    [Fact]
    public void 延迟平滑攻放积分与标量混合都按绝对时间网格计算()
    {
        var mix = Track().ForCapabilities(true, false).Mix;
        var pulse = mix.Band(50, 75);
        var envelope = pulse.AttackRelease(0, 20);
        Assert.Equal((float)Math.Exp(-2), envelope.Sample(80_000)!.Value, 6);
        Assert.Equal(1f, envelope.Sample(20_000));
        Assert.Equal((float)Math.Exp(-1), envelope.Sample(60_000)!.Value, 6);
        Assert.Equal(0f, pulse.Delay(21).Sample(40_000));
        Assert.Equal(1f, pulse.Delay(21).Sample(60_000));
        Assert.Equal(0f, pulse.Integral().Sample(20_000));
        Assert.Equal(.04f, pulse.Integral().Sample(60_000));
        Assert.Equal(.625f, pulse.Mix(mix.Rms(), .5).Sample(20_000));
        Assert.Equal(-1f, mix.Waveform().Sample(40_000));
        Assert.Equal(1f, mix.Peak().Clamp().Sample(80_000));
        Assert.Equal(mix.SpectralCentroid(60_000), mix.SpectralCentroid().Sample(60_000));
        Assert.Equal(mix.SpectralFlux(20_000), mix.SpectralFlux().Sample(20_000));
        Assert.Throws<ArgumentOutOfRangeException>(() => pulse.Smooth(double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() => pulse.Delay(-1));
        Assert.Throws<EffectOutputException>(() => pulse.Remap(0, 1, 0, double.MaxValue));
    }

    [Fact]
    public void 向量和颜色逐分量处理且缺失轨不补成静音()
    {
        var mix = Track().ForCapabilities(true, false).Mix;
        var x = mix.Rms(); var y = mix.Waveform();
        var vector = mix.Vector(x, y).Smooth(40);
        var color = mix.Color(x, y, mix.Peak()).Smooth(40);
        Assert.Equal(new Vector2(.375, -.5), vector.Sample(40_000));
        Assert.Equal(new ColorRgba(.375, 0, 1, 1), color.Sample(40_000));
        Assert.Equal(ColorRgba.Transparent, color.Delay(40).Sample(0));
        var missing = AudioFeatures.NotAnalyzed.ForCapabilities(true, false).Mix.Rms().Integral();
        Assert.Equal(AudioAvailability.NotAnalyzed, missing.Availability);
        Assert.Null(missing.Sample(0));
        Assert.Throws<EffectOutputException>(() => x.Mix(missing, .5));
    }

    [Fact]
    public void 频带和节点限额逐实例扣除且预烘可取消()
    {
        var track = Track();
        var mix = track.ForCapabilities(true, false).Mix;
        for (int i = 0; i < 8; i++) _ = mix.Band(i * 100, i * 100 + 100);
        Assert.Equal("AudioSignalBudgetExceeded", Assert.Throws<EffectOutputException>(() => mix.Band(1500, 1510)).Code);
        var other = track.ForCapabilities(true, false).Mix;
        var start = other.Band(1500, 1510);
        for (int i = 1; i < 64; i++) _ = start.Delay(i * 20);
        Assert.Equal("AudioSignalBudgetExceeded", Assert.Throws<EffectOutputException>(() => start.Integral()).Code);
        using CancellationTokenSource stop = new();
        var cancelled = Track(stop.Cancel).ForCapabilities(true, false, stop.Token).Mix;
        Assert.Throws<OperationCanceledException>(() => cancelled.Band(0, 125));
    }

    [Fact]
    public async Task 作者能保存三类信号并在两次求值中读取()
    {
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var result = await compiler.CompileAsync([new("src/BandProbe.cs", """
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record Data(Signal<float> Level, Signal<Vector2> Move, Signal<ColorRgba> Tint) : PreparedEffect;
            public sealed class BandProbe : IPureVisualEffect<Data>
            {
                public Data Declare(DeclareContext source)
                {
                    var mix = source.Audio.Mix;
                    var level = mix.Band(40, 120).Smooth(windowMs: 80).Remap(0, 1, 1, 1.5);
                    return new(level, mix.Vector(level, mix.Rms()), mix.Color(mix.Peak(), level, mix.Waveform()));
                }
                public void Evaluate(in TextFrame frame, Data data, TextOutput output)
                {
                    _ = data.Level.Sample(frame.TimeUs) ?? 0f;
                    _ = data.Move.Sample(frame.TimeUs) ?? Vector2.Zero;
                }
                public void EvaluateVisuals(in VisualFrame frame, Data data, VisualOutput output)
                {
                    _ = data.Tint.Sample(frame.TimeUs) ?? ColorRgba.Transparent;
                }
            }
            """)], ["BandProbe"]);
        Assert.True(result.Succeeded, string.Join('\n', result.Diagnostics));
    }
}
