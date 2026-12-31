using System.Buffers;
using System.Threading.Channels;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Export;

/// <summary>有序导出循环负责限频和复制，后台单消费者负责格式转换与通知宿主。</summary>
internal sealed class ExportPreviewSampler
{
    internal sealed record PreviewPosition(long Sequence, int FrameIndex, long TimeUs);
    private readonly record struct Pending(long Sequence, int Index, long TimeUs, int Width, int Height, PixelFormat Format, byte[] Buffer);

    private readonly Channel<Pending> _queue = Channel.CreateBounded<Pending>(
        new BoundedChannelOptions(1) { SingleReader = true, SingleWriter = true, FullMode = BoundedChannelFullMode.DropOldest },
        static dropped => ArrayPool<byte>.Shared.Return(dropped.Buffer));
    private readonly Task _worker;
    private long _sequence;
    private int? _pendingReadback;
    private TimeSpan _lastSampleAt;
    private PreviewPosition? _lastDelivered;
    private bool _disabled;

    internal ExportPreviewSampler(Action<ExportPreviewSample> callback) => _worker = Task.Run(() => DeliverAsync(callback));

    internal PreviewPosition? LastDelivered => Volatile.Read(ref _lastDelivered);

    private bool ShouldSample(TimeSpan elapsed)
        => !Volatile.Read(ref _disabled) && (_sequence == 0 || elapsed - _lastSampleAt >= TimeSpan.FromMilliseconds(350));

    // 一次准入可能发出多帧。前一个采样帧交还前不能再次发起整帧 GPU 读回。
    internal bool TryReserveReadback(int index, TimeSpan elapsed)
    {
        if (_pendingReadback.HasValue || !ShouldSample(elapsed)) return false;
        _pendingReadback = index;
        return true;
    }

    internal void CompleteReadback(RenderFrame? frame, int index, TimeSpan elapsed)
    {
        if (_pendingReadback != index) return;
        _pendingReadback = null;
        if (frame is not null) Sample(frame, index, elapsed);
    }

    internal void Sample(RenderFrame frame, int index, TimeSpan elapsed)
    {
        if (!ShouldSample(elapsed)) return;
        _lastSampleAt = elapsed;
        // 编码器取得所有权后可立即回收原帧。这里只复制原始格式，NV12 无需同步展开为 BGRA。
        var pixels = frame.PixelMemory;
        byte[] buffer = ArrayPool<byte>.Shared.Rent(pixels.Length);
        pixels.CopyTo(buffer);
        if (!_queue.Writer.TryWrite(new Pending(++_sequence, index, frame.TimeUs, frame.Width, frame.Height, frame.Format, buffer)))
            ArrayPool<byte>.Shared.Return(buffer);
    }

    private async Task DeliverAsync(Action<ExportPreviewSample> callback)
    {
        await foreach (Pending item in _queue.Reader.ReadAllAsync().ConfigureAwait(false))
        {
            byte[]? converted = null;
            try
            {
                if (_disabled) continue;
                int length = checked(item.Width * item.Height * 4);
                if (item.Format == PixelFormat.Nv12)
                {
                    converted = ArrayPool<byte>.Shared.Rent(length);
                    ConvertNv12Bt601ToBgra(item.Buffer, converted, item.Width, item.Height);
                }
                else if (item.Format == PixelFormat.Bgra8888Straight)
                {
                    var pixels = item.Buffer.AsSpan(0, length);
                    PremultiplyStraightToBgra(pixels, pixels);
                }
                callback(new ExportPreviewSample(item.Sequence, item.Index, item.TimeUs, item.Width, item.Height,
                    (converted ?? item.Buffer).AsMemory(0, length)));
                Volatile.Write(ref _lastDelivered, new PreviewPosition(item.Sequence, item.Index, item.TimeUs));
            }
            catch (Exception error)
            {
                Volatile.Write(ref _disabled, true);
                Console.Error.WriteLine("[VideoExporter] 预览回调失败，已停止预览采样：" + error);
            }
            finally
            {
                if (converted is not null) ArrayPool<byte>.Shared.Return(converted);
                ArrayPool<byte>.Shared.Return(item.Buffer);
            }
        }
    }

    internal Task FinishAsync()
    {
        _queue.Writer.TryComplete();
        return _worker;
    }

    private static void ConvertNv12Bt601ToBgra(ReadOnlySpan<byte> nv12, Span<byte> bgra, int width, int height)
    {
        int yPlaneSize = width * height;
        ReadOnlySpan<byte> yPlane = nv12[..yPlaneSize];
        ReadOnlySpan<byte> uvPlane = nv12[yPlaneSize..];
        int stride = width * 4;
        for (int y = 0; y < height; y++)
        {
            int yRow = y * width;
            int uvRow = (y >> 1) * width;
            int outRow = y * stride;
            for (int x = 0; x < width; x++)
            {
                int c = yPlane[yRow + x] - 16;
                int uvIdx = uvRow + (x & ~1);
                int d = uvPlane[uvIdx] - 128;
                int e = uvPlane[uvIdx + 1] - 128;
                int r = (298 * c + 409 * e + 128) >> 8;
                int g = (298 * c - 100 * d - 208 * e + 128) >> 8;
                int b = (298 * c + 516 * d + 128) >> 8;
                int dst = outRow + (x << 2);
                bgra[dst] = (byte)Math.Clamp(b, 0, 255);
                bgra[dst + 1] = (byte)Math.Clamp(g, 0, 255);
                bgra[dst + 2] = (byte)Math.Clamp(r, 0, 255);
                bgra[dst + 3] = 255;
            }
        }
    }

    private static void PremultiplyStraightToBgra(ReadOnlySpan<byte> src, Span<byte> dst)
    {
        for (int i = 0; i < src.Length; i += 4)
        {
            byte a = src[i + 3];
            if (a == 255)
            {
                dst[i] = src[i];
                dst[i + 1] = src[i + 1];
                dst[i + 2] = src[i + 2];
                dst[i + 3] = 255;
            }
            else if (a == 0)
            {
                dst[i] = dst[i + 1] = dst[i + 2] = dst[i + 3] = 0;
            }
            else
            {
                dst[i] = (byte)((src[i] * a + 127) / 255);
                dst[i + 1] = (byte)((src[i + 1] * a + 127) / 255);
                dst[i + 2] = (byte)((src[i + 2] * a + 127) / 255);
                dst[i + 3] = a;
            }
        }
    }
}
