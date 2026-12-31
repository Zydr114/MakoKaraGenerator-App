using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Export.Tests;

public sealed class ExportPreviewSamplerTests
{
    [Fact]
    public async Task 多帧在途时只预约一次读回并在返回后重新计时()
    {
        List<int> delivered = [];
        var sampler = new ExportPreviewSampler(sample => delivered.Add(sample.FrameIndex));
        Assert.True(sampler.TryReserveReadback(0, TimeSpan.Zero));
        for (int i = 1; i < 8; i++)
            Assert.False(sampler.TryReserveReadback(i, TimeSpan.FromMilliseconds(i * 100)));
        using var frame = CreateFrame(PixelFormat.Bgra8888Premultiplied, new byte[16]);
        sampler.CompleteReadback(frame, 0, TimeSpan.FromMilliseconds(700));
        Assert.False(sampler.TryReserveReadback(8, TimeSpan.FromMilliseconds(1049)));
        Assert.True(sampler.TryReserveReadback(9, TimeSpan.FromMilliseconds(1050)));
        sampler.CompleteReadback(null, 8, TimeSpan.FromMilliseconds(1100));
        Assert.False(sampler.TryReserveReadback(10, TimeSpan.FromMilliseconds(1100)));
        sampler.CompleteReadback(null, 9, TimeSpan.FromMilliseconds(1100));
        Assert.True(sampler.TryReserveReadback(11, TimeSpan.FromMilliseconds(1100)));
        await sampler.FinishAsync();
        Assert.Equal([0], delivered);
        Assert.Equal(0, sampler.LastDelivered?.FrameIndex);
    }

    [Theory]
    [InlineData(PixelFormat.Bgra8888Premultiplied)]
    [InlineData(PixelFormat.Bgra8888Straight)]
    [InlineData(PixelFormat.Nv12)]
    public async Task 后台转换不借用编码器的帧并交付原采样时刻的预乘像素(PixelFormat format)
    {
        byte[]? delivered = null;
        var sampler = new ExportPreviewSampler(sample => delivered = sample.BgraPixels.ToArray());
        byte[] input = format == PixelFormat.Nv12 ? [16, 235, 16, 235, 128, 128]
            : [0, 20, 40, 128, 70, 50, 30, 0, 255, 150, 50, 255, 160, 80, 40, 64];
        byte[] expected = format switch
        {
            PixelFormat.Nv12 => [0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 255, 255, 255, 255, 255],
            PixelFormat.Bgra8888Straight => [0, 10, 20, 128, 0, 0, 0, 0, 255, 150, 50, 255, 40, 20, 10, 64],
            _ => [.. input],
        };
        using (var frame = CreateFrame(format, input))
            sampler.Sample(frame, 12, TimeSpan.Zero);
        Array.Clear(input);
        await sampler.FinishAsync();
        Assert.Equal(expected, delivered);
        Assert.Equal(new ExportPreviewSampler.PreviewPosition(1, 12, 400_000), sampler.LastDelivered);
    }

    private static RenderFrame CreateFrame(PixelFormat format, byte[] pixels) =>
        new(pixels, RenderTarget.FromComposition(Composition.Create(2, 2, FrameRate.Fps30)), format, 400_000);
}
