using System.Collections.Immutable;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class SlotLineWidthTests
{
    [Fact]
    public void 批量行宽按实际槽位与片段投影且与播放帧一致()
    {
        var source = LeadInFixture.Create(crossClip: true);
        var names = new BasicLayoutNames("双行", ["上", "下"], "选中", "保留");
        Assert.True(BasicLayoutOperation.TryPreview(source, "primary", BasicLayoutPreset.KaraokeDouble, null,
            names, out var preview, out var error), error?.ToString());
        var project = preview.Result;
        var tree = project.LyricPresentation;
        var program = tree.FindProgram("primary")!;
        var slot = tree.FindNode(program.DefaultContainerId)!.Layout!.SlotIds[1];
        var spacing = StyleTemplate.Create("slot", "slot", StyleTemplateKind.Composite,
            project.LyricStyle with { LetterSpacingPx = 14 }, [LyricStyleProperty.LetterSpacingPx]);
        var size = StyleTemplate.Create("clip", "clip", StyleTemplateKind.Composite,
            project.LyricStyle with { FontSizePx = 50 }, [LyricStyleProperty.FontSizePx]);
        Assert.True(PresetApplicationsEditor.TryApply(project, spacing,
            [new(ProjectEffectBindingKind.Node, id: slot, includeDescendants: true)], null, out project, out var reason), reason);
        Assert.True(PresetApplicationsEditor.TryApply(project, size,
            [new(ProjectEffectBindingKind.Clips, ids: ["chorus-clip"])], null, out project, out reason), reason);

        var snapshot = ProjectSnapshot.FromProject(project);
        var schedule = Schedule(snapshot);
        using var geometry = new SkiaSceneGeometry();
        var widths = geometry.MeasureSlotLineWidthRatios(snapshot, "primary", schedule);
        Assert.Equal(6, widths.Count);
        Assert.True(widths["second"] > widths["tail-a"]);
        Assert.True(widths["chorus"] > widths["first"]);
        foreach (var item in schedule)
        {
            var frame = geometry.GetSceneFrame(snapshot, item.Line.Time!.Value.StartUs + 1_000_000);
            var sample = frame.Lines.Single(entry => entry.Frame.Line!.Id == item.Line.Id);
            var corners = sample.Geometry!.Corners();
            Assert.Equal((corners[1].X - corners[0].X) / sample.ParentReferenceWidth, widths[item.Line.Id], 9);
        }
        var selected = geometry.MeasureSlotLineWidthRatios(snapshot, "primary", [schedule[1], schedule[2]]);
        Assert.Equal(2, selected.Count);
        Assert.Equal(widths["second"], selected["second"]);
        Assert.Equal(widths["chorus"], selected["chorus"]);
    }

    [Fact]
    public void 行宽以父参考宽度限宽后应用单句缩放且与平移旋转无关()
    {
        var project = LeadInFixture.Create(slots: true);
        var branch = project.LyricPresentation.Resolve("primary") with
        {
            ReferenceRect = new(.5, 1), MaxWidthRatio = .05,
            Lines = [new() { LineId = "second", LocalTransform = new()
                { Scale = 1.25, RotationDegrees = 90, OffsetXRatio = .7, OffsetYRatio = -.2 } }],
        };
        var snapshot = ProjectSnapshot.FromProject(PresentationEditor.SetBranch(project, branch));
        using var geometry = new SkiaSceneGeometry();
        var widths = geometry.MeasureSlotLineWidthRatios(snapshot, "primary", Schedule(snapshot));
        Assert.Equal(.05, widths["first"], 6);
        Assert.Equal(.05 * 1.25, widths["second"], 6);
        var unscaled = ProjectSnapshot.FromProject(PresentationEditor.SetBranch(project, branch with { Lines = [], MaxWidthRatio = .9 }));
        var plain = ProjectSnapshot.FromProject(project);
        Assert.Equal(2 * geometry.MeasureSlotLineWidthRatios(plain, "primary", Schedule(plain))["second"],
            geometry.MeasureSlotLineWidthRatios(unscaled, "primary", Schedule(unscaled))["second"], 6);
    }

    [Fact]
    public void 行宽计入超出正文的注音和行内前奏且忽略行上方前奏()
    {
        var project = LeadInFixture.Create(slots: true, style: LeadInStyleSpec.AboveStars);
        var branch = project.Lyrics.PrimaryBranch!;
        var first = branch.Lines[0] with { RubyAnnotations = [RubyAnnotation.Create("wide", "first-a", "abcdefghijklmnop")] };
        var empty = branch.Lines[^1] with { Text = "", Tokens = [] };
        var edited = branch with { Lines = branch.Lines.SetItem(0, first).SetItem(branch.Lines.Length - 1, empty) };
        project = project with { Lyrics = project.Lyrics with { Branches = project.Lyrics.Branches.Replace(branch, edited) } };
        using var geometry = new SkiaSceneGeometry();
        var above = ProjectSnapshot.FromProject(project);
        var widths = geometry.MeasureSlotLineWidthRatios(above, "primary", Schedule(above));
        Assert.True(widths["first"] > widths["second"]);
        Assert.Equal(widths["second"], widths["chorus"], 9);
        Assert.Equal(0, widths[empty.Id]);
        var inline = ProjectSnapshot.FromProject(LeadInFixture.WithStyle(project, LeadInStyleSpec.VolumeBars));
        var withPrefix = geometry.MeasureSlotLineWidthRatios(inline, "primary", Schedule(inline));
        Assert.True(withPrefix["chorus"] > widths["chorus"]);
        Assert.Equal(widths["second"], withPrefix["second"]);
    }

    private static ImmutableArray<LyricDisplayOccurrence> Schedule(ProjectSnapshot snapshot)
        => LyricDisplayScheduleBuilder.Build(snapshot.Lyrics.PrimaryBranch!,
            snapshot.LyricPresentation.FindProgram("primary")!, snapshot.LyricPresentation);
}
