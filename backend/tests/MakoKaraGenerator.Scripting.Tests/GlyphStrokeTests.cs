using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class GlyphStrokeTests
{
    [Theory]
    [InlineData(GlyphStrokeCap.Butt, 0, false)]
    [InlineData(GlyphStrokeCap.Round, 2, false)]
    [InlineData(GlyphStrokeCap.Square, 2, true)]
    public void 开放笔画正确处理两端和完整笔宽(GlyphStrokeCap cap, double bleed, bool hasCorner)
    {
        var line = new Path2Builder().MoveTo(new(0, 0)).LineTo(new(10, 0)).Build();
        var glyph = new GlyphOutline(GlyphStroke.Expand(line, 4, cap));
        Assert.True(Assert.Single(glyph.Contours).IsClosed);
        Assert.Equal(new Rect2(-bleed, -2, 10 + bleed, 2), glyph.Bounds);
        Assert.Equal(hasCorner, glyph.Contains(new(-1.8, 1.8)));
        Assert.Equal(hasCorner, glyph.Contains(new(11.8, -1.8)));
        var span = Assert.Single(glyph.GetInkSpans(5));
        Assert.Equal(new Point2(5, -2), span.Start);
        Assert.Equal(new Point2(5, 2), span.End);
    }

    [Theory]
    [InlineData(StrokeJoin.Round, 4, true, false)]
    [InlineData(StrokeJoin.Bevel, 4, false, false)]
    [InlineData(StrokeJoin.Miter, 4, true, true)]
    [InlineData(StrokeJoin.Miter, 1.1, false, false)]
    public void 直角拐点内外侧和尖角限制(StrokeJoin join, double limit, bool curved, bool corner)
    {
        var line = new Path2Builder().MoveTo(new(0, 0)).LineTo(new(10, 0)).LineTo(new(10, 10)).Build();
        var glyph = new GlyphOutline(GlyphStroke.Expand(line, 4, GlyphStrokeCap.Butt, join, limit));
        Assert.Equal(curved, glyph.Contains(new(11.2, -1.2)));
        Assert.Equal(corner, glyph.Contains(new(11.8, -1.8)));
        Assert.True(glyph.Contains(new(8.2, 1.8)));
        Assert.False(glyph.Contains(new(7.8, 2.2)));
    }

    [Fact]
    public void 闭合中心线保留孔洞且各笔画独立()
    {
        var path = new Path2Builder().MoveTo(new(0, 0)).LineTo(new(0, 10)).LineTo(new(10, 10))
            .LineTo(new(10, 0)).Close().MoveTo(new(20, 5)).Build();
        var glyph = new GlyphOutline(GlyphStroke.Expand(path, 2, join: StrokeJoin.Miter));
        Assert.Equal(3, glyph.Contours.Length);
        Assert.All(glyph.Contours, c => Assert.True(c.IsClosed));
        Assert.False(glyph.Contains(new(5, 5)));
        Assert.True(glyph.Contains(new(10, 5)));
        Assert.True(glyph.Contains(new(20, 5)));
        Assert.False(glyph.Contains(new(15, 5)));
        Assert.Equal(2, glyph.GetInkSpans(5).Length);
    }

    [Fact]
    public void 重合反向笔画与曲线回折可填充且可重复求值()
    {
        var path = new Path2Builder().MoveTo(new(0, 0)).LineTo(new(10, 0)).LineTo(new(0, 0))
            .MoveTo(new(0, 0)).QuadTo(new(5, 10), new(10, 0)).Build();
        var first = new GlyphOutline(GlyphStroke.Expand(path, 2));
        var second = new GlyphOutline(GlyphStroke.Expand(path, 2));
        Assert.True(first.Contains(new(5, 0)));
        Assert.True(first.Contains(new(10.9, 0)));
        Assert.True(first.Contains(new(5, 5)));
        Assert.False(first.Contains(new(5, 2.5)));
        Assert.Equal(first.Contours.SelectMany(c => c.Points), second.Contours.SelectMany(c => c.Points));
    }

    [Fact]
    public void 非法参数和扩展后超预算均拒绝()
    {
        var point = new Path2Builder().MoveTo(new(0, 0)).Build();
        Assert.Empty(GlyphStroke.Expand(point, 1, GlyphStrokeCap.Butt).Contours);
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphStroke.Expand(point, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphStroke.Expand(point, double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphStroke.Expand(point, 1, (GlyphStrokeCap)20));
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphStroke.Expand(point, 1, join: (StrokeJoin)20));
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphStroke.Expand(point, 1, miterLimit: .99));
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphStroke.Expand(point, 1, tolerance: 0));
        var builder = new Path2Builder();
        for (int i = 0; i < 12_000; i++) builder.MoveTo(new(i, 0));
        Assert.Throws<InvalidOperationException>(() => GlyphStroke.Expand(builder.Build(), 1));
    }

    [Fact]
    public async Task 作者可在声明中扩笔且可保存不可变路径()
    {
        const string script = """
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record Letters(Path2 Ink) : PreparedEffect;
            public sealed class Pen : IPureKaraokeEffect<Letters>
            {
                public Letters Declare(DeclareContext source)
                {
                    var path = new Path2Builder().MoveTo(new(1, 2)).LineTo(new(3, 4)).Build();
                    return new Letters(GlyphStroke.Expand(path, 1, GlyphStrokeCap.Butt, StrokeJoin.Bevel));
                }
                public void Evaluate(in TextFrame frame, Letters data, TextOutput output) { }
            }
            """;
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var result = await compiler.CompileAsync([new("src/Pen.cs", script)], ["Pen"]);
        Assert.True(result.Succeeded, string.Join('\n', result.Diagnostics));
    }
}
