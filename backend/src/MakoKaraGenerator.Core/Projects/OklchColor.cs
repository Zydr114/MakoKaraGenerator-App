using MakoKaraGenerator.ColorMath;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>使用 D65 白点的 OKLCH 感知色坐标，透明度独立于色彩运算。</summary>
/// <param name="Lightness">感知明度，输出时夹取到 [0, 1]。</param>
/// <param name="Chroma">彩度，输出时沿固定明度和色相收缩到 sRGB 色域。</param>
/// <param name="HueDegrees">色相角，单位为度。</param>
/// <param name="Alpha">归一化透明度。</param>
public readonly record struct OklchColor(double Lightness, double Chroma, double HueDegrees, double Alpha = 1d)
{
    private static Srgb ToSrgb(RgbaColor color) =>
        new(color.Red / 255d, color.Green / 255d, color.Blue / 255d, color.Alpha / 255d);

    private static RgbaColor FromSrgb(Srgb color) =>
        new(Byte(color.Red), Byte(color.Green), Byte(color.Blue), Byte(color.Alpha));

    private static byte Byte(double value) => (byte)Math.Round(Math.Clamp(value, 0, 1) * 255);

    /// <summary>将普通 sRGB 字节颜色转换为 OKLCH。</summary>
    public static OklchColor FromRgba(RgbaColor color)
    {
        var lab = OklchMath.FromRgba(ToSrgb(color));
        return new(lab.Lightness, lab.Chroma, lab.HueDegrees, lab.Alpha);
    }

    /// <summary>保持明度与色相映射到 sRGB 色域，并量化为 RGBA 字节。</summary>
    public RgbaColor ToRgba() => FromSrgb(new OklchMath(Lightness, Chroma, HueDegrees, Alpha).ToRgba());

    /// <summary>求指定明度和色相在 sRGB 色域内的最大彩度。黑、白及明度越界时返回零。</summary>
    public static double MaxChromaInSrgb(double lightness, double hueDegrees) =>
        OklchMath.MaxChromaInSrgb(lightness, hueDegrees);

    /// <summary>旋转色相，无彩色保持原值。</summary>
    public static RgbaColor ShiftHue(RgbaColor color, double degrees) =>
        FromSrgb(OklchMath.ShiftHue(ToSrgb(color), degrees));

    /// <summary>按距白色的剩余明度比例提亮。</summary>
    public static RgbaColor Lighten(RgbaColor color, double amount) =>
        FromSrgb(OklchMath.Lighten(ToSrgb(color), amount));

    /// <summary>按距黑色的剩余明度比例压暗。</summary>
    public static RgbaColor Darken(RgbaColor color, double amount) =>
        FromSrgb(OklchMath.Darken(ToSrgb(color), amount));

    /// <summary>设置归一化明度。</summary>
    public static RgbaColor SetLightness(RgbaColor color, double lightness) =>
        FromSrgb(OklchMath.SetLightness(ToSrgb(color), lightness));

    /// <summary>按距 sRGB 边界的剩余彩度比例增艳，接近无彩色时保留原色。</summary>
    public static RgbaColor Saturate(RgbaColor color, double amount) =>
        FromSrgb(OklchMath.Saturate(ToSrgb(color), amount));

    /// <summary>按当前彩度的比例去色。</summary>
    public static RgbaColor Desaturate(RgbaColor color, double amount) =>
        FromSrgb(OklchMath.Desaturate(ToSrgb(color), amount));

    /// <summary>沿最短色相路径混色，近无彩色端点沿用另一端色相。</summary>
    public static RgbaColor MixOklch(RgbaColor left, RgbaColor right, double t) =>
        FromSrgb(OklchMath.MixOklch(ToSrgb(left), ToSrgb(right), t));

    /// <summary>对非空颜色序列取 OKLab 坐标与透明度的算术均值。</summary>
    public static RgbaColor MixAllOklab(ReadOnlySpan<RgbaColor> colors) =>
        FromSrgb(OklchMath.MixAllOklab(colors, ToSrgb));

    /// <summary>返回 WCAG 亮度对比度更高的候选色，平局取 dark。</summary>
    public static RgbaColor ContrastColor(RgbaColor color, RgbaColor dark, RgbaColor light) =>
        FromSrgb(OklchMath.ContrastColor(ToSrgb(color), ToSrgb(dark), ToSrgb(light)));

    /// <summary>设置归一化透明度并舍入到最近字节。</summary>
    public static RgbaColor WithAlpha(RgbaColor color, double alpha) => color with { Alpha = Byte(OklchMath.Unit(alpha)) };

    /// <summary>乘以透明度系数，并把结果夹取到合法范围。</summary>
    public static RgbaColor ScaleAlpha(RgbaColor color, double factor) =>
        color with { Alpha = Byte(color.Alpha / 255d * OklchMath.Finite(factor)) };

    /// <summary>按 WCAG 2.x 计算 sRGB 相对亮度，忽略透明度。</summary>
    public static double RelativeLuminance(RgbaColor color) => OklchMath.RelativeLuminance(ToSrgb(color));
}
