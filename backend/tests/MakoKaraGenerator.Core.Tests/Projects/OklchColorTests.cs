using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Tests.Projects;

public sealed class OklchColorTests
{
    [Fact]
    public void 标准红色坐标与跨色域边界的字节往返()
    {
        OklchColor red = OklchColor.FromRgba(new(255, 0, 0));
        Assert.Equal(0.627955, red.Lightness, 6);
        Assert.Equal(0.257683, red.Chroma, 6);
        Assert.Equal(29.234, red.HueDegrees, 3);

        byte[] levels = [0, 1, 10, 11, 32, 127, 200, 254, 255];
        foreach (byte r in levels)
        foreach (byte g in levels)
        foreach (byte b in levels)
        {
            RgbaColor color = new(r, g, b, g);
            Assert.Equal(color, OklchColor.FromRgba(color).ToRgba());
        }
    }

    [Fact]
    public void 色域映射保留明度色相并覆盖饱和蓝色边界()
    {
        OklchColor blue = OklchColor.FromRgba(new(0, 0, 255));
        Assert.Equal(blue.Chroma, OklchColor.MaxChromaInSrgb(blue.Lightness, blue.HueDegrees), 6);
        OklchColor mapped = OklchColor.FromRgba(new OklchColor(0.65, 1e300, 25, 0.5).ToRgba());
        Assert.InRange(mapped.Lightness, 0.648, 0.652);
        Assert.InRange(mapped.HueDegrees, 24.5, 25.5);
        Assert.Equal(OklchColor.MaxChromaInSrgb(0.65, 25), mapped.Chroma, 2);
        Assert.Equal(128, mapped.ToRgba().Alpha);
    }

    [Fact]
    public void 剩余空间插值与无彩色行为()
    {
        RgbaColor color = new(115, 110, 95, 93);
        OklchColor original = OklchColor.FromRgba(color);
        Assert.Equal((1 + original.Lightness) / 2, OklchColor.FromRgba(OklchColor.Lighten(color, .5)).Lightness, 2);
        Assert.Equal(original.Lightness / 2, OklchColor.FromRgba(OklchColor.Darken(color, .5)).Lightness, 2);
        double max = OklchColor.MaxChromaInSrgb(original.Lightness, original.HueDegrees);
        Assert.Equal((max + original.Chroma) / 2, OklchColor.FromRgba(OklchColor.Saturate(color, .5)).Chroma, 2);
        Assert.Equal(original.Chroma / 2, OklchColor.FromRgba(OklchColor.Desaturate(color, .5)).Chroma, 2);
        RgbaColor gray = new(127, 127, 127, 44);
        Assert.Equal(gray, OklchColor.Saturate(gray, 1));
        Assert.Equal(gray, OklchColor.ShiftHue(gray, 175));
        Assert.Equal(RgbaColor.Black, OklchColor.ContrastColor(RgbaColor.White, RgbaColor.Black, RgbaColor.White));
        Assert.Equal(0.2126, OklchColor.RelativeLuminance(new(255, 0, 0)));
        Assert.Throws<ArgumentException>(() => OklchColor.MixAllOklab([]));
        Assert.Throws<ArgumentOutOfRangeException>(() => OklchColor.Saturate(gray, double.NaN));
    }

    [Fact]
    public void 最短色相路径跨零与无彩端点沿用色相()
    {
        var start = new OklchColor(.65, .08, 350, .2).ToRgba();
        var end = new OklchColor(.65, .08, 10, .8).ToRgba();
        var mixed = OklchColor.MixOklch(start, end, .5);
        double hue = OklchColor.FromRgba(mixed).HueDegrees;
        Assert.InRange(Math.Min(hue, 360 - hue), 0, 2);
        Assert.Equal(128, mixed.Alpha);
        var gray = new RgbaColor(128, 128, 128);
        var green = new OklchColor(.6, .1, 150).ToRgba();
        foreach (var color in new[] { OklchColor.MixOklch(gray, green, .5), OklchColor.MixOklch(green, gray, .5) })
            Assert.InRange(OklchColor.FromRgba(color).HueDegrees, 147, 153);
    }

    [Fact]
    public void OKLab均值与透明度独立于色相插值()
    {
        RgbaColor red = new(255, 0, 0, 50), blue = new(0, 0, 255, 150);
        Assert.Equal(new RgbaColor(140, 83, 162, 100), OklchColor.MixAllOklab([red, blue]));
        Assert.Equal(red with { Alpha = 128 }, OklchColor.WithAlpha(red, .5));
        Assert.Equal(red with { Alpha = 100 }, OklchColor.ScaleAlpha(red, 2));
        Assert.Equal(red with { Alpha = 255 }, OklchColor.ScaleAlpha(red, double.MaxValue));
        var transparent = red with { Alpha = 0 };
        Assert.Equal(transparent, OklchColor.ContrastColor(RgbaColor.Black, transparent, red));
        Assert.Equal(0, OklchColor.MaxChromaInSrgb(1, 25));
        Assert.Equal(0, OklchColor.MaxChromaInSrgb(-.1, 25));
        Assert.Equal(RgbaColor.White, new OklchColor(2, 10, 40).ToRgba());
    }
}
