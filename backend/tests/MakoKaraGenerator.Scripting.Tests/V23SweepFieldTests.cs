using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V23SweepFieldTests
{
    private static readonly ImmutableArray<SweepSegment> Beats =
        [new(new(100, 200), 0, .25), new(new(300, 500), .25, 1)];

    [Theory]
    [InlineData(0, 40, 1)]
    [InlineData(40, 0, -1)]
    public void 双向扫字的暂停首达年龄与过渡带一致(int start, int end, int direction)
    {
        var path = new TextProgressPath(start, end, 8, 5);
        var paused = SweepSample.At(path, Beats, 250);
        Assert.True(paused.InGap);
        Assert.Equal(0, paused.Speed);
        Assert.Equal(direction, paused.Direction);
        Assert.Equal(new Point2(start + 10 * direction, 8), paused.Position);
        Assert.Equal(Beats[0], paused.Segment);
        Assert.True(paused.TryArrivalTime(paused.Position, out var first));
        Assert.Equal(200, first);
        Assert.True(paused.TryAge(paused.Position, out var age));
        Assert.Equal(50, age);
        var ahead = path.At(.625, CursorAnchorMode.AdvanceCenter);
        Assert.True(paused.TryAge(ahead, out var future));
        Assert.Equal(-150, future);
        Assert.Equal(15, paused.Distance(ahead));
        Assert.Equal(0, paused.Coverage(ahead));
        Assert.Equal(.125, paused.Coverage(ahead, 40));
        var moving = SweepSample.At(path, Beats, 400);
        Assert.False(moving.InGap);
        Assert.Equal(150_000, moving.Speed);
        Assert.Equal(.5, moving.Coverage(ahead, 1));
        Assert.Equal(0, SweepSample.At(path, Beats, 99).Coverage(new(start, 4)));
        Assert.Equal(1, SweepSample.At(path, Beats, 500).Coverage(new(end, 4)));
        Assert.False(moving.TryArrivalTime(new(-1, 0), out _));
        Assert.False(moving.TryArrivalTime(new(41, 0), out _));
        Assert.Throws<ArgumentOutOfRangeException>(() => moving.Coverage(default, -1));
    }

    [Fact]
    public void 零宽未定时和停顿处单精度端点不伪造时刻()
    {
        Assert.False(SweepSample.At(new(0, 0, 0, 0), Beats, 250).IsAvailable);
        Assert.False(SweepSample.At(new(0, 10, 0, 0), [], 250).TryAge(default, out _));
        Assert.False(SweepSample.At(null, Beats, 250).TryArrivalTime(default, out _));
        var sample = SweepSample.At(new(8192, 8210.123f, 0, 0), Beats, 250);
        Assert.True(sample.TryArrivalTime(sample.Position, out var time));
        Assert.Equal(200, time);
    }

    [Fact]
    public void 墨迹按所属装载与填充规则取区间且要求能力和当前阶段()
    {
        var frame = Create(true);
        var unit = Assert.Single(frame.Clusters);
        var field = frame.Sweep.Get(unit.Target);
        Assert.True(field.IsAvailable);
        Assert.Equal(new Vector2(1, 0), field.Tangent);
        Assert.Equal(new Vector2(0, 1), field.Normal);
        var spans = field.GetInkSpans(unit);
        Assert.Equal([new InkSpan(new(10, 0), new(10, 4)), new InkSpan(new(10, 6), new(10, 10))], spans.ToArray());
        var other = new TextClusterTarget(unit.Target.TokenId, new("other"), new("unit"), 0);
        Assert.False(frame.Sweep.Get(other).IsAvailable);
        Assert.Empty(field.GetInkSpans(other));
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => Create(false).Sweep.Get(unit.Target).Progress).Code);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => frame.Shapes.GetStatus(unit.Target)).Code);
        frame.GeometryIndex.Invalidate();
        Assert.Equal("InvalidTextGeometryStage", Assert.Throws<EffectOutputException>(() => frame.Sweep.Get(unit.Target).Progress).Code);
    }

    internal static TextFrame Create(bool grant)
    {
        var token = new SourceToken(new("a"), new("branch"), new("line"), "O", new(100, 500), SourceTimingStatus.Edited, 0);
        ContentCatalog content = new([new(token.BranchId, "main", "primary", 0, [token.LineId])],
            [new(token.LineId, token.BranchId, "O", null, SourceTimingStatus.Missing, 0, [token.Id], [])], [token], []);
        DeclareContext source = new(content, new(content, [], [], [], []), ParameterValues.Empty, AudioFeatures.NotAnalyzed,
            ResourceCatalog.Empty, 42, TimelineIndex.Empty, new(640, 360), new("sweep"))
            { GrantedCapabilities = grant ? ["sweep.ink"] : [] };
        var line = new FrameLine(token.LineId, token.BranchId, new("first"), new("node"), new("group"), new("program"),
            null, null, DisplayPhase.Performing, 1);
        GeometrySample geometry = new() { Baseline = new(0, 8), AdvanceBounds = new(0, 0, 40, 10),
            BaseWorldMatrix = Affine2.Translation(10, 20), CanTransformIndependently = true };
        var outline = new GlyphOutline(new Path2Builder().MoveTo(new(0, 0)).LineTo(new(40, 0)).LineTo(new(40, 10))
            .LineTo(new(0, 10)).Close().MoveTo(new(5, 4)).LineTo(new(15, 4)).LineTo(new(15, 6)).LineTo(new(5, 6))
            .Close().Build(), PathFillRule.EvenOdd);
        TextClusterGeometrySample cluster = new(new(token.Id, line.BindingId, new("unit"), 0), [token.Id], 0, 1, geometry)
            { ShapeSource = _ => new(GlyphOutlineStatus.Available, outline) };
        TokenGeometrySample family = new() { BranchId = token.BranchId, LineId = token.LineId, WithRuby = new(token.Id, line.BindingId),
            BaseOnly = new(token.Id, line.BindingId), BaseGeometry = geometry, FamilyGeometry = geometry, Clusters = [cluster],
            ProgressPath = new(0, 40, 8, 5), SweepSegments = Beats };
        return new(source, new(250, BaselineStyles.Empty, new() { LinesInBinding = [line] }, [family], [], [], [],
            new EffectBinding.Project(), OutputMode.Opaque));
    }
}
