namespace MakoKaraGenerator.MkfxCli.Preview;

/// <summary>
/// 将渲染管线输出的预乘 BGRA8888 转为直乘（straight）BGRA8888，
/// 防止透明视频喂给 ffmpeg rawvideo bgra 时半透明边缘被二次压暗。
/// </summary>
internal static class AlphaUnpremultiply
{
    private static readonly byte[] StraightLookup = BuildLookup();

    private static byte[] BuildLookup()
    {
        byte[] table = new byte[256 * 256];
        for (int alpha = 1; alpha < 255; alpha++)
        {
            for (int c = 0; c < 256; c++)
            {
                table[(alpha << 8) | c] = (byte)Math.Min(255, ((c * 255) + (alpha / 2)) / alpha);
            }
        }
        return table;
    }

    internal static void ToStraight(ReadOnlySpan<byte> source, Span<byte> destination)
    {
        if (destination.Length < source.Length)
            throw new ArgumentException("目标缓冲区长度不足。", nameof(destination));

        int end = source.Length & ~3;
        for (int i = 0; i < end; i += 4)
        {
            byte a = source[i + 3];
            if (a is 0 or 255)
            {
                destination[i] = source[i];
                destination[i + 1] = source[i + 1];
                destination[i + 2] = source[i + 2];
                destination[i + 3] = a;
                continue;
            }

            int row = a << 8;
            destination[i] = StraightLookup[row | source[i]];
            destination[i + 1] = StraightLookup[row | source[i + 1]];
            destination[i + 2] = StraightLookup[row | source[i + 2]];
            destination[i + 3] = a;
        }
    }
}
