using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaTextLayoutEngine
{
    // FontEntry.TryGetGlyphPath 为每个已解析字体实例按 glyph id 分配唯一借用路径。
    // 这里只按对象身份复用细分结果，绝不对已被 FontEntry 驱逐的原生指针解引用。
    private readonly Dictionary<SKPath, Path2> _outlinePaths = new(ReferenceEqualityComparer.Instance);
    private int _cachedOutlinePoints;
    private const int MaximumCachedPoints = 262_144;

    internal GlyphOutlineResult GetOutline(ShapedLine line, TextLayoutOptions options, int unitIndex,
        double originX, double baselineY)
        => GetOutline(line, options, line.DrawUnits[unitIndex], originX, baselineY);

    internal GlyphOutlineResult GetOutline(ShapedLine line, TextLayoutOptions options, ShapedDrawUnit unit,
        double originX, double baselineY)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (unit.Glyphs.Any(static glyph => glyph.GlyphId == 0)) return new(GlyphOutlineStatus.MissingGlyph);
        if (line.Text.AsSpan(unit.Utf16Start, unit.Utf16Length).IsWhiteSpace()
            && unit.Glyphs.All(static glyph => glyph.InkBounds is null))
            return new(GlyphOutlineStatus.Whitespace);

        try
        {
            var entry = GetOrAddFontSet(options).GetDrawEntry(line, unit);
            if (!entry.SupportsVectorPaths) return new(GlyphOutlineStatus.NoVectorOutline);
            var contours = ImmutableArray.CreateBuilder<Contour>();
            PathFillRule? fill = null;
            int remaining = Path2Builder.MaximumSegments;
            foreach (var glyph in unit.Glyphs)
            {
                if (!entry.TryGetGlyphPath(glyph.GlyphId, out var path))
                    return new(GlyphOutlineStatus.NoVectorOutline);
                if (path is null) continue;
                var rule = path.FillType switch
                {
                    SKPathFillType.Winding => PathFillRule.NonZero,
                    SKPathFillType.EvenOdd => PathFillRule.EvenOdd,
                    _ => throw new InvalidOperationException("字形包含无界反向填充。"),
                };
                if (fill.HasValue && fill != rule) return new(GlyphOutlineStatus.ExtractionFailed);
                fill = rule;
                var offset = Affine2.Translation(originX + glyph.X, baselineY + glyph.Y);
                foreach (var contour in ReadPath(path).Contours)
                {
                    if ((remaining -= contour.Segments.Length) < 0) return new(GlyphOutlineStatus.ExtractionFailed);
                    if (contour.Length > 0) contours.Add(contour.Map(offset));
                }
            }
            if (contours.Count == 0)
                return new(unit.Glyphs.All(static glyph => glyph.InkBounds is null)
                    ? GlyphOutlineStatus.Whitespace : GlyphOutlineStatus.ExtractionFailed);
            return new(GlyphOutlineStatus.Available, new GlyphOutline(new Path2(contours.ToImmutable()), fill!.Value));
        }
        catch (Exception error) when (error is ArgumentException or InvalidOperationException or ArithmeticException)
        {
            // 非有限路径、无法解释的原生指令及超限轮廓均不可作为完整墨迹使用。
            return new(GlyphOutlineStatus.ExtractionFailed);
        }
    }

    private Path2 ReadPath(SKPath path)
    {
        if (_outlinePaths.TryGetValue(path, out var cached)) return cached;
        var builder = new Path2Builder();
        using var iterator = path.CreateRawIterator();
        Span<SKPoint> points = stackalloc SKPoint[4];
        static Point2 Point(SKPoint p) => new(p.X, p.Y);
        while (iterator.Next(points) is var verb && verb != SKPathVerb.Done)
        {
            switch (verb)
            {
                case SKPathVerb.Move: builder.MoveTo(Point(points[0])); break;
                case SKPathVerb.Line: builder.LineTo(Point(points[1])); break;
                case SKPathVerb.Quad: builder.QuadTo(Point(points[1]), Point(points[2])); break;
                case SKPathVerb.Conic: builder.ConicTo(Point(points[1]), Point(points[2]), iterator.ConicWeight()); break;
                case SKPathVerb.Cubic: builder.CubicTo(Point(points[1]), Point(points[2]), Point(points[3])); break;
                case SKPathVerb.Close: builder.Close(); break;
                default: throw new InvalidOperationException("未知字形路径指令。");
            }
        }
        var flattened = new Path2(builder.Build().Contours);
        int count = flattened.Contours.Sum(static contour => contour.Points.Length);
        if (count == 0) return flattened;
        if (_cachedOutlinePoints + count > MaximumCachedPoints)
        {
            _outlinePaths.Clear();
            _cachedOutlinePoints = 0;
        }
        _outlinePaths.Add(path, flattened);
        _cachedOutlinePoints += count;
        return flattened;
    }
}
