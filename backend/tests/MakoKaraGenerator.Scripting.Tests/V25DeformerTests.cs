using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V25DeformerTests
{
    private static readonly Rect2 Domain = new(-50, -12, 50, 12);
    private static readonly GridWarp Grid = new(Domain, 1, 1, [new(-50, -10), new(50, -10), new(-50, 14), new(50, 14)]);
    private static readonly Path2 Path = new Path2Builder().MoveTo(new(-60, 80)).QuadTo(new(0, 100), new(60, 80)).Build();

    [Fact]
    public void 九种变形经父级反射后均可逆且法线正交()
    {
        TextGeometryMapping.Deformer[] shapes =
        [
            Deform.Wave(5, .04, .25), Deform.Bend(.01), Deform.Twist(.5),
            Deform.Bulge(default, 30, .4), Deform.Pinch(default, 30, .4), Deform.Shear(.2, -.1),
            Deform.FollowPath(Path), Deform.FollowPath(Path, PathDeformationMode.Rigid, .2),
            Deform.CageGrid(Grid), Deform.Displace(Deform.CurlField(.01, 123), .8),
        ];
        foreach (var shape in shapes)
        {
            TextGeometryMapping mapping = new([shape.Place(Domain), new TextGeometryMapping.Affine(new(-1, 0, .25, 2, 50, 10))]);
            var geometry = Sample(mapping);
            Point2 source = new(8, 4);
            Assert.True(geometry.TryMapBack(geometry.MapPoint(source), out var result));
            Assert.Equal(source.X, result.X, 6);
            Assert.Equal(source.Y, result.Y, 6);
            var tangent = geometry.MapVectorAt(source, new(3, 4));
            var normal = geometry.MapNormalAt(source, new(-4, 3));
            Assert.Equal(0, tangent.X * normal.X + tangent.Y * normal.Y, 6);
            Assert.Equal(1, normal.X * normal.X + normal.Y * normal.Y, 6);
            var mesh = mapping.ProjectRectangle(Domain);
            Assert.NotEmpty(mesh.TriangleIndices);
            Assert.Equal(mesh.DestinationVertices, mesh.SourceVertices.Select(geometry.MapPoint));
            var bounds = geometry.ProjectBounds(Domain);
            Assert.Equal(mesh.DestinationVertices.Min(p => p.X), bounds.Left);
            Assert.Equal(mesh.DestinationVertices.Max(p => p.Y), bounds.Bottom);
        }
    }

    [Fact]
    public void 组合细分遵守误差取消与累计预算()
    {
        TextGeometryMapping mapping = new([new TextGeometryMapping.Grid(Grid), Deform.Wave(3, .05), Deform.Bend(.005)]);
        var budget = new TextGeometryProjectionBudget();
        var mesh = mapping.ProjectRectangle(Domain, budget);
        Assert.InRange(mesh.VertexCount, 16, 500);
        Assert.True(budget.Vertices >= mesh.VertexCount);
        for (int i = 0; i < mesh.TriangleIndices.Length; i += 3)
        {
            int a = mesh.TriangleIndices[i], b = mesh.TriangleIndices[i + 1], c = mesh.TriangleIndices[i + 2];
            Point2 Mean(System.Collections.Immutable.ImmutableArray<Point2> vertices) =>
                new((vertices[a].X + vertices[b].X + vertices[c].X) / 3, (vertices[a].Y + vertices[b].Y + vertices[c].Y) / 3);
            var expected = mapping.MapPoint(Mean(mesh.SourceVertices));
            var actual = Mean(mesh.DestinationVertices);
            Assert.InRange(double.Hypot(expected.X - actual.X, expected.Y - actual.Y), 0, .25);
        }
        Assert.Throws<OperationCanceledException>(() => mapping.ProjectRectangle(Domain, budget, new(true)));
        budget.Reserve(TextGeometryProjectionBudget.MaximumVertices - budget.Vertices);
        Assert.Equal("WarpGeometryBudgetExceeded", Assert.Throws<EffectOutputException>(() => mapping.ProjectRectangle(Domain, budget)).Code);
    }

    [Fact]
    public void 逆投影拒绝域外或奇异并支持纯仿射()
    {
        var plain = Sample(null) with { BaseWorldMatrix = new(0, 2, -3, 0, 4, 5) };
        Assert.Equal(new Vector2(2, 3), plain.GetLocalScale(default));
        Assert.Equal(Math.PI / 2, plain.GetLocalRotation(default));
        Assert.True(plain.TryMapBack(new(4, 5), out _));
        Assert.False(plain.TryMapBack(new(500, 500), out _));
        Assert.False((plain with { BaseWorldMatrix = default }).TryMapBack(default, out _));
        Assert.False(new TextGeometryMapping([new TextGeometryMapping.Grid(Grid)]).TryMapBack(new(0, 20), out _));
        Assert.Throws<ArgumentOutOfRangeException>(() => Deform.Wave(1, double.NaN));
        Assert.Throws<EffectOutputException>(() => Deform.Shear(1, 1));
        Assert.Throws<EffectOutputException>(() => new TextGeometryMapping([Deform.Bend(.2)]).ProjectRectangle(Domain));
        Assert.Throws<EffectOutputException>(() => new TextGeometryMapping([Deform.Wave(1, 1e6)]).ProjectRectangle(Domain));
    }

    [Fact]
    public void 画布放大细化三角且先缩放后的完整波周期不会漏采()
    {
        TextGeometryMapping wave = new([Deform.Wave(4, .05)]);
        var logical = wave.ProjectRectangle(Domain);
        var drawn = wave.ProjectForDrawing(Domain, new(), new(10, 0, 0, 10, 0, 0), default);
        Assert.True(drawn.VertexCount > logical.VertexCount);
        TextGeometryMapping scaled = new([new TextGeometryMapping.Affine(new(64, 0, 0, 1, 0, 0)),
            Deform.Wave(4, Math.PI / 50)]);
        var projected = scaled.ProjectRectangle(Domain);
        Assert.True(projected.DestinationVertices.Max(p => p.Y) > Domain.Bottom + 3.9);
    }

    [Fact]
    public void 旋度折叠尖点与非有限计算在投影时拒绝()
    {
        var folded = new TextGeometryMapping([Deform.Displace(Deform.CurlField(.1), 100)]);
        Assert.Equal("InvalidDeformerFold", Assert.Throws<EffectOutputException>(() => folded.ProjectRectangle(Domain)).Code);
        var cusp = new Path2Builder().MoveTo(new(-50, 0)).LineTo(default).LineTo(new(-50, 0)).Build();
        Assert.Throws<EffectOutputException>(() => new TextGeometryMapping([Deform.FollowPath(cusp)]).ProjectRectangle(Domain));
        Assert.Throws<EffectOutputException>(() => new TextGeometryMapping([Deform.Wave(1, double.MaxValue)]).MapPoint(new(2, 0)));
    }

    private static GeometrySample Sample(TextGeometryMapping? mapping) => new()
    {
        AdvanceBounds = Domain, Baseline = default, BaseWorldMatrix = Affine2.Identity, Mapping = mapping,
    };
}
