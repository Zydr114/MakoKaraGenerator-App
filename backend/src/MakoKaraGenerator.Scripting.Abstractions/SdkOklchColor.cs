using MakoKaraGenerator.ColorMath;

namespace MakoKaraGenerator.Scripting;

internal static class SdkOklchColor
{
    private static Srgb ToSrgb(ColorRgba color) => new(color.Red, color.Green, color.Blue, color.Alpha);
    private static ColorRgba FromSrgb(Srgb color) => new(color.Red, color.Green, color.Blue, color.Alpha);

    /// <summary>旋转色相，无彩色保持原值。</summary>
    internal static ColorRgba ShiftHue(ColorRgba color, double degrees) =>
        FromSrgb(OklchMath.ShiftHue(ToSrgb(color), degrees));

    /// <summary>按距白色的剩余明度比例提亮。</summary>
    internal static ColorRgba Lighten(ColorRgba color, double amount) =>
        FromSrgb(OklchMath.Lighten(ToSrgb(color), amount));

    /// <summary>按距黑色的剩余明度比例压暗。</summary>
    internal static ColorRgba Darken(ColorRgba color, double amount) =>
        FromSrgb(OklchMath.Darken(ToSrgb(color), amount));

    /// <summary>按距 sRGB 边界的剩余彩度比例增艳，接近无彩色时保留原色。</summary>
    internal static ColorRgba Saturate(ColorRgba color, double amount) =>
        FromSrgb(OklchMath.Saturate(ToSrgb(color), amount));

    /// <summary>按当前彩度的比例去色。</summary>
    internal static ColorRgba Desaturate(ColorRgba color, double amount) =>
        FromSrgb(OklchMath.Desaturate(ToSrgb(color), amount));

    /// <summary>沿最短色相路径混色，近无彩色端点沿用另一端色相。</summary>
    internal static ColorRgba MixOklch(ColorRgba left, ColorRgba right, double t) =>
        FromSrgb(OklchMath.MixOklch(ToSrgb(left), ToSrgb(right), t));

    /// <summary>对非空颜色序列取 OKLab 坐标与透明度的算术均值。</summary>
    internal static ColorRgba MixAllOklab(ReadOnlySpan<ColorRgba> colors) =>
        FromSrgb(OklchMath.MixAllOklab(colors, ToSrgb));

    /// <summary>返回 WCAG 亮度对比度更高的候选色，平局取 dark。</summary>
    internal static ColorRgba ContrastColor(ColorRgba color, ColorRgba dark, ColorRgba light) =>
        FromSrgb(OklchMath.ContrastColor(ToSrgb(color), ToSrgb(dark), ToSrgb(light)));
}
