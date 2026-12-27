using System.Runtime.InteropServices;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

// 音频坐标以频点和历史跳为单位，独立于目标框、预览密度和图节点的分辨率。
internal readonly record struct AudioTextureLayout(GraphInputSource Source)
{
    internal const int Width = AudioSpectrumTrack.BinCount;
    internal int Height => Source == GraphInputSource.AudioSpectrum ? 1 : 64;
    internal SKImageInfo Info => new(Width, Height, SKColorType.RgbaF16, SKAlphaType.Premul);
    internal long Bytes => (long)Width * Height * Info.BytesPerPixel;
    internal GraphSurfaceDescriptor Descriptor => new(new(0, 0, Width, Height), GraphCoordinateSpace.Canvas, SceneMatrix.Identity, 1, 1);
}

// 一个输出帧共享；热换后的轨和不同时间的快门子样本不能借用上一时刻的纹理。
internal sealed class AudioGraphTextures(ImageSurfaceBudgetFrame frame) : IDisposable
{
    private readonly record struct Key(ISkiaRenderDevice Device, AudioSpectrumTrack Track, long TimeUs, GraphInputSource Source);
    private readonly Dictionary<Key, SkiaGraphSurface> _textures = [];

    internal SkiaGraphSurface Get(ISkiaRenderDevice device, AudioSpectrumTrack track, long timeUs,
        GraphInputSource source, CancellationToken token)
    {
        ObjectDisposedException.ThrowIf(frame.Closed, frame);
        token.ThrowIfCancellationRequested();
        var key = new Key(device, track, timeUs, source);
        if (_textures.TryGetValue(key, out var hit)) return hit;
        var layout = new AudioTextureLayout(source);
        ImageSurfaceReservation? reservation = frame.Reserve(1, layout.Bytes, "AudioTexture");
        SKImage? image = null;
        try
        {
            if (device.Info.Backend == "cpu")
                image = Raster(track, timeUs, layout, token);
            else
            {
                using var staging = frame.Reserve(1, layout.Bytes, "AudioTextureUpload");
                using var raster = Raster(track, timeUs, layout, token);
                image = device.CreateTextureImage(raster, mipmapped: false);
                if (image is not { IsTextureBacked: true })
                    throw new PreparedFrameException("AudioTextureUploadFailed", "设备未能上传频谱纹理。");
            }
            token.ThrowIfCancellationRequested();
            var result = SkiaGraphSurface.Own(image, layout.Descriptor, ShaderSurfaceKind.Scalar, device, reservation);
            _textures.Add(key, result);
            reservation = null;
            image = null;
            return result;
        }
        finally { image?.Dispose(); reservation?.Dispose(); }
    }

    private static SKImage Raster(AudioSpectrumTrack track, long timeUs, AudioTextureLayout layout, CancellationToken token)
    {
        using var bitmap = new SKBitmap(layout.Info);
        Span<float> bins = stackalloc float[AudioTextureLayout.Width];
        Span<byte> pixels = bitmap.GetPixelSpan();
        for (int row = 0; row < layout.Height; row++)
        {
            token.ThrowIfCancellationRequested();
            var rgba = MemoryMarshal.Cast<byte, Half>(pixels.Slice(row * bitmap.RowBytes, layout.Info.RowBytes));
            bool available = track.TryReadAt(timeUs - row * AudioAnalysisProfile.HopUs, bins);
            for (int bin = 0; bin < bins.Length; bin++)
            {
                Half value = available ? (Half)bins[bin] : default;
                if (!Half.IsFinite(value))
                    throw new PreparedFrameException("AudioTextureRangeExceeded", "频谱幅值超出有限 RGBA16F 范围。");
                int x = bin * 4;
                rgba[x] = value;
                rgba[x + 1] = rgba[x + 2] = default;
                rgba[x + 3] = (Half)1;
            }
        }
        bitmap.SetImmutable();
        return SKImage.FromBitmap(bitmap) ?? throw new PreparedFrameException("AudioTextureCreationFailed", "无法固定频谱纹理。");
    }

    public void Dispose()
    {
        foreach (var texture in _textures.Values) texture.Dispose();
        _textures.Clear();
    }
}
