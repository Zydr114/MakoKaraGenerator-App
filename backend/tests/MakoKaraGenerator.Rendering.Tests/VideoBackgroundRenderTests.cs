using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>视频背景的渲染测试（roadmap P1「背景视频完整支持」）。</summary>
/// <remarks>
/// 用假的帧提供者，因为在渲染这一层要验证的是"帧有没有被画上去、时间策略有没有被应用"，
/// 而不是 FFmpeg 能不能解码（那个在 Media 层有自己的真实集成测试）。
/// </remarks>
public sealed class VideoBackgroundRenderTests : IDisposable
{
    private static readonly RgbaColor Background = new(0x10, 0x10, 0x14);
    private static readonly RgbaColor VideoColor = new(0x00, 0xE0, 0x40);

    private readonly SkiaTextLayoutEngine _layoutEngine = new();

    /// <inheritdoc/>
    public void Dispose() => _layoutEngine.Dispose();

    [Fact]
    public void 视频画面会画到画布上()
    {
        FakeVideoSource source = new(VideoColor, durationUs: 5_000_000, width: 64, height: 48);

        using SkiaRenderPipeline pipeline = CreatePipeline(source);
        using RenderFrame frame = pipeline.Render(RenderRequest.At(CreateSnapshot(BackgroundFit.Cover), 1_000_000));

        // 纯视频背景铺满画布（Cover），中心必定是视频的颜色。
        Assert.True(frame.TryGetPixel(frame.Width / 2, frame.Height / 2, out RgbaColor center));
        Assert.Equal(VideoColor, center);
        Assert.Equal(1, source.CallCount);
    }

    [Fact]
    public void 循环策略把工程时间映射成视频内的时间()
    {
        FakeVideoSource source = new(VideoColor, durationUs: 1_000_000);

        using SkiaRenderPipeline pipeline = CreatePipeline(source);
        using RenderFrame _ = pipeline.Render(RenderRequest.At(CreateSnapshot(), 2_500_000));

        Assert.Equal(500_000, source.LastRequestedTimeUs);
    }

    [Fact]
    public void 冻结策略把工程时间夹到视频末尾()
    {
        FakeVideoSource source = new(VideoColor, durationUs: 1_000_000);

        using SkiaRenderPipeline pipeline = CreatePipeline(source);
        using RenderFrame _ = pipeline.Render(RenderRequest.At(
            CreateSnapshot(playback: BackgroundPlaybackMode.FreezeLastFrame),
            2_500_000));

        Assert.Equal(999_999, source.LastRequestedTimeUs);
    }

    [Fact]
    public void 视频打不开时只剩背景色()
    {
        // 文件缺失或解码失败：预览与导出都不该失败，画面退化成背景色。
        using SkiaRenderPipeline pipeline = CreatePipeline(source: null);
        using RenderFrame frame = pipeline.Render(RenderRequest.At(CreateSnapshot(), 1_000_000));

        Assert.True(frame.TryGetPixel(frame.Width / 2, frame.Height / 2, out RgbaColor center));
        Assert.Equal(Background, center);
    }

    [Fact]
    public void 视频比画布小时留白处仍是背景色()
    {
        FakeVideoSource source = new(VideoColor, durationUs: 5_000_000, width: 4, height: 4);

        using SkiaRenderPipeline pipeline = CreatePipeline(source);
        using RenderFrame frame = pipeline.Render(RenderRequest.At(CreateSnapshot(BackgroundFit.Contain), 1_000_000));

        // Contain：小视频居中，左边缘必然是背景色；视频本身画在中心附近。
        Assert.True(frame.TryGetPixel(0, frame.Height / 2, out RgbaColor left));
        Assert.Equal(Background, left);
        Assert.True(frame.TryGetPixel(frame.Width / 2, frame.Height / 2, out RgbaColor center));
        Assert.Equal(VideoColor, center);
    }

    [Theory]
    [InlineData(BackgroundFit.Original)]
    [InlineData(BackgroundFit.Contain)]
    [InlineData(BackgroundFit.Cover)]
    public void 不同帧尺寸保留原始几何和透明颜色(BackgroundFit fit)
    {
        SamplingSource scaled = new(true);
        SamplingSource original = new(false);
        using SkiaRenderPipeline scaledPipeline = CreatePipeline(scaled);
        using SkiaRenderPipeline originalPipeline = CreatePipeline(original);
        RenderRequest request = RenderRequest.At(CreateSnapshot(fit), 0) with
        {
            Target = new RenderTarget { PixelWidth = 80, PixelHeight = 90 },
        };
        using RenderFrame actual = scaledPipeline.Render(request);
        using RenderFrame expected = originalPipeline.Render(request);
        Assert.Equal(641, scaled.RequestedWidth);
        Assert.Equal(361, scaled.RequestedHeight);
        foreach (int y in new[] { 10, 30, 60, 80 })
        foreach (int x in new[] { 5, 20, 30, 50, 60, 75 })
        {
            Assert.True(actual.TryGetPixel(x, y, out RgbaColor actualColor));
            Assert.True(expected.TryGetPixel(x, y, out RgbaColor expectedColor));
            Assert.Equal(expectedColor, actualColor);
        }
    }

    [Theory]
    [InlineData(SKColorType.Bgra8888, SKAlphaType.Unpremul, 0)]
    [InlineData(SKColorType.Bgra8888, SKAlphaType.Unpremul, 12)]
    [InlineData(SKColorType.Rgba8888, SKAlphaType.Premul, 12)]
    [InlineData(SKColorType.Bgra8888, SKAlphaType.Opaque, 0)]
    public void 背景快照保留有效像素与颜色信息且独立拥有每帧数据(SKColorType colorType, SKAlphaType alphaType, int padding)
    {
        using var colorSpace = SKColorSpace.CreateSrgbLinear();
        SKImageInfo info = new(3, 3, colorType, alphaType, colorSpace);
        using var source = new SKBitmap(info, info.RowBytes + padding);
        byte[] expected = new byte[info.BytesSize];
        for (int i = 0; i < expected.Length; i += 4)
        {
            byte alpha = alphaType == SKAlphaType.Opaque ? (byte)255 : (byte)(i == 0 ? 0 : i == 4 ? 1 : 97);
            expected[i] = alphaType == SKAlphaType.Premul ? Math.Min((byte)19, alpha) : (byte)19;
            expected[i + 1] = alphaType == SKAlphaType.Premul ? Math.Min((byte)83, alpha) : (byte)83;
            expected[i + 2] = alphaType == SKAlphaType.Premul ? Math.Min((byte)211, alpha) : (byte)211;
            expected[i + 3] = alpha;
        }
        source.GetPixelSpan().Fill(0xCC); // padding 不属于有效像素，也不能被拼到下一行。
        for (int y = 0; y < info.Height; y++)
            expected.AsSpan(y * info.RowBytes, info.RowBytes).CopyTo(source.GetPixelSpan().Slice(y * source.RowBytes, info.RowBytes));

        using var first = SkiaRenderPipeline.CreateBackgroundSnapshot(source);
        Assert.True(first.IsImmutable);
        Assert.False(source.IsImmutable);
        Assert.Equal(info, first.Info);
        Assert.True(SKColorSpace.Equal(colorSpace, first.ColorSpace));
        Assert.Equal(info.RowBytes, first.RowBytes);
        Assert.NotEqual(source.GetPixels(), first.GetPixels());
        Assert.Equal(expected, first.GetPixelSpan().ToArray());

        // 复用来源的下一帧改变像素；先前快照既不别名也不依赖来源的生命周期。
        source.GetPixelSpan().Fill(0xFF);
        source.NotifyPixelsChanged();
        using var next = SkiaRenderPipeline.CreateBackgroundSnapshot(source);
        source.Dispose();
        Assert.Equal(expected, first.GetPixelSpan().ToArray());
        Assert.True(next.IsImmutable);
        Assert.All(next.GetPixelSpan().ToArray(), value => Assert.Equal((byte)0xFF, value));
    }

    private sealed class SamplingSource(bool resize) : IVideoFrameSource
    {
        public long DurationUs => 1_000_000;
        public double FrameRate => 30;
        public int Width => 641;
        public int Height => 361;
        public string? LastError => null;
        public int RequestedWidth { get; private set; }
        public int RequestedHeight { get; private set; }
        public bool TryGetFrame(long time, out VideoFrame? frame) => TryGetFrame(time, Width, Height, out frame, CancellationToken.None);
        public bool TryGetFrame(long time, int width, int height, out VideoFrame? frame, CancellationToken cancellationToken)
        {
            RequestedWidth = width;
            RequestedHeight = height;
            if (resize) { width = 161; height = 91; }
            else { width = Width; height = Height; }
            byte[] pixels = new byte[width * height * 4];
            for (int y = 0; y < height; y++)
            for (int x = 0; x < width; x++)
            {
                int index = (y * width + x) * 4;
                pixels[index] = 30;
                pixels[index + 1] = y < height / 2 ? (byte)40 : (byte)200;
                pixels[index + 2] = x < width / 2 ? (byte)220 : (byte)20;
                pixels[index + 3] = 128;
            }
            frame = new VideoFrame(width, height, width * 4, pixels);
            return true;
        }
        public void Dispose() { }
    }

    private SkiaRenderPipeline CreatePipeline(IVideoFrameSource? source) =>
        new(_layoutEngine, new BackgroundFrameSourceResolver(source is null ? null : new FakeVideoProvider(source)));

    private static ProjectSnapshot CreateSnapshot(
        BackgroundFit fit = BackgroundFit.Contain,
        BackgroundPlaybackMode playback = BackgroundPlaybackMode.Loop)
    {
        Project project = Project.Create(
            "视频背景",
            Composition.Create(320, 180, FrameRate.Fps30, Background, outputDurationUs: 4_000_000),
            background: BackgroundSource.ForVideo("/tmp/背景.mp4", fit, playback));

        return ProjectSnapshot.FromProject(project);
    }

    /// <summary>假帧来源：任何时刻都给同一块纯色，并记下被问过的时间。</summary>
    private sealed class FakeVideoSource : IVideoFrameSource
    {
        private readonly byte[] _pixels;
        private readonly VideoFrame _frame;

        public FakeVideoSource(RgbaColor color, long durationUs, int width = 32, int height = 18)
        {
            DurationUs = durationUs;
            Width = width;
            Height = height;
            _pixels = new byte[width * 4 * height];

            for (int i = 0; i < _pixels.Length; i += 4)
            {
                // VideoFrame 是 BGRA：字节顺序与 RgbaColor 相反。
                _pixels[i] = color.Blue;
                _pixels[i + 1] = color.Green;
                _pixels[i + 2] = color.Red;
                _pixels[i + 3] = color.Alpha;
            }

            _frame = new VideoFrame(width, height, width * 4, _pixels);
        }

        public long DurationUs { get; }

        public double FrameRate => 30d;

        public int Width { get; }

        public int Height { get; }

        public string? LastError => null;

        public long LastRequestedTimeUs { get; private set; } = -1;

        public int CallCount { get; private set; }

        public bool TryGetFrame(long sourceTimeUs, out VideoFrame? frame)
        {
            LastRequestedTimeUs = sourceTimeUs;
            CallCount++;
            frame = _frame;

            return true;
        }

        public void Dispose()
        {
        }
    }

    [Fact]
    public void VideoFrame_StrideSmallerThanRowBytes_ThrowsArgumentOutOfRange()
    {
        byte[] buffer = new byte[4 * 4];
        Assert.Throws<ArgumentOutOfRangeException>(() => new VideoFrame(4, 2, 8, buffer));
    }

    [Fact]
    public async Task 过时的定位请求可在等待前一帧时取消()
    {
        using var entered = new ManualResetEventSlim();
        using var release = new ManualResetEventSlim();
        using var source = new VideoBackgroundFrameSource(new BlockingFrameSource(entered, release));
        var reading = Task.Run(() => source.GetFrame(0));
        try
        {
            Assert.True(entered.Wait(TimeSpan.FromSeconds(2)));
            using var queued = new CancellationTokenSource(TimeSpan.FromMilliseconds(100));
            var waiting = Task.Run(() => source.GetFrame(100_000, queued.Token));
            var error = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => waiting.WaitAsync(TimeSpan.FromSeconds(2)));
            Assert.Equal(queued.Token, error.CancellationToken);
            Assert.False(reading.IsCompleted);
        }
        finally { release.Set(); }
        Assert.NotNull(await reading);
    }

    private sealed class BlockingFrameSource(ManualResetEventSlim entered, ManualResetEventSlim release) : IVideoFrameSource
    {
        public long DurationUs => 1_000_000;
        public double FrameRate => 30d;
        public int Width => 1;
        public int Height => 1;
        public string? LastError => null;
        public bool TryGetFrame(long sourceTimeUs, out VideoFrame? result)
        {
            entered.Set();
            if (!release.Wait(TimeSpan.FromSeconds(5))) throw new TimeoutException();
            result = new VideoFrame(1, 1, 4, [0, 0, 0, 255]);
            return true;
        }
        public void Dispose() { }
    }

    [Fact]
    public void VideoBackgroundFrameSource_PaddedStride_CopiesExactRowsWithoutOutOfBounds()
    {
        const int width = 3;
        const int height = 2;
        const int stride = 20; // 大于 width * 4 = 12，每行含 8 字节尾部填充。
        byte[] pixels = new byte[stride * height];
        // 第 0 行写入蓝色 (B=200, G=10, R=20, A=255)，第 1 行写入绿色 (B=30, G=220, R=40, A=255)。
        for (int x = 0; x < width; x++)
        {
            pixels[x * 4] = 200; pixels[x * 4 + 1] = 10; pixels[x * 4 + 2] = 20; pixels[x * 4 + 3] = 255;
            pixels[stride + x * 4] = 30; pixels[stride + x * 4 + 1] = 220; pixels[stride + x * 4 + 2] = 40; pixels[stride + x * 4 + 3] = 255;
        }

        using var source = new VideoBackgroundFrameSource(new PaddedFrameSource(new VideoFrame(width, height, stride, pixels)));
        SkiaSharp.SKBitmap? bitmap = source.GetFrame(0);
        Assert.NotNull(bitmap);
        Assert.Equal(new SkiaSharp.SKColor(20, 10, 200, 255), bitmap.GetPixel(2, 0));
        Assert.Equal(new SkiaSharp.SKColor(40, 220, 30, 255), bitmap.GetPixel(2, 1));
    }

    [Fact]
    public void 重复借用稳定源帧只固定一次且不同管线各自持有快照()
    {
        byte[] pixels = [19, 83, 211, 1, 0xcc, 0xcc, 0xcc, 0xcc, 97, 8, 23, 0, 0xcc, 0xcc, 0xcc, 0xcc];
        var frame = new VideoFrame(1, 2, 8, pixels);
        using var source = new PaddedFrameSource(frame, stable: true);
        using var video = new VideoBackgroundFrameSource(source);
        using var first = new VideoBackgroundFrameSource.Snapshot();
        using var another = new VideoBackgroundFrameSource.Snapshot();
        var initial = video.GetFrameCore(0, 1, 2, first, default)!;
        Assert.True(initial.IsImmutable);
        Assert.Equal(SKAlphaType.Unpremul, initial.AlphaType);
        Assert.Equal(new byte[] { 19, 83, 211, 1, 97, 8, 23, 0 }, initial.Bytes);
        Assert.Same(initial, video.GetFrameCore(16_666, 1, 2, first, default));
        var held = video.GetFrameCore(16_666, 1, 2, another, default)!;
        Assert.NotSame(initial, held);
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();
        Assert.ThrowsAny<OperationCanceledException>(() => video.GetFrameCore(16_666, 1, 2, first, cancelled.Token));

        // The original borrowed array can be reused only behind a new frame identity.
        pixels[0] = 157;
        source.Frame = new VideoFrame(1, 2, 8, pixels);
        var next = video.GetFrameCore(40_000, 1, 2, first, default)!;
        Assert.NotSame(initial, next);
        Assert.Equal(IntPtr.Zero, initial.Handle);
        Assert.Equal(157, next.Bytes[0]);
        Assert.Equal(19, held.Bytes[0]);
    }

    [Fact]
    public void 普通解码器原地覆写同一个帧对象时不会命中稳定快照()
    {
        var frame = new VideoFrame(1, 1, 4, [0, 16, 32, 255]);
        using var video = new VideoBackgroundFrameSource(new PaddedFrameSource(frame));
        using var snapshot = new VideoBackgroundFrameSource.Snapshot();
        var original = video.GetFrameCore(0, 1, 1, snapshot, default)!;
        frame.Pixels[0] = 128;
        var next = video.GetFrameCore(50_000, 1, 1, snapshot, default)!;
        Assert.NotSame(original, next);
        Assert.Equal(frame.Pixels, next.Bytes);
    }

    private sealed class PaddedFrameSource(VideoFrame frame, bool stable = false) : IVideoFrameSource
    {
        public VideoFrame Frame { get; set; } = frame;
        public bool HasStableFrameIdentity => stable;
        public long DurationUs => 1_000_000;
        public double FrameRate => 30d;
        public int Width => Frame.Width;
        public int Height => Frame.Height;
        public string? LastError => null;
        public bool TryGetFrame(long sourceTimeUs, out VideoFrame? result) { result = Frame; return true; }
        public void Dispose() { }
    }

    /// <summary>假提供者：无论路径如何都给出同一个帧来源。</summary>
    private sealed class FakeVideoProvider : IVideoFrameProvider
    {
        private readonly IVideoFrameSource _source;

        public FakeVideoProvider(IVideoFrameSource source)
        {
            _source = source;
        }

        public IVideoFrameSource? Open(string path, out string? failureReason)
        {
            failureReason = null;

            return _source;
        }

        public void Dispose()
        {
        }
    }
}
