using MakoKaraGenerator.Core.Projects;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal static class SkiaColors
{
    internal static float LinearChannel(byte channel)
    {
        float value = channel / 255f;
        return value <= .04045f ? value / 12.92f : MathF.Pow((value + .055f) / 1.055f, 2.4f);
    }

    internal static SKColor ToSkColor(RgbaColor color) => new(color.Red, color.Green, color.Blue, color.Alpha);

    /// <summary>把 0~1 的不透明度换算成字节；越界夹住而不是溢出。</summary>
    internal static byte ToOpacityByte(float opacity) =>
        (byte)Math.Clamp((int)Math.Round(opacity * 255f), 0, 255);

    internal static SKColor ToSkColorWithOpacity(RgbaColor color, float opacity)
    {
        byte alpha = (byte)Math.Clamp(Math.Round(color.Alpha * opacity), 0d, 255d);
        return new SKColor(color.Red, color.Green, color.Blue, alpha);
    }
}
