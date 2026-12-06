using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

// The owning preview port holds its lock for every cache operation.
internal sealed class PreviewSurfaceCache : IDisposable
{
    private SKSurface? _surface;
    private (int Width, int Height, SKColorType ColorType, SKAlphaType AlphaType, bool HasSrgb) _key;

    internal SKSurface Take(ISkiaRenderDevice device, SKImageInfo info)
    {
        SKSurface? surface = _surface;
        _surface = null;
        if (surface is not null && _key == Key(info))
            return surface;

        surface?.Dispose();
        return device.CreateSurface(info);
    }

    internal void Return(SKSurface surface, SKImageInfo info)
    {
        _surface?.Dispose();
        _surface = surface;
        _key = Key(info);
    }

    private static (int, int, SKColorType, SKAlphaType, bool) Key(SKImageInfo info) =>
        (info.Width, info.Height, info.ColorType, info.AlphaType, info.ColorSpace is not null);

    public void Dispose()
    {
        _surface?.Dispose();
        _surface = null;
    }
}
