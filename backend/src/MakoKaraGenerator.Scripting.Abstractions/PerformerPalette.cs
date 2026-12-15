using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting;

/// <summary>对按标注排序的演唱者颜色进行选取、采样和混合。</summary>
public static class PerformerPalette
{
    /// <summary>返回首色，空列表使用回退色。</summary>
    public static ColorRgba PrimaryOr(ImmutableArray<ColorRgba> colors, ColorRgba fallback) =>
        colors.IsDefaultOrEmpty ? fallback : colors[0];

    /// <summary>按正负索引循环取色。</summary>
    public static ColorRgba Pick(ImmutableArray<ColorRgba> colors, int index, ColorRgba fallback)
    {
        if (colors.IsDefaultOrEmpty) return fallback;
        int offset = index % colors.Length;
        return colors[offset < 0 ? offset + colors.Length : offset];
    }

    /// <summary>将 [0,1] 均分成相邻颜色之间的 OKLCH 插值段。</summary>
    public static ColorRgba Sample(ImmutableArray<ColorRgba> colors, double t, ColorRgba fallback)
    {
        if (colors.IsDefaultOrEmpty) return fallback;
        if (colors.Length == 1) return colors[0];
        Point2.Finite(t);
        double position = Math.Clamp(t, 0, 1) * (colors.Length - 1);
        int left = (int)position;
        if (left == colors.Length - 1) return colors[left];
        return ColorRgba.MixOklch(colors[left], colors[left + 1], position - left);
    }

    /// <summary>混合 OKLab 坐标与透明度的算术均值。</summary>
    public static ColorRgba Blend(ImmutableArray<ColorRgba> colors, ColorRgba fallback) =>
        colors.IsDefaultOrEmpty ? fallback : colors.Length == 1 ? colors[0] : SdkOklchColor.MixAllOklab(colors.AsSpan());
}
