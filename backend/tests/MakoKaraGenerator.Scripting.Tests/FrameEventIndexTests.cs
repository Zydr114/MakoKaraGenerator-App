using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting.Projection;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class FrameEventIndexTests
{
    [Fact]
    public void 边界半开且重复倒序查询沿用固定源事件身份()
    {
        var timeline = TimelineProjection.Create(TimelineProjectionTests.Source(), ReplayReason.Seek);
        var events = new FrameEvents(Index(timeline), 2000);
        FrameEventFilter starts = new(FrameEventKind.TokenStarted);
        Assert.Equal("a", events.Previous(starts, 1999)!.TokenId!.Value.Value);
        Assert.Equal("b", events.Previous(starts)!.TokenId!.Value.Value);
        Assert.Equal(4000, events.Next(starts)!.TimeUs);
        Assert.Equal(2000, events.Next(starts, 1999)!.TimeUs);
        Assert.Null(events.Next(starts, 4001));
        Assert.Null(events.Previous(starts, 999));
        Assert.Empty(events.Query(2000, 2000));
        Assert.Single(events.Query(1000, 2000, starts));
        Assert.Equal(2, events.Count(starts, new(1000, 2001)));
        Assert.Equal(FrameEventKind.TokenCompleted, events.Query(2000, 2001)[0].Kind);
        Assert.Equal(FrameEventKind.TokenStarted, events.Query(2000, 2001)[1].Kind);
        Assert.Equal(3, events.Count(starts));
        Assert.Null(events.Nth(starts, 3));
        var id = events.Nth(starts, 1)!.EventId;
        Assert.Equal(2, events.Ordinal(starts, id));
        Assert.Null(events.Ordinal(new(FrameEventKind.TokenCompleted), id));
        var mapped = timeline.Events.Where(item => item is BindingTimelineEvent or TokenPerformanceEvent or CursorTransitionEvent);
        Assert.Equal(mapped.Select(item => item.EventId), events.Query(0, 10000).Select(item => item.EventId));
        Assert.NotEmpty(timeline.CursorTransitions);
        Assert.Equal(timeline.CursorTransitions.Select(item => item.EventId),
            events.Query(0, 10000, new(FrameEventKind.PlaybackHeadChanged)).Select(item => item.EventId));
        Assert.All(events.Query(0, 10000, new(FrameEventKind.LineRevealed)),
            item => Assert.Equal(Assert.IsType<BindingEntered>(item.SourceEvent).Binding.BindingId, item.BindingId));
    }

    [Fact]
    public void 注音仅按定时片段建立独立事件且不改变旧表()
    {
        var snapshot = TimedRubyFixture.Create([
            RubyTextSegment.Create("first", "か", new(100_000, 300_000), TimingStatus.Imported),
            RubyTextSegment.Create("missing", "な"),
            RubyTextSegment.Create("second", "え", new(300_000, 500_000), TimingStatus.Confirmed)]);
        var timeline = TimelineProjection.Create(snapshot, ReplayReason.Initial);
        var source = new TimelineIndex(timeline.Events);
        var events = new FrameEvents(new(source, timeline.Content, timeline.Content.Ruby, default), 300_000);
        FrameEventFilter starts = new(FrameEventKind.RubyStarted);
        Assert.Equal(2, events.Count(starts));
        Assert.Equal("second", events.Previous(starts)!.SegmentId);
        Assert.Equal("first", events.Previous(new(FrameEventKind.RubyCompleted))!.SegmentId);
        Assert.Equal("か", events.Nth(starts, 0)!.SourceText);
        Assert.Equal(timeline.Content.Ruby[0].Id, events.Nth(starts, 0)!.RubyId);
        Assert.Equal(timeline.Content.Ruby[0].BaseTokenId, events.Nth(starts, 0)!.TokenId);
        Assert.Null(events.Nth(starts, 0)!.BindingId);
        Assert.Equal<TimelineEvent>(timeline.Events, source.Events);
        var replay = new FrameEvents(Index(TimelineProjection.Create(snapshot, ReplayReason.Export)), 0);
        Assert.Equal(events.Query(0, 500_001).Select(item => item.EventId), replay.Query(0, 500_001).Select(item => item.EventId));
    }

    [Fact]
    public void 合唱按继承和覆盖匹配且重复序号先于时间窗()
    {
        var snapshot = TimelineProjectionTests.Source();
        var branch = snapshot.Lyrics.PrimaryBranch!;
        var line = branch.Lines[0] with { PerformerIds = ["x", "y"],
            Tokens = branch.Lines[0].Tokens.SetItem(2, branch.Lines[0].Tokens[2] with { PerformerIds = ["x"] }) };
        snapshot = snapshot with
        {
            Performers = [PerformerDefinition.Create("x", "甲", new(255, 64, 32, 128)),
                PerformerDefinition.Create("y", "乙", new(0, 128, 255, 255))],
            Lyrics = snapshot.Lyrics with { Branches = [branch with { Lines = branch.Lines.SetItem(0, line) }] },
        };
        var events = new FrameEvents(Index(TimelineProjection.Create(snapshot, ReplayReason.Initial)), 0);
        const FrameEventKind kind = FrameEventKind.TokenStarted;
        Assert.Equal(3, events.Count(new(kind, new("x"))));
        Assert.Equal(2, events.Count(new(kind, new("y"))));
        var item = Assert.Single(events.Query(3000, 5000, new(kind, new("y"), "请", repeat: 2)));
        Assert.Equal("c", item.TokenId!.Value.Value);
        Assert.Equal(1, events.Count(new(kind, sourceEventId: item.EventId)));
        Assert.Equal(0, events.Count(new(kind, new("x"), "请", 2, item.EventId)));
        Assert.Equal(0, events.Count(new(kind, sourceText: "问")));
    }

    [Fact]
    public void 建立预算取消与非法筛选受限()
    {
        var timeline = TimelineProjection.Create(TimelineProjectionTests.Source(), ReplayReason.Initial);
        Assert.Throws<OperationCanceledException>(() => Index(timeline, token: new(true)));
        foreach (var budget in new TimelineIndexBudget[] { new() { MaximumEvents = 1 }, new() { MaximumKeys = 1 }, new() { MaximumReferences = 1 } })
            Assert.Equal("TimelineIndexBudgetExceeded", Assert.Throws<EffectOutputException>(() => Index(timeline, budget)).Code);
        Assert.Throws<ArgumentOutOfRangeException>(() => new FrameEventFilter(repeat: 0));
        Assert.Throws<ArgumentException>(() => new FrameEventFilter(performerId: default(PerformerId)));
        Assert.Throws<ArgumentException>(() => new FrameEventFilter(sourceEventId: default(EventId)));
        Assert.Throws<ArgumentOutOfRangeException>(() => new FrameEventFilter((FrameEventKind)19));
    }

    private static FrameEventIndex Index(TimelineProjection timeline, TimelineIndexBudget? budget = null, CancellationToken token = default)
        => new(new(timeline.Events), timeline.Content, timeline.Content.Ruby, token, budget);
}
