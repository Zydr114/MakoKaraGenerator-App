using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Projects;

public sealed class LeadInTests
{
    private static readonly int[] FirstTwoSlots = [0, 1];
    private static readonly string[] GeneratedTargets = ["first", "chorus"];
    internal static Project Create()
    {
        LyricLine Line(string id, long start, long end, long singStart, long singEnd) => LyricLine.Create(id, "唱",
            new(start, end), TimingStatus.Imported, [LyricToken.Create(id + "-word", "唱", new(singStart, singEnd), TimingStatus.Imported)]);
        var project = Project.Create("前奏", lyrics: LyricsDocument.Create([
            Line("first",11_500_000,16_500_000,12_000_000,16_000_000),
            Line("second",17_000_000,21_000_000,17_500_000,20_000_000),
            Line("chorus",39_000_000,44_000_000,40_000_000,43_000_000)]));
        return project;
    }
    private static LyricLeadIn Cue(string line = "first") => new() { Id = "cue-" + line, TargetLineId = line };
    private static Project Add(Project project, LyricLeadIn cue)
    {
        Assert.True(LeadInEditor.TrySetLeadIn(project, project.LyricPresentation.Programs[0].Id, cue, out var result, out var report), report.ToSummary());
        return result;
    }

    [Fact]
    public void 起唱锚点保留源状态及未定时前缀且全缺时使用行起点()
    {
        var project = Create(); var line = project.Lyrics.Lines[0];
        Assert.Equal(new LeadInAnchor(12_000_000, TimingStatus.Imported, false, false), LeadInTiming.Anchor(line));
        var prefixed = line with { Tokens = [LyricToken.Create("missing","未"), .. line.Tokens] };
        Assert.True(LeadInTiming.Anchor(prefixed)!.Value.HasMissingPrefix);
        Assert.Equal(line.Time, LeadInTiming.Occupancy(prefixed));
        Assert.Equal(new LeadInAnchor(11_500_000,TimingStatus.Imported,true,false), LeadInTiming.Anchor(line with { Tokens = [] }));
        Assert.Null(LeadInTiming.Range(line,13_000_000)); Assert.Equal(new TimeRange(9_000_000,12_000_000), LeadInTiming.Range(line,3_000_000));
    }

    [Fact]
    public void 等时步进使用整数微秒半开边界且大时间不溢出()
    {
        var range = new TimeRange(100,110);
        Assert.Equal(new long[] {100,103,106,110},Enumerable.Range(0,4).Select(index => LeadInTiming.StepBoundary(range,3,index)));
        Assert.Equal(0,LeadInTiming.ElapsedMarks(range,3,102)); Assert.Equal(1,LeadInTiming.ElapsedMarks(range,3,103));
        Assert.Equal(3,LeadInTiming.ElapsedMarks(range,3,110));
        var huge = new TimeRange(0,long.MaxValue);
        Assert.Equal(long.MaxValue,LeadInTiming.StepBoundary(huge,int.MaxValue,int.MaxValue));
        Assert.Throws<ArgumentOutOfRangeException>(() => LeadInTiming.StepBoundary(new(0,2),3,0));
        Assert.Throws<ArgumentOutOfRangeException>(() => LeadInTiming.ElapsedMarks(new(0,2),3,-1));
    }

    [Fact]
    public void 自动分析开头与长间奏候选不写工程且重复应用无变化()
    {
        var project = Create(); var program = project.LyricPresentation.Programs[0];
        var settings = new LeadInGenerationSettings();
        var analysis = LeadInGeneration.Analyze(project,program.Id,settings);
        Assert.False(analysis.Report.HasErrors,analysis.Report.ToSummary());
        Assert.Equal(GeneratedTargets,analysis.Candidates.Where(c => c.Status == LeadInCandidateStatus.New).Select(c => c.TargetLineId));
        Assert.All(analysis.Candidates.Where(c => c.Proposed is not null),c => Assert.Equal(TimingStatus.Imported,c.Anchor!.Value.TimingStatus));
        Assert.Empty(program.LeadIns);
        var repeated = LeadInGeneration.Analyze(project, program.Id, settings);
        Assert.Equal(analysis, repeated);
        Assert.Equal(analysis.GetHashCode(), repeated.GetHashCode());
        Assert.True(LeadInGeneration.TryApply(project,program.Id,settings,["first","chorus"],out var applied,out var report),report.ToSummary());
        Assert.Same(project.Lyrics,applied.Lyrics); Assert.Equal(project.LyricPresentation.Nodes.ToArray(),applied.LyricPresentation.Nodes.ToArray());
        Assert.True(LeadInGeneration.TryApply(applied,program.Id,settings,["first","chorus"],out var unchanged,out _)); Assert.Same(applied,unchanged);
        Assert.All(unchanged.LyricPresentation.Programs[0].LeadIns,c => Assert.Equal(LeadInOrigin.Generated,c.Origin));
    }

    [Fact]
    public void 手工修改禁用及明确排除受到保护()
    {
        var project = Create(); string programId = project.LyricPresentation.Programs[0].Id;
        var settings = new LeadInGenerationSettings();
        Assert.True(LeadInGeneration.TryApply(project,programId,settings,["first","chorus"],out project,out _));
        var generated = project.LyricPresentation.Programs[0].LeadIns[0];
        Assert.True(LeadInEditor.TrySetLeadIn(project,programId,generated,out var unchanged,out _)); Assert.Same(project,unchanged);
        Assert.True(LeadInEditor.TrySetLeadIn(project,programId,generated with { DurationUs = 2_000_000 },out project,out _));
        var manual = project.LyricPresentation.Programs[0].LeadIns.First(c => c.TargetLineId == "first");
        Assert.Equal(LeadInOrigin.Manual,manual.Origin);
        Assert.Equal(LeadInCandidateReason.ExistingManual,LeadInGeneration.Analyze(project,programId,settings).Candidates[0].Reason);
        Assert.True(LeadInEditor.TrySetLeadIn(project,programId,manual with { Enabled = false },out project,out _));
        Assert.Equal(LeadInCandidateReason.Disabled,LeadInGeneration.Analyze(project,programId,settings).Candidates[0].Reason);
        var chorus = project.LyricPresentation.Programs[0].LeadIns.First(c => c.TargetLineId == "chorus");
        Assert.True(LeadInEditor.TryDeleteLeadIn(project,programId,chorus.Id,true,out project,out _));
        settings = project.LyricPresentation.Programs[0].LeadInGeneration!;
        Assert.Equal(LeadInCandidateReason.Excluded,LeadInGeneration.Analyze(project,programId,settings).Candidates[2].Reason);
    }

    [Fact]
    public void 不足完整提示与未知中间时间均跳过而不改变源数据()
    {
        var project = Create();
        var shortFirst = project.Lyrics.Lines[0] with { Time = new(0,2_000_000), Tokens = [project.Lyrics.Lines[0].Tokens[0] with { Time = new(1_000_000,2_000_000) }] };
        var unknown = project.Lyrics.Lines[1] with { Time = null, TimingStatus = TimingStatus.Missing, Tokens = [] };
        project = project with { Lyrics = project.Lyrics with { Lines = [shortFirst, unknown, project.Lyrics.Lines[2]] } };
        var original = project;
        var analysis = LeadInGeneration.Analyze(project,project.LyricPresentation.Programs[0].Id,new());
        Assert.False(analysis.Report.HasErrors);
        Assert.Equal(new[] {LeadInCandidateReason.TooShort,LeadInCandidateReason.MissingLineTime,LeadInCandidateReason.UnknownPrecedingTime},analysis.Candidates.Select(c => c.Reason));
        Assert.Same(original,project); Assert.Empty(project.LyricPresentation.Programs[0].LeadIns);
    }


    [Fact]
    public void 活动时间按等待与偏移计算且保留原始起唱锚点()
    {
        var line = Create().Lyrics.Lines[0];
        var animation = new LeadInAnimationSpec { WaitingTimeUs = 1_000_000, TimeOffsetUs = -500_000 };
        Assert.Equal(new TimeRange(8_500_000, 11_500_000), LeadInTiming.ActiveRange(line, 4_000_000, animation));
        Assert.Equal(new TimeRange(9_500_000, 12_500_000), LeadInTiming.ActiveRange(line, 4_000_000, animation with { TimeOffsetUs = 500_000 }));
        Assert.Equal(LeadInTiming.Range(line, 4_000_000), LeadInTiming.ActiveRange(line, 4_000_000));
        Assert.Null(LeadInTiming.ActiveRange(line, 1_000_000, animation));
        Assert.Null(LeadInTiming.ActiveRange(line, 900_000, animation));
        Assert.Null(LeadInTiming.ActiveRange(line, 13_000_000, animation));
    }

    [Fact]
    public void 首行提前揭示且次行可在首行前奏期间同屏()
    {
        var project = Create();
        var profile = SlotSequenceAnimationProfile.Default with { RevealMode = SlotRevealMode.LeadBeforeNextStart, RevealLeadUs = 8_000_000 };
        project = PresentationEditor.SetBranch(project, new() { BranchId = "primary", SlotSequenceProfile = profile });
        var cue = Cue() with { StyleOverride = LeadInStyleSpec.AboveDots with
        {
            Animation = LeadInStyleSpec.AboveDots.Animation with { WaitingTimeUs = 500_000, TimeOffsetUs = -500_000 },
        } };
        project = Add(project, cue);
        var branch = project.Lyrics.PrimaryBranch!;
        var active = new TimeRange(8_000_000, 11_500_000);
        var slots = SlotSequenceAnimationScheduler.Build(branch.Lines, profile, new Dictionary<string, TimeRange> { ["first"] = active },
            project.LyricPresentation.Programs[0].Paragraphs);
        var schedule = LyricDisplayScheduleBuilder.Build(branch, project.LyricPresentation.Programs[0], project.LyricPresentation);
        Assert.Equal(8_000_000, slots[0].RevealTimeUs);
        Assert.Equal(9_000_000, slots[1].RevealTimeUs);
        Assert.Equal(40_000_000, slots[2].RevealTimeUs);
        Assert.Equal(slots.Select(entry => entry.RevealTimeUs), schedule.Select(entry => entry.RevealTimeUs));
        Assert.Equal(active, schedule[0].Preparation);
        Assert.Equal(cue, schedule[0].LeadIn);
        Assert.Equal(FirstTwoSlots, schedule.Where(entry => entry.Contains(10_000_000)).Select(entry => entry.SlotIndex));
    }

    [Fact]
    public void 间奏后只由本段提前量或前奏决定揭示且关闭分段可恢复连续轮换()
    {
        var project = PresentationEditor.SetBranch(Create(), new() { BranchId = "primary",
            SlotSequenceProfile = SlotSequenceAnimationProfile.Default });
        var tree = project.LyricPresentation;
        var program = tree.Programs[0];
        long Reveal(LyricParagraphSettings? settings)
        {
            var changed = program with { Paragraphs = settings };
            return LyricDisplayScheduleBuilder.Build(project.Lyrics.PrimaryBranch!, changed, tree with { Programs = [changed] })[2].RevealTimeUs;
        }
        Assert.Equal(19_000_000, Reveal(null));
        Assert.Equal(40_000_000, Reveal(program.Paragraphs));
        Assert.Equal(39_250_000, Reveal(new() { LeadUs = 750_000 }));
        project = Add(project, Cue("chorus"));
        tree = project.LyricPresentation;
        program = tree.Programs[0];
        Assert.Equal(36_000_000, Reveal(new() { LeadUs = 750_000 }));
        Assert.Equal(35_000_000, Reveal(new() { LeadUs = 5_000_000 }));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 较晚的活动起点不推迟既定揭示(bool slots)
    {
        var project = Create();
        if (slots) project = PresentationEditor.SetBranch(project, new() { BranchId = "primary", SlotSequenceProfile = SlotSequenceAnimationProfile.Default });
        project = Add(project, Cue("second") with { DurationUs = 100_000 });
        var schedule = LyricDisplayScheduleBuilder.Build(project.Lyrics.PrimaryBranch!, project.LyricPresentation.Programs[0], project.LyricPresentation);
        Assert.Equal(17_400_000, schedule[1].Preparation!.Value.StartUs);
        Assert.Equal(slots ? 14_000_000 : 17_000_000, schedule[1].RevealTimeUs);
        Assert.Equal(16_500_000, schedule[0].HideTimeUs);
    }

    [Fact]
    public void 前奏可与前行演唱同屏且生成使用程序动画与单元数量()
    {
        var project = Create();
        var program = project.LyricPresentation.Programs[0];
        var settings = new LeadInGenerationSettings { GapThresholdUs = 1_500_000 };
        var analysis = LeadInGeneration.Analyze(project, program.Id, settings);
        Assert.Equal(LeadInCandidateStatus.New, analysis.Candidates[1].Status);
        project = Add(project, analysis.Candidates[1].Proposed!);
        var schedule = LyricDisplayScheduleBuilder.Build(project.Lyrics.PrimaryBranch!, project.LyricPresentation.Programs[0], project.LyricPresentation);
        Assert.True(schedule[0].Contains(14_000_000));
        Assert.True(schedule[1].Contains(14_000_000));
        project = Create();
        var style = LeadInStyleSpec.Default with { Animation = new() { WaitingTimeUs = settings.DurationUs - 3 } };
        Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, program.Id, style, out project, out var report), report.ToSummary());
        Assert.Equal(LeadInCandidateReason.TooShort, LeadInGeneration.Analyze(project, program.Id, settings).Candidates[0].Reason);
        style = style with { Shape = new() { Count = 3 } };
        Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, program.Id, style, out project, out report), report.ToSummary());
        Assert.Equal(new TimeRange(11_999_997, 12_000_000), LeadInGeneration.Analyze(project, program.Id, settings).Candidates[0].Range);
    }

    [Fact]
    public void 同程序前奏半开区间仅在交叠时冲突且明确禁用可保留()
    {
        var project = Add(Create(), Cue());
        var program = project.LyricPresentation.Programs[0];
        var cue = Cue("second") with { DurationUs = 5_500_000 };
        Assert.True(LeadInEditor.TrySetLeadIn(project, program.Id, cue, out _, out _));
        cue = cue with { StyleOverride = LeadInStyleSpec.Default with { Animation = new() { TimeOffsetUs = -1 } } };
        Assert.False(LeadInEditor.TrySetLeadIn(project, program.Id, cue, out var unchanged, out _));
        Assert.Same(project, unchanged);
        Assert.True(LeadInEditor.TrySetLeadIn(project, program.Id, cue with { Enabled = false }, out _, out _));
        var previous = Cue() with { StyleOverride = LeadInStyleSpec.Default with { Animation = new() { TimeOffsetUs = 2_000_000 } } };
        project = Add(project, previous);
        Assert.Equal(LeadInCandidateReason.TimingConflict, LeadInGeneration.Analyze(project, program.Id,
            new() { GapThresholdUs = 0 }).Candidates[1].Reason);
    }

    [Fact]
    public void 同槽排队会截断前奏时在编辑阶段拒绝且精确边界可用()
    {
        var project = Project.Create("前奏排队", lyrics: LyricsDocument.Create([
            LyricLine.Create("a", "A", new(0, 2_000_000), TimingStatus.Edited),
            LyricLine.Create("b", "B", new(2_000_000, 4_000_000), TimingStatus.Edited),
            LyricLine.Create("c", "C", new(4_000_000, 6_000_000), TimingStatus.Edited)]));
        project = PresentationEditor.SetBranch(project, new() { BranchId = "primary", SlotSequenceProfile = SlotSequenceAnimationProfile.Default });
        string id = project.LyricPresentation.Programs[0].Id;
        var cue = Cue("c") with { DurationUs = 3_000_000 };
        Assert.False(LeadInEditor.TrySetLeadIn(project, id, cue, out var unchanged, out var report));
        Assert.Same(project, unchanged);
        Assert.Contains("前奏无法完整显示", report.ToSummary());
        Assert.True(LeadInEditor.TrySetLeadIn(project, id, cue with { DurationUs = 2_000_000 }, out _, out report), report.ToSummary());
    }

    [Fact]
    public void 槽位跳过策略使目标起唱不可见时拒绝前奏()
    {
        var project = Create();
        project = PresentationEditor.SetBranch(project, new() { BranchId = "primary", SlotSequenceProfile =
            SlotSequenceAnimationProfile.Default with { MaxVisibleLines = 1, ConflictPolicy = SlotConflictPolicy.Skip } });
        Assert.False(LeadInEditor.TrySetLeadIn(project, project.LyricPresentation.Programs[0].Id, Cue("second"), out var unchanged, out var report));
        Assert.Same(project, unchanged);
        Assert.Contains("起唱时不可见", report.ToSummary());
    }

    [Theory]
    [InlineData(SlotConflictPolicy.QueueUntilSlotFree, 16_500_000)]
    [InlineData(SlotConflictPolicy.Skip, -1)]
    [InlineData(SlotConflictPolicy.AllowOverflow, 7_500_000)]
    public void 前奏早于已有行的揭示时同屏容量仍受冲突策略约束(SlotConflictPolicy policy, long expectedReveal)
    {
        var project = Create();
        var profile = SlotSequenceAnimationProfile.Default with { MaxVisibleLines = 1, ConflictPolicy = policy };
        var schedule = SlotSequenceAnimationScheduler.Build(project.Lyrics.Lines, profile,
            new Dictionary<string, TimeRange> { ["second"] = new(7_500_000, 17_500_000) });
        var second = schedule.Where(entry => entry.LineId == "second").ToArray();
        if (expectedReveal < 0) Assert.Empty(second);
        else Assert.Equal(expectedReveal, Assert.Single(second).RevealTimeUs);
    }

    [Theory]
    [InlineData("absent", 4_000_000)]
    [InlineData("first", -1)]
    [InlineData("first", 13_000_000)]
    [InlineData("first", 3)]
    public void 无效目标或活动时长拒绝编辑(string target, long durationUs)
    {
        var project = Create();
        Assert.False(LeadInEditor.TrySetLeadIn(project, project.LyricPresentation.Programs[0].Id,
            Cue(target) with { DurationUs = durationUs }, out var unchanged, out var report));
        Assert.True(report.HasErrors);
        Assert.Same(project, unchanged);
    }

    [Fact]
    public void 删除源行清理前奏与明确排除项()
    {
        var project = Add(Create(), Cue());
        var program = project.LyricPresentation.Programs[0];
        var tree = project.LyricPresentation with { Programs = [program with { LeadInGeneration = new() { ExcludedLineIds = ["first"] } }] };
        var lyrics = project.Lyrics with { Lines = project.Lyrics.Lines.RemoveAt(0) };
        var cleaned = tree.RemoveDeletedSources(lyrics);
        Assert.Empty(cleaned.Programs[0].LeadIns);
        Assert.Empty(cleaned.Programs[0].LeadInGeneration!.ExcludedLineIds);
        Assert.False(PresentationValidator.Validate(project with { Lyrics = lyrics, LyricPresentation = cleaned }).HasErrors);
    }
}
