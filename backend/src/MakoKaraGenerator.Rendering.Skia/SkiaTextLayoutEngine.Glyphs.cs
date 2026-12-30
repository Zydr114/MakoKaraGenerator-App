using System.Runtime.CompilerServices;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaTextLayoutEngine
{
    // 只附着在绘制副本，缓存静态整形结果时不会持有上一帧的字形或资源。
    private ConditionalWeakTable<ShapedLine, Dictionary<int, GlyphDrawing>>? _customGlyphs;

    internal void RegisterGlyphs(ShapedLine line, Dictionary<int, GlyphDrawing> drawings)
        => (_customGlyphs ??= new()).Add(line, drawings);

    internal Dictionary<int, GlyphDrawing>? GlyphsFor(ShapedLine line)
        => _customGlyphs?.TryGetValue(line, out var drawings) == true ? drawings : null;
}

internal sealed class GlyphDrawing
{
    private readonly GlyphOutline _outline;

    internal GlyphDrawing(GlyphFace face, double centerX, double size, double baseline = 0)
    {
        var body = face.Body;
        _outline = new(body.Path!.Transform(body.Placement(centerX, baseline, size)), body.FillRule);
    }

    internal Rect2 Bounds => _outline.Bounds;

    // 顶点已经在原始文字坐标中。直接平移顶点以保持渐变、阴影与扫字线共用原来的画笔坐标。
    internal void DrawBody(SKCanvas canvas, SKPaint paint, float x, float y)
    {
        using var path = new SKPath
        {
            FillType = _outline.FillRule == PathFillRule.NonZero ? SKPathFillType.Winding : SKPathFillType.EvenOdd,
        };
        foreach (var contour in _outline.Contours)
        {
            path.MoveTo(x + (float)contour.Points[0].X, y + (float)contour.Points[0].Y);
            for (int i = 1; i < contour.Points.Length; i++)
                path.LineTo(x + (float)contour.Points[i].X, y + (float)contour.Points[i].Y);
            path.Close();
        }
        canvas.DrawPath(path, paint);
    }
}
