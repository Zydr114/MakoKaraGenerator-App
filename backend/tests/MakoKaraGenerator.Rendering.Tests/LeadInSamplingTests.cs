using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class LeadInSamplingTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 准备起点行起点与归零边界保持身份(bool slots)
    {
        var project = LeadInFixture.Create(slots);
        var snapshot = ProjectSnapshot.FromProject(project);
        Assert.DoesNotContain(LyricSceneSampler.SampleFrame(snapshot,8_999_999).Lines,l => l.Branch.Id=="primary");
        var start = LyricSceneSampler.SampleFrame(snapshot,9_000_000);
        var ready = start.Lines.Single(l => l.Frame.Line!.Id == "first");
        Assert.Equal(SceneDisplayPhase.Preparation,ready.DisplayPhase);
        Assert.Single(start.LeadIns); Assert.Equal(0,start.LeadIns[0].ElapsedMarks);
        var before = LyricSceneSampler.SampleFrame(snapshot,11_999_999);
        var singing = LyricSceneSampler.SampleFrame(snapshot,12_000_000);
        var after = singing.Lines.Single(l => l.Frame.Line!.Id == "first");
        Assert.Equal(ready.BindingId,after.BindingId); Assert.Equal(ready.ParentId,after.ParentId);
        Assert.Equal(SceneDisplayPhase.Performance,after.DisplayPhase); Assert.Equal(4, Assert.Single(singing.LeadIns).ElapsedMarks);
        Assert.All(before.Lines.Single(l => l.Frame.Line!.Id == "first").Frame.Tokens,t => Assert.Equal(0,t.Progress));
        Assert.Equal(SceneDisplayPhase.Performance, before.Lines.Single(l => l.Frame.Line!.Id == "first").DisplayPhase);
        Assert.Equal(4,before.LeadIns[0].ElapsedMarks);
        Assert.Equal(SceneDisplayPhase.Performance,before.Lines.Single(l => l.Frame.Line!.Id == "translation-first").DisplayPhase);
        AssertSameScene(singing, LyricSceneSampler.SampleFrame(snapshot,12_000_000));
    }

    [Theory]
    [InlineData(true, 0)]
    [InlineData(false, 2)]
    public void 自动分段时长间奏目标等到前奏才揭示并重置槽位而关闭后恢复跨间奏预显(bool enabled, int expectedSlot)
    {
        var project = LeadInFixture.Create(true);
        var tree = project.LyricPresentation;
        var program = tree.FindProgram("primary")!;
        if (!enabled)
            project = project with { LyricPresentation = tree with
                { Programs = tree.Programs.Replace(program, program with { Paragraphs = null }) } };
        var snapshot = ProjectSnapshot.FromProject(project);
        var before = LyricSceneSampler.SampleFrame(snapshot,36_999_999);
        if (enabled) Assert.Empty(before.Lines);
        else Assert.Contains(before.Lines,l => l.Frame.Line!.Id=="chorus");
        var ready = LyricSceneSampler.SampleFrame(snapshot,37_000_000);
        var line = ready.Lines.Single(l => l.Frame.Line!.Id=="chorus");
        Assert.Equal("chorus",line.Frame.Line!.Id);
        Assert.Equal(project.LyricPresentation.FindNode(line.ContainerId)!.Layout!.SlotIds[expectedSlot],line.ParentId);
        var after = LyricSceneSampler.SampleFrame(snapshot,40_000_000);
        Assert.Contains(after.Lines,l => l.BindingId==line.BindingId);
        Assert.Equal(4, line.LeadIn!.Units.Length);
        Assert.Equal(project.Lyrics, snapshot.Lyrics);
    }

    [Fact]
    public void 未来居中片段准备装载与行起点切换不改变身份恢复槽位从首槽()
    {
        var project = LeadInFixture.Create(true,true); var snapshot = ProjectSnapshot.FromProject(project);
        var ready = LyricSceneSampler.SampleFrame(snapshot,38_000_000).Lines.Single(l => l.Branch.Id=="primary");
        var atLine = LyricSceneSampler.SampleFrame(snapshot,39_000_000).Lines.Single(l => l.Branch.Id=="primary");
        var atSing = LyricSceneSampler.SampleFrame(snapshot,40_000_000).Lines.Single(l => l.Branch.Id=="primary");
        Assert.Equal("center",ready.ContainerId); Assert.Equal("chorus-clip",ready.DisplayClipId);
        Assert.Equal(ready.BindingId,atLine.BindingId); Assert.Equal(ready.BindingId,atSing.BindingId);
        var restored = LyricSceneSampler.SampleFrame(snapshot,46_500_000).Lines.First(l => l.Frame.Line!.Id=="tail-a");
        Assert.Equal(project.LyricPresentation.FindNode(restored.ContainerId)!.Layout!.SlotIds[0],restored.ParentId);
        Assert.Equal(39_000_000,project.Lyrics.Lines[2].Time!.Value.StartUs);
    }

    [Fact]
    public void 关闭前奏完全恢复原采样且随机倒退无播放历史依赖()
    {
        var project = LeadInFixture.Create(true); var tree = project.LyricPresentation; var program=tree.FindProgram("primary")!;
        var disabled=project with { LyricPresentation=tree with { Programs=tree.Programs.Replace(program,program with
            { LeadIns=[.. program.LeadIns.Select(c => c with { Enabled=false })] }) } };
        var removed=disabled with { LyricPresentation=disabled.LyricPresentation with
            { Programs=disabled.LyricPresentation.Programs.Replace(disabled.LyricPresentation.FindProgram("primary")!,program with { LeadIns=[] }) } };
        var snapshot=ProjectSnapshot.FromProject(project);
        foreach (long time in new long[] {40_100_000,10_000_000,38_000_000,9_000_000,44_000_000,10_000_000})
        {
            AssertSameScene(LyricSceneSampler.SampleFrame(ProjectSnapshot.FromProject(removed),time),
                LyricSceneSampler.SampleFrame(ProjectSnapshot.FromProject(disabled),time));
            var a=LyricSceneSampler.SampleFrame(snapshot,time); var b=LyricSceneSampler.SampleFrame(snapshot,time);
            AssertSameScene(a,b);
        }
        Assert.False(PresentationValidator.Validate(project).HasErrors);
    }

    [Fact]
    public void TwoSlotsCanShowTheNextLineDuringLeadInPreparation()
    {
        var project = LeadInFixture.Create(slots: true);
        var slots = SlotSequenceAnimationProfile.Default with { RevealMode = SlotRevealMode.LeadBeforeNextStart, RevealLeadUs = 7_000_000 };
        project = PresentationEditor.SetBranch(project, new() { BranchId = "primary", SlotSequenceProfile = slots });
        var scene = LyricSceneSampler.SampleFrame(ProjectSnapshot.FromProject(project), 10_500_000);
        var primary = scene.Lines.Where(l => l.Branch.Id == "primary").ToArray();
        Assert.Equal(["first", "second"], primary.Select(l => l.Frame.Line!.Id));
        Assert.NotEqual(primary[0].SlotId, primary[1].SlotId);
        Assert.Equal(SceneDisplayPhase.Preparation, primary[0].DisplayPhase);
        Assert.NotNull(primary[0].LeadIn);
    }

    private static void AssertSameScene(SceneFrame expected, SceneFrame actual)
    {
        Assert.Equal(expected.LeadIns.ToArray(), actual.LeadIns.ToArray());
        Assert.Equal(expected.Lines.Length, actual.Lines.Length);
        for (int i = 0; i < expected.Lines.Length; i++)
        {
            var a = expected.Lines[i]; var b = actual.Lines[i];
            Assert.Equal(a.Branch.Id, b.Branch.Id);
            Assert.Equal(a.Frame.Line!.Id, b.Frame.Line!.Id);
            Assert.Equal(a.BindingId, b.BindingId); Assert.Equal(a.ParentId, b.ParentId);
            Assert.Equal(a.ContainerId, b.ContainerId);
            Assert.Equal(a.DisplayPhase, b.DisplayPhase); Assert.Equal(a.CueId, b.CueId);
            Assert.Equal(a.Frame.LineProgress, b.Frame.LineProgress);
            Assert.Equal(a.Frame.LineProgressSource, b.Frame.LineProgressSource);
            Assert.Equal(a.Frame.CurrentTokenIndex, b.Frame.CurrentTokenIndex);
            Assert.Equal(a.Frame.TokensMatchLineText, b.Frame.TokensMatchLineText);
            Assert.Equal(a.Frame.Tokens.ToArray(), b.Frame.Tokens.ToArray());
        }
    }
}
