using System.Runtime.CompilerServices;
using System.Runtime.Intrinsics;
using System.Runtime.Intrinsics.X86;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>不透明 CPU 导出的 BT.601 limited-range 4:2:0 转换，UV 在 2×2 原始 RGB 平均后取整。</summary>
internal static class BgraToNv12Converter
{
    internal static void Convert(ReadOnlySpan<byte> bgra, Span<byte> nv12, int width, int height)
    {
        int stride = checked(width * 4);
        Span<byte> yPlane = nv12[..checked(width * height)];
        Span<byte> uvPlane = nv12[yPlane.Length..];

        for (int y = 0; y < height; y += 2)
        {
            var top = bgra.Slice(y * stride, stride);
            var bottom = bgra.Slice((y + 1) * stride, stride);
            var yTop = yPlane.Slice(y * width, width);
            var yBottom = yPlane.Slice((y + 1) * width, width);
            var uv = uvPlane.Slice((y >> 1) * width, width);

            int x = 0;
            if (Avx2.IsSupported)
            {
                for (; x <= width - 16; x += 16)
                {
                    var a = Vector256.Create(top.Slice(x * 4, 32));
                    var b = Vector256.Create(top.Slice(x * 4 + 32, 32));
                    var c = Vector256.Create(bottom.Slice(x * 4, 32));
                    var d = Vector256.Create(bottom.Slice(x * 4 + 32, 32));
                    var luma = Avx2.PackUnsignedSaturate(Luma(a, b), Luma(c, d));
                    var rows = Avx2.PermuteVar8x32(luma.AsInt32(), Vector256.Create(0, 4, 1, 5, 2, 6, 3, 7)).AsByte();
                    rows.GetLower().CopyTo(yTop[x..]);
                    rows.GetUpper().CopyTo(yBottom[x..]);

                    var rgb = Avx2.PackUnsignedSaturate(Average(a, c), Average(b, d));
                    var u = Avx2.MultiplyAddAdjacent(rgb, Vector256.Create(0x00dab670).AsSByte()); // 112, -74, -38, 0
                    var v = Avx2.MultiplyAddAdjacent(rgb, Vector256.Create(0x0070a2ee).AsSByte()); // -18, -94, 112, 0
                    var values = Avx2.HorizontalAdd(u, v).AsUInt16() + Vector256.Create((ushort)0x8080);
                    var mask = Vector128.Create((byte)1, 9, 3, 11, 5, 13, 7, 15, 0, 0, 0, 0, 0, 0, 0, 0);
                    var pairs = Avx2.Shuffle(values.AsByte(), Vector256.Create(mask, mask)).AsInt32();
                    Sse2.UnpackLow(pairs.GetLower(), pairs.GetUpper()).AsByte().CopyTo(uv[x..]);
                }
            }
            for (; x < width; x += 2)
                ScalarPair(top[(x * 4)..], bottom[(x * 4)..], yTop[x..], yBottom[x..], uv[x..]);
        }
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static Vector256<short> Luma(Vector256<byte> a, Vector256<byte> b)
    {
        // 129 超出有符号字节，改为无符号权重 × (像素 − 128)。归还偏置后在无符号 16 位内完成舍入。
        var weights = Vector256.Create(0x00428119).AsByte(); // 25, 129, 66, 0
        var midpoint = Vector256.Create((byte)128);
        var p = Avx2.MultiplyAddAdjacent(weights, (a ^ midpoint).AsSByte());
        var q = Avx2.MultiplyAddAdjacent(weights, (b ^ midpoint).AsSByte());
        var biased = Avx2.HorizontalAdd(p, q).AsUInt16() + Vector256.Create((ushort)(220 * 128 + 128 + 16 * 256));
        return (biased >> 8).AsInt16();
    }

    [MethodImpl(MethodImplOptions.AggressiveInlining)]
    private static Vector256<short> Average(Vector256<byte> top, Vector256<byte> bottom)
    {
        // 重排为 B0 B1 G0 G1 ... ，一次累加四个像素后再舍入，避免两次向上取整造成 1 级色差。
        var order = Vector128.Create((byte)0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15);
        var mask = Vector256.Create(order, order);
        var ones = Vector256.Create((sbyte)1);
        var x = Avx2.MultiplyAddAdjacent(Avx2.Shuffle(top, mask), ones);
        var y = Avx2.MultiplyAddAdjacent(Avx2.Shuffle(bottom, mask), ones);
        return (x + y + Vector256.Create((short)2)) >> 2;
    }

    private static void ScalarPair(ReadOnlySpan<byte> a, ReadOnlySpan<byte> b, Span<byte> y0, Span<byte> y1, Span<byte> uv)
    {
        static byte Y(int b, int g, int r) => (byte)(((66 * r + 129 * g + 25 * b + 128) >> 8) + 16);
        y0[0] = Y(a[0], a[1], a[2]);
        y0[1] = Y(a[4], a[5], a[6]);
        y1[0] = Y(b[0], b[1], b[2]);
        y1[1] = Y(b[4], b[5], b[6]);
        int red = (a[2] + a[6] + b[2] + b[6] + 2) >> 2;
        int green = (a[1] + a[5] + b[1] + b[5] + 2) >> 2;
        int blue = (a[0] + a[4] + b[0] + b[4] + 2) >> 2;
        uv[0] = (byte)(((-38 * red - 74 * green + 112 * blue + 128) >> 8) + 128);
        uv[1] = (byte)(((112 * red - 94 * green - 18 * blue + 128) >> 8) + 128);
    }
}
