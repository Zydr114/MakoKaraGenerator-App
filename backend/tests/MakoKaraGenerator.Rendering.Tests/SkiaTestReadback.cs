using System.Runtime.InteropServices;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

internal static class SkiaTestReadback
{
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
