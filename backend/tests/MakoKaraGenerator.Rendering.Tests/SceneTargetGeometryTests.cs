using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Projection;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class SceneTargetGeometryTests
{
    [Theory]
    [InlineData(false)] [InlineData(true)]
    public void 行与父组包围前奏且参考框保持独立(bool participate)
    {
        var style = LeadInStyleSpec.AboveDots with { Effects = new() { ParticipateInTextEffects = participate } };
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(true, style: style));
        using var renderer = new SkiaRenderPipeline();
        var frame = renderer.GetSceneFrame(snapshot, 10_000_000);
        var line = frame.Lines.Single(l => l.CueId == "cue-first");
        var g = line.LeadIn!.Geometry!;
        var corner = line.Geometry!.Transform(new(g.GroupLeft, g.GroupTop));
        Assert.Contains(corner, frame.Elements.Single(e => e.Id == line.ElementId).WorldCorners);
        Assert.Contains(corner, frame.Elements.Single(e => e.Id == line.ParentId).WorldCorners);
        Assert.Empty(frame.MarkGeometries);
        Assert.Equal(participate ? 4 : 0, frame.TokenGeometries.Count(t => LeadInSyntheticTokenId.IsSynthetic(t.WithRuby.TokenId.Value)));
    }

    [Fact]
    public void 父组墨迹包含整行固定字形注音和附着标记而不依赖Token切分()
    {
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(true));
        using SkiaRenderPipeline renderer = new(); var scene = renderer.GetSceneFrame(snapshot, 10_000_000);
        var first = scene.Lines.Single(item => item.Frame.Line!.Id == "first");
        var program = snapshot.LyricPresentation.FindProgram("primary")!;
        var root = scene.GroupGeometries.Single(item => item.Target.NodeId.Value == program.RootContainerId);
        var line = scene.LineGeometries.Single(item => item.Target.BindingId.Value == first.BindingId);
        var expected = line.BaseGeometry.WorldInkCorners.Concat(scene.TokenGeometries.Where(item => item.WithRuby.BindingId.Value == first.BindingId)
            .SelectMany(item => item.Ruby).SelectMany(item => item.Geometry.WorldInkCorners)).Concat(scene.MarkGeometries.SelectMany(item => item.Geometry.WorldInkCorners));
        Assert.Equal(expected, root.WorldInkCorners);
        Assert.True(root.WorldInkCorners.Length > line.BaseGeometry.WorldInkCorners.Length);
        Assert.All(scene.GroupGeometries.Where(item => !scene.Elements.Single(element => element.Id == item.Target.NodeId.Value).IsVisible),
            group => Assert.Empty(group.WorldInkCorners));
    }
    private static Fx.Affine2 Matrix(SceneMatrix value) => new(value.A, value.B, value.C, value.D, value.Tx, value.Ty);
}
