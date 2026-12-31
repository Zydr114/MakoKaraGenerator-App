using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>
/// Ganesh 会在 CPU 上把抗锯齿描边展开为填充轮廓。缓存仅借用排版引擎已固定的源路径，
/// 不持有画笔、着色器、画布或设备。缩放影响曲线精度，绘制矩阵的平移不影响局部几何。
/// </summary>
internal sealed class StrokeOutlineCache : IDisposable
{
    internal const int Capacity = 256;
    internal const int PointBudget = 192 * 1024;
    private readonly record struct Key(SKPath Source, float X, float Y, float Width, SKStrokeJoin Join, float Scale);
    private readonly Dictionary<Key, SKPath> _outlines = [];
    private readonly Queue<Key> _order = [];
    internal int Count => _outlines.Count;
    internal int Points { get; private set; }

    // DrawLine 的画笔使用固定的默认端帽、斜接上限，且无路径效果。仅用于完整矢量轮廓。
    // source 是从不改写的缓存路径。geometry 也可以是临时路径，其内容为 source 平移 (x, y)。
    internal void Draw(SKCanvas canvas, SKPaint paint, SKPath geometry, SKPath source, float x = 0, float y = 0)
    {
        var matrix = canvas.TotalMatrix;
        float sx = MathF.Abs(matrix.ScaleX), sy = MathF.Abs(matrix.ScaleY);
        float scale = MathF.Max(sx, sy);
        // Ganesh 的细线、非 AA、透视及切变分支有独立的细分与采样规则，保留原生 Stroke。
        if (paint.Style != SKPaintStyle.Stroke || !paint.IsAntialias
            || paint.StrokeCap != SKStrokeCap.Butt || paint.StrokeMiter != 4f
            || !float.IsFinite(paint.StrokeWidth) || matrix.SkewX != 0 || matrix.SkewY != 0
            || matrix.Persp0 != 0 || matrix.Persp1 != 0 || matrix.Persp2 != 1
            || !float.IsFinite(scale) || MathF.Min(sx, sy) * paint.StrokeWidth <= 1.5f
            || canvas.Context is null)
        {
            canvas.DrawPath(geometry, paint);
            return;
        }

        var key = new Key(source, x, y, paint.StrokeWidth, paint.StrokeJoin, scale);
        if (!_outlines.TryGetValue(key, out SKPath? outline))
        {
            // 巨型路径不扩大缓存。矩形等简单图形继续使用原生专用绘制。
            if (geometry.VerbCount < 10 || geometry.PointCount > 4096)
            {
                canvas.DrawPath(geometry, paint);
                return;
            }
            outline = paint.GetFillPath(geometry, scale);
            int points = outline?.PointCount ?? 0;
            if (outline is null || points is 0 or > PointBudget)
            {
                outline?.Dispose();
                canvas.DrawPath(geometry, paint);
                return;
            }
            while (_outlines.Count >= Capacity || Points + points > PointBudget)
            {
                var oldest = _order.Dequeue();
                var old = _outlines[oldest];
                _outlines.Remove(oldest);
                Points -= old.PointCount;
                old.Dispose();
            }
            _outlines.Add(key, outline);
            _order.Enqueue(key);
            Points += points;
        }

        paint.Style = SKPaintStyle.Fill;
        try { canvas.DrawPath(outline, paint); }
        finally { paint.Style = SKPaintStyle.Stroke; }
    }

    public void Dispose()
    {
        foreach (var outline in _outlines.Values) outline.Dispose();
        _outlines.Clear();
        _order.Clear();
        Points = 0;
    }
}
