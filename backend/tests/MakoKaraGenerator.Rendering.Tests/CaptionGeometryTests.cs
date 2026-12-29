using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using F = MakoKaraGenerator.Rendering.Tests.V2DirectAndMaterialPackageFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class CaptionGeometryTests
{
    [Theory]
    [InlineData(true, 0, true)]
    [InlineData(false, 99_999, false)]
    [InlineData(false, 100_000, true)]
    [InlineData(false, 1_000_000, false)]
    public void 布局和行编辑参考帧保留字幕自己的展示行和时钟(bool layout, long time, bool visible)
    {
        var snapshot = Snapshot() with { Lyrics = LyricsDocument.Create([
            LyricLine.Create("editing", "Example", new(0, 1_500_000), TimingStatus.Confirmed)]) };
        using var geometry = new SkiaSceneGeometry();
        var frame = geometry.GetMeasurementSceneFrame(snapshot, time, layout, layout ? null : "editing");
        Assert.Empty(frame.TextBlocks);
        Assert.Equal(time, frame.TimeUs);
        var editable = SceneDefinitionBuilder.BuildEditable(layout ? LayoutReferenceScene.CreateSnapshot(snapshot) : snapshot);
        Assert.Equal(editable.Elements.Length + 2, frame.Definition.Elements.Length);
        var lyric = Assert.Single(frame.Lines, line => line.Caption is null);
        Assert.Contains(editable.Elements, element => element.Id == lyric.ElementId);
        if (layout) Assert.Equal(LayoutReferenceScene.Text, lyric.Frame.Line!.Text);
        else Assert.Equal("editing", lyric.Frame.Line!.Id);
        var rows = frame.Lines.Where(line => line.Caption is not null).ToArray();
        Assert.Equal(visible ? 2 : 0, rows.Length);
        Assert.All(rows, row =>
        {
            Assert.Equal(row.Caption!.BindingId, row.BindingId);
            Assert.Equal("block", row.ParentId);
            Assert.DoesNotContain(editable.Elements, element => element.Id == row.ElementId);
            Assert.Contains(frame.TokenGeometries, token => token.WithRuby.BindingId.Value == row.BindingId);
        });
    }

    private static ProjectSnapshot Snapshot()
    {
        var project = Project.Create("字幕混排", new() { CanvasWidth = 320, CanvasHeight = 180, OutputDurationUs = 2_000_000 });
        var package = F.Package(direct: true);
        var effect = F.Instance(package, direct: true) with { Binding = new(ProjectEffectBindingKind.Node, "block") };
        var tree = project.LyricPresentation;
        return ProjectSnapshot.FromProject(project with
        {
            Effects = new([package], [effect]),
            LyricPresentation = tree with
            {
                Nodes = [.. tree.Nodes, new()
                {
                    Id = "block", Placement = new() { Position = new(.4, .6), RotationDegrees = 10 },
                    StyleOverride = new() { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 60 },
                    TextBlock = new()
                    {
                        Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = 100_000, EndUs = 1_000_000 },
                        Rows = [
                            new() { Id = "head", Spans = [
                                new() { Id = "big", Text = "O" },
                                new() { Id = "small", Text = "O", StyleOverride = new() { FontSizePx = 30 } },
                            ] },
                            new() { Id = "tail", Spans = [
                                new() { Id = "a", Text = "f" },
                                new() { Id = "b", Text = "fiWWWWWW", StyleOverride = new() { UnsungColor = RgbaColor.Black } },
                            ] },
                        ],
                    },
                }],
            },
        });
    }

    [Fact]
    public void 混排展示行复用块的排版和缩放并按各自字号提取轮廓()
    {
        var snapshot = Snapshot();
        using var geometry = new SkiaSceneGeometry();
        Assert.Empty(geometry.GetSceneFrame(snapshot, 99_999).Lines);
        var frame = geometry.GetSceneFrame(snapshot, 100_000);
        Assert.Empty(frame.TextBlocks);
        Assert.Equal(2, frame.Lines.Length);
        Assert.Equal(2, frame.LineGeometries.Length);
        var head = frame.Lines[0];
        var block = geometry.GetBlockLayout(head.Caption!.Block);
        Assert.True(block.Fit < 1);
        var row = block.Rows[0];
        var geometryHead = head.Geometry!;
        Assert.Equal(row.OriginX, geometryHead.OriginX);
        Assert.Equal(row.BaselineY, geometryHead.BaselineY);
        Assert.Equal(block.Fit, geometryHead.Scale);
        Assert.Equal(head.ParentMatrix * SceneMatrix.RotateScale(0, block.Fit), geometryHead.WorldMatrix);
        Assert.Equal(geometryHead.WorldMatrix, frame.Lines[1].Geometry!.WorldMatrix);
        Assert.True(frame.Lines[1].Geometry!.BaselineY > geometryHead.BaselineY);
        var first = Assert.Single(frame.TokenGeometries[0].Clusters);
        var second = Assert.Single(frame.TokenGeometries[1].Clusters);
        Assert.Equal(first.Geometry.Baseline.Y, second.Geometry.Baseline.Y);
        var big = first.ShapeSource!(first.Target.UnitIndex).Outline!;
        var small = second.ShapeSource!(second.Target.UnitIndex).Outline!;
        Assert.Equal(big.Bounds.Height, 2 * small.Bounds.Height, .1);
        Assert.True(big.Bounds.Right < small.Bounds.Left);
        var ink = frame.LineGeometries[0].BaseGeometry.InkBounds!.Value;
        Assert.Equal(geometryHead.TopLeft.X, ink.Left, 3);
        Assert.Equal(geometryHead.BottomRight.X, ink.Right, 3);
        Assert.Equal(2, frame.LineGeometries[0].BaseGeometry.DrawUnits.Length);
        Assert.Empty(geometry.GetSceneFrame(snapshot, 1_000_000).Lines);
    }

    [Fact]
    public void 跨颜色连字映射到同一字簇且不能被单独变换()
    {
        using var geometry = new SkiaSceneGeometry();
        var frame = geometry.GetSceneFrame(Snapshot(), 200_000);
        var families = frame.TokenGeometries.Where(token => token.WithRuby.BindingId == frame.LineGeometries[1].Target.BindingId).Take(3).ToArray();
        var ligature = Assert.Single(families[0].Clusters);
        Assert.Equal(3, ligature.Utf16Length);
        Assert.Equal(3, ligature.OwnerTokens.Length);
        Assert.All(families, family =>
        {
            Assert.False(family.BaseGeometry.CanTransformIndependently);
            Assert.Equal(ligature.Target, Assert.Single(family.Clusters).Target);
        });
    }
}
