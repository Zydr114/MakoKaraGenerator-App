using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class WorkerSlotWidthTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 实际Worker批量测量按请求顺序返回与静态场景相同的宽度且无需媒体(bool externalFonts)
    {
        var lyrics = LyricsDocument.Create([
            LyricLine.Create("first", "歌词", new TimeRange(0, 2_000_000), TimingStatus.Confirmed),
            LyricLine.Create("second", "歌词歌词", new TimeRange(2_000_000, 4_000_000), TimingStatus.Confirmed),
            LyricLine.Create("third", "歌词", new TimeRange(4_000_000, 6_000_000), TimingStatus.Confirmed),
        ]);
        var branch = lyrics.PrimaryBranch!;
        var tree = LyricPresentationDefinition.FromBranches([
            new() { BranchId = branch.Id, SlotSequenceProfile = SlotSequenceAnimationProfile.Default }]);
        var template = StyleTemplate.Create("line", "line", StyleTemplateKind.Line,
            LyricStyle.Default with { FontSizePx = 42 }, [LyricStyleProperty.FontSizePx]);
        var project = new Project
        {
            Name = "slot-widths", Lyrics = lyrics, LyricPresentation = tree,
            Background = BackgroundSource.ForVideo("not-opened.mp4"), AudioPath = "not-opened.wav",
            PresetApplications = new([new PresetApplication("preset", new(ProjectEffectBindingKind.Project), template)]),
            Effects = externalFonts ? new([PackageFontFixture.Contents()]) : ProjectEffects.Empty,
            StyleOverride = externalFonts ? new() { FontFamilyName = PackageFontFixture.Family } : null,
        };
        var snapshot = ProjectSnapshot.FromProject(project);
        await using WorkerProcessProxy worker = new(new(WorkerBinaryLocator.LocateBackendWorker()));
        var widths = await worker.MeasureSlotLineWidthRatiosAsync(project, branch.Id, ["second", "first"]);
        Assert.Equal(2, widths.Count);
        Assert.True(widths["second"] > widths["first"] && widths["first"] > 0);
        using var engine = externalFonts ? new SkiaTextLayoutEngine([PackageFontFixture.FontBytes()]) : new SkiaTextLayoutEngine();
        using var geometry = new SkiaSceneGeometry(engine);
        foreach (var line in lyrics.Lines.Take(2))
        {
            var sample = geometry.GetSceneFrame(snapshot, line.Time!.Value.StartUs).Lines.Single(item => item.Frame.Line!.Id == line.Id);
            var measured = sample.Geometry!;
            Assert.Equal((measured.BottomRight.X - measured.TopLeft.X) * measured.Scale / sample.ParentReferenceWidth, widths[line.Id], 10);
        }
        await worker.StopAsync();
        Assert.Null(worker.ProcessId);
    }

    [Fact]
    public async Task 实际Worker拒绝部分缺失的行且不返回部分结果()
    {
        var project = ExclusiveDisplayFixture.Create();
        await using WorkerProcessProxy worker = new(new(WorkerBinaryLocator.LocateBackendWorker()));
        var error = await Assert.ThrowsAsync<WorkerProtocolException>(() =>
            worker.MeasureSlotLineWidthRatiosAsync(project, "primary", ["line-0", "missing"]));
        Assert.Equal("SlotWidthInvalid", error.Code);
    }

    [Fact]
    public void 行宽协议拒绝重复成员及破损回执()
    {
        Assert.Throws<WorkerProtocolException>(() => WorkerSlotWidthContract.Encode("branch", ["a", "a"], new byte[1]));
        Assert.Throws<WorkerProtocolException>(() => WorkerSlotWidthContract.DecodeWidths(["a", "b"], new byte[sizeof(double)]));
        foreach (double invalid in new[] { -1d, double.NaN, double.PositiveInfinity })
        {
            byte[] bytes = new byte[sizeof(double)];
            System.Buffers.Binary.BinaryPrimitives.WriteDoubleLittleEndian(bytes, invalid);
            Assert.Throws<WorkerProtocolException>(() => WorkerSlotWidthContract.DecodeWidths(["a"], bytes));
        }
    }
}
