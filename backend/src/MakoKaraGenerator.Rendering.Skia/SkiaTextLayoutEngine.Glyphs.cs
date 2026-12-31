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

// 同一管线的固定包图集按图片对象和裁片共用 shader。局部矩阵、着色、膨胀和阴影仍由每笔绘制设置。
internal sealed class GlyphAtlasCropCache : IDisposable
{
    internal const int Capacity = 128;
    private readonly Dictionary<(SkiaGraphSurface Image, Rect2 Source), SKShader> _shaders = [];
    private readonly Queue<(SkiaGraphSurface Image, Rect2 Source)> _order = [];
    private bool _disposed;

    internal SKShader Borrow(SkiaGraphSurface image, Rect2 source)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        var key = (image, source);
        if (_shaders.TryGetValue(key, out var existing)) return existing;
        if (_order.Count == Capacity && _shaders.Remove(_order.Dequeue(), out var oldest)) oldest.Dispose();
        var shader = SceneSpriteProgram.CreateShader(image.Image, source, default);
        _shaders.Add(key, shader);
        _order.Enqueue(key);
        return shader;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        foreach (var shader in _shaders.Values) shader.Dispose();
        _shaders.Clear();
        _order.Clear();
    }
}

internal sealed class GlyphDrawing
{
    private readonly GlyphFace _face;
    private readonly double _centerX, _size, _baseline;
    private readonly SceneImageEffectResources? _effects;
    private readonly ISkiaRenderDevice? _device;
    private readonly SweepSample _sweep;
    private readonly GlyphOutline? _outline;
    private readonly GlyphAtlasCropCache? _atlas;

    internal GlyphDrawing(GlyphFace face, double centerX, double size, double baseline = 0,
        SceneImageEffectResources? effects = null, ISkiaRenderDevice? device = null, SweepSample sweep = default,
        GlyphAtlasCropCache? atlas = null)
    {
        _face = face; _centerX = centerX; _size = size; _baseline = baseline;
        _effects = effects; _device = device; _sweep = sweep; _atlas = atlas;
        _outline = Outline(face.Body);
        Bounds = _outline?.Bounds ?? Box(face.Body);
        foreach (var layer in face.Layers)
        {
            var b = Outline(layer.Shape)?.Bounds ?? Box(layer.Shape);
            Bounds = new(Math.Min(Bounds.Left, b.Left), Math.Min(Bounds.Top, b.Top),
                Math.Max(Bounds.Right, b.Right), Math.Max(Bounds.Bottom, b.Bottom));
        }
    }

    internal Rect2 Bounds { get; }
    internal bool HasSweepLayers => _face.Layers.Any(l => l.Coverage != SweepRegion.Full);

    private GlyphOutline? Outline(GlyphShape shape) => shape.Path is { } path
        ? new(path.Transform(shape.Placement(_centerX, _baseline, _size)), shape.FillRule) : null;

    private Rect2 Box(GlyphShape shape)
    {
        var matrix = shape.Placement(_centerX, _baseline, _size);
        var box = shape.DesignBounds;
        var a = matrix.Map(new(box.Left, box.Top));
        var b = matrix.Map(new(box.Right, box.Bottom));
        return new(a.X, a.Y, b.X, b.Y);
    }

    internal void DrawBody(SKCanvas canvas, SKPaint paint, float x, float y)
        => Draw(canvas, paint, x, y, _face.Body, _outline);

    internal void DrawLayers(SKCanvas canvas, float origin, float baseline, float opacity, bool antialias,
        bool sung, bool above, CapturePaint? capture)
    {
        foreach (var layer in _face.Layers)
        {
            if (layer.IsAbove != above || layer.Tint.Alpha == 0
                || layer.Coverage == SweepRegion.Sung && !sung || layer.Coverage == SweepRegion.Unsung && sung) continue;
            using var restore = new SKAutoCanvasRestore(canvas);
            if (layer.Coverage is SweepRegion.Front or SweepRegion.BehindFront or SweepRegion.AheadOfFront)
            {
                var region = SweepMask.Create(_sweep, layer.Coverage, layer.WidthPx, 0);
                if (region.IsEmpty) continue;
                var bounds = canvas.LocalClipBounds;
                canvas.ClipRect(new((float)region.Left, bounds.Top, (float)region.Right, bounds.Bottom), SKClipOperation.Intersect, antialias);
            }
            var tint = layer.Tint;
            using var paint = new SKPaint
            {
                ColorF = new SKColorF((float)tint.Red, (float)tint.Green, (float)tint.Blue, (float)tint.Alpha * opacity),
                IsAntialias = antialias,
            };
            capture?.MarkDrawn(canvas);
            Draw(canvas, paint, origin, baseline, layer.Shape, Outline(layer.Shape));
        }
    }

    // 顶点已经在原始文字坐标中，直接平移顶点以保持渐变、阴影和扫字线的画笔坐标。
    private void Draw(SKCanvas canvas, SKPaint paint, float x, float y, GlyphShape shape, GlyphOutline? outline)
    {
        if (outline is null)
        {
            DrawMask(canvas, paint, x, y, shape);
            return;
        }
        using var path = new SKPath
        {
            FillType = outline.FillRule == PathFillRule.NonZero ? SKPathFillType.Winding : SKPathFillType.EvenOdd,
        };
        foreach (var contour in outline.Contours)
        {
            path.MoveTo(x + (float)contour.Points[0].X, y + (float)contour.Points[0].Y);
            for (int i = 1; i < contour.Points.Length; i++)
                path.LineTo(x + (float)contour.Points[i].X, y + (float)contour.Points[i].Y);
            path.Close();
        }
        canvas.DrawPath(path, paint);
    }

    private void DrawMask(SKCanvas canvas, SKPaint source, float x, float y, GlyphShape shape)
    {
        var resource = _effects?.GetSpriteImage(shape.Image!)
            ?? throw new PreparedFrameException("GlyphImageRequired", "字形需要本次渲染会话的固定图集资源。");
        var box = Box(shape);
        var rect = new SKRect(x + (float)box.Left, y + (float)box.Top, x + (float)box.Right, y + (float)box.Bottom);
        var image = resource.ImageForDevice(_device!, out var raster);
        using var lease = raster;
        // 跨设备临时回读和外部借用图片没有固定包图集的寿命，只在本次绘制中持有。
        var cached = raster is null && _device is not null && ReferenceEquals(resource.Device, _device)
            ? _atlas?.Borrow(resource, shape.Source) : null;
        using var own = cached is null ? SceneSpriteProgram.CreateShader(image, shape.Source, default) : null;
        var crop = cached ?? own!;
        var mask = crop.WithLocalMatrix(SKMatrix.CreateScaleTranslation(rect.Width, rect.Height, rect.Left, rect.Top));
        using var transformed = ReferenceEquals(crop, mask) ? null : mask;
        using var paint = source.Clone();
        var mode = source.Style != SKPaintStyle.Fill || source.BlendMode == SKBlendMode.DstOut
            ? GlyphColorMode.Mask : shape.ColorMode;
        using var solid = source.Shader is null ? SKShader.CreateColor(source.Color.WithAlpha(255)) : null;
        using var shader = mode == GlyphColorMode.Original ? null
            : SKShader.CreateBlend(mode == GlyphColorMode.Mask ? SKBlendMode.SrcIn : SKBlendMode.Modulate,
                mask, source.Shader ?? solid!);
        paint.Color = SKColors.White.WithAlpha(source.Color.Alpha);
        paint.Shader = shader ?? mask;
        paint.Style = SKPaintStyle.Fill;
        // 与矢量字体共用外扩后减去字心的描边流程。位图使用 Alpha 膨胀，不能以裁片外框为轮廓。
        float radius = source.StrokeWidth * .5f;
        using var dilate = source.Style == SKPaintStyle.Fill || radius <= 0 ? null : SKImageFilter.CreateDilate(radius, radius);
        using var composite = dilate is not null && source.ImageFilter is not null
            ? SKImageFilter.CreateCompose(source.ImageFilter, dilate) : null;
        if (dilate is not null) paint.ImageFilter = composite ?? dilate;
        canvas.DrawRect(rect, paint);
    }
}
