using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class PerformerColorTests
{
    private static readonly ColorRgba Rose = new(.65, .4, .45, .25);
    private static readonly ColorRgba Mauve = new(.55, .4, .6, .75);
    private static readonly ColorRgba Teal = new(.24, .55, .52, .5);
    private static readonly ColorRgba Fallback = new(.125, .25, .5, 1);

    [Fact]
    public void 常量与透明度修改保留直乘分量()
    {
        Assert.Equal(new(1, 1, 1, 1), ColorRgba.White);
        Assert.Equal(new(0, 0, 0, 1), ColorRgba.Black);
        Assert.Equal(new(0, 0, 0, 0), ColorRgba.Transparent);
        Assert.Equal(new(.65, .4, .45, .8), Rose.WithAlpha(.8));
        Assert.Equal(new(.65, .4, .45, .5), Rose.ScaleAlpha(2));
        Assert.Equal(new(.65, .4, .45, 1), Rose.ScaleAlpha(5));
        Assert.Equal(new(.65, .4, .45, 0), Rose.ScaleAlpha(0));
    }

    [Fact]
    public void Lerp按直乘sRGB和Alpha插值并夹取端点()
    {
        ColorRgba start = new(.25, 0, .5, .25);
        ColorRgba end = new(.75, 1, 0, 1);
        Assert.Equal(start, ColorRgba.Lerp(start, end, 0));
        Assert.Equal(end, ColorRgba.Lerp(start, end, 1));
        Assert.Equal(start, ColorRgba.Lerp(start, end, -2));
        Assert.Equal(end, ColorRgba.Lerp(start, end, 2));
        Assert.Equal(new(.5, .5, .25, .625), ColorRgba.Lerp(start, end, .5));
    }

    [Fact]
    public void MixOklch跨零度选择最短色相路径并线性混合Alpha()
    {
        // 两端色相约为 7° 和 317°，参考值由 OKLab D65 矩阵和 sRGB 传递函数算得。
        AssertColorNear(new(.612700, .393483, .529921, .5), ColorRgba.MixOklch(Rose, Mauve, .5));
        Assert.Equal(Rose, ColorRgba.MixOklch(Rose, Mauve, 0));
        Assert.Equal(Mauve, ColorRgba.MixOklch(Rose, Mauve, 1));
        Assert.Equal(Rose, ColorRgba.MixOklch(Rose, Mauve, -.25));
        Assert.Equal(Mauve, ColorRgba.MixOklch(Rose, Mauve, 1.25));
    }

    [Fact]
    public void ShiftHue按角度旋转并保留无彩色和Alpha()
    {
        ColorRgba expected = new(.538251, .484402, .243400, .25);
        AssertColorNear(expected, Rose.ShiftHue(90));
        AssertColorNear(expected, Rose.ShiftHue(-270));
        AssertColorNear(Rose, Rose.ShiftHue(360));
        var gray = new ColorRgba(.5, .5, .5, .375);
        Assert.Equal(gray, gray.ShiftHue(42));
    }

    [Fact]
    public void AdjustLightness按剩余明度比例提亮或压暗()
    {
        AssertColorNear(new(.782837, .521307, .571196, .25), Rose.AdjustLightness(.25));
        AssertColorNear(new(.470199, .238213, .289710, .25), Rose.AdjustLightness(-.25));
        Assert.Equal(Rose, Rose.AdjustLightness(0));
        Assert.Equal(ColorRgba.White.WithAlpha(.25), Rose.AdjustLightness(1));
        Assert.Equal(ColorRgba.Black.WithAlpha(.25), Rose.AdjustLightness(-1));
    }

    [Fact]
    public void AdjustChroma支持去色和向色域边界增艳()
    {
        AssertColorNear(new(.572360, .444815, .466596, .25), Rose.AdjustChroma(-.5));
        AssertColorNear(new(.483117, .483117, .483117, .25), Rose.AdjustChroma(-1));
        Assert.Equal(Rose, Rose.AdjustChroma(0));
        var saturated = Rose.AdjustChroma(1);
        Assert.True(saturated.Red > Rose.Red);
        Assert.True(saturated.Green < Rose.Green);
        Assert.InRange(saturated.Green, 0, .00001);
        Assert.Equal(Rose.Alpha, saturated.Alpha);
    }

    [Fact]
    public void ContrastColor使用相对亮度忽略Alpha并在平局时保留首候选()
    {
        var dark = ColorRgba.Black.WithAlpha(.25);
        var light = ColorRgba.White.WithAlpha(.75);
        Assert.Equal(light, new ColorRgba(.4, .4, .4, 1).ContrastColor(dark, light));
        Assert.Equal(dark, new ColorRgba(.5, .5, .5, 0).ContrastColor(dark, light));
        Assert.Equal(dark, Rose.ContrastColor(dark, ColorRgba.Black));
    }

    [Theory]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    [InlineData(double.NegativeInfinity)]
    public void 色彩运算拒绝非有限数值(double value)
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => new ColorRgba(value, 0, 0, 1));
        Assert.Throws<ArgumentOutOfRangeException>(() => Rose.WithAlpha(value));
        Assert.Throws<ArgumentOutOfRangeException>(() => Rose.ScaleAlpha(value));
        Assert.Throws<ArgumentOutOfRangeException>(() => ColorRgba.Lerp(Rose, Mauve, value));
        Assert.Throws<ArgumentOutOfRangeException>(() => ColorRgba.MixOklch(Rose, Mauve, value));
        Assert.Throws<ArgumentOutOfRangeException>(() => Rose.ShiftHue(value));
        Assert.Throws<ArgumentOutOfRangeException>(() => Rose.AdjustLightness(value));
        Assert.Throws<ArgumentOutOfRangeException>(() => Rose.AdjustChroma(value));
        Assert.Throws<ArgumentOutOfRangeException>(() => PerformerPalette.Sample([Rose, Mauve], value, Fallback));
    }

    [Theory]
    [InlineData(-.01)]
    [InlineData(1.01)]
    public void 直接设置Alpha拒绝越界(double alpha)
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => new ColorRgba(0, 0, 0, alpha));
        Assert.Throws<ArgumentOutOfRangeException>(() => Rose.WithAlpha(alpha));
    }

    [Fact]
    public void 缩放Alpha拒绝负系数()
        => Assert.Throws<ArgumentOutOfRangeException>(() => Rose.ScaleAlpha(-.25));

    [Fact]
    public void 调色板空集合和默认集合均返回回退色()
    {
        foreach (var colors in new ImmutableArray<ColorRgba>[] { [], default })
        {
            Assert.Equal(Fallback, PerformerPalette.PrimaryOr(colors, Fallback));
            Assert.Equal(Fallback, PerformerPalette.Pick(colors, int.MinValue, Fallback));
            Assert.Equal(Fallback, PerformerPalette.Sample(colors, .5, Fallback));
            Assert.Equal(Fallback, PerformerPalette.Blend(colors, Fallback));
        }
    }

    [Fact]
    public void PrimaryOr取首色且Pick支持有符号循环索引()
    {
        ImmutableArray<ColorRgba> colors = [Rose, Mauve, Teal];
        Assert.Equal(Rose, PerformerPalette.PrimaryOr(colors, Fallback));
        Assert.Equal(Rose, PerformerPalette.Pick(colors, 0, Fallback));
        Assert.Equal(Teal, PerformerPalette.Pick(colors, -1, Fallback));
        Assert.Equal(Mauve, PerformerPalette.Pick(colors, 4, Fallback));
        Assert.Equal(Mauve, PerformerPalette.Pick(colors, int.MaxValue, Fallback));
        Assert.Equal(Mauve, PerformerPalette.Pick(colors, int.MinValue, Fallback));
        Assert.Equal(Rose, PerformerPalette.Pick([Rose], int.MinValue, Fallback));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(.5)]
    [InlineData(1)]
    public void Sample在零至四色上的端点和分段插值(double t)
    {
        Assert.Equal(Fallback, PerformerPalette.Sample([], t, Fallback));
        Assert.Equal(Rose, PerformerPalette.Sample([Rose], t, Fallback));
        if (t == .5)
        {
            AssertColorNear(new(.612700, .393483, .529921, .5), PerformerPalette.Sample([Rose, Mauve], t, Fallback));
            Assert.Equal(Mauve, PerformerPalette.Sample([Rose, Mauve, Teal], t, Fallback));
            Assert.Equal(ColorRgba.MixOklch(Rose, Mauve, .5), PerformerPalette.Sample([Teal, Rose, Mauve, Fallback], t, Fallback));
        }
        else
        {
            Assert.Equal(t == 0 ? Rose : Mauve, PerformerPalette.Sample([Rose, Mauve], t, Fallback));
            Assert.Equal(t == 0 ? Rose : Teal, PerformerPalette.Sample([Rose, Mauve, Teal], t, Fallback));
            Assert.Equal(t == 0 ? Teal : Fallback, PerformerPalette.Sample([Teal, Rose, Mauve, Fallback], t, Fallback));
        }
    }

    [Fact]
    public void Sample对有限越界位置取最近端点()
    {
        Assert.Equal(Rose, PerformerPalette.Sample([Rose, Mauve, Teal], -.25, Fallback));
        Assert.Equal(Teal, PerformerPalette.Sample([Rose, Mauve, Teal], 1.25, Fallback));
    }

    [Fact]
    public void Blend取OKLab与Alpha均值且单色保持原样()
    {
        Assert.Equal(Rose, PerformerPalette.Blend([Rose], Fallback));
        AssertColorNear(new(.388573, .388573, .388573, .5),
            PerformerPalette.Blend([ColorRgba.Black, ColorRgba.White.WithAlpha(0)], Fallback));
        var expected = new ColorRgba(.512892, .458349, .525045, .5);
        AssertColorNear(expected, PerformerPalette.Blend([Rose, Mauve, Teal], Fallback));
        AssertColorNear(expected, PerformerPalette.Blend([Teal, Rose, Mauve], Fallback));
    }

    [Fact]
    public void HardStops精确等分色带并保留同位置双标()
    {
        Assert.Equal<GradientStop>([new(0, Rose), new(1, Rose)], GradientValue.HardStops([Rose]).Stops);
        Assert.Equal<GradientStop>([new(0, Rose), new(.5, Rose), new(.5, Mauve), new(1, Mauve)],
            GradientValue.HardStops([Rose, Mauve]).Stops);
        Assert.Equal<GradientStop>([new(0, Rose), new(1d / 3, Rose), new(1d / 3, Mauve), new(2d / 3, Mauve), new(2d / 3, Teal), new(1, Teal)],
            GradientValue.HardStops([Rose, Mauve, Teal]).Stops);
    }

    [Fact]
    public void SoftStops精确等分相邻色标且单色延伸至两个端点()
    {
        Assert.Equal<GradientStop>([new(0, Rose), new(1, Rose)], GradientValue.SoftStops([Rose]).Stops);
        Assert.Equal<GradientStop>([new(0, Rose), new(1, Mauve)], GradientValue.SoftStops([Rose, Mauve]).Stops);
        Assert.Equal<GradientStop>([new(0, Rose), new(.5, Mauve), new(1, Teal)], GradientValue.SoftStops([Rose, Mauve, Teal]).Stops);
    }

    [Fact]
    public void 渐变工厂拒绝缺色并保留显式几何与插值配置()
    {
        Assert.Throws<ArgumentException>("colors", () => GradientValue.HardStops([]));
        Assert.Throws<ArgumentException>("colors", () => GradientValue.SoftStops([]));
        Assert.Throws<ArgumentException>("colors", () => GradientValue.HardStops(default));
        Assert.Throws<ArgumentException>("colors", () => GradientValue.SoftStops(default));
        foreach (var gradient in new[]
        {
            GradientValue.HardStops([Rose], GradientKind.Radial, 45, GradientCoordinateSpace.Glyph,
                GradientColorSpace.Oklch, GradientHuePath.Longer, .25, .75, .4, .6),
            GradientValue.SoftStops([Rose], GradientKind.Radial, 45, GradientCoordinateSpace.Glyph,
                GradientColorSpace.Oklch, GradientHuePath.Longer, .25, .75, .4, .6),
        })
        {
            Assert.Equal(GradientKind.Radial, gradient.Kind);
            Assert.Equal(45, gradient.AngleDegrees);
            Assert.Equal(GradientCoordinateSpace.Glyph, gradient.CoordinateSpace);
            Assert.Equal(GradientColorSpace.Oklch, gradient.ColorSpace);
            Assert.Equal(GradientHuePath.Longer, gradient.HuePath);
            Assert.Equal((.25, .75, .4, .6), (gradient.CenterX, gradient.CenterY, gradient.RadiusX, gradient.RadiusY));
        }
    }

    private static void AssertColorNear(ColorRgba expected, ColorRgba actual)
    {
        const double tolerance = .000002;
        Assert.InRange(actual.Red, expected.Red - tolerance, expected.Red + tolerance);
        Assert.InRange(actual.Green, expected.Green - tolerance, expected.Green + tolerance);
        Assert.InRange(actual.Blue, expected.Blue - tolerance, expected.Blue + tolerance);
        Assert.Equal(expected.Alpha, actual.Alpha, 12);
    }
}
