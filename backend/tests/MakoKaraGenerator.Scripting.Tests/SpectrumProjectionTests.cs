using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Projection;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class SpectrumProjectionTests
{
    [Fact]
    public void 音源与轨身份独立绑定且每个实例单独授权()
    {
        string hash = new('a', 64);
        var stream = new MemoryStream();
        var row = new float[AudioSpectrumTrack.RowValues];
        row[64] = .5f;
        row[^3] = .25f;
        row[^2] = .5f;
        row[^1] = -.375f;
        using (var writer = new AudioSpectrumTrackWriter(stream, hash))
        {
            writer.Append(row);
            writer.Append(new float[row.Length]);
            writer.Complete(new('b', 64), 961);
        }
        using var track = AudioSpectrumTrack.Open(stream, hash);
        ProjectSnapshot basis = new() { Name = "probe", EffectInputsFingerprint = "effects",
            AudioMedia = new(hash, 8000, "probe.wav"), AudioPath = "probe.wav" };
        var snapshot = basis with { AudioSpectrum = track };
        Assert.NotEqual(ProjectRuntimeEffectInputs.Fingerprint(basis), ProjectRuntimeEffectInputs.Fingerprint(snapshot));
        Assert.Equal("effects", ProjectRuntimeEffectInputs.Fingerprint(basis));
        Assert.Throws<ArgumentException>(() => ProjectAudioProjection.Create(snapshot with { AudioMedia = new(new('f', 64), 4, "other") }));
        var source = ProjectAudioProjection.Create(snapshot);
        Assert.Equal(AudioAvailability.NotAnalyzed, source.Availability);
        var view = source.ForCapabilities(true, false);
        var rhythm = source.ForCapabilities(false, true);
        Assert.Throws<EffectOutputException>(() => rhythm.Mix);
        Assert.Throws<EffectOutputException>(() => view.Rhythm);
        Assert.Throws<EffectOutputException>(() => source.Mix);
        view.CloseDeclarations();
        Assert.Equal(0f, view.Mix.Peak(20_000));
        Assert.Null(view.Mix.Peak(20_021));
        Assert.Equal(.25f, view.Mix.Rms(0));
        Assert.Equal(-.375f, view.Mix.Waveform(0));
        Assert.Equal(.5f, view.Mix.Spectrum(19_999).Bins[64]);
        Assert.Equal(AudioAvailability.OutsideRange, view.Mix.Spectrum(20_021).Availability);
    }

    [Fact]
    public async Task 真实作者脚本可保存预烘信号并按歌曲时钟读取()
    {
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var result = await compiler.CompileAsync([new("src/Pulse.cs", """
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record Data(Signal<float> Low) : PreparedEffect;
            public sealed class Pulse : IPureKaraokeEffect<Data>
            {
                public Data Declare(DeclareContext source) => new(source.Audio.Mix.Band(20, 120).Smooth(80));
                public void Evaluate(in TextFrame frame, Data data, TextOutput output)
                {
                    float value = data.Low.Sample(frame.TimeUs) ?? 0f;
                    var point = Motion.Linear(new Point2(0, 0), new Vector2(20, 30), frame.TimeUs);
                    _ = frame.Audio.Mix.Spectrum(frame.TimeUs, FrequencyScale.Mel, 32).Bins.Length;
                    _ = frame.Audio.Rhythm.Beats().Length;
                }
            }
            """)], ["Pulse"]);
        Assert.True(result.Succeeded, string.Join('\n', result.Diagnostics));
    }
}
