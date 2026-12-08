using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>
/// Pixel and shaped-geometry checks that used to sit inside Application.Tests BasicLayoutTests.
/// The application assertions stay with the use-case tests; these keep the Skia comparisons.
/// </summary>
public sealed class BasicLayoutRenderRegressionTests
{
    [Theory]
    [InlineData(0, 1)]
    [InlineData(1, 1)]
    [InlineData(3, 4)]
    public void 精确拆分未选行像素与拆分前一致(int first, int last)
    {
        var source = AutoClipSource();
        var selected = source.Lyrics.Lines[first..(last + 1)].Select(line => line.Id).ToArray();
        Assert.True(TryPreview(source, "primary", BasicLayoutPreset.KaraokeDouble, selected, out var preview, out var error), error);
        using var renderer = new SkiaRenderPipeline();
        foreach (var line in source.Lyrics.Lines.Where(line => !selected.Contains(line.Id)))
        {
            long time = line.Time!.Value.StartUs + 1_000_000;
            using var before = renderer.Render(RenderRequest.At(ProjectSnapshot.FromProject(source), time));
            using var after = renderer.Render(RenderRequest.At(ProjectSnapshot.FromProject(preview.Result), time));
            Assert.True(before.PixelMemory.Span.SequenceEqual(after.PixelMemory.Span));
        }
    }

    [Fact]
    public void 调度上下文未选行场景帧几何在单槽重排后保持()
    {
        var source = AutoClipSource();
        Assert.True(TryPreview(source, "primary", BasicLayoutPreset.KaraokeDouble, null, out var baseline, out var error), error);
        source = baseline.Result;
        Assert.True(TryPreview(source, "primary", BasicLayoutPreset.SingleCentered, ["line-2"], out var preview, out error), error);
        using var renderer = new SkiaRenderPipeline();
        foreach (long time in new long[] { 0, 500_000, 1_000_000, 3_500_000, 4_500_000, 5_100_000, 5_900_000, 6_000_000, 8_500_000, 9_999_999 })
        {
            var oldFrame = renderer.GetSceneFrame(ProjectSnapshot.FromProject(source), time);
            var newFrame = renderer.GetSceneFrame(ProjectSnapshot.FromProject(preview.Result), time);
            foreach (var sample in oldFrame.Lines.Where(item => item.Branch.Id == "primary" && item.Frame.Line!.Id != "line-2"))
            {
                var current = newFrame.Lines.Single(item => item.Frame.Line!.Id == sample.Frame.Line!.Id);
                Assert.Equal(sample.ParentNodeId, current.ParentNodeId);
                Assert.Equal(sample.Placement, current.Placement);
                Assert.Equal(sample.Geometry!.Corners(), current.Geometry!.Corners());
            }
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 默认槽位段拆分未选行场景帧几何保持(bool bounded)
    {
        var source = ExclusiveDisplayFixture.Create();
        var tree = source.LyricPresentation;
        var originalProgram = tree.FindProgram("primary")!;
        if (!bounded) tree = tree with { Programs = tree.Programs.SetItem(0, originalProgram with { Clips = [] }) };
        source = source with { LyricPresentation = tree };
        Assert.True(TryPreview(source, "primary", BasicLayoutPreset.SingleCentered, ["line-1"], out var preview, out var error), error);
        using var renderer = new SkiaRenderPipeline();
        foreach (long time in new long[] { 0, 1_000_000, 2_500_000, 3_800_000, 4_000_000, 6_500_000, 9_500_000 })
        {
            var before = renderer.GetSceneFrame(ProjectSnapshot.FromProject(source), time).Lines.Where(item => item.Branch.Id == "primary" && item.Frame.Line!.Id != "line-1").ToArray();
            var after = renderer.GetSceneFrame(ProjectSnapshot.FromProject(preview.Result), time).Lines.Where(item => item.Branch.Id == "primary" && item.Frame.Line!.Id != "line-1").ToArray();
            Assert.Equal(before.Select(item => item.Frame.Line!.Id), after.Select(item => item.Frame.Line!.Id));
            Assert.Equal(before.Select(item => item.Geometry!.Corners()), after.Select(item => item.Geometry!.Corners()));
        }
    }

    private static bool TryPreview(Project source, string branchId, BasicLayoutPreset preset, IReadOnlyList<string>? selection,
        out BasicLayoutPreview preview, out string error)
    {
        var names = new BasicLayoutNames("Test layout", ["Slot 1", "Slot 2", "Slot 3"], "Selected", "Retained");
        bool succeeded = BasicLayoutOperation.TryPreview(source, branchId, preset, selection, names, out preview, out var failure);
        error = failure?.ToString() ?? string.Empty;
        return succeeded;
    }

    private static Project AutoClipSource()
    {
        var source = ExclusiveDisplayFixture.Create();
        var tree = source.LyricPresentation;
        var program = tree.FindProgram("primary")!;
        var clip = program.Clips.Single() with { LineIds = [.. source.Lyrics.Lines.Select(line => line.Id)] };
        tree = tree with { Programs = tree.Programs.SetItem(tree.Programs.IndexOf(program), program with { Clips = [clip] }) };
        Assert.True(PresentationEditor.TrySetTree(source, tree, out source, out var report), report.ToSummary());
        return source;
    }
}
