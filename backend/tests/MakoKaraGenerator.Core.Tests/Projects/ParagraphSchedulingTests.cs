using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Core.Tests.Projects;

public sealed class ParagraphSchedulingTests
{
    private const long Second = 1_000_000;
    private static readonly SlotSequenceAnimationProfile Hold = SlotSequenceAnimationProfile.Default with
    {
        RetentionPolicy = SlotRetentionPolicy.UntilSlotReplacement,
    };

    private static LyricLine Row(string id, long start, long end) =>
        LyricLine.Create(id, id, new(start * Second, end * Second), TimingStatus.Edited);

    private static LyricLine Sung(string id, long start, long end, long first, long last) =>
        Row(id, start, end) with { Tokens = [LyricToken.Create(id + "-token", id, new(first * Second, last * Second), TimingStatus.Edited)] };

    [Fact]
    public void 同槽实际替换前保持唱完状态末两行在同一半开边界离开()
    {
        LyricLine[] rows = [Row("A", 0, 2), Row("B", 2, 4), Row("C", 4, 6), Row("D", 6, 8)];
        var plan = SlotSequenceAnimationScheduler.Build(rows, Hold);
        Assert.Equal([(0, 0L, 3 * Second), (1, Second, 5 * Second), (0, 3 * Second, 8 * Second), (1, 5 * Second, 8 * Second)],
            plan.Select(row => (row.SlotIndex, row.RevealTimeUs, row.HideTimeUs)));
        var atReplacement = SlotSequenceAnimationScheduler.Sample(rows, 3 * Second, Hold);
        Assert.Equal(["B", "C"], atReplacement.Select(row => row.LineId));
        var atEnd = SlotSequenceAnimationScheduler.Sample(rows, 7 * Second, Hold);
        Assert.Equal([("C", 1d), ("D", .5d)], atEnd.Select(row => (row.LineId, row.LineProgress)));
        Assert.Empty(SlotSequenceAnimationScheduler.Sample(rows, 8 * Second, Hold));
        Assert.Equal(6 * Second, rows[2].Time!.Value.EndUs);
    }

    [Fact]
    public void 奇数句末保留最后两个槽位后停唱达到阈值即重置首槽和触发时钟()
    {
        LyricLine[] rows = [Row("A", 0, 2), Row("B", 2, 4), Row("C", 4, 6), Row("D", 14, 16), Row("E", 16, 18)];
        var settings = new LyricParagraphSettings();
        var plan = SlotSequenceAnimationScheduler.Build(rows, Hold, paragraphs: settings);
        Assert.Equal([0, 1, 0, 0, 1], plan.Select(row => row.SlotIndex));
        Assert.Equal([3 * Second, 6 * Second, 6 * Second, 18 * Second, 18 * Second], plan.Select(row => row.HideTimeUs));
        Assert.Equal(14 * Second, plan[3].RevealTimeUs);
        Assert.Empty(SlotSequenceAnimationScheduler.Sample(rows, 6 * Second, Hold, settings));
        Assert.Equal((0, 3), LyricParagraphResolver.Range(rows, 2, settings));
        Assert.Equal((3, 5), LyricParagraphResolver.Range(rows, 3, settings));
        var uninterrupted = SlotSequenceAnimationScheduler.Build(rows, Hold, paragraphs: null);
        Assert.Equal(1, uninterrupted[3].SlotIndex);
        Assert.Equal(5 * Second, uninterrupted[3].RevealTimeUs);
        Assert.Equal((0, 5), LyricParagraphResolver.Range(rows, 3, null));
    }

    [Fact]
    public void 从首个有效字起唱计算段首提前量且与前奏取较早者并受前段演唱末端限制()
    {
        LyricLine[] rows = [Sung("A", 1, 19, 2, 4), Sung("B", 19, 23, 20, 22)];
        var settings = new LyricParagraphSettings { LeadUs = Second };
        var plan = SlotSequenceAnimationScheduler.Build(rows, Hold, paragraphs: settings);
        Assert.Equal(Second, plan[0].RevealTimeUs);
        Assert.Equal(4 * Second, plan[0].HideTimeUs);
        Assert.Equal(19 * Second, plan[1].RevealTimeUs);
        Assert.Equal(22 * Second, plan[1].HideTimeUs);
        var cues = new Dictionary<string, TimeRange> { ["B"] = new(16 * Second, 20 * Second) };
        Assert.Equal(16 * Second, SlotSequenceAnimationScheduler.Build(rows, Hold, cues, settings)[1].RevealTimeUs);
        var hugeLead = SlotSequenceAnimationScheduler.Build(rows, Hold, cues, settings with { LeadUs = long.MaxValue });
        Assert.Equal(0, hugeLead[0].RevealTimeUs);
        Assert.Equal(4 * Second, hugeLead[1].RevealTimeUs);
        var noLead = SlotSequenceAnimationScheduler.Build(rows, Hold, paragraphs: new());
        Assert.Equal(Second, noLead[0].RevealTimeUs);
        Assert.Equal(20 * Second, noLead[1].RevealTimeUs);
    }

    [Fact]
    public void 停唱看此前最晚演唱终点并随当前打轴动态变化()
    {
        LyricLine[] rows = [Sung("A", 0, 9, 0, 7), Sung("B", 1, 5, 2, 4), Sung("C", 12, 18, 14, 17)];
        var settings = new LyricParagraphSettings();
        Assert.Equal((0, 3), LyricParagraphResolver.Range(rows, 2, settings));
        rows[2] = Sung("C", 12, 18, 15, 17);
        Assert.Equal((2, 3), LyricParagraphResolver.Range(rows, 2, settings));
        rows[0] = rows[0] with { Tokens = [.. rows[0].Tokens, LyricToken.Create("missing", "x")] };
        Assert.Equal((0, 3), LyricParagraphResolver.Range(rows, 2, settings));
    }

    [Fact]
    public void 分段清除覆盖间奏的行尾空白并允许下一段提前显示()
    {
        LyricLine[] rows = [Sung("A", 0, 20, 1, 4), Row("B", 20, 22)];
        var settings = new LyricParagraphSettings { LeadUs = 2 * Second };
        foreach (var retention in Enum.GetValues<SlotRetentionPolicy>())
        {
            var profile = Hold with { RetentionPolicy = retention };
            var plan = SlotSequenceAnimationScheduler.Build(rows, profile, paragraphs: settings);
            Assert.Equal(4 * Second, plan[0].HideTimeUs);
            Assert.Equal(18 * Second, plan[1].RevealTimeUs);
            Assert.Equal(0, plan[1].SlotIndex);
        }
        var disabled = SlotSequenceAnimationScheduler.Build(rows, SlotSequenceAnimationProfile.Default);
        Assert.Equal(20 * Second, disabled[0].HideTimeUs);
    }

    [Fact]
    public void 未定时行不占槽位且紧随其后的行不臆造停唱空档()
    {
        LyricLine[] rows = [Row("A", 0, 2), LyricLine.Create("missing", "x"), Row("B", 20, 22), Row("C", 30, 32)];
        var plan = SlotSequenceAnimationScheduler.Build(rows, Hold, paragraphs: new());
        Assert.Equal([(0, 0), (2, 1), (3, 0)], plan.Select(row => (row.LineIndex, row.SlotIndex)));
        Assert.Equal((0, 3), LyricParagraphResolver.Range(rows, 2, new()));
    }

    [Theory]
    [InlineData(SlotConflictPolicy.QueueUntilSlotFree, 4_000_000, 4_000_000)]
    [InlineData(SlotConflictPolicy.ReplacePrevious, 3_500_000, 3_500_000)]
    [InlineData(SlotConflictPolicy.AllowOverflow, 3_500_000, 4_000_000)]
    [InlineData(SlotConflictPolicy.Skip, -1, 7_000_000)]
    public void 滞留不影响真冲突也不复活被替换的旧行(SlotConflictPolicy policy, long expectedReveal, long expectedHide)
    {
        LyricLine[] rows = [Row("A", 0, 4), Row("B", 1, 6), Row("C", 2, 7)];
        var plan = SlotSequenceAnimationScheduler.Build(rows, Hold with { ConflictPolicy = policy });
        Assert.Equal(expectedHide, plan[0].HideTimeUs);
        Assert.Equal(7 * Second, plan[1].HideTimeUs);
        if (expectedReveal < 0) Assert.DoesNotContain(plan, row => row.LineId == "C");
        else Assert.Equal(expectedReveal, plan[2].RevealTimeUs);
    }

    [Fact]
    public void 提前前奏改变入场顺序时仍优先释放滞留行并遵守同屏上限()
    {
        LyricLine[] rows = [Row("A", 0, 2), Row("B", 4, 6), Row("C", 8, 10), Row("D", 10, 12)];
        var profile = Hold with
        {
            Slots = Hold.Slots.Add(SlotSequenceSlot.Create("third", ScenePlacement.Default)),
            RevealMode = SlotRevealMode.LeadBeforeNextStart,
        };
        var cues = new Dictionary<string, TimeRange> { ["C"] = new(3 * Second, 8 * Second) };
        var plan = SlotSequenceAnimationScheduler.Build(rows, profile, cues);
        Assert.Equal([0, 4 * Second, 3 * Second, 10 * Second], plan.Select(row => row.RevealTimeUs));
        Assert.Equal([4 * Second, 10 * Second, 12 * Second, 12 * Second], plan.Select(row => row.HideTimeUs));
        foreach (long t in plan.Select(row => row.RevealTimeUs))
            Assert.True(plan.Count(row => row.RevealTimeUs <= t && t < row.HideTimeUs) <= profile.MaxVisibleLines);
    }

    [Fact]
    public void 单槽轮换预显不被已唱完的留存行阻塞()
    {
        LyricLine[] rows = [Sung("A", 0, 9, 0, 3), Row("B", 4, 6)];
        var profile = Hold with
        {
            Slots = [Hold.Slots[0]], MaxVisibleLines = 1,
            RevealMode = SlotRevealMode.LeadBeforeNextStart,
        };
        var plan = SlotSequenceAnimationScheduler.Build(rows, profile);
        Assert.Equal(4 * Second, plan[0].HideTimeUs);
        Assert.Equal(4 * Second, plan[1].RevealTimeUs);
        Assert.Equal(6 * Second, plan[1].HideTimeUs);
    }

    [Fact]
    public void 非法分段参数被拒绝()
    {
        Assert.Throws<ArgumentException>(() => SlotSequenceAnimationScheduler.Build([], Hold, paragraphs: new() { GapThresholdUs = 0 }));
        Assert.Throws<ArgumentException>(() => SlotSequenceAnimationScheduler.Build([], Hold, paragraphs: new() { LeadUs = -1 }));
    }
}
