namespace MakoKaraGenerator.Scripting;

public sealed partial record GeometrySample
{
    /// <summary>以局部 Jacobian 的逆转置映射法线并归一化，零法线保持为零。</summary>
    public Vector2 MapNormalAt(Point2 point, Vector2 normal)
    {
        var u = MapVectorAt(point, new(1, 0));
        var v = MapVectorAt(point, new(0, 1));
        double det = u.X * v.Y - u.Y * v.X;
        if (det == 0 || !double.IsFinite(det)) throw new EffectOutputException("InvalidTextGeometryMapping", "奇异位置无法映射法线。");
        double x = (v.Y * normal.X - u.Y * normal.Y) / det;
        double y = (u.X * normal.Y - v.X * normal.X) / det;
        double length = double.Hypot(x, y);
        return length == 0 ? default : new(x / length, y / length);
    }

    /// <summary>从画布倒推逻辑点，超出 Advance 与墨迹范围、多解或奇异时返回 false。</summary>
    public bool TryMapBack(Point2 canvasPoint, out Point2 localPoint)
    {
        localPoint = default;
        Point2 point;
        if (Mapping is { } mapping)
        {
            if (!mapping.TryMapBack(canvasPoint, out point)) return false;
        }
        else
        {
            if (!BaseWorldMatrix.TryInverse(out var inverse)) return false;
            try { point = inverse.Map(canvasPoint); }
            catch (ArgumentOutOfRangeException) { return false; }
        }
        if (!Inside(AdvanceBounds) && !(InkBounds is { } ink && Inside(ink))) return false;
        localPoint = point;
        return true;

        bool Inside(Rect2 r) => point.X >= r.Left - 1e-7 && point.X <= r.Right + 1e-7 &&
            point.Y >= r.Top - 1e-7 && point.Y <= r.Bottom + 1e-7;
    }

    /// <summary>投影整个矩形，返回画布坐标下的轴对齐包围框。</summary>
    public Rect2 ProjectBounds(Rect2 bounds)
    {
        var points = Mapping?.MapRectangle(bounds) ??
            [MapPoint(new(bounds.Left, bounds.Top)), MapPoint(new(bounds.Right, bounds.Top)),
                MapPoint(new(bounds.Left, bounds.Bottom)), MapPoint(new(bounds.Right, bounds.Bottom))];
        if (points.IsEmpty) throw new EffectOutputException("InvalidTextGeometryMapping", "投影范围为空。");
        return new(points.Min(p => p.X), points.Min(p => p.Y), points.Max(p => p.X), points.Max(p => p.Y));
    }

    /// <summary>取局部 X 和 Y 单位轴的画布长度。</summary>
    public Vector2 GetLocalScale(Point2 point)
    {
        var u = MapVectorAt(point, new(1, 0));
        var v = MapVectorAt(point, new(0, 1));
        return new(double.Hypot(u.X, u.Y), double.Hypot(v.X, v.Y));
    }

    /// <summary>局部 X 轴在画布中的方向角，单位弧度。</summary>
    public double GetLocalRotation(Point2 point)
    {
        var u = MapVectorAt(point, new(1, 0));
        return Math.Atan2(u.Y, u.X);
    }
}
