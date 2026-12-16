namespace MakoKaraGenerator.Scripting;

/// <summary>sRGB 直乘颜色；分量在 [0,1]，与几何／原始数据向量不同。</summary>
public readonly record struct ColorRgba
{
    /// <summary>不透明白色。</summary>
    public static ColorRgba White { get; } = new(1, 1, 1, 1);
    /// <summary>不透明黑色。</summary>
    public static ColorRgba Black { get; } = new(0, 0, 0, 1);
    /// <summary>全透明黑色。</summary>
    public static ColorRgba Transparent => default;

    /// <summary>创建颜色；拒绝非有限或越界分量，不夹值、不预乘。</summary>
    public ColorRgba(double red, double green, double blue, double alpha)
    {
        Unit(red); Unit(green); Unit(blue); Unit(alpha);
        Red = red; Green = green; Blue = blue; Alpha = alpha;
    }
    /// <summary>sRGB 红分量。</summary>
    public double Red { get; }
    /// <summary>sRGB 绿分量。</summary>
    public double Green { get; }
    /// <summary>sRGB 蓝分量。</summary>
    public double Blue { get; }
    /// <summary>独立不透明度，未乘入 RGB。</summary>
    public double Alpha { get; }
    /// <summary>显式按系数调制 RGB，保留 alpha；结果越界仍报告错误。</summary>
    public ColorRgba MultiplyRgb(double factor)
    {
        Point2.Finite(factor); ArgumentOutOfRangeException.ThrowIfNegative(factor);
        return new(Red * factor, Green * factor, Blue * factor, Alpha);
    }
    /// <summary>替换直乘透明度，范围为 [0,1]。</summary>
    public ColorRgba WithAlpha(double alpha) => new(Red, Green, Blue, alpha);

    /// <summary>按非负系数缩放透明度，结果上限为 1。</summary>
    public ColorRgba ScaleAlpha(double factor)
    {
        Point2.Finite(factor);
        ArgumentOutOfRangeException.ThrowIfNegative(factor);
        return WithAlpha(Math.Min(1, Alpha * factor));
    }

    /// <summary>按角度旋转 OKLCH 色相。</summary>
    public ColorRgba ShiftHue(double degrees) => SdkOklchColor.ShiftHue(this, degrees);

    /// <summary>按剩余明度的比例向白或黑调整。</summary>
    public ColorRgba AdjustLightness(double delta) => delta == 0 ? this
        : delta > 0 ? SdkOklchColor.Lighten(this, delta) : SdkOklchColor.Darken(this, -delta);

    /// <summary>按剩余彩度的比例向 sRGB 边界或无彩色调整。</summary>
    public ColorRgba AdjustChroma(double delta) => delta >= 0
        ? SdkOklchColor.Saturate(this, delta) : SdkOklchColor.Desaturate(this, -delta);

    /// <summary>选择 WCAG 对比度更高的候选色，相等时取 dark。</summary>
    public ColorRgba ContrastColor(ColorRgba dark, ColorRgba light) => SdkOklchColor.ContrastColor(this, dark, light);

    /// <summary>在直乘 sRGB 与透明度通道上分别做线性插值。</summary>
    public static ColorRgba Lerp(ColorRgba a, ColorRgba b, double t)
    {
        Point2.Finite(t);
        if (t <= 0) return a;
        if (t >= 1) return b;
        return new(a.Red + (b.Red - a.Red) * t, a.Green + (b.Green - a.Green) * t,
            a.Blue + (b.Blue - a.Blue) * t, a.Alpha + (b.Alpha - a.Alpha) * t);
    }

    /// <summary>沿 OKLCH 最短色相路径混合两色。</summary>
    public static ColorRgba MixOklch(ColorRgba a, ColorRgba b, double t) => SdkOklchColor.MixOklch(a, b, t);

    internal static void Unit(double value)
    {
        Point2.Finite(value);
        if (value is < 0 or > 1) throw new ArgumentOutOfRangeException(nameof(value), "分量必须在 [0,1]。");
    }
}
