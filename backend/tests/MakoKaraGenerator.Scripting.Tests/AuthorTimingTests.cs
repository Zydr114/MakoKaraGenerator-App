using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class AuthorTimingTests
{
    private static SourceLine Line { get; } = new(new("line"), new("branch"), "あ", new(1_000_000, 1_900_000),
        SourceTimingStatus.Confirmed, 0, [], []);
    private static FrameLine Presentation { get; } = new(Line.Id, Line.BranchId, new("binding"), new("node"),
        new("parent"), new("program"), null, null, DisplayPhase.Retained, 1);

    [Fact]
    public void 入场给开唱预留稳定时间并按装载限制退场()
    {
        TextLineLoad load = new(Presentation, TextLinePhase.ExitReplica, 2_010_000, 140_000, .5, 700_000);
        var timing = LineAnimationWindow.Fit(load, Line, enterUs: 400_000, exitUs: 250_000,
            attackUs: 1_200_000, releaseUs: 120_000, settleUs: 50_000);
        Assert.Equal(new Window(700_000, 250_000), timing.Enter);
        Assert.Equal(new Window(1_000_000, 900_000), timing.Attack);
        Assert.Equal(new Window(1_780_000, 120_000), timing.Release);
        Assert.Equal(new Window(2_010_000, 140_000), timing.Exit);
        Assert.Equal(.5, timing.Exit!.Value.Normalize(2_080_000));
        Assert.Throws<ArgumentException>(() => LineAnimationWindow.Fit(load, Line with { Id = new("foreign") }, 0, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => LineAnimationWindow.Fit(load, Line, -1, 0));
    }

    [Theory]
    [InlineData(999_999)]
    [InlineData(1_000_000)]
    [InlineData(1_010_000)]
    public void 短预读与缺时间在揭示时直接可见(long reveal)
    {
        TextLineLoad load = new(Presentation, TextLinePhase.Active, null, 0, 0, reveal);
        var timing = LineAnimationWindow.Fit(load, Line, 200_000, 40_000, minimumEnterUs: 50_000);
        Assert.Equal(1, timing.Enter.Normalize(reveal));
        Assert.Null(timing.Exit);
        var noTime = LineAnimationWindow.Fit(load, Line with { TimeRange = null }, 200_000, 40_000);
        Assert.Null(noTime.Attack);
        Assert.Null(noTime.Release);
        Assert.Equal(1, noTime.Enter.Normalize(reveal));
    }

    [Fact]
    public void 演唱包络衰减快音不从整行推测逐字重音()
    {
        PerformanceSample sample = new(new(0, 80_000), 80_000, 40_000, .5, true, false, ProgressSource.Token);
        Assert.Equal(.5, SingingEnvelope.Pulse(sample));
        Assert.Equal(1, SingingEnvelope.Pulse(sample, 0));
        Assert.Equal(.5, SingingEnvelope.Pulse(sample with { ProgressSource = ProgressSource.RubySegment }));
        Assert.Equal(0, SingingEnvelope.Pulse(sample with { ProgressSource = ProgressSource.Line }));
        Assert.Equal(0, SingingEnvelope.Pulse(sample with { Progress = 1 }));
        Assert.Equal(0, SingingEnvelope.Pulse(sample with { Progress = 0 }));
        Assert.Equal(0, SingingEnvelope.Pulse(sample with { Progress = null }));
        Assert.Equal(0, SingingEnvelope.Pulse(sample with { IsCurrent = false }));
        Assert.Throws<ArgumentOutOfRangeException>(() => SingingEnvelope.Pulse(sample, -1));
    }

    [Fact]
    public void 拍相位在零点前后折返并支持反向拖动与大时钟()
    {
        var clock = new BeatClock(128, 2_000_000);
        Assert.Equal(468_750, clock.BeatDurationUs);
        Assert.Equal(1, clock.BeatAt(2_468_750));
        Assert.Equal(.25, clock.Phase(2_468_750, 4));
        Assert.Equal(0, clock.Phase(3_875_000, 4));
        Assert.Equal(.75, clock.Phase(1_531_250, 4));
        Assert.Equal(.25, clock.Phase(2_468_750, 4));
        Assert.Equal(.5, new BeatClock(120, long.MaxValue).Phase(long.MaxValue - 250_000));
        Assert.Throws<ArgumentOutOfRangeException>(() => clock.Phase(1, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => new BeatClock(0));
        Assert.Throws<ArgumentOutOfRangeException>(() => new BeatClock(double.NaN));
    }

    [Fact]
    public void 分段相对原点按行开唱选取且不受跨段影响()
    {
        var scenes = new SectionMap<string>("none", [(0, "a"), (1_200_000, "b")]);
        Assert.Equal("a", scenes.ForLine(Line));
        Assert.Equal("b", scenes.At(1_200_000));
        Assert.Equal("a", scenes.At(1_200_000, 1));
        Assert.Equal("b", scenes.ForLine(Line, -200_000));
        Assert.Equal("none", scenes.ForLine(Line with { TimeRange = null }));
        Assert.Equal("none", scenes.At(long.MinValue, long.MaxValue));
        Assert.Equal("b", scenes.At(long.MaxValue, long.MinValue));
        Assert.Equal(2, new SectionMap<int>(2, []).At(100));
        Assert.Throws<ArgumentException>(() => new SectionMap<int>(0, [(1, 2), (1, 3)]));
        Assert.Throws<ArgumentException>(() => new SectionMap<int>(0, [(3, 2), (1, 3)]));
    }

    [Theory]
    [InlineData("string", true)]
    [InlineData("int[]", false)]
    [InlineData("TextGeometryIndex", false)]
    public async Task 分段内容同样必须递归只读(string kind, bool allowed)
    {
        string script = $$"""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record State(SectionMap<{{kind}}> Scenes) : PreparedEffect;
            public sealed class Cue : IPureKaraokeEffect<State>
            {
                public State Declare(DeclareContext source) => new(new(default!, []));
                public void Evaluate(in TextFrame frame, State state, TextOutput output) { }
            }
            """;
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var result = await compiler.CompileAsync([new("src/Cue.cs", script)], ["Cue"]);
        if (allowed) Assert.True(result.Succeeded, string.Join('\n', result.Diagnostics));
        else Assert.Contains(result.Diagnostics, d => d.Code == "MKV2004");
    }
}
