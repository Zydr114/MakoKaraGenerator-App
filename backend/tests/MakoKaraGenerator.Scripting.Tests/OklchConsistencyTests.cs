using MakoKaraGenerator.ColorMath;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class OklchConsistencyTests
{
    private static ColorRgba Normalize(RgbaColor color) =>
        new(color.Red / 255d, color.Green / 255d, color.Blue / 255d, color.Alpha / 255d);

    private static byte Byte(double value) => checked((byte)Math.Round(value * 255));

    private static RgbaColor Quantize(ColorRgba color) =>
        new(Byte(color.Red), Byte(color.Green), Byte(color.Blue), Byte(color.Alpha));

    [Fact]
    public void 字节网格及全灰阶在两层得到相同坐标并精确往返()
    {
        // Scripting.Tests 可以访问编入 SDK 的 internal 数学类型，Core 侧走公开入口。
        Assert.Same(typeof(ColorRgba).Assembly, typeof(OklchMath).Assembly);
        byte[] levels = [0, 1, 10, 11, 32, 127, 128, 200, 254, 255];
        foreach (byte red in levels)
        foreach (byte green in levels)
        foreach (byte blue in levels)
            CheckRoundTrip(new(red, green, blue, blue));

        for (int i = 0; i <= 255; i++)
            CheckRoundTrip(new((byte)i, (byte)i, (byte)i, (byte)(255 - i)));

        static void CheckRoundTrip(RgbaColor input)
        {
            var core = OklchColor.FromRgba(input);
            var color = Normalize(input);
            var sdk = OklchMath.FromRgba(new(color.Red, color.Green, color.Blue, color.Alpha));
            Assert.Equal((core.Lightness, core.Chroma, core.HueDegrees, core.Alpha),
                (sdk.Lightness, sdk.Chroma, sdk.HueDegrees, sdk.Alpha));
            var rgb = sdk.ToRgba();
            Assert.Equal(input, core.ToRgba());
            Assert.Equal(input, Quantize(new(rgb.Red, rgb.Green, rgb.Blue, rgb.Alpha)));
        }
    }

    [Fact]
    public void 色域边界及内外侧的映射逐通道一致()
    {
        double[] lightnesses = [-.01, 0, 1e-12, .001, .124999, .125, .452, .65, .999999, 1, 1.01];
        foreach (double lightness in lightnesses)
        for (int hue = -360; hue <= 720; hue += 7)
        {
            double maximum = OklchColor.MaxChromaInSrgb(lightness, hue);
            Assert.Equal(maximum, OklchMath.MaxChromaInSrgb(lightness, hue));
            foreach (double chroma in (ReadOnlySpan<double>)[-.1, 0, maximum * .999, maximum, maximum * 1.001, 3, 1e300])
            {
                var core = new OklchColor(lightness, chroma, hue, .5).ToRgba();
                var sdk = new OklchMath(lightness, chroma, hue, .5).ToRgba();
                Assert.Equal(core, Quantize(new(sdk.Red, sdk.Green, sdk.Blue, sdk.Alpha)));
            }
        }
    }

    [Fact]
    public void 明暗彩度色相与混色经SDK公开入口量化后逐字节一致()
    {
        var random = new Random(172);
        RgbaColor NextColor() => new((byte)random.Next(256), (byte)random.Next(256),
            (byte)random.Next(256), (byte)random.Next(256));
        RgbaColor[] extremes = [RgbaColor.Black, RgbaColor.White, RgbaColor.Transparent, new(128, 128, 128, 127),
            new(255, 0, 0, 0), new(0, 255, 0, 128), new(0, 0, 255)];
        for (int i = 0; i < 512; i++)
        {
            var color = i < extremes.Length ? extremes[i] : NextColor();
            var other = NextColor();
            var sdk = Normalize(color);
            var right = Normalize(other);
            foreach (double amount in (ReadOnlySpan<double>)[0, .01, .25, .5, .99, 1, 1.2])
            {
                Assert.Equal(OklchColor.Lighten(color, amount), Quantize(sdk.AdjustLightness(amount)));
                Assert.Equal(OklchColor.Darken(color, amount), Quantize(sdk.AdjustLightness(-amount)));
                Assert.Equal(OklchColor.Saturate(color, amount), Quantize(sdk.AdjustChroma(amount)));
                Assert.Equal(OklchColor.Desaturate(color, amount), Quantize(sdk.AdjustChroma(-amount)));
                Assert.Equal(OklchColor.MixOklch(color, other, amount), Quantize(ColorRgba.MixOklch(sdk, right, amount)));
            }
            foreach (double angle in (ReadOnlySpan<double>)[-725, -180, -.5, 0, 32, 180, 359, 720])
                Assert.Equal(OklchColor.ShiftHue(color, angle), Quantize(sdk.ShiftHue(angle)));

            Assert.Equal(OklchColor.ContrastColor(color, other, RgbaColor.White), Quantize(sdk.ContrastColor(right, ColorRgba.White)));
            Assert.Equal(OklchColor.MixAllOklab([color, other]), Quantize(PerformerPalette.Blend([sdk, right], ColorRgba.Black)));
            Assert.Equal(OklchColor.MixAllOklab([color, other, RgbaColor.Transparent]),
                Quantize(PerformerPalette.Blend([sdk, right, ColorRgba.Transparent], ColorRgba.Black)));
        }
    }
}
