using System.Runtime.InteropServices;
using System.Runtime.Intrinsics;

namespace MakoKaraGenerator.Export;

/// <summary>把渲染帧从预乘 Alpha 换成直乘（straight）Alpha，就地改字节。</summary>
/// <remarks>
/// <para>
/// 渲染管线产出的是<b>预乘</b> BGRA（ADR-0021：颜色已经乘过 Alpha），而 ffmpeg 的
/// <c>bgra</c> 指的是<b>直乘</b>。全不透明时两者数值相同，所以不透明成片一直没有问题；
/// 但透明输出里半透明像素占了多数，直接喂预乘数据会让颜色被二次压暗
/// （红色的 <c>alpha=128</c> 会变成 <c>(128,0,0,128)</c>，合成后看起来是暗红）。
/// </para>
/// <para>
/// 只处理 <c>0 &lt; alpha &lt; 255</c> 的像素：Alpha 为 0 时颜色必然也是 0（预乘的性质），
/// 为 255 时除法是恒等变换，跳过它们既省时间又不引入误差。
/// </para>
/// </remarks>
internal static class AlphaFrameConverter
{
    private static readonly byte[] StraightChannel = CreateLookup();

    private static byte[] CreateLookup()
    {
        byte[] lookup = new byte[256 * 256];
        for (int alpha = 1; alpha < 255; alpha++)
            for (int c = 0; c < 256; c++)
                lookup[(alpha << 8) | c] = (byte)Math.Min(255, ((c * 255) + (alpha / 2)) / alpha);
        return lookup;
    }

    /// <summary>把一帧的像素换成直乘 Alpha。</summary>
    /// <param name="source">源像素（BGRA8888 预乘）。</param>
    /// <param name="destination">目标缓冲，长度不小于 <paramref name="source"/>。</param>
    /// <exception cref="ArgumentException"><paramref name="destination"/> 太短时抛出。</exception>
    /// <remarks>
    /// 写成"源 → 目标"而不是就地改：<c>RenderFrame</c> 只暴露只读的像素视图，
    /// 而编码器本来就是先拷进自己的缓冲区再写管道，顺手在这一步换算代价为零。
    /// </remarks>
    internal static void ToStraight(ReadOnlySpan<byte> source, Span<byte> destination)
    {
        if (destination.Length < source.Length)
        {
            throw new ArgumentException("目标缓冲区比源像素短。", nameof(destination));
        }

        int end = source.Length & ~3;
        destination = destination[..source.Length];
        if (!source.Overlaps(destination, out int distance))
        {
            if (end >= 524_288 && Environment.ProcessorCount > 1)
                ConvertParallel(source[..end], destination[..end]);
            else
                ConvertSlice(source[..end], destination[..end]);
            source[end..].CopyTo(destination[end..]);
        }
        else if (distance > 0)
        {
            source[end..].CopyTo(destination[end..]);
            for (int offset = end - 4; offset >= 0; offset -= 4)
                ConvertPixel(source[offset..], destination[offset..]);
        }
        else
        {
            ConvertPixels(source[..end], destination[..end]);
            source[end..].CopyTo(destination[end..]);
        }
    }

    private static unsafe void ConvertParallel(ReadOnlySpan<byte> source, Span<byte> destination)
    {
        const int sliceBytes = 64 * 1024;
        int fullSlices = source.Length / sliceBytes;
        fixed (byte* sourcePointer = source)
        fixed (byte* destinationPointer = destination)
        {
            nint sourceAddress = (nint)sourcePointer;
            nint destinationAddress = (nint)destinationPointer;
            Parallel.For(0, fullSlices, index =>
            {
                int offset = index * sliceBytes;
                ConvertSlice(new ReadOnlySpan<byte>((byte*)sourceAddress + offset, sliceBytes),
                    new Span<byte>((byte*)destinationAddress + offset, sliceBytes));
            });
        }
        int remainder = fullSlices * sliceBytes;
        ConvertSlice(source[remainder..], destination[remainder..]);
    }

    private static void ConvertSlice(ReadOnlySpan<byte> source, Span<byte> destination)
    {
        ref byte input = ref MemoryMarshal.GetReference(source);
        ref byte output = ref MemoryMarshal.GetReference(destination);
        int offset = 0;
        if (Vector256.IsHardwareAccelerated)
        {
            for (; offset <= source.Length - Vector256<byte>.Count; offset += Vector256<byte>.Count)
            {
                var pixels = Vector256.LoadUnsafe(ref input, (nuint)offset);
                var endpoints = Vector256.Equals(pixels, Vector256<byte>.Zero) | Vector256.Equals(pixels, Vector256.Create(byte.MaxValue));
                // Each fourth bit represents a BGRA alpha byte.
                if ((endpoints.ExtractMostSignificantBits() & 0x88888888u) == 0x88888888u)
                    pixels.StoreUnsafe(ref output, (nuint)offset);
                else
                    ConvertPixels(source.Slice(offset, Vector256<byte>.Count), destination[offset..]);
            }
        }
        else if (Vector128.IsHardwareAccelerated)
        {
            for (; offset <= source.Length - Vector128<byte>.Count; offset += Vector128<byte>.Count)
            {
                var pixels = Vector128.LoadUnsafe(ref input, (nuint)offset);
                var endpoints = Vector128.Equals(pixels, Vector128<byte>.Zero) | Vector128.Equals(pixels, Vector128.Create(byte.MaxValue));
                if ((endpoints.ExtractMostSignificantBits() & 0x8888u) == 0x8888u)
                    pixels.StoreUnsafe(ref output, (nuint)offset);
                else
                    ConvertPixels(source.Slice(offset, Vector128<byte>.Count), destination[offset..]);
            }
        }
        ConvertPixels(source[offset..], destination[offset..]);
    }

    private static void ConvertPixels(ReadOnlySpan<byte> source, Span<byte> destination)
    {
        for (int offset = 0; offset < source.Length; offset += 4)
            ConvertPixel(source[offset..], destination[offset..]);
    }

    private static void ConvertPixel(ReadOnlySpan<byte> source, Span<byte> destination)
    {
        byte alpha = source[3];
        if (alpha is 0 or 255)
        {
            source[..4].CopyTo(destination);
            return;
        }

        // Stage the channels before writing, including for byte-misaligned overlaps.
        int row = alpha << 8;
        byte blue = StraightChannel[row | source[0]];
        byte green = StraightChannel[row | source[1]];
        byte red = StraightChannel[row | source[2]];
        destination[0] = blue;
        destination[1] = green;
        destination[2] = red;
        destination[3] = alpha;
    }
}
