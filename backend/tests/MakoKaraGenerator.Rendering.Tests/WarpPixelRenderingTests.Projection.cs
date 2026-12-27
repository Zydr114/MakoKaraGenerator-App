using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class WarpPixelRenderingTests
{
    private static PreparedProjectionBinding PlaneBinding(TextTarget target, Transform3D matrix) =>
        new(new("projection-test"), "projection-artifact", null, new TextWrite.Transform3D(target, matrix));

    private static PreparedProjectionBinding Camera(GroupTarget target, Camera25D camera) =>
        new(new("projection-test"), "projection-artifact", null, new TextWrite.Camera(new(target), camera));

    [Fact]
    public void ProjectionHierarchyTracksRubyAndRealClustersAfterPlanarGeometry()
    {
        var snapshot = PartitionSnapshot();
        using var renderer = TestRenderer();
        var scene = renderer.GetSceneFrame(snapshot, TimeUs);
        var token = Assert.Single(scene.TokenGeometries);
        var cluster = token.Clusters.First(c => c.Target.RubyId is null);
        var line = Assert.Single(scene.LineGeometries);
        var before = Prepared(snapshot, scene, [new(token.WithRuby, Affine2.Translation(5, 6))]);
        var frame = before.WithProjections([
            PlaneBinding(new TextTarget.Line(line.Target), Transform3D.Translate(0, 0, 10)),
            PlaneBinding(new TextTarget.Family(token.WithRuby), Transform3D.Translate(4, 0, 3)),
            PlaneBinding(new TextTarget.Family(token.WithRuby), Transform3D.Scale(1, 1, 2)),
            PlaneBinding(new TextTarget.Base(token.BaseOnly), Transform3D.Translate(0, 0, 7)),
            PlaneBinding(new TextTarget.Cluster(cluster.Target), Transform3D.Translate(0, 0, 9))]);
        var final = Assert.Single(frame.FinalGeometry);
        Assert.Equal(10, Assert.Single(frame.FinalLineGeometry).BaseGeometry.Depth);
        Assert.Equal(16, final.FamilyGeometry.Depth);
        Assert.Equal(16, Assert.Single(final.Ruby).Geometry.Depth);
        Assert.Equal(30, final.BaseGeometry.Depth);
        var leaf = final.Clusters.Single(c => c.Target == cluster.Target).Geometry;
        Assert.Equal(48, leaf.Depth);
        var point = cluster.Geometry.AdvanceBounds.Center;
        Assert.Equal(token.BaseGeometry.BaseWorldMatrix.Map(new(point.X + 9, point.Y + 6)).X, leaf.MapPoint(point).X, 6);
        Assert.True(leaf.TryMapBack(leaf.MapPoint(point), out var back));
        Assert.Equal(point.X, back.X, 6);
        Assert.Equal(0, token.BaseGeometry.Depth);
        Assert.Equal(0, Assert.Single(before.FinalGeometry).BaseGeometry.Depth);
    }

    [Fact]
    public void ProjectionGroupCameraUsesCompositionAtZeroAndLastWriteWins()
    {
        var snapshot = PartitionSnapshot();
        using var renderer = TestRenderer();
        var scene = renderer.GetSceneFrame(snapshot, TimeUs);
        var line = Assert.Single(scene.LineGeometries);
        var group = scene.GroupGeometries.First(g => scene.Elements.Single(e => e.Id == g.Target.NodeId.Value).ParentId is null);
        var frame = Prepared(snapshot, scene).WithProjections([
            Camera(group.Target, Camera25D.Orthographic()),
            Camera(group.Target, Camera25D.Perspective(Math.PI / 2)),
            PlaneBinding(new TextTarget.Group(group.Target), Transform3D.Translate(0, 0, 90))]);
        Assert.Equal(group.Target, frame.CameraDomains[line.Target.BindingId]);
        var final = Assert.Single(frame.FinalGeometry);
        var point = line.BaseGeometry.AdvanceBounds.Center;
        var before = line.BaseGeometry.MapPoint(point);
        var proj = final.BaseGeometry.Project(point);
        Assert.Equal(90, proj.Depth, 6);
        Assert.Equal(320 + 2 * (before.X - 320), proj.Position.X, 5);
        Assert.Equal(180 + 2 * (before.Y - 180), proj.Position.Y, 5);
        var invalid = new TextTarget.Line(new(line.Target.LineId, new("different-load")));
        Assert.Equal("InvalidProjectionTarget", Assert.Throws<PreparedFrameException>(() =>
            Prepared(snapshot, scene).WithProjections([PlaneBinding(invalid, Transform3D.Identity)])).Code);
    }
}
