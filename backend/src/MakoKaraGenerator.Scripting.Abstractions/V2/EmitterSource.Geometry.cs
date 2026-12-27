using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>运动、散布使用的坐标。Local 与 Plane25D 使用所属字簇的最终几何映射。</summary>
public enum ParticleSpace
{
    /// <summary>画布逻辑像素，出生位置经过目标映射，速度与散布不再缩放。</summary>
    Canvas,
    /// <summary>字簇局部逻辑像素。</summary>
    Local,
    /// <summary>所属文字平面的逻辑坐标，沿用最终映射及其相机。</summary>
    Plane25D,
}

/// <summary>出生后锚点的确定性跟随策略。</summary>
public enum Attachment
{
    /// <summary>冻结出生时最终映射，源离开后继续存活。</summary>
    DetachAtBirth,
    /// <summary>固定字簇局部采样点，使用当前时刻该装载的最终映射。</summary>
    FollowTarget,
    /// <summary>从路径起点出发，整个寿命内按弧长移动至终点。</summary>
    FollowPath,
}

public sealed partial class EmitterSource
{
    internal TextClusterTarget? Target { get; private init; }
    internal Path2? Curve { get; private init; }
    internal Mesh2D? Surface { get; private init; }
    private ImmutableArray<double> TriangleEnds { get; init; }
    internal bool IsGlyph => Kind is EmitterSourceKind.GlyphOutline or EmitterSourceKind.GlyphInterior or EmitterSourceKind.SweepInk;
    internal long GeometryBytes => Curve is not null
        ? 128L * Curve.Contours.Sum(static c => c.Points.Length + 1)
        : Surface is not null ? 64L * Surface.Vertices.Length + 4L * Surface.Indices.Length + 8L * TriangleEnds.Length : 0;

    /// <summary>沿真实轮廓弧长取点，含内孔。省略目标时按当前演唱词元选基础字簇。</summary>
    public static EmitterSource GlyphOutline(TextClusterTarget? target = null) =>
        new(EmitterSourceKind.GlyphOutline) { Target = target };

    /// <summary>在字形填充内有限次拒绝采样，无有效墨迹时不产生粒子。</summary>
    public static EmitterSource GlyphInterior(TextClusterTarget? target = null) =>
        new(EmitterSourceKind.GlyphInterior) { Target = target };

    /// <summary>按标准扫字前沿与真实笔画交集采样。空隙、停顿和无墨迹目标不发射。</summary>
    public static EmitterSource SweepInk(TextClusterTarget? target = null) =>
        new(EmitterSourceKind.SweepInk) { Target = target };

    /// <summary>沿非空路径弧长取点，可用 FollowPath 按年龄遍历。指定目标时路径属于该字簇的排版坐标。</summary>
    public static EmitterSource Path(Path2 path, TextClusterTarget? target = null)
    {
        ArgumentNullException.ThrowIfNull(path);
        if (path.Length == 0) throw new ArgumentException("发射路径长度必须为正。", nameof(path));
        return new(EmitterSourceKind.Path) { Curve = path, Target = target };
    }

    /// <summary>按真实三角面积和重心坐标取点。指定目标时网格属于该字簇的排版坐标。</summary>
    public static EmitterSource Mesh(Mesh2D mesh, TextClusterTarget? target = null)
    {
        ArgumentNullException.ThrowIfNull(mesh);
        if (mesh.Indices.IsEmpty) throw new ArgumentException("发射网格须包含三角形。", nameof(mesh));
        var ends = ImmutableArray.CreateBuilder<double>(mesh.Indices.Length / 3);
        double total = 0;
        for (int i = 0; i < mesh.Indices.Length; i += 3)
        {
            Vector2 a = mesh.Vertices[mesh.Indices[i]].Position;
            Vector2 b = mesh.Vertices[mesh.Indices[i + 1]].Position;
            Vector2 c = mesh.Vertices[mesh.Indices[i + 2]].Position;
            total += Math.Abs((b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X));
            ends.Add(total);
        }
        if (total == 0) throw new ArgumentException("发射网格面积必须为正。", nameof(mesh));
        return new(EmitterSourceKind.Mesh) { Surface = mesh, TriangleEnds = ends.MoveToImmutable(), Target = target };
    }

    internal Point2 SampleMesh(double selector, double u, double v)
    {
        double needle = selector * TriangleEnds[^1];
        int lo = 0, hi = TriangleEnds.Length - 1;
        while (lo < hi)
        {
            int mid = lo + (hi - lo) / 2;
            if (TriangleEnds[mid] <= needle) lo = mid + 1;
            else hi = mid;
        }
        int first = lo * 3;
        var mesh = Surface!;
        Vector2 a = mesh.Vertices[mesh.Indices[first]].Position;
        Vector2 b = mesh.Vertices[mesh.Indices[first + 1]].Position;
        Vector2 c = mesh.Vertices[mesh.Indices[first + 2]].Position;
        if (u + v > 1) (u, v) = (1 - u, 1 - v);
        return new(a.X + u * (b.X - a.X) + v * (c.X - a.X), a.Y + u * (b.Y - a.Y) + v * (c.Y - a.Y));
    }
}
