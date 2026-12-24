using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal static class SkiaColorSpaces
{
    internal static readonly SKColorSpace Srgb = SKColorSpace.CreateSrgb();
    internal static readonly SKColorSpace SrgbLinear = SKColorSpace.CreateSrgbLinear();

    internal static SKImageInfo LinearColor(int width, int height)
        => new(width, height, SKColorType.RgbaF16, SKAlphaType.Premul, SrgbLinear);

    // Skia may choose an 8-bit intermediate even when the parent canvas is F16.
    internal static int SaveLinearLayer(this SKCanvas canvas, SKPaint? paint = null)
    {
        var layer = new SKCanvasSaveLayerRec { Paint = paint, Flags = SKCanvasSaveLayerRecFlags.F16ColorType };
        return canvas.SaveLayer(in layer);
    }

    internal static int SaveLinearLayer(this SKCanvas canvas, SKRect? bounds, SKPaint? paint = null)
    {
        if (bounds is { IsEmpty: false } rect
            && float.IsFinite(rect.Left) && float.IsFinite(rect.Top)
            && float.IsFinite(rect.Right) && float.IsFinite(rect.Bottom))
        {
            // 先按整数外扩后的紧致保守包围盒 ClipRect 再 SaveLayer：
            // 1) Skia 始终按当前 DeviceClipBounds 裁剪 F16 离屏层分配尺寸与高斯模糊工作区；
            // 2) 绕开 SkiaSharp 3.119.4 中 SKCanvasSaveLayerRec.Bounds 传参异常导致空层的问题。
            var snapped = new SKRect(
                MathF.Floor(rect.Left),
                MathF.Floor(rect.Top),
                MathF.Ceiling(rect.Right),
                MathF.Ceiling(rect.Bottom));
            int saved = canvas.Save();
            canvas.ClipRect(snapped);
            var layer = new SKCanvasSaveLayerRec { Paint = paint, Flags = SKCanvasSaveLayerRecFlags.F16ColorType };
            canvas.SaveLayer(in layer);
            return saved;
        }
        return SaveLinearLayer(canvas, paint);
    }
}
