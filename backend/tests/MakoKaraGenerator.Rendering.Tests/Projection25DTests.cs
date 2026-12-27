using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class Projection25DTests
{
    private static readonly Point2 Center = new(100, 100);
    private static GeometrySample Sample(Transform3D transform, Camera25D camera) => new()
    {
        BaseWorldMatrix = Affine2.Identity, Baseline = default, AdvanceBounds = new(0, 0, 200, 200),
        InkBounds = new(0, 0, 200, 200), Mapping = new(TextGeometryMapping.Identity, new(transform, camera, Center)),
    };

    [Fact]
    public void CameraAlignsAtZeroAndPreservesInverseAndJacobian()
    {
        var camera = Camera25D.Perspective(Math.PI / 2);
        var p = new Point2(75, 80);
        var flat = Sample(Transform3D.Identity, camera);
        Assert.Equal(p, flat.Project(p).Position);
        var move = Sample(Transform3D.Translate(0, 0, 50), camera);
        Assert.Equal(50, move.Depth);
        Assert.Equal(50, move.MapPoint(p).X, 8);
        Assert.Equal(2, move.GetLocalScale(p).X, 8);
        var tilt = Sample(Transform3D.Around(Center, Transform3D.RotateY(.55)).Compose(Transform3D.RotateZ(.2)), camera);
        Assert.True(tilt.TryMapBack(tilt.MapPoint(p), out var local));
        Assert.Equal(p.X, local.X, 8);
        Assert.Equal(p.Y, local.Y, 8);
        var delta = tilt.MapPoint(new(p.X + 1e-6, p.Y));
        Assert.Equal((delta.Y - tilt.MapPoint(p).Y) / 1e-6, tilt.MapVectorAt(p, new(1, 0)).Y, 5);
        Assert.True(tilt.IsFrontFacing);
    }

    [Fact]
    public void SideOnAndBackFacingAreLegal()
    {
        var side = Sample(Transform3D.RotateX(Math.PI / 2), Camera25D.Orthographic());
        Assert.False(side.IsFrontFacing);
        Assert.False(side.TryMapBack(side.MapPoint(Center), out _));
        Assert.False(Sample(Transform3D.RotateY(Math.PI), Camera25D.Orthographic()).IsFrontFacing);
        Assert.Throws<EffectOutputException>(() => Camera25D.Perspective(0));
        Assert.Throws<EffectOutputException>(() => Camera25D.Perspective(1, 2, 2));
        Assert.Throws<EffectOutputException>(() => Transform3D.Translate(double.NaN, 0, 0));
        Assert.Throws<EffectOutputException>(() => Transform3D.Identity.Compose(default));
    }

    [Fact]
    public void ClipNearAndFarBeforeDivisionIncludingCrossingCamera()
    {
        var camera = Camera25D.Perspective(Math.PI / 2, 20, 130);
        var hidden = Sample(Transform3D.Translate(0, 0, 150), camera);
        Assert.True(hidden.IsClipped);
        Assert.Empty(hidden.WorldInkCorners);
        Assert.Empty(Sample(Transform3D.Translate(0, 0, -50), camera).WorldInkCorners);
        var sample = Sample(Transform3D.Translate(0, 0, 40).Compose(Transform3D.Around(Center, Transform3D.RotateX(1))), camera);
        Assert.True(sample.Project(new(0, 200)).IsClipped);
        var mesh = sample.Mapping!.ProjectRectangle(sample.AdvanceBounds);
        Assert.NotEmpty(mesh.SourceVertices);
        Assert.All(mesh.SourceVertices, p => Assert.InRange(sample.Project(p).Depth, -30.000001, 80.000001));
        Assert.All(sample.WorldInkCorners, p => Assert.InRange(p.X, -400.000001, 600.000001));
    }

    [Fact]
    public void DrawingSubdividesUntilPerspectiveUvIsWithinOutputTolerance()
    {
        var sample = Sample(Transform3D.Around(Center, Transform3D.RotateY(.6)), Camera25D.Perspective(Math.PI / 2));
        var mesh = sample.Mapping!.ProjectForDrawing(sample.AdvanceBounds, new(), new(2, 0, 0, 2, 0, 0), default);
        Assert.True(mesh.TriangleCount > 2);
        for (int i = 0; i < mesh.TriangleIndices.Length; i += 3)
        {
            int a = mesh.TriangleIndices[i], b = mesh.TriangleIndices[i + 1], c = mesh.TriangleIndices[i + 2];
            var p = sample.MapPoint(Centroid(mesh.SourceVertices[a], mesh.SourceVertices[b], mesh.SourceVertices[c]));
            var q = Centroid(mesh.DestinationVertices[a], mesh.DestinationVertices[b], mesh.DestinationVertices[c]);
            Assert.InRange(double.Hypot(p.X - q.X, p.Y - q.Y) * 2, 0, .25);
        }
        static Point2 Centroid(Point2 a, Point2 b, Point2 c) => new((a.X + b.X + c.X) / 3, (a.Y + b.Y + c.Y) / 3);
    }
}
