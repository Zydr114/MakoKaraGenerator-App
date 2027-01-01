using System.Numerics;
using System.Runtime.InteropServices;
using SkiaSharp;

namespace MakoKaraGenerator.MkfxCli.Runtime;

internal static partial class ScenicBackgrounds
{
    // 以 16:9 构图，其他比例居中裁切，保持月亮、水波等圆形的宽高比。
    internal static SKBitmap Render(Func<float, float, Vector3> sample, int width, int height)
    {
        float spanX = MathF.Min(1, width * 9f / (height * 16f));
        float spanY = MathF.Min(1, height * 16f / (width * 9f));
        var bitmap = new SKBitmap(width, height, SKColorType.Bgra8888, SKAlphaType.Premul);
        Parallel.For(0, height, y =>
        {
            var row = MemoryMarshal.Cast<byte, SKColor>(bitmap.GetPixelSpan()).Slice(y * width, width);
            float v = .5f + ((y + .5f) / height - .5f) * spanY;
            for (int x = 0; x < width; x++)
            {
                float u = .5f + ((x + .5f) / width - .5f) * spanX;
                var c = sample(u, v);
                row[x] = new SKColor(Channel(c.X), Channel(c.Y), Channel(c.Z));
            }
        });
        return bitmap;

        static byte Channel(float n) => (byte)Math.Clamp(n + .5f, 0, 255);
    }

    private static float Clamp01(float x) => Math.Clamp(x, 0f, 1f);
    private static float Mix(float a, float b, float t) => a + (b - a) * t;
    private static Vector3 Mix(Vector3 a, Vector3 b, float t) => a + (b - a) * t;
    private static float Fade(float t) => t * t * (3 - 2 * t);
    private static float Smooth(float edge0, float edge1, float value) =>
        Fade(Clamp01((value - edge0) / (edge1 - edge0)));

    private static float Hash(int x, int y)
    {
        uint n = unchecked((uint)x * 0x1f1f1f1fu ^ (uint)y * 0x9e3779b9u ^ 0x846ca68bu);
        n = unchecked((n ^ (n >> 16)) * 0x7feb352du);
        n = unchecked((n ^ (n >> 15)) * 0x846ca68bu);
        return (n ^ (n >> 16)) * (1f / uint.MaxValue);
    }

    private static float Noise(float x, float y)
    {
        int i = (int)MathF.Floor(x), j = (int)MathF.Floor(y);
        float a = Fade(x - i), b = Fade(y - j);
        return Mix(Mix(Hash(i, j), Hash(i + 1, j), a),
                   Mix(Hash(i, j + 1), Hash(i + 1, j + 1), a), b);
    }

    private static float Fbm(float x, float y, int octaves = 4)
    {
        float value = 0, weight = .5f;
        for (int i = 0; i < octaves; i++)
        {
            value += weight * Noise(x, y);
            (x, y) = (1.6f * x + 1.2f * y + 11, -1.2f * x + 1.6f * y + 29);
            weight *= .5f;
        }
        return value / (1 - 2 * weight);
    }
}
