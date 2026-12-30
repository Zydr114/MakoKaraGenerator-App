namespace MakoKaraGenerator.Scripting.V2;

/// <summary>开放笔画的端点形状。</summary>
public enum GlyphStrokeCap
{
    /// <summary>在端点处平切。</summary>
    Butt,
    /// <summary>在端点处加半圆。</summary>
    Round,
    /// <summary>沿切线延长半个笔宽再平切。</summary>
    Square,
}

/// <summary>在路径自身的坐标系中将中心线扩成可填充字形。</summary>
public static class GlyphStroke
{
    /// <summary>
    /// 按完整笔宽扩展各条中心线。闭合笔画生成方向相反的内外轮廓，重叠笔画用 NonZero 填充。
    /// 尖角长度与半笔宽之比超出 miterLimit 时改用斜切。tolerance 同时控制中心线与圆弧的细分精度。
    /// </summary>
    public static Path2 Expand(Path2 centerline, double width, GlyphStrokeCap cap = GlyphStrokeCap.Round,
        StrokeJoin join = StrokeJoin.Round, double miterLimit = 4, double tolerance = .05)
    {
        ArgumentNullException.ThrowIfNull(centerline);
        double radius = width * .5;
        if (!double.IsFinite(width) || radius <= 0) throw new ArgumentOutOfRangeException(nameof(width));
        if (!Enum.IsDefined(cap)) throw new ArgumentOutOfRangeException(nameof(cap));
        if (!Enum.IsDefined(join)) throw new ArgumentOutOfRangeException(nameof(join));
        if (!double.IsFinite(miterLimit) || miterLimit < 1) throw new ArgumentOutOfRangeException(nameof(miterLimit));

        var output = new Path2Builder();
        foreach (var contour in centerline.Flatten(tolerance).Contours)
        {
            if (contour.Segments.IsEmpty)
            {
                // 单点笔画可用作顿笔；平切的零长笔画没有面积。
                var p = contour.Points[0];
                if (cap == GlyphStrokeCap.Round)
                    output.MoveTo(new(p.X + radius, p.Y)).ArcTo(p, Math.Tau).Close();
                else if (cap == GlyphStrokeCap.Square)
                    output.MoveTo(new(p.X - radius, p.Y - radius)).LineTo(new(p.X + radius, p.Y - radius))
                        .LineTo(new(p.X + radius, p.Y + radius)).LineTo(new(p.X - radius, p.Y + radius)).Close();
                continue;
            }
            WriteSide(contour, false);
            WriteSide(contour, true);
            if (!contour.IsClosed) output.Close();
        }
        return output.Build(tolerance);

        void WriteSide(Contour contour, bool reverse)
        {
            var points = contour.Points;
            int n = points.Length - 1;
            Point2 At(int i) => points[reverse ? n - i : i];
            var a = At(0);
            var b = At(1);
            var previous = new PathSegment(a, b);
            var normal = previous.Normal;
            // 沿前进方向的左侧偏移。闭合时从第一条边中点起笔，让首顶点也使用同一连接算法。
            double extension = cap == GlyphStrokeCap.Square ? radius : 0;
            if (contour.IsClosed)
                output.MoveTo(Offset(PathMath.Lerp(a, b, .5), normal, radius));
            else if (!reverse)
                output.MoveTo(Offset(a, normal, radius, -extension));

            for (int i = 1; i < n || contour.IsClosed && i == n; i++)
            {
                var next = new PathSegment(At(i), At(i == n ? 1 : i + 1));
                Join(previous, next);
                previous = next;
            }
            if (contour.IsClosed)
            {
                output.Close();
                return;
            }

            normal = previous.Normal;
            var end = previous.End;
            output.LineTo(Offset(end, normal, radius, extension));
            if (cap == GlyphStrokeCap.Round)
                output.ArcTo(end, Math.PI);
            else
                output.LineTo(Offset(end, normal, -radius, extension));
        }

        void Join(PathSegment before, PathSegment after)
        {
            var p = before.End;
            var u = before.Normal;
            var v = after.Normal;
            double cross = u.X * v.Y - u.Y * v.X;
            double dot = Math.Clamp(u.X * v.X + u.Y * v.Y, -1, 1);
            // 两平行偏移线交于角平分线上，距顶点 r/cos(转角/2)。内角过窄时经原顶点连接，
            // 由绕数填满短边交叠部分，避免内轮廓伸到线段以外。
            bool inside = cross < 0;
            if (dot > -1 && (inside
                    ? -cross * radius / (1 + dot) <= .5 * Math.Min(before.Length, after.Length)
                    : join == StrokeJoin.Miter && Math.Sqrt(2 / (1 + dot)) <= miterLimit))
            {
                double scale = radius / (1 + dot);
                output.LineTo(new(p.X - (u.X + v.X) * scale, p.Y - (u.Y + v.Y) * scale));
                return;
            }
            output.LineTo(Offset(p, u, radius));
            if (!inside && join == StrokeJoin.Round)
                output.ArcTo(p, Math.Atan2(Math.Abs(cross), dot));
            else
            {
                if (inside) output.LineTo(p);
                output.LineTo(Offset(p, v, radius));
            }
        }
    }

    // PathSegment.Normal 是画布上切线的右法线。
    private static Point2 Offset(Point2 p, Vector2 normal, double left, double along = 0)
        => new(p.X - normal.X * left + normal.Y * along, p.Y - normal.Y * left - normal.X * along);
}
