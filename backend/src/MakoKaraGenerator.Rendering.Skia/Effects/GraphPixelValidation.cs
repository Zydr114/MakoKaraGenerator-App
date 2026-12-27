using System.Buffers.Binary;
using MakoKaraGenerator.Core.Effects;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>只在调试检查时读取原生格式。线性表面允许 RGB 超过 alpha，SDR 仍严格检查预乘。</summary>
internal static class GraphPixelValidation
{
    internal static void Validate(SKImage image, ISkiaRenderDevice device, string graph, string field, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        using var buffer = ReadImagePixels(image, device, graph, field, owned: true);
        ValidatePremultiplied(buffer, image.Width, image.Height, image.Info.BytesPerPixel, graph, field, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
    }

    internal static void Validate(SkiaGraphSurface surface, ISkiaRenderDevice device, string graph, string field, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (surface.HasValidatedColorPixels(device)) return;
        using var buffer = ReadImagePixels(surface, device, graph, field);
        ValidatePremultiplied(buffer, surface.Image.Width, surface.Image.Height, surface.Image.Info.BytesPerPixel, graph, field, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        surface.MarkColorPixelsValidated(device);
    }

    private static void ValidatePremultiplied(ImagePixelReadbackLease buffer, int width, int height, int bytesPerPixel, string graph, string field, CancellationToken cancellationToken)
    {
        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Validation);
        int rowBytes = checked(width * bytesPerPixel);
        if (buffer.Length < checked(rowBytes * height)) throw new ImageGraphException("GraphPixelsUnavailable", graph, field, "图像读回缓冲长度不足。");
        ReadOnlySpan<byte> bytes = buffer.Buffer.AsSpan(0, checked(rowBytes * height));
        for (int y = 0; y < height; y++)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ReadOnlySpan<byte> row = bytes.Slice(checked(y * rowBytes), rowBytes);
            if (bytesPerPixel == 8)
            {
                for (int x = 0; x < row.Length; x += 8)
                {
                    float red = HalfValue(row, x), green = HalfValue(row, x + 2), blue = HalfValue(row, x + 4), alpha = HalfValue(row, x + 6);
                    if (!float.IsFinite(red) || !float.IsFinite(green) || !float.IsFinite(blue) || !float.IsFinite(alpha)
                        || red < 0 || green < 0 || blue < 0 || alpha is < 0 or > 1)
                        throw new ImageGraphException("GraphLinearColorInvalid", graph, field, $"线性 RGBA16F 颜色必须有限，RGB 非负且 alpha 位于 [0,1]（{red:R}, {green:R}, {blue:R}, {alpha:R}）。");
                }
            }
            else
            {
                for (int x = 0; x < row.Length; x += bytesPerPixel)
                    if (row[x] > row[x + 3] || row[x + 1] > row[x + 3] || row[x + 2] > row[x + 3])
                        throw new ImageGraphException("GraphColorNotPremultiplied", graph, field, "SDR 预乘颜色的 RGB 不能超过 alpha。");
            }
        }
    }

    internal static float HalfValue(ReadOnlySpan<byte> bytes, int offset)
        => (float)BitConverter.UInt16BitsToHalf(BinaryPrimitives.ReadUInt16LittleEndian(bytes.Slice(offset, 2)));

    private static ImagePixelReadbackLease ReadImagePixels(SKImage image, ISkiaRenderDevice device, string graph, string field, bool owned)
    {
        int bytesPerPixel = image.Info.BytesPerPixel;
        int rowBytes = checked(image.Width * bytesPerPixel);
        var pixels = ImagePixelReadbackPool.Rent(checked(rowBytes * image.Height));
        unsafe
        {
            try
            {
                fixed (byte* destination = pixels.Buffer)
                {
                    var info = new SKImageInfo(image.Width, image.Height, image.ColorType, image.AlphaType,
                        image.ColorType == SKColorType.RgbaF16 ? SkiaColorSpaces.SrgbLinear : null);
                    bool read = owned ? device.ReadOwnedImagePixels(image, info, (IntPtr)destination, rowBytes)
                        : device.ReadPixels(image, info, (IntPtr)destination, rowBytes);
                    if (!read)
                        throw new ImageGraphException("GraphPixelsUnavailable", graph, field, $"{device.Info.Backend} 图像无法 readback。");
                }
                return pixels;
            }
            catch { pixels.Dispose(); throw; }
        }
    }

    internal static ImagePixelReadbackLease ReadImagePixels(SkiaGraphSurface surface, ISkiaRenderDevice fallback, string graph, string field)
    {
        var device = surface.Device ?? fallback;
        return ReadImagePixels(surface.Image, device, graph, field, surface.HasOwnedImageOn(device));
    }
}
