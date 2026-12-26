using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>画布逻辑坐标、归一化纹理坐标和直乘 sRGB 顶点颜色。</summary>
public readonly record struct Vertex2(Vector2 Position, Vector2 UV, ColorRgba Color);

/// <summary>带索引的独立三角形集合。几何和 UV 必须可投影为有限的后端单精度值。</summary>
public sealed class Mesh2D
{
    /// <summary>索引使用 16 位无符号整数。</summary>
    public const int MaximumVertices = 65_535;
    /// <summary>单次绘制最多 131,070 个三角形。</summary>
    public const int MaximumIndices = MaximumVertices * 6;

    /// <summary>校验索引、坐标和三角形面积。允许明确的空数组对作为空输出。</summary>
    public Mesh2D(ImmutableArray<Vertex2> vertices, ImmutableArray<int> indices)
    {
        if (vertices.IsDefault || indices.IsDefault || vertices.IsEmpty != indices.IsEmpty
            || vertices.Length > MaximumVertices || indices.Length > MaximumIndices || indices.Length % 3 != 0)
            throw new ArgumentException("请提供有界顶点数组与成组三角形索引。");
        foreach (var vertex in vertices)
            if (!Finite(vertex.Position) || !Finite(vertex.UV))
                throw new ArgumentException("网格坐标超出后端精度。", nameof(vertices));
        foreach (var index in indices)
            if ((uint)index >= (uint)vertices.Length)
                throw new ArgumentOutOfRangeException(nameof(indices));
        for (int i = 0; i < indices.Length; i += 3)
        {
            Vector2 a = vertices[indices[i]].Position, b = vertices[indices[i + 1]].Position, c = vertices[indices[i + 2]].Position;
            float area = ((float)b.X - (float)a.X) * ((float)c.Y - (float)a.Y)
                - ((float)b.Y - (float)a.Y) * ((float)c.X - (float)a.X);
            if (area == 0 || !float.IsFinite(area))
                throw new ArgumentException("网格包含退化或超出后端精度的三角形。", nameof(indices));
        }
        Vertices = vertices; Indices = indices;
    }

    internal static bool Finite(Vector2 v) => float.IsFinite((float)v.X) && float.IsFinite((float)v.Y);

    /// <summary>固定有序顶点。</summary>
    public ImmutableArray<Vertex2> Vertices { get; }
    /// <summary>每三个下标定义一个三角形。</summary>
    public ImmutableArray<int> Indices { get; }
}

/// <summary>面向二维程序化绘制的有界几何生成器。白色顶点保持纹理原色。</summary>
public static partial class Mesh
{
    /// <summary>生成规则四边形网格，每格沿左上到右下划分，UV 覆盖单位方形。</summary>
    public static Mesh2D Grid(Rect2 bounds, int columns, int rows, ColorRgba? color = null)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(columns);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(rows);
        if ((columns + 1L) * (rows + 1L) > Mesh2D.MaximumVertices || bounds.Width <= 0 || bounds.Height <= 0)
            throw new ArgumentException("网格必须具有面积且顶点数不超过上限。");
        var vertices = ImmutableArray.CreateBuilder<Vertex2>((columns + 1) * (rows + 1));
        var indices = ImmutableArray.CreateBuilder<int>(rows * columns * 6);
        for (int y = 0; y <= rows; y++)
        for (int x = 0; x <= columns; x++)
        {
            double u = (double)x / columns, v = (double)y / rows;
            int i = vertices.Count;
            vertices.Add(new(new(bounds.Left + u * bounds.Width, bounds.Top + v * bounds.Height), new(u, v), color ?? ColorRgba.White));
            if (x != 0 && y != 0) Quad(indices, i - columns - 2, i - columns - 1, i, i - 1);
        }
        return new(vertices.MoveToImmutable(), indices.MoveToImmutable());
    }

    /// <summary>以中心为扇心生成实心圆。</summary>
    public static Mesh2D Circle(Point2 center, double radius, int segments = 48, ColorRgba? color = null)
        => Annulus(center, 0, radius, segments, color ?? ColorRgba.White);

    /// <summary>生成有孔的圆环。圆环和圆形均以外接方框为 UV 范围。</summary>
    public static Mesh2D Ring(Point2 center, double innerRadius, double outerRadius, int segments = 48, ColorRgba? color = null)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(innerRadius);
        return Annulus(center, innerRadius, outerRadius, segments, color ?? ColorRgba.White);
    }

    private static Mesh2D Annulus(Point2 center, double inner, double outer, int count, ColorRgba color)
    {
        if (!double.IsFinite(outer) || !(inner < outer) || count < 3 || count > Mesh2D.MaximumVertices / 2)
            throw new ArgumentException("圆形需要有限递增半径和 3～32767 个分段。");
        var vertices = ImmutableArray.CreateBuilder<Vertex2>();
        var indices = ImmutableArray.CreateBuilder<int>();
        if (inner == 0) vertices.Add(new(new(center.X, center.Y), new(.5, .5), color));
        for (int i = 0; i < count; i++)
        {
            var (y, x) = Math.SinCos(Math.Tau * i / count);
            Vertex2 At(double r) => new(new(center.X + x * r, center.Y + y * r), new(.5 + x * r / outer / 2, .5 + y * r / outer / 2), color);
            vertices.Add(At(outer));
            int next = (i + 1) % count;
            if (inner == 0) Triangle(indices, 0, i + 1, next + 1);
            else
            {
                vertices.Add(At(inner));
                Quad(indices, i * 2, next * 2, next * 2 + 1, i * 2 + 1);
            }
        }
        return new(vertices.ToImmutable(), indices.ToImmutable());
    }

    /// <summary>等宽平端丝带，U 按累计弧长归一，V 横跨带宽。斜接至多向外伸出一个带宽，拒绝原地折返。</summary>
    public static Mesh2D Ribbon(ImmutableArray<Point2> points, double width, ColorRgba? color = null)
    {
        if (points.IsDefault || points.Length < 2 || points.Length > Mesh2D.MaximumVertices / 2 || !double.IsFinite(width) || width <= 0)
            throw new ArgumentException("丝带需要 2～32767 个点和有限正宽度。");
        var lengths = new double[points.Length];
        var normals = new Vector2[points.Length - 1];
        for (int i = 1; i < points.Length; i++)
        {
            var edge = new PathSegment(points[i - 1], points[i]);
            if (edge.Length == 0) throw new ArgumentException("丝带不能包含重复相邻点。", nameof(points));
            normals[i - 1] = edge.Normal;
            lengths[i] = lengths[i - 1] + edge.Length;
        }
        var vertices = ImmutableArray.CreateBuilder<Vertex2>(2 * points.Length);
        var indices = ImmutableArray.CreateBuilder<int>(6 * (points.Length - 1));
        for (int i = 0; i < points.Length; i++)
        {
            var a = normals[Math.Max(0, i - 1)]; var b = normals[Math.Min(i, normals.Length - 1)];
            double x = a.X + b.X, y = a.Y + b.Y, norm = double.Hypot(x, y);
            if (norm < 1e-8) throw new ArgumentException("丝带折返点应拆成两段。", nameof(points));
            double scale = width / (norm * Math.Max(1, norm));
            double u = lengths[i] / lengths[^1];
            vertices.Add(new(new(points[i].X + x * scale, points[i].Y + y * scale), new(u, 0), color ?? ColorRgba.White));
            vertices.Add(new(new(points[i].X - x * scale, points[i].Y - y * scale), new(u, 1), color ?? ColorRgba.White));
            int k = i * 2;
            if (i != 0) Quad(indices, k - 2, k, k + 1, k - 1);
        }
        return new(vertices.MoveToImmutable(), indices.MoveToImmutable());
    }

    private static void Triangle(ImmutableArray<int>.Builder output, int a, int b, int c)
    {
        output.Add(a); output.Add(b); output.Add(c);
    }

    private static void Quad(ImmutableArray<int>.Builder output, int a, int b, int c, int d)
    {
        Triangle(output, a, b, c); Triangle(output, a, c, d);
    }
}
