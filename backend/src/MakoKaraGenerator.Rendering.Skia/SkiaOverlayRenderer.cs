using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaOverlayRenderer(ISkiaRenderDevice device,
    SceneImageEffectResources? imageEffects, SceneSvgEffectResources? svgEffects, GraphExecutionBudget limits) : IDisposable
{
    public void Dispose() { }

    internal SvgRenderWorkBudget BeginSvgWork() => new(svgEffects?.MaximumFrameOperations ?? 200_000,
        svgEffects?.MaximumFrameFilterBytes ?? 128L * 1024 * 1024);

    internal void ValidateNativeOverlays(PreparedRenderFrame prepared)
    {
        foreach (var batch in prepared.OverlayBatches)
            OverlayOperation(prepared, batch, batch is Fx.SpriteBatch ? "Sprite" : "Overlay", () =>
            {
                switch (batch)
                {
                case Fx.SpriteBatch sprites:
                    foreach (var sprite in sprites.Sprites) { ValidateNativeSprite(sprite); _ = SpriteImage(sprite); }
                    break;
                case Fx.PathBatch paths:
                    foreach (var path in paths.Paths) ValidateNativeVector(path);
                    break;
                case Fx.AtlasSpriteBatch atlas:
                    foreach (var sprite in atlas.Sprites) ValidateNativeAtlasSprite(sprite);
                    break;
                case Fx.DotBatch dots:
                    foreach (var dot in dots.Dots)
                    {
                        NativePoint(dot.Position, dot.Radius * 2, positive: true);
                        if ((float)dot.Radius <= 0) throw new PreparedFrameException("UnsupportedNativeOverlay", "圆点半径低于后端精度。");
                    }
                    break;
                case Fx.SegmentBatch segments:
                    foreach (var segment in segments.Segments)
                    { NativePoint(segment.Start, segment.Width, positive: true); NativePoint(segment.End, segment.Width, positive: true); }
                    break;
                case Fx.TrailBatch trails:
                    foreach (var point in trails.Trails.SelectMany(static trail => trail.Points)) NativePoint(point.Position, point.Width, positive: false);
                    break;
                default:
                    throw new PreparedFrameException("UnsupportedOverlayBatch", "后端不认识此封闭图元批次，不能忽略输出。");
                }
                return true;
            });
    }
    private static void NativePoint(Fx.Point2 position, double width, bool positive)
    {
        if (!float.IsFinite((float)position.X) || !float.IsFinite((float)position.Y)
            || !float.IsFinite((float)width) || (width > 0 || positive) && (float)width <= 0
            || !float.IsFinite((float)(position.X - width / 2)) || !float.IsFinite((float)(position.X + width / 2))
            || !float.IsFinite((float)(position.Y - width / 2)) || !float.IsFinite((float)(position.Y + width / 2)))
            throw new PreparedFrameException("UnsupportedNativeOverlay", "图元位置、宽度或外边界超出后端精度，不能静默丢弃或夹值。");
    }
    private static SKColor OverlayColor(Fx.ColorRgba color) => new(OverlayByte(color.Red), OverlayByte(color.Green), OverlayByte(color.Blue), OverlayByte(color.Alpha));
    private static byte OverlayByte(double value) => checked((byte)Math.Round(value * 255));
    internal void DrawOverlays(SKCanvas canvas, RenderRequest request, Fx.OverlayLayer layer,
        ImageSurfaceBudgetFrame resources, SvgRenderWorkBudget svgWork)
    {
        if (request.PreparedFrame is not { } frame) return;
        using SKPaint paint = new() { IsAntialias = request.Quality != RenderQuality.Draft };
        foreach (var batch in frame.OverlayBatches.Where(batch => batch.Layer == layer))
        {
            request.CancellationToken.ThrowIfCancellationRequested();
            DrawOverlayBatch(canvas, request, frame, batch, paint, resources, svgWork);
        }
    }
    internal void DrawOverlayBatch(SKCanvas canvas, RenderRequest request, PreparedRenderFrame frame, Fx.OverlayBatch batch,
        SKPaint paint, ImageSurfaceBudgetFrame resources, SvgRenderWorkBudget svgWork)
    {
        request.CancellationToken.ThrowIfCancellationRequested();
        switch (batch)
        {
            case Fx.DotBatch dots:
                DrawDots(canvas, dots, paint, request.CancellationToken);
                break;
            case Fx.SegmentBatch segments:
                DrawSegments(canvas, segments, paint, request.CancellationToken);
                break;
            case Fx.SpriteBatch sprites:
                OverlayOperation(frame, sprites, "Sprite", () => { DrawSprites(canvas, sprites, request); return true; });
                break;
            case Fx.PathBatch paths:
                OverlayOperation(frame, paths, "SvgVector", () => { DrawPaths(canvas, paths, request, resources, svgWork); return true; });
                break;
            case Fx.AtlasSpriteBatch atlas:
                OverlayOperation(frame, atlas, "SvgAtlas", () => { DrawAtlasSprites(canvas, atlas, request, svgWork); return true; });
                break;
            case Fx.TrailBatch trails:
                paint.Style = SKPaintStyle.Fill; paint.Color = SKColors.White;
                foreach (var trail in trails.Trails) DrawTrail(canvas, trail, paint, request.CancellationToken);
                break;
            default:
                OverlayOperation<bool>(frame, batch, "Overlay", () => throw new PreparedFrameException("UnsupportedOverlayBatch", "后端不认识此封闭图元批次，不能忽略输出。"));
                break;
        }
    }

    private static void DrawDots(SKCanvas canvas, Fx.DotBatch dots, SKPaint paint, CancellationToken cancellationToken)
    {
        var items = dots.Dots;
        if (items.IsEmpty) return;
        paint.Style = SKPaintStyle.Fill;
        SKPath? opaqueBatch = null;
        SKColor batchColor = default;
        try
        {
            for (int i = 0; i < items.Length; i++)
            {
                if ((i & 255) == 0) cancellationToken.ThrowIfCancellationRequested();
                var dot = items[i];
                SKColor color = OverlayColor(dot.Color);
                float x = (float)dot.Position.X, y = (float)dot.Position.Y, r = (float)dot.Radius;
                if (color.Alpha == 255)
                {
                    if (opaqueBatch is { IsEmpty: false } && color != batchColor)
                    {
                        paint.Color = batchColor;
                        canvas.DrawPath(opaqueBatch, paint);
                        opaqueBatch.Rewind();
                    }
                    opaqueBatch ??= new SKPath();
                    batchColor = color;
                    opaqueBatch.AddCircle(x, y, r);
                }
                else
                {
                    if (opaqueBatch is { IsEmpty: false })
                    {
                        paint.Color = batchColor;
                        canvas.DrawPath(opaqueBatch, paint);
                        opaqueBatch.Rewind();
                    }
                    paint.Color = color;
                    canvas.DrawCircle(x, y, r, paint);
                }
            }
            if (opaqueBatch is { IsEmpty: false })
            {
                paint.Color = batchColor;
                canvas.DrawPath(opaqueBatch, paint);
            }
        }
        finally { opaqueBatch?.Dispose(); }
    }

    private static void DrawSegments(SKCanvas canvas, Fx.SegmentBatch segments, SKPaint paint, CancellationToken cancellationToken)
    {
        var items = segments.Segments;
        if (items.IsEmpty) return;
        paint.Style = SKPaintStyle.Stroke;
        paint.StrokeCap = SKStrokeCap.Butt;
        List<SKPoint>? batchPoints = null;
        SKColor batchColor = default;
        float batchWidth = 0f;
        for (int i = 0; i < items.Length; i++)
        {
            if ((i & 255) == 0) cancellationToken.ThrowIfCancellationRequested();
            var seg = items[i];
            SKColor color = OverlayColor(seg.Color);
            float width = (float)seg.Width;
            if (batchPoints is { Count: > 0 } && (color != batchColor || width != batchWidth))
            {
                FlushSegments(canvas, paint, batchPoints, batchColor, batchWidth);
            }
            batchPoints ??= new List<SKPoint>(Math.Min(items.Length * 2, 1024));
            batchColor = color;
            batchWidth = width;
            batchPoints.Add(new SKPoint((float)seg.Start.X, (float)seg.Start.Y));
            batchPoints.Add(new SKPoint((float)seg.End.X, (float)seg.End.Y));
        }
        if (batchPoints is { Count: > 0 })
            FlushSegments(canvas, paint, batchPoints, batchColor, batchWidth);

        static void FlushSegments(SKCanvas canvas, SKPaint paint, List<SKPoint> points, SKColor color, float width)
        {
            paint.Color = color;
            paint.StrokeWidth = width;
            if (points.Count == 2)
                canvas.DrawLine(points[0], points[1], paint);
            else
                canvas.DrawPoints(SKPointMode.Lines, points.ToArray(), paint);
            points.Clear();
        }
    }
}
