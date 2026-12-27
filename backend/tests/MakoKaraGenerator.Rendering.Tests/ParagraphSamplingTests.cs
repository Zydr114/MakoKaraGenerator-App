using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Projection;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class ParagraphSamplingTests
{
    [Fact]
    public void 同槽替换不重载邻槽且已唱行保持满进度和关联翻译直到段尾()
    {
        var snapshot = Snapshot();
        var before = LyricSceneSampler.Sample(snapshot, 2_999_999);
        var after = LyricSceneSampler.Sample(snapshot, 3_000_000);
        Assert.Equal(["a", "b", "translation-b"], before.Select(Id));
        Assert.Equal(["b", "c", "translation-b"], after.Select(Id));
        Assert.Equal(before[0].ParentId, after[1].ParentId);
        Assert.Equal(before[1].BindingId, after[0].BindingId);
        Assert.Equal(before[2].BindingId, after[2].BindingId);

        var tail = LyricSceneSampler.SampleFrame(snapshot, 5_000_000);
        var retained = tail.Lines[0];
        Assert.Equal(after[0].BindingId, retained.BindingId);
        Assert.Equal(1, retained.Frame.LineProgress);
        Assert.Equal(1, Assert.Single(retained.Frame.Tokens).Progress);
        Assert.Equal(-1, retained.Frame.CurrentTokenIndex);
        Assert.Equal("c", Assert.Single(PlaybackProjection.GetSources(snapshot, tail)).Identity.LineId.Value);
        Assert.Equal("translation-b", Id(tail.Lines[2]));
        Assert.Equal(0, tail.Lines[2].Frame.LineProgress);
        Assert.Empty(LyricSceneSampler.Sample(snapshot, 6_000_000));
        Assert.Empty(LyricSceneSampler.Sample(snapshot, 12_999_999));
        var next = Assert.Single(LyricSceneSampler.Sample(snapshot, 13_000_000));
        Assert.Equal("d", Id(next));
        Assert.Equal(before[0].ParentId, next.ParentId);
        Assert.Equal(0, next.Frame.LineProgress);
        Assert.Equal(tail.Lines.Select(line => line.BindingId),
            LyricSceneSampler.Sample(snapshot, 5_000_000).Select(line => line.BindingId));
    }

    [Fact]
    public void 奇数段尾的静态试样补齐实际滞留行且下段从第一槽重新开始()
    {
        var snapshot = Snapshot();
        using var geometry = new SkiaSceneGeometry();
        foreach (var (selected, timeUs) in new[] { ("c", 5_000_000L), ("d", 17_000_000L) })
        {
            var editing = geometry.GetSceneFrame(snapshot, 0, selected);
            var playback = geometry.GetSceneFrame(snapshot, timeUs);
            var primary = playback.Lines.Where(line => line.Branch.Role == LyricBranchRole.Primary).ToArray();
            Assert.Equal(2, primary.Length);
            Assert.Equal(primary.Length, editing.Lines.Length);
            foreach (var row in primary)
            {
                var specimen = Assert.Single(editing.Lines, line => Id(line) == Id(row));
                Assert.Equal(row.ParentId, specimen.ParentId);
                Assert.Equal(row.Geometry!.Pivot, specimen.Geometry!.Pivot);
            }
        }
        var original = Snapshot(SlotRetentionPolicy.UntilLineEnd);
        Assert.Equal("c", Id(Assert.Single(geometry.GetSceneFrame(original, 0, "c").Lines)));
    }

    [Fact]
    public void 演唱完成与段尾退出分别计时且两条退出副本同时出现()
    {
        var snapshot = Snapshot();
        var timeline = TimelineProjection.Create(snapshot, Fx.ReplayReason.Export);
        var finished = Assert.Single(timeline.Events.OfType<Fx.LinePerformanceCompleted>(), e => e.LineId.Value == "b");
        Assert.Equal(4_000_000, finished.TimeUs);
        var tail = LyricSceneSampler.SampleFrame(snapshot, 5_000_000);
        var lines = FrameProjection.Lines(tail, timeline.Scene);
        Assert.Equal(Fx.DisplayPhase.Retained, lines[0].DisplayPhase);
        Assert.Equal(Fx.DisplayPhase.Performing, lines[1].DisplayPhase);
        var index = new PresentationIndex(timeline);
        Assert.Empty(index.Query(5_999_999, 500_000));
        var exits = index.Query(6_000_000, 500_000, line => line.BranchId.Value == "primary");
        Assert.Equal(["b", "c"], exits.Select(exit => exit.Binding.LineId.Value).Order());
        Assert.All(exits, exit => Assert.Equal(6_000_000, exit.HideTimeUs));
        using var geometry = new SkiaSceneGeometry();
        var frozen = new FrozenExitGeometry(snapshot, geometry).Extend(geometry.GetSceneFrame(snapshot, 6_000_000), exits);
        Assert.Equal(2, frozen.Lines.Length);
        Assert.All(frozen.Lines, line => Assert.Equal(6_000_000, line.ExitReplica!.HideTimeUs));
        Assert.Empty(PlaybackProjection.GetSources(snapshot, frozen));
        Assert.Empty(index.Query(6_500_000, 500_000));
        Assert.Equal(["d", "e"], index.Query(18_000_000, 500_000).Select(exit => exit.Binding.LineId.Value).Order());
    }

    private static string Id(SceneLineSample line) => line.Frame.Line!.Id;

    private static ProjectSnapshot Snapshot(SlotRetentionPolicy retention = SlotRetentionPolicy.UntilSlotReplacement)
    {
        static LyricLine Timed(string id, long startUs)
        {
            var range = new TimeRange(startUs, startUs + 2_000_000);
            return LyricLine.Create(id, id, range, TimingStatus.Edited,
                [LyricToken.Create(id + "-token", id, range, TimingStatus.Edited)]);
        }
        var lyrics = LyricsDocument.Create([Timed("a", 0), Timed("b", 2_000_000), Timed("c", 4_000_000),
            Timed("d", 14_000_000), Timed("e", 16_000_000)]);
        var translation = LyricBranch.Create("translation", "翻译", LyricBranchRole.Translation,
            [LyricLine.Create("translation-b", "B") with { PrimaryLineId = "b" }], timingMode: LyricBranchTimingMode.FollowPrimary);
        var tree = LyricPresentationDefinition.FromBranches([
            new() { BranchId = lyrics.PrimaryBranchId, SlotSequenceProfile = SlotSequenceAnimationProfile.Default with { RetentionPolicy = retention } },
            new() { BranchId = translation.Id, SafeArea = NormalizedSafeArea.Translation },
        ]);
        var program = tree.FindProgram(lyrics.PrimaryBranchId)!;
        return new()
        {
            Name = "自动分段", Lyrics = lyrics with { Branches = lyrics.Branches.Add(translation) },
            LyricPresentation = tree with { Programs = tree.Programs.Replace(program, program with { Paragraphs = new() { LeadUs = 1_000_000 } }) },
        };
    }
}
