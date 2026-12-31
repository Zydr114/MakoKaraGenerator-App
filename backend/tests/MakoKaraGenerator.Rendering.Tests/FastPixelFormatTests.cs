using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class FastPixelFormatTests
{
    private static ProjectSnapshot CreateSampleSnapshot()
    {
        LyricsDocument lyrics = LyricsDocument.Create(
        [
            LyricLine.Create(
                "line-1",
                "光影流动",
                new TimeRange(0, 2_000_000),
                TimingStatus.Edited,
                [
                    LyricToken.Create("e1", "光影", new TimeRange(0, 1_000_000), TimingStatus.Edited),
                    LyricToken.Create("e2", "流动", new TimeRange(1_000_000, 2_000_000), TimingStatus.Edited),
                ]),
        ]);
        Project project = Project.Create(
            "nv12-check",
            Composition.Create(320, 180, FrameRate.Fps30, RgbaColor.Parse("#183456"), outputDurationUs: 2_000_000),
            lyrics);
        return ProjectSnapshot.FromProject(project);
    }

    [Fact]
    public void CPU路径NV12输出与BGRA转换一致()
    {
        ProjectSnapshot snapshot = CreateSampleSnapshot();
        using var device = new CpuSkiaRenderDevice();
        using var pipeline = new SkiaRenderPipeline(new SkiaTextLayoutEngine(), null, null, null, ownsLayoutEngine: true, device, ownsDevice: false);

        using RenderFrame bgra = pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 900_000,
            Quality = RenderQuality.Final,
            OutputFormat = PixelFormat.Bgra8888Premultiplied,
        });
        using RenderFrame nv12 = pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 900_000,
            Quality = RenderQuality.Final,
            OutputFormat = PixelFormat.Nv12,
        });

        Assert.Equal(PixelFormat.Nv12, nv12.Format);
        Assert.Equal(320 * 180 * 3 / 2, nv12.Pixels.Length);
        AssertNv12MatchesBgra(bgra.Pixels, nv12.Pixels, 320, 180, maxTolerance: 0);
    }

    [Theory]
    [InlineData(2)]
    [InlineData(14)]
    [InlineData(16)]
    [InlineData(18)]
    [InlineData(30)]
    [InlineData(32)]
    [InlineData(1920)]
    public void NV12向量块和标量尾部均逐字节匹配BT601整数公式(int width)
    {
        const int height = 12;
        byte[] source = new byte[width * height * 4];
        new Random(512).NextBytes(source);
        // 饱和原色与黑白端点同时覆盖通道顺序和 UV 的符号边界。
        for (int x = 0; x < width; x++)
        {
            for (int i = 0; i < 3; i++)
            {
                byte value = ((x / 2) & (1 << i)) != 0 ? byte.MaxValue : (byte)0;
                source[x * 4 + i] = source[(width + x) * 4 + i] = value;
            }
        }
        byte[] destination = new byte[width * height * 3 / 2 + 1];
        destination[^1] = 79;
        BgraToNv12Converter.Convert(source, destination, width, height);
        AssertNv12MatchesBgra(source, destination, width, height, maxTolerance: 0);
        Assert.Equal(79, destination[^1]);
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task Vulkan导出两次提交交错读回仍与同步输出逐字节一致()
    {
        var snapshot = CreateSampleSnapshot();
        using var device = VulkanSkiaRenderDevice.Create();
        using var pipeline = new SkiaRenderPipeline(new SkiaTextLayoutEngine(), null, null, null,
            ownsLayoutEngine: true, device, ownsDevice: false);
        using var readback = device.TryCreateNv12Readback(RenderTarget.FromComposition(snapshot.Composition));
        if (readback is null) return; // 无可缓存的主机可见内存时仅支持同步回退。
        var first = RenderRequest.At(snapshot, 300_000) with { OutputFormat = PixelFormat.Nv12 };
        var second = first with { TimeUs = 1_600_000 };
        using var referenceA = pipeline.Render(first);
        using var referenceB = pipeline.Render(second);
        Assert.False(referenceA.Pixels.SequenceEqual(referenceB.Pixels));
        long copies = VulkanNv12Readback.CompletedCopies;
        TaskCompletionSource submitted = new(TaskCreationOptions.RunContinuationsAsynchronously);
        using ManualResetEventSlim release = new();
        var pending = Task.Run(() => readback.Render(pipeline, first, device.SynchronizationRoot, () =>
        {
            submitted.SetResult();
            if (!release.Wait(TimeSpan.FromSeconds(10))) throw new TimeoutException();
        }));
        try
        {
            await submitted.Task.WaitAsync(TimeSpan.FromSeconds(10));
            for (int i = 0; i < 4; i++)
            {
                using var frame = readback.Render(pipeline, second, device.SynchronizationRoot, static () => { });
                Assert.Equal(second.TimeUs, frame.TimeUs);
                Assert.True(referenceB.Pixels.SequenceEqual(frame.Pixels));
            }
        }
        finally { release.Set(); }
        using var result = await pending;
        Assert.True(referenceA.Pixels.SequenceEqual(result.Pixels));
        Assert.True(VulkanNv12Readback.CompletedCopies >= copies + 5);

        using CancellationTokenSource cancellation = new();
        Assert.ThrowsAny<OperationCanceledException>(() => readback.Render(pipeline,
            second with { CancellationToken = cancellation.Token }, device.SynchronizationRoot, cancellation.Cancel));
        Assert.Throws<InvalidOperationException>(() => readback.Render(pipeline,
            first, device.SynchronizationRoot, () => throw new InvalidOperationException()));
        using var next = readback.Render(pipeline, first, device.SynchronizationRoot, static () => { });
        Assert.True(referenceA.Pixels.SequenceEqual(next.Pixels));
        bool submittedThroughPipeline = false;
        using var integrated = pipeline.RenderExport(second, () => submittedThroughPipeline = true);
        Assert.Equal(Environment.GetEnvironmentVariable("MAKO_EXPORT_DISABLE_ASYNC_READBACK") != "1", submittedThroughPipeline);
        Assert.True(referenceB.Pixels.SequenceEqual(integrated.Pixels));
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public void Vulkan路径NV12与StraightAlpha输出与BGRA基准一致()
    {
        ProjectSnapshot snapshot = CreateSampleSnapshot();
        using var device = VulkanSkiaRenderDevice.Create();
        using var pipeline = new SkiaRenderPipeline(new SkiaTextLayoutEngine(), null, null, null, ownsLayoutEngine: true, device, ownsDevice: false);

        Assert.True(((IFastPixelFormatSupport)pipeline).SupportsNv12Output);
        Assert.True(((IFastPixelFormatSupport)pipeline).SupportsStraightBgraOutput);

        using RenderFrame bgraOpaque = pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 900_000,
            Quality = RenderQuality.Final,
            OutputFormat = PixelFormat.Bgra8888Premultiplied,
        });
        using RenderFrame nv12Opaque = pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 900_000,
            Quality = RenderQuality.Final,
            OutputFormat = PixelFormat.Nv12,
        });

        Assert.Equal(PixelFormat.Nv12, nv12Opaque.Format);
        Assert.Equal(320 * 180 * 3 / 2, nv12Opaque.Pixels.Length);
        AssertNv12MatchesBgra(bgraOpaque.Pixels, nv12Opaque.Pixels, 320, 180, maxTolerance: 3);

        using RenderFrame bgraPremul = pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 900_000,
            Quality = RenderQuality.Final,
            TransparentBackground = true,
            OutputFormat = PixelFormat.Bgra8888Premultiplied,
        });
        using RenderFrame bgraStraight = pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 900_000,
            Quality = RenderQuality.Final,
            TransparentBackground = true,
            OutputFormat = PixelFormat.Bgra8888Straight,
        });

        Assert.Equal(PixelFormat.Bgra8888Straight, bgraStraight.Format);
        ReadOnlySpan<byte> premul = bgraPremul.Pixels;
        ReadOnlySpan<byte> straight = bgraStraight.Pixels;
        int nonZeroAlpha = 0;
        for (int i = 0; i < premul.Length; i += 4)
        {
            byte a = premul[i + 3];
            Assert.Equal(a, straight[i + 3]);
            if (a == 0)
            {
                Assert.Equal(0, straight[i]);
                Assert.Equal(0, straight[i + 1]);
                Assert.Equal(0, straight[i + 2]);
            }
            else
            {
                nonZeroAlpha++;
                for (int c = 0; c < 3; c++)
                {
                    int expected = Math.Min(255, (premul[i + c] * 255 + (a >> 1)) / a);
                    int diff = Math.Abs(straight[i + c] - expected);
                    Assert.True(diff <= 3, $"pixel {i / 4} ch {c}: straight={straight[i + c]}, expected={expected}, a={a}");
                }
            }
        }
        Assert.True(nonZeroAlpha > 100, "透明画布应包含渲染出的歌词像素。");
    }

    private static void AssertNv12MatchesBgra(ReadOnlySpan<byte> bgra, ReadOnlySpan<byte> nv12, int width, int height, int maxTolerance)
    {
        int ySize = width * height;
        int stride = width * 4;
        for (int y = 0; y < height; y++)
        {
            for (int x = 0; x < width; x++)
            {
                int i = y * stride + x * 4;
                int b = bgra[i], g = bgra[i + 1], r = bgra[i + 2];
                int expectedY = ((66 * r + 129 * g + 25 * b + 128) >> 8) + 16;
                int actualY = nv12[y * width + x];
                Assert.True(Math.Abs(actualY - expectedY) <= maxTolerance,
                    $"Y({x},{y}): actual={actualY}, expected={expectedY}");
            }
        }
        for (int y = 0; y < height; y += 2)
        {
            for (int x = 0; x < width; x += 2)
            {
                int i00 = y * stride + x * 4;
                int i01 = i00 + 4;
                int i10 = i00 + stride;
                int i11 = i10 + 4;
                int b = (bgra[i00] + bgra[i01] + bgra[i10] + bgra[i11] + 2) >> 2;
                int g = (bgra[i00 + 1] + bgra[i01 + 1] + bgra[i10 + 1] + bgra[i11 + 1] + 2) >> 2;
                int r = (bgra[i00 + 2] + bgra[i01 + 2] + bgra[i10 + 2] + bgra[i11 + 2] + 2) >> 2;
                int expectedU = Math.Clamp(((-38 * r - 74 * g + 112 * b + 128) >> 8) + 128, 0, 255);
                int expectedV = Math.Clamp(((112 * r - 94 * g - 18 * b + 128) >> 8) + 128, 0, 255);
                int uvIdx = ySize + (y / 2) * width + x;
                Assert.True(Math.Abs(nv12[uvIdx] - expectedU) <= maxTolerance,
                    $"U({x},{y}): actual={nv12[uvIdx]}, expected={expectedU}");
                Assert.True(Math.Abs(nv12[uvIdx + 1] - expectedV) <= maxTolerance,
                    $"V({x},{y}): actual={nv12[uvIdx + 1]}, expected={expectedV}");
            }
        }
    }
}
