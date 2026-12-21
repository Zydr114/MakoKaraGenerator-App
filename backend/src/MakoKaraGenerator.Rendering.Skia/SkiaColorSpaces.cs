using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal static class SkiaColorSpaces
{
    internal static readonly SKColorSpace Srgb = SKColorSpace.CreateSrgb();
    internal static readonly SKColorSpace SrgbLinear = SKColorSpace.CreateSrgbLinear();

    internal static SKImageInfo LinearColor(int width, int height)
        => new(width, height, SKColorType.RgbaF16, SKAlphaType.Premul, SrgbLinear);
}
