using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>轮廓内部的判定规则。</summary>
public enum PathFillRule
{
    /// <summary>有向绕数非零时填充。</summary>
    NonZero,
    /// <summary>穿越边界次数为奇数时填充。</summary>
    EvenOdd,
}

/// <summary>沿查询方向的一段连续笔画内部区间。</summary>
public readonly record struct InkSpan(Point2 Start, Point2 End)
{
    /// <summary>线段中点。</summary>
    public Point2 Center => PathMath.Lerp(Start, End, .5);
}

/// <summary>按字形实际位置展开的有向闭合轮廓，查询都在相同的局部逻辑空间内进行。</summary>
public sealed class GlyphOutline
{
    /// <summary>从非空闭合路径创建轮廓，保留轮廓方向和填充规则。</summary>
    public GlyphOutline(Path2 path, PathFillRule fillRule = PathFillRule.NonZero)
    {
        ArgumentNullException.ThrowIfNull(path);
        if (path.Length == 0 || path.Contours.Any(c => !c.IsClosed))
            throw new ArgumentException("字形需要非空闭合路径。", nameof(path));
        if (!Enum.IsDefined(fillRule)) throw new ArgumentOutOfRangeException(nameof(fillRule));
        FillRule = fillRule;
        Contours = path.Contours;
        TotalLength = path.Length;
        double left = double.PositiveInfinity, top = left, right = -left, bottom = -left;
        foreach (var contour in Contours)
            foreach (var point in contour.Points)
            {
                left = Math.Min(left, point.X); top = Math.Min(top, point.Y);
                right = Math.Max(right, point.X); bottom = Math.Max(bottom, point.Y);
            }
        Bounds = new(left, top, right, bottom);
    }
    /// <summary>所有已细分轮廓的最小轴对齐矩形。</summary>
    public Rect2 Bounds { get; }
    /// <summary>各独立轮廓，含孔洞。</summary>
    public ImmutableArray<Contour> Contours { get; }
    /// <summary>填充规则。</summary>
    public PathFillRule FillRule { get; }
    /// <summary>所有边界弧长之和。</summary>
    public double TotalLength { get; }

    /// <summary>按填充规则判断点是否在墨迹内，轮廓边界计入。</summary>
    public bool Contains(Point2 point)
    {
        int winding = 0;
        foreach (var contour in Contours)
            foreach (var edge in contour.Segments)
            {
                Point2 a = edge.Start, b = edge.End;
                double side = (b.X - a.X) * (point.Y - a.Y) - (b.Y - a.Y) * (point.X - a.X);
                if (side == 0 && point.X >= Math.Min(a.X, b.X) && point.X <= Math.Max(a.X, b.X)
                    && point.Y >= Math.Min(a.Y, b.Y) && point.Y <= Math.Max(a.Y, b.Y)) return true;
                if (a.Y <= point.Y && b.Y > point.Y && side > 0) winding++;
                if (a.Y > point.Y && b.Y <= point.Y && side < 0) winding--;
            }
        return Filled(winding);
    }

    private bool Filled(int winding) => FillRule == PathFillRule.EvenOdd ? (winding & 1) != 0 : winding != 0;

    /// <summary>到轮廓边界的无符号最短距离。</summary>
    public double DistanceTo(Point2 point) => PathMath.Distance(point, NearestPoint(point));

    /// <summary>取得最近边界点，距离相同时按轮廓及边顺序取首个。</summary>
    public Point2 NearestPoint(Point2 point)
    {
        Point2 nearest = Contours[0].Points[0];
        double best = double.PositiveInfinity;
        foreach (var contour in Contours)
            foreach (var edge in contour.Segments)
            {
                Point2 candidate = PathMath.Project(edge.Start, edge.End, point);
                double distance = PathMath.Distance(point, candidate);
                if (distance < best) { best = distance; nearest = candidate; }
            }
        return nearest;
    }

    /// <summary>有向线段与轮廓的所有交点，按查询方向排序。相切只记一次，共线边取重合部分两端。</summary>
    public ImmutableArray<Point2> Intersections(PathSegment line) => Intersections(line.Start, line.End);

    /// <summary>有向线段与轮廓的交点，零长度线段返回空集。</summary>
    public ImmutableArray<Point2> Intersections(Point2 start, Point2 end)
    {
        if (start == end) return [];
        var events = Crossings(start, end, true);
        var result = ImmutableArray.CreateBuilder<Point2>();
        double previous = double.NegativeInfinity;
        foreach (var item in events)
        {
            if (item.T < 0 || item.T > 1 || item.T == previous) continue;
            result.Add(PathMath.Lerp(start, end, item.T));
            previous = item.T;
        }
        return result.ToImmutable();
    }

    /// <summary>在指定横坐标沿纵轴自上向下查询连续墨迹，排除仅相切的边。</summary>
    public ImmutableArray<InkSpan> GetInkSpans(double x)
    {
        Point2.Finite(x);
        return x < Bounds.Left || x > Bounds.Right ? [] : GetInkSpans(new(x, Bounds.Top), new(x, Bounds.Bottom));
    }

    /// <summary>沿有向线段按填充规则合并重叠笔画、扣除孔洞，排除相切点及仅贴边的部分。</summary>
    public ImmutableArray<InkSpan> GetInkSpans(Point2 start, Point2 end)
    {
        if (start == end) return [];
        var events = Crossings(start, end, false);
        var spans = ImmutableArray.CreateBuilder<InkSpan>();
        int positive = 0, negative = 0;
        double from = 0;
        for (int i = 0; i < events.Count;)
        {
            double t = events[i].T;
            bool before = Filled(positive) && Filled(negative);
            do
            {
                positive += events[i].Positive;
                negative += events[i].Negative;
                i++;
            } while (i < events.Count && events[i].T == t);
            bool after = Filled(positive) && Filled(negative);
            if (!before && after) from = Math.Max(0, t);
            if (before && !after && from < Math.Min(1, t))
                spans.Add(new(PathMath.Lerp(start, end, from), PathMath.Lerp(start, end, Math.Min(1, t))));
        }
        return spans.ToImmutable();
    }

    private readonly record struct Crossing(double T, int Positive, int Negative);

    // 分别计算查询线两侧无限邻近的绕数，在同一位置一次合并所有边。顶点相切没有跨度，
    // 共线边仅当两侧都有墨迹时才算内部，重叠笔画由绕数或奇偶规则决定。
    private List<Crossing> Crossings(Point2 start, Point2 end, bool includeTouches)
    {
        List<Crossing> events = [];
        double length = PathMath.Distance(start, end);
        Point2.Finite(length);
        double x = (end.X - start.X) / length, y = (end.Y - start.Y) / length;
        double Side(Point2 p) => (p.Y - start.Y) * x - (p.X - start.X) * y;
        double Along(Point2 p) => ((p.X - start.X) * x + (p.Y - start.Y) * y) / length;
        foreach (var contour in Contours)
            foreach (var edge in contour.Segments)
            {
                var a = edge.Start;
                var b = edge.End;
                double u = Side(a), v = Side(b);
                if (u == 0 && v == 0)
                {
                    if (!includeTouches) continue;
                    double sa = Along(a), sb = Along(b);
                    double left = Math.Max(0, Math.Min(sa, sb)), right = Math.Min(1, Math.Max(sa, sb));
                    if (left <= right) { events.Add(new(left, 0, 0)); events.Add(new(right, 0, 0)); }
                    continue;
                }
                int positive = (v > 0 ? 1 : 0) - (u > 0 ? 1 : 0);
                int negative = (v >= 0 ? 1 : 0) - (u >= 0 ? 1 : 0);
                if (positive == 0 && negative == 0) continue;
                Point2 p = u == 0 ? a : v == 0 ? b : PathMath.Lerp(a, b, u / (u - v));
                events.Add(new(Along(p), positive, negative));
            }
        events.Sort(static (a, b) => a.T.CompareTo(b.T));
        return events;
    }
}
