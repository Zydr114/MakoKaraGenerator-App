using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting;

public sealed partial class TextGeometryMapping
{
    internal Plane25D? Plane { get; }
    internal TextGeometryMapping? Planar { get; }
    internal TextGeometryMapping(TextGeometryMapping planar, Plane25D plane)
    {
        if (planar.Plane is not null) throw Invalid("每个目标只允许一次最终相机投影。");
        Plane = plane;
        Planar = planar;
        Steps = planar.Steps;
        HasWarp = true;
        IsIdentity = false;
        _affine = Affine2.Identity;
    }

    // 在投影前按 Z 裁剪，源 UV 与平面坐标沿同一条边插值。
    private static ImmutableArray<ProjectionPoint> ClipDepth(ImmutableArray<ProjectionPoint> polygon,
        Plane25D plane, double boundary, bool lower)
    {
        if (polygon.IsEmpty) return [];
        var previous = polygon[^1];
        double z = plane.Depth(previous.Current);
        var result = ImmutableArray.CreateBuilder<ProjectionPoint>();
        foreach (var vertex in polygon)
        {
            double next = plane.Depth(vertex.Current);
            bool inside = lower ? next >= boundary : next <= boundary;
            if (inside != (lower ? z >= boundary : z <= boundary))
                result.Add(Interpolate(previous, vertex, (boundary - z) / (next - z)));
            if (inside) result.Add(vertex);
            previous = vertex; z = next;
        }
        return result.ToImmutable();
    }

    internal ImmutableArray<Point2> ProjectedOutline(Rect2 rectangle, TextGeometryProjectionBudget budget)
    {
        var plane = Plane!;
        if (Planar!.HasWarp) return ProjectRectangle(rectangle, budget).DestinationVertices;
        ImmutableArray<ProjectionPoint> points = [.. Corners(rectangle).Select(p => new ProjectionPoint(p, Planar.MapPoint(p)))];
        points = ClipDepth(ClipDepth(points, plane, plane.MinZ, true), plane, plane.MaxZ, false);
        budget.Reserve(points.Length);
        return [.. points.Select(p => plane.Divide(p.Current))];
    }

    private TextGeometryProjectionMesh ProjectMesh(TextGeometryProjectionMesh mesh,
        TextGeometryProjectionBudget budget, Affine2? canvas, CancellationToken cancellation)
    {
        var plane = Plane!;
        var source = ImmutableArray.CreateBuilder<Point2>();
        var destination = ImmutableArray.CreateBuilder<Point2>();
        var indices = ImmutableArray.CreateBuilder<ushort>();
        var lookup = new Dictionary<ProjectionPoint, ushort>();
        for (int i = 0; i < mesh.TriangleIndices.Length; i += 3)
        {
            cancellation.ThrowIfCancellationRequested();
            var clipped = ClipDepth(ClipDepth([At(i), At(i + 1), At(i + 2)], plane, plane.MinZ, true), plane, plane.MaxZ, false);
            for (int j = 2; j < clipped.Length; j++)
                Triangle(clipped[0], clipped[j - 1], clipped[j], 0);
        }
        return new(source.ToImmutable(), destination.ToImmutable(), indices.ToImmutable());

        ProjectionPoint At(int index)
        {
            int k = mesh.TriangleIndices[index];
            return new(mesh.SourceVertices[k], mesh.DestinationVertices[k]);
        }
        ushort Id(ProjectionPoint p)
        {
            if (lookup.TryGetValue(p, out ushort found)) return found;
            budget.Reserve(1);
            ushort id = checked((ushort)source.Count);
            lookup.Add(p, id);
            source.Add(p.Source);
            destination.Add(plane.Divide(p.Current));
            return id;
        }

        // 1/w 有理插值与仿射插值在一条边上的最大屏幕偏差，按实际输出密度测量。
        // 同一边由两端决定分裂条件，邻接三角共享分裂点，不留下 T 形裂缝。
        double Error(ProjectionPoint a, ProjectionPoint b)
        {
            double wa = Math.Sqrt(plane.Denominator(a.Current)), wb = Math.Sqrt(plane.Denominator(b.Current));
            if (wa == wb) return 0;
            var start = canvas!.Value.Map(plane.Divide(a.Current)); var end = canvas.Value.Map(plane.Divide(b.Current));
            return double.Hypot(end.X - start.X, end.Y - start.Y) * Math.Abs(wa - wb) / (wa + wb);
        }
        void Triangle(ProjectionPoint a, ProjectionPoint b, ProjectionPoint c, int level)
        {
            if (canvas.HasValue)
            {
                double ab = Error(a, b), bc = Error(b, c), ca = Error(c, a);
                if (Math.Max(ab, Math.Max(bc, ca)) > .2)
                {
                    cancellation.ThrowIfCancellationRequested();
                    if (level >= 32) throw new EffectOutputException("WarpGeometryBudgetExceeded", "透视网格细分超过深度上限。");
                    if (bc > ab && bc >= ca) (a, b, c) = (b, c, a);
                    else if (ca > ab && ca > bc) (a, b, c) = (c, a, b);
                    var mid = Interpolate(a, b, .5);
                    Triangle(a, mid, c, level + 1);
                    Triangle(mid, b, c, level + 1);
                    return;
                }
            }
            if (indices.Count >= TextGeometryProjectionBudget.MaximumVertices * 6)
                throw new EffectOutputException("WarpGeometryBudgetExceeded", "透视网格索引超过上限。");
            indices.Add(Id(a)); indices.Add(Id(b)); indices.Add(Id(c));
        }
    }
}

public sealed partial record GeometrySample
{
    /// <summary>映射到画布并返回该点的深度、朝向与裁剪状态。</summary>
    public ProjectedPoint25D Project(Point2 point) => Mapping?.Plane is { } plane
        ? plane.Project(Mapping.Planar!.MapPoint(point)) : new(MapPoint(point), 0, true, false);
    /// <summary>平面朝向观察者。侧立为 false。</summary>
    public bool IsFrontFacing => Mapping?.Plane?.Front ?? true;
    /// <summary>Advance 中心点的代表深度，正值朝向观察者。</summary>
    public double Depth => Project(AdvanceBounds.Center).Depth;
    /// <summary>Advance 中心点是否在相机裁剪范围之外。边界点用 Project 单独判定。</summary>
    public bool IsClipped => Project(AdvanceBounds.Center).IsClipped;
}
