using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>局部可变的路径构建器。每次 Build 都创建独立的不可变快照。</summary>
public sealed class Path2Builder
{
    /// <summary>单条路径的命令数和细分后线段数上限。</summary>
    public const int MaximumSegments = 65_536;
    private readonly List<PathCommand> _commands = [];
    private Point2 _current;
    private bool _active;

    private Path2Builder Add(PathCommand item)
    {
        if (!_active && item.Kind != PathVerb.Move)
            throw new InvalidOperationException("请先通过 MoveTo 开始轮廓。");
        if (_commands.Count >= MaximumSegments) throw PathCommand.Budget();
        _commands.Add(item);
        _current = item.End;
        _active = item.Kind != PathVerb.Close;
        return this;
    }

    /// <summary>开启一个轮廓，不与前一个轮廓连线。</summary>
    public Path2Builder MoveTo(Point2 point) => Add(new(PathVerb.Move, point));
    /// <summary>从当前点连直线到指定点。</summary>
    public Path2Builder LineTo(Point2 end) => Add(new(PathVerb.Line, end));
    /// <summary>添加一段二次贝塞尔曲线。</summary>
    public Path2Builder QuadTo(Point2 control, Point2 end) => ConicTo(control, end, 1);
    /// <summary>添加正权重有理二次曲线，两端权重固定为一。</summary>
    public Path2Builder ConicTo(Point2 control, Point2 end, double weight)
    {
        Point2.Finite(weight);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(weight);
        return Add(new(PathVerb.Conic, end, control, Weight: weight));
    }
    /// <summary>添加一段三次贝塞尔曲线。</summary>
    public Path2Builder CubicTo(Point2 control1, Point2 control2, Point2 end)
        => Add(new(PathVerb.Cubic, end, control1, control2));

    /// <summary>以当前点为起点，绕圆心旋转指定弧度。画布 Y 轴向下时正角为顺时针，最多一整圈。</summary>
    public Path2Builder ArcTo(Point2 center, double sweepRadians)
    {
        Point2.Finite(sweepRadians);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(Math.Abs(sweepRadians), Math.Tau);
        if (!_active) throw new InvalidOperationException("请先通过 MoveTo 开始轮廓。");
        int count = (int)Math.Ceiling(Math.Abs(sweepRadians) / (Math.PI / 2));
        if (count == 0) return this;
        if (_commands.Count + count > MaximumSegments) throw PathCommand.Budget();
        double angle = sweepRadians / count, weight = Math.Cos(angle / 2);
        Point2 origin = _current;
        double x = origin.X - center.X, y = origin.Y - center.Y;
        Point2 At(double radians, double divisor)
        {
            var (sin, cos) = Math.SinCos(radians);
            return new(center.X + (x * cos - y * sin) / divisor, center.Y + (x * sin + y * cos) / divisor);
        }
        for (int i = 1; i <= count; i++)
        {
            Point2 end = i == count && Math.Abs(sweepRadians) == Math.Tau ? origin : At(i * angle, 1);
            ConicTo(At((i - .5) * angle, weight), end, weight);
        }
        return this;
    }

    /// <summary>闭合当前轮廓。下一条指令必须是 MoveTo。</summary>
    public Path2Builder Close() => Add(new(PathVerb.Close, default));

    /// <summary>按给定逻辑像素误差细分曲线并构建弧长索引。</summary>
    public Path2 Build(double tolerance = .05) => new([.. _commands], tolerance);
}

internal enum PathVerb { Move, Line, Conic, Cubic, Close }

internal readonly record struct PathCommand(PathVerb Kind, Point2 End,
    Point2 First = default, Point2 Second = default, double Weight = 1)
{
    internal static InvalidOperationException Budget() => new("路径超过命令、细分段数或细分深度限制。");

    internal static ImmutableArray<Contour> Flatten(ImmutableArray<PathCommand> commands, double tolerance)
    {
        Point2.Finite(tolerance);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(tolerance);
        var contours = ImmutableArray.CreateBuilder<Contour>();
        List<Point2> points = [];
        int remaining = Path2Builder.MaximumSegments;
        foreach (var command in commands)
        {
            switch (command.Kind)
            {
                case PathVerb.Move: Finish(false); points.Add(command.End); break;
                case PathVerb.Line: Append(command.End); break;
                case PathVerb.Close: Append(points[0]); Finish(true); break;
                case PathVerb.Conic: Conic(points[^1], command.First, command.End, command.Weight, 0); break;
                case PathVerb.Cubic: Cubic(points[^1], command.First, command.Second, command.End, 0); break;
            }
        }
        Finish(false);
        return contours.ToImmutable();

        void Finish(bool closed)
        {
            if (points.Count == 0) return;
            contours.Add(new([.. points], closed));
            points.Clear();
        }
        void Append(Point2 end)
        {
            if (--remaining < 0) throw Budget();
            if (end != points[^1]) points.Add(end);
        }

        // 正权重贝塞尔曲线落在控制点凸包内。到有限弦段的距离还能识别共线回折。
        bool Flat(Point2 start, Point2 end, Point2 control)
            => PathMath.Distance(control, PathMath.Project(start, end, control)) <= tolerance;
        void Conic(Point2 a, Point2 b, Point2 c, double weight, int depth)
        {
            if (Flat(a, c, b)) { Append(c); return; }
            if (depth >= 24) throw Budget();
            double t = weight / (1 + weight);
            Point2 ab = PathMath.Lerp(a, b, t), cb = PathMath.Lerp(c, b, t);
            Point2 mid = PathMath.Lerp(ab, cb, .5);
            double halfWeight = Math.Sqrt((1 + weight) / 2);
            Conic(a, ab, mid, halfWeight, depth + 1);
            Conic(mid, cb, c, halfWeight, depth + 1);
        }
        void Cubic(Point2 a, Point2 b, Point2 c, Point2 d, int depth)
        {
            if (Flat(a, d, b) && Flat(a, d, c)) { Append(d); return; }
            if (depth >= 24) throw Budget();
            Point2 bc = PathMath.Lerp(b, c, .5);
            Point2 ab = PathMath.Lerp(a, b, .5), cd = PathMath.Lerp(c, d, .5);
            Point2 abc = PathMath.Lerp(ab, bc, .5), bcd = PathMath.Lerp(bc, cd, .5);
            Point2 mid = PathMath.Lerp(abc, bcd, .5);
            Cubic(a, ab, abc, mid, depth + 1);
            Cubic(mid, bcd, cd, d, depth + 1);
        }
    }
}

internal static class PathMath
{
    internal static double Distance(Point2 a, Point2 b) => double.Hypot(a.X - b.X, a.Y - b.Y);
    internal static Point2 Lerp(Point2 a, Point2 b, double t)
        => t == 0 ? a : t == 1 ? b : new((1 - t) * a.X + t * b.X, (1 - t) * a.Y + t * b.Y);
    internal static Point2 Project(Point2 a, Point2 b, Point2 p)
    {
        double length = Distance(a, b);
        if (length == 0) return a;
        double t = ((p.X - a.X) * ((b.X - a.X) / length) + (p.Y - a.Y) * ((b.Y - a.Y) / length)) / length;
        return Lerp(a, b, Math.Clamp(t, 0, 1));
    }

    internal static int Segment(double[] ends, double distance)
    {
        int lo = 0, hi = ends.Length - 1;
        while (lo < hi)
        {
            int mid = lo + (hi - lo) / 2;
            if (ends[mid] <= distance) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    internal static void Unit(double value)
    {
        if (value is < 0 or > 1 || !double.IsFinite(value)) throw new ArgumentOutOfRangeException(nameof(value));
    }
}
