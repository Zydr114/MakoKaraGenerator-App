using System.Runtime.InteropServices;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

internal static class SkiaTestReadback
{
    internal static double Decode(double value)
        => value <= 0.04045 ? value / 12.92 : Math.Pow((value + 0.055) / 1.055, 2.4);

    internal static double Encode(double value)
        => value <= 0.0031308 ? 12.92 * value : 1.055 * Math.Pow(value, 1 / 2.4) - 0.055;

    internal static double ScaleLight(byte channel, byte alpha, double factor)
        => alpha == 0 ? 0 : alpha * Encode(Decode((double)channel / alpha) * factor);

    internal static byte Mix(byte from, byte to, double weight)
        => (byte)Math.Round(255 * Encode(Decode(from / 255d) * (1 - weight) + Decode(to / 255d) * weight));

    internal static double MixPremultiplied(byte[] from, byte[] to, int offset, int channel, double w)
    {
        double a = from[offset + 3] * (1 - w) + to[offset + 3] * w;
        if (channel == 3 || a == 0) return a;
        double Linear(byte[] values) => values[offset + 3] == 0 ? 0
            : values[offset + 3] * Decode((double)values[offset + channel] / values[offset + 3]);
        return a * Encode((Linear(from) * (1 - w) + Linear(to) * w) / a);
    }

    // 8-bit reference captures incur rounding before or after the transfer function.
    public static void AssertComposite(byte[] expected, byte[] actual, int tolerance)
    {
        Assert.Equal(expected.Length, actual.Length);
        for (int i = 0; i < expected.Length; i += 4)
        {
            Assert.InRange(Math.Abs(expected[i + 3] - actual[i + 3]), 0, tolerance);
            for (int c = 0; c < 3; c++)
            {
                if (Math.Abs(expected[i + c] - actual[i + c]) <= tolerance) continue;
                double delta = Math.Abs(Linear(expected) - Linear(actual));
                Assert.True(delta <= tolerance, $"Pixel {i / 4}, channel {c}: {expected[i + c]} != {actual[i + c]}, linear delta {delta:F2}.");
                double Linear(byte[] pixels) => pixels[i + 3] == 0 ? 0 : pixels[i + 3] * Decode((double)pixels[i + c] / pixels[i + 3]);
            }
        }
    }

    public static byte[] Pixels(SKImage image, bool linear = false)
    {
        ArgumentNullException.ThrowIfNull(image);
        using var srgb = linear ? SKColorSpace.CreateSrgbLinear() : SKColorSpace.CreateSrgb();
        var info = new SKImageInfo(image.Width, image.Height, SKColorType.Bgra8888, SKAlphaType.Premul, srgb);
        int rowBytes = checked(image.Width * 4);
        byte[] result = new byte[checked(rowBytes * image.Height)];
        GCHandle handle = GCHandle.Alloc(result, GCHandleType.Pinned);
        SKImage? raster = image.ToRasterImage(true);
        try
        {
            if (raster is null || !raster.ReadPixels(info, handle.AddrOfPinnedObject(), rowBytes, 0, 0))
                throw new InvalidOperationException($"Skia test image readback failed ({image.Width}×{image.Height}).");
        }
        finally
        {
            if (raster is not null && !ReferenceEquals(raster, image)) raster.Dispose();
            handle.Free();
        }
        return result;
    }

    // Bound both the magnitude and the number of pixels affected by path edge rounding.
    public static void AssertRasterDifference(byte[] expected, byte[] actual, int maxChannelDelta, int maxChangedPixels)
    {
        Assert.Equal(expected.Length, actual.Length);
        int changed = 0;
        for (int i = 0; i < expected.Length; i += 4)
        {
            if (expected.AsSpan(i, 4).SequenceEqual(actual.AsSpan(i, 4))) continue;
            changed++;
            for (int channel = 0; channel < 4; channel++)
                Assert.InRange(Math.Abs(actual[i + channel] - expected[i + channel]), 0, maxChannelDelta);
        }
        Assert.InRange(changed, 0, maxChangedPixels);
    }

    public static byte[] Pixel(SKImage image, int x, int y, bool linear = false)
    {
        if ((uint)x >= (uint)image.Width || (uint)y >= (uint)image.Height)
            throw new ArgumentOutOfRangeException(nameof(x), $"Pixel coordinate ({x}, {y}) is outside {image.Width}×{image.Height}.");
        byte[] pixels = Pixels(image, linear);
        int offset = checked((y * image.Width + x) * 4);
        return pixels.AsSpan(offset, 4).ToArray();
    }
}
