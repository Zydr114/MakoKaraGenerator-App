using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>弧长采样的局部位置、单位切线和法线。零长轮廓的方向均为零。</summary>
public readonly record struct PathSample(Point2 Position, Vector2 Tangent, Vector2 Normal);

/// <summary>细分后的独立线段。</summary>
public readonly record struct PathSegment(Point2 Start, Point2 End)
{
    /// <summary>线段弧长。</summary>
    public double Length => PathMath.Distance(Start, End);
    internal Vector2 Normal
    {
        get
        {
            double length = Length;
            return length == 0 ? default : new((Start.Y - End.Y) / length, (End.X - Start.X) / length);
        }
    }
}

/// <summary>连续的有向轮廓。闭合边参与弧长索引，连续重复点已移除。</summary>
public sealed class Contour
{
    private readonly double[] _ends;
    internal Contour(ImmutableArray<Point2> points, bool closed)
    {
        Points = points;
        IsClosed = closed;
        _ends = new double[points.Length - 1];
        var segments = ImmutableArray.CreateBuilder<PathSegment>(_ends.Length);
        for (int i = 0; i < _ends.Length; i++)
        {
            PathSegment segment = new(points[i], points[i + 1]);
            segments.Add(segment);
            Length += segment.Length;
            _ends[i] = Length;
        }
        Point2.Finite(Length);
        Segments = segments.MoveToImmutable();
    }
    /// <summary>按绘制顺序的顶点，闭合时最后一点为起点。</summary>
    public ImmutableArray<Point2> Points { get; }
    /// <summary>是否由 Close 指令闭合。</summary>
    public bool IsClosed { get; }
    /// <summary>折线段序列。</summary>
    public ImmutableArray<PathSegment> Segments { get; }
    /// <summary>轮廓弧长。</summary>
    public double Length { get; }

    /// <summary>按 [0,1] 弧长比例采样。</summary>
    public PathSample Sample(double t)
    {
        PathMath.Unit(t);
        return SampleByLength(t * Length);
    }
    /// <summary>弧长钳制到轮廓两端，内部折点取出边，终点取入边。</summary>
    public PathSample SampleByLength(double distance)
    {
        Point2.Finite(distance);
        if (Length == 0) return new(Points[0], default, default);
        distance = Math.Clamp(distance, 0, Length);
        int index = PathMath.Segment(_ends, distance);
        var edge = Segments[index];
        double start = index == 0 ? 0 : _ends[index - 1];
        var normal = edge.Normal;
        return new(distance == Length ? edge.End : PathMath.Lerp(edge.Start, edge.End, (distance - start) / (_ends[index] - start)),
            new(normal.Y, -normal.X), normal);
    }
    /// <summary>按弧长比例取得单位切线。</summary>
    public Vector2 GetTangent(double t) => Sample(t).Tangent;
    /// <summary>切线 (x,y) 对应的法线为 (-y,x)。</summary>
    public Vector2 GetNormal(double t) => Sample(t).Normal;

    internal Contour Map(Affine2 matrix)
    {
        var result = ImmutableArray.CreateBuilder<Point2>(Points.Length);
        foreach (var point in Points)
        {
            var value = matrix.Map(point);
            if (result.Count == 0 || value != result[^1]) result.Add(value);
        }
        return new(result.ToImmutable(), IsClosed);
    }
}

/// <summary>带弧长索引的不可变多轮廓路径。各轮廓间的跳跃不计入长度。</summary>
public sealed class Path2
{
    private readonly ImmutableArray<PathCommand> _commands;
    private readonly double[] _ends;
    internal Path2(ImmutableArray<PathCommand> commands, double tolerance)
        : this(PathCommand.Flatten(commands, tolerance)) => _commands = commands;

    /// <summary>组合已有折线轮廓，不会在轮廓之间自动连线。</summary>
    public Path2(ImmutableArray<Contour> contours)
    {
        if (contours.IsDefault || contours.Length > Path2Builder.MaximumSegments || contours.Any(c => c is null))
            throw new ArgumentException("轮廓集合无效或过长。", nameof(contours));
        Contours = contours;
        _ends = new double[contours.Length];
        int remaining = Path2Builder.MaximumSegments;
        for (int i = 0; i < contours.Length; i++)
        {
            var contour = contours[i];
            if ((remaining -= contour.Segments.Length) < 0) throw PathCommand.Budget();
            Length += contour.Length;
            _ends[i] = Length;
        }
        Point2.Finite(Length);
    }
    /// <summary>各独立轮廓。</summary>
    public ImmutableArray<Contour> Contours { get; }
    /// <summary>所有轮廓的弧长和。</summary>
    public double Length { get; }

    /// <summary>按 [0,1] 弧长比例采样。空路径无法采样。</summary>
    public PathSample Sample(double t)
    {
        PathMath.Unit(t);
        return SampleByLength(t * Length);
    }
    /// <summary>弧长钳制到路径两端。内部轮廓边界取下一条非零长轮廓的起点。</summary>
    public PathSample SampleByLength(double distance)
    {
        Point2.Finite(distance);
        if (Contours.IsEmpty) throw new InvalidOperationException("空路径无法采样。");
        if (Length == 0) return Contours[0].Sample(0);
        if (distance >= Length)
        {
            int last = Contours.Length - 1;
            while (Contours[last].Length == 0) last--;
            return Contours[last].Sample(1);
        }
        int index = PathMath.Segment(_ends, Math.Max(0, distance));
        return Contours[index].SampleByLength(distance - (index == 0 ? 0 : _ends[index - 1]));
    }

    /// <summary>按逻辑像素容差从原始命令重新细分，已转换为纯折线时保持原样。</summary>
    public Path2 Flatten(double tolerance)
    {
        Point2.Finite(tolerance);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(tolerance);
        return _commands.IsDefault ? this : new(_commands, tolerance);
    }

    /// <summary>按等弧长取样，数量至少二时包含首尾点，数量一时仅返回起点。</summary>
    public ImmutableArray<PathSample> Resample(int count)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(count);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(count, Path2Builder.MaximumSegments);
        var result = ImmutableArray.CreateBuilder<PathSample>(count);
        for (int i = 0; i < count; i++) result.Add(Sample(count == 1 ? 0 : (double)i / (count - 1)));
        return result.MoveToImmutable();
    }

    /// <summary>反转轮廓次序和各自方向。</summary>
    public Path2 Reverse() => new([.. Contours.Reverse().Select(c => new Contour([.. c.Points.Reverse()], c.IsClosed))]);

    /// <summary>变换已细分的轮廓并重建弧长表。</summary>
    public Path2 Transform(Affine2 matrix) => new([.. Contours.Select(c => c.Map(matrix))]);

    /// <summary>按归一化弧长截取折线，要求 0 ≤ start ≤ end ≤ 1，零区间为空路径。</summary>
    public Path2 Trim(double start, double end)
    {
        PathMath.Unit(start); PathMath.Unit(end);
        ArgumentOutOfRangeException.ThrowIfLessThan(end, start);
        if (start == 0 && end == 1) return this;
        var result = ImmutableArray.CreateBuilder<Contour>();
        double at = 0;
        foreach (var contour in Contours)
        {
            double left = Math.Max(0, start * Length - at), right = Math.Min(contour.Length, end * Length - at);
            at += contour.Length;
            if (right <= left) continue;
            if (left == 0 && right == contour.Length) { result.Add(contour); continue; }
            var points = ImmutableArray.CreateBuilder<Point2>();
            points.Add(contour.SampleByLength(left).Position);
            double cursor = 0;
            foreach (var edge in contour.Segments)
            {
                cursor += edge.Length;
                if (cursor >= right) break;
                if (cursor > left) points.Add(edge.End);
            }
            points.Add(contour.SampleByLength(right).Position);
            result.Add(new(points.ToImmutable(), false));
        }
        return new(result.ToImmutable());
    }

    /// <summary>沿法线偏移折线。端点平移，斜接超过偏移量四倍时改用斜切，不做布尔合并。</summary>
    public Path2 Offset(double distance)
    {
        Point2.Finite(distance);
        if (distance == 0) return this;
        var result = ImmutableArray.CreateBuilder<Contour>(Contours.Length);
        foreach (var contour in Contours)
        {
            if (contour.Length == 0) { result.Add(contour); continue; }
            var edges = contour.Segments;
            var points = ImmutableArray.CreateBuilder<Point2>();
            void Add(Point2 p, Vector2 n)
            {
                Point2 offset = new(p.X + n.X * distance, p.Y + n.Y * distance);
                if (points.Count == 0 || points[^1] != offset) points.Add(offset);
            }
            if (!contour.IsClosed) Add(edges[0].Start, edges[0].Normal);
            for (int i = contour.IsClosed ? 0 : 1; i < edges.Length; i++)
            {
                var before = edges[i == 0 ? edges.Length - 1 : i - 1].Normal;
                var after = edges[i].Normal;
                var corner = edges[i].Start;
                double denominator = 1 + before.X * after.X + before.Y * after.Y;
                if (denominator < .125) { Add(corner, before); Add(corner, after); }
                else Add(corner, new((before.X + after.X) / denominator, (before.Y + after.Y) / denominator));
            }
            if (!contour.IsClosed) Add(edges[^1].End, edges[^1].Normal);
            else if (points[^1] != points[0]) points.Add(points[0]);
            result.Add(new(points.ToImmutable(), contour.IsClosed));
        }
        return new(result.MoveToImmutable());
    }
}
