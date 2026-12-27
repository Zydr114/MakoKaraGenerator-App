using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V2PathTests
{
    [Fact]
    public void 轮廓不跨越跳跃且裁剪反转采样按弧长()
    {
        var builder = new Path2Builder().MoveTo(default).LineTo(new(3, 0)).LineTo(new(3, 4));
        var first = builder.Build();
        var path = builder.MoveTo(new(100, 100)).LineTo(new(107, 100)).Build();
        Assert.Equal(7, first.Length);
        Assert.Equal(14, path.Length);
        Assert.Equal(new Point2(100, 100), path.Sample(.5).Position);
        Assert.Equal(new Vector2(0, 1), first.SampleByLength(3).Tangent);
        Assert.Equal(new Vector2(-1, 0), first.SampleByLength(3).Normal);
        Assert.Equal(new Point2(3, 4), first.SampleByLength(50).Position);
        Assert.Equal(new Point2(107, 100), path.Reverse().Sample(0).Position);
        Assert.Equal(new Point2(107, 100), path.Resample(4)[^1].Position);
        Assert.Empty(path.Resample(0));
        Assert.Equal(28, path.Transform(Affine2.ScaleAt(2, default)).Length);
        var trim = path.Trim(.25, .75);
        Assert.Equal(7, trim.Length);
        Assert.Equal(2, trim.Contours.Length);
        Assert.Equal(new Point2(3, .5), trim.Sample(0).Position);
        Assert.Equal(new Point2(103.5, 100), trim.Sample(1).Position);
        Assert.Empty(path.Trim(.3, .3).Contours);
        Assert.Equal(new Point2(2, 1), first.Offset(1).Contours[0].Points[1]);
    }

    [Fact]
    public void 有理圆弧可再细分并保留闭合孔洞()
    {
        var arc = new Path2Builder().MoveTo(new(10, 0)).ArcTo(default, Math.Tau).Close().Build(.5);
        var fine = arc.Flatten(.0001);
        Assert.True(fine.Length > arc.Length);
        Assert.Equal(Math.Tau * 10, fine.Length, 3);
        var circle = Assert.Single(fine.Contours);
        Assert.True(circle.IsClosed);
        Assert.Equal(circle.Points[0], circle.Points[^1]);
        Assert.All(circle.Points, p => Assert.Equal(10, double.Hypot(p.X, p.Y), 10));
        Assert.Equal(10, circle.Sample(.25).Position.Y, 8);
        Assert.Equal(12, new GlyphOutline(fine.Offset(-2)).Bounds.Right, 4);
        var curves = new Path2Builder().MoveTo(default).QuadTo(new(5, 10), new(10, 0))
            .CubicTo(new(10, 5), new(10, 10), new(10, 0)).Build(.001);
        Assert.True(curves.Length > 25);
        Assert.Contains(new Point2(5, 5), curves.Contours[0].Points);
        Assert.Throws<ArgumentException>(() => new GlyphOutline(curves));
    }

    [Fact]
    public void 孔洞重叠和共边按填充规则判定()
    {
        var outer = Box(0, 10);
        var inner = Box(2, 8);
        var nonZero = new GlyphOutline(new Path2([outer, inner]));
        var evenOdd = new GlyphOutline(new Path2([outer, inner]), PathFillRule.EvenOdd);
        var opposite = new GlyphOutline(new Path2([outer, new Path2([inner]).Reverse().Contours[0]]));
        Assert.Equal(new Rect2(0, 0, 10, 10), evenOdd.Bounds);
        Assert.Equal(64, evenOdd.TotalLength);
        Assert.True(nonZero.Contains(new(5, 5)));
        Assert.False(evenOdd.Contains(new(5, 5)));
        Assert.Equal(10, Assert.Single(nonZero.GetInkSpans(5)).End.Y);
        Assert.Equal<InkSpan>([new(new(5, 0), new(5, 2)), new(new(5, 8), new(5, 10))], evenOdd.GetInkSpans(5));
        Assert.Equal<InkSpan>(evenOdd.GetInkSpans(5), opposite.GetInkSpans(5));
        Assert.Equal(new Point2(5, 1), evenOdd.GetInkSpans(5)[0].Center);
        Assert.Equal(3, evenOdd.DistanceTo(new(5, 5)));
        Assert.Equal(new Point2(5, 2), evenOdd.NearestPoint(new(5, 3)));
        Assert.Equal(4, evenOdd.Intersections(new PathSegment(new(5, 0), new(5, 10))).Length);
        Assert.Equal(new InkSpan(new(5, 9), new(5, 8)), Assert.Single(evenOdd.GetInkSpans(new(5, 9), new(5, 4))));
        Assert.Empty(evenOdd.GetInkSpans(10));
        Assert.Empty(evenOdd.GetInkSpans(new(-1, 1), new(1, -1)));
        Assert.Single(evenOdd.Intersections(new(-1, 1), new(1, -1)));
        Assert.Equal<Point2>([new(1, 0), new(3, 0)], evenOdd.Intersections(new(1, 0), new(3, 0)));
        var adjacent = new GlyphOutline(new Path2([outer, Box(0, 10, 10)]));
        Assert.Equal(new InkSpan(new(10, 0), new(10, 10)), Assert.Single(adjacent.GetInkSpans(10)));
        var overlap = new GlyphOutline(new Path2([outer, Box(0, 10, 5)]));
        Assert.Equal(new InkSpan(new(0, 5), new(15, 5)), Assert.Single(overlap.GetInkSpans(new(0, 5), new(15, 5))));
    }

    [Fact]
    public void 零长空路径和工作量约束确定()
    {
        Assert.Throws<InvalidOperationException>(() => new Path2Builder().Build().Sample(.5));
        Assert.Throws<InvalidOperationException>(() => new Path2Builder().LineTo(default));
        var point = new Point2(4, 2);
        var builder = new Path2Builder().MoveTo(point).LineTo(point);
        var single = builder.Build();
        Assert.Equal(new PathSample(point, default, default), single.Sample(0));
        Assert.Equal(0, single.Length);
        Assert.Throws<ArgumentOutOfRangeException>(() => single.Sample(double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() => single.Trim(1, .5));
        Assert.Throws<ArgumentOutOfRangeException>(() => builder.ArcTo(default, 7));
        Assert.Throws<ArgumentOutOfRangeException>(() => builder.ConicTo(point, point, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => builder.Build(0));
        Assert.Throws<ArgumentOutOfRangeException>(() => single.Resample(Path2Builder.MaximumSegments + 1));
        Assert.Throws<InvalidOperationException>(() => builder.QuadTo(new(10, 20), default).Build(1e-30));
        for (int i = 3; i < Path2Builder.MaximumSegments; i++) builder.LineTo(default);
        Assert.Throws<InvalidOperationException>(() => builder.Close());
    }

    private static Contour Box(double a, double b, double x = 0)
        => new Path2Builder().MoveTo(new(a + x, a)).LineTo(new(b + x, a)).LineTo(new(b + x, b))
            .LineTo(new(a + x, b)).Close().Build().Contours[0];
}
