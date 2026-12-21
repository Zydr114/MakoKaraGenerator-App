using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal static class SkiaColorSpaces
{
    internal static readonly SKColorSpace Srgb = SKColorSpace.CreateSrgb();
    internal static readonly SKColorSpace SrgbLinear = SKColorSpace.CreateSrgbLinear();

    internal static SKImageInfo LinearColor(int width, int height)
        => new(width, height, SKColorType.RgbaF16, SKAlphaType.Premul, SrgbLinear);

    // Skia may choose an 8-bit intermediate even when the parent canvas is F16.
    internal static int SaveLinearLayer(this SKCanvas canvas, SKPaint? paint = null, SKRect? bounds = null)
    {
        var layer = new SKCanvasSaveLayerRec { Paint = paint, Bounds = bounds, Flags = SKCanvasSaveLayerRecFlags.F16ColorType };
        return canvas.SaveLayer(in layer);
    }
}
