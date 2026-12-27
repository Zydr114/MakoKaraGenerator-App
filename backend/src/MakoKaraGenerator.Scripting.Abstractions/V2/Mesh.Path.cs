using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

public static partial class Mesh
{
    /// <summary>按填充规则将闭合折线轮廓切成水平梯形。支持孔洞与独立轮廓，一次至多 2048 条边，不接受相交边。</summary>
    public static Mesh2D FromPath(Path2 path, ColorRgba? color = null, PathFillRule fillRule = PathFillRule.NonZero)
    {
        ArgumentNullException.ThrowIfNull(path);
        if (path.Contours.Sum(static c => c.Segments.Length) > 2048)
            throw new ArgumentException("路径三角化最多处理 2048 条边。", nameof(path));
        var shape = new GlyphOutline(path, fillRule);
        var bounds = shape.Bounds;
        var vertices = ImmutableArray.CreateBuilder<Vertex2>();
        var indices = ImmutableArray.CreateBuilder<int>();
        var edges = path.Contours.SelectMany(static c => c.Segments).Where(static s => s.Start.Y != s.End.Y).ToArray();
        var levels = edges.SelectMany(static e => new[] { e.Start.Y, e.End.Y }).Distinct().Order().ToArray();
        var active = new List<(double Top, double Bottom, int Change)>();
        for (int i = 1; i < levels.Length; i++)
        {
            double top = levels[i - 1], bottom = levels[i];
            active.Clear();
            foreach (var edge in edges)
            {
                var a = edge.Start; var b = edge.End;
                if (Math.Min(a.Y, b.Y) > top || Math.Max(a.Y, b.Y) < bottom) continue;
                double At(double y) => y == a.Y ? a.X : y == b.Y ? b.X : a.X + (b.X - a.X) * ((y - a.Y) / (b.Y - a.Y));
                active.Add((At(top), At(bottom), b.Y > a.Y ? 1 : -1));
            }
            active.Sort(static (a, b) => a.Top != b.Top ? a.Top.CompareTo(b.Top) : a.Bottom.CompareTo(b.Bottom));
            int winding = 0;
            for (int j = 1; j < active.Count; j++)
            {
                var left = active[j - 1]; var right = active[j];
                if (left.Bottom > right.Bottom) throw new ArgumentException("请先拆开路径中的交叉边。", nameof(path));
                winding += left.Change;
                if (fillRule == PathFillRule.EvenOdd ? (winding & 1) == 0 : winding == 0) continue;
                if ((float)left.Top == (float)right.Top && (float)left.Bottom == (float)right.Bottom) continue;
                int k = vertices.Count;
                if (k + 4 > Mesh2D.MaximumVertices) throw new ArgumentException("路径三角化超出顶点上限。", nameof(path));
                vertices.Add(AtPoint(left.Top, top)); vertices.Add(AtPoint(right.Top, top));
                vertices.Add(AtPoint(right.Bottom, bottom)); vertices.Add(AtPoint(left.Bottom, bottom));
                if ((float)left.Top != (float)right.Top) Triangle(indices, k, k + 1, k + 2);
                if ((float)left.Bottom != (float)right.Bottom) Triangle(indices, k, k + 2, k + 3);
            }
        }
        return new(vertices.ToImmutable(), indices.ToImmutable());

        Vertex2 AtPoint(double x, double y) => new(new(x, y), new((x - bounds.Left) / bounds.Width, (y - bounds.Top) / bounds.Height), color ?? ColorRgba.White);
    }
}

/// <summary>由绝对边界计算等距切片，无逐片累积舍入。</summary>
public static class Slice
{
    /// <summary>从上到下的水平条带。</summary>
    public static ImmutableArray<Rect2> Horizontal(Rect2 bounds, int count) => Grid(bounds, 1, count);
    /// <summary>从左到右的垂直条带。</summary>
    public static ImmutableArray<Rect2> Vertical(Rect2 bounds, int count) => Grid(bounds, count, 1);
    /// <summary>按行优先次序返回等距逻辑矩形。</summary>
    public static ImmutableArray<Rect2> Grid(Rect2 bounds, int columns, int rows)
    {
        if (columns <= 0 || rows <= 0 || (long)columns * rows > Mesh2D.MaximumVertices || bounds.Width <= 0 || bounds.Height <= 0)
            throw new ArgumentException("矩形需非空，切片总数应为 1～65535。");
        var slices = ImmutableArray.CreateBuilder<Rect2>(columns * rows);
        double X(int i) => i == columns ? bounds.Right : bounds.Left + bounds.Width * ((double)i / columns);
        double Y(int i) => i == rows ? bounds.Bottom : bounds.Top + bounds.Height * ((double)i / rows);
        for (int y = 0; y < rows; y++)
        for (int x = 0; x < columns; x++)
            slices.Add(new(X(x), Y(y), X(x + 1), Y(y + 1)));
        return slices.MoveToImmutable();
    }

    /// <summary>从屏幕向右方向加指定起始弧度开始，顺时针等分圆面，最多 4096 份。</summary>
    public static ImmutableArray<Path2> Radial(Point2 center, double radius, int count, double startRadians = 0)
    {
        if (count is < 1 or > 4096 || !double.IsFinite(radius) || radius <= 0 || radius > 1_000_000)
            throw new ArgumentException("扇形数量应为 1～4096，半径应大于零且不超过一百万逻辑像素。");
        Point2.Finite(startRadians);
        var slices = ImmutableArray.CreateBuilder<Path2>(count);
        for (int i = 0; i < count; i++)
        {
            var (y, x) = Math.SinCos(startRadians + Math.Tau * i / count);
            var first = new Point2(center.X + radius * x, center.Y + radius * y);
            var builder = new Path2Builder();
            if (count == 1) builder.MoveTo(first);
            else builder.MoveTo(center).LineTo(first);
            slices.Add(builder.ArcTo(center, Math.Tau / count).Close().Build());
        }
        return slices.MoveToImmutable();
    }
}
