using System.Runtime.InteropServices;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;
using Xunit;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class VulkanRenderDeviceSmokeTests
{
    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public void ZeroCopyCancellationBeforeCopyDrainsStagingDrawsAndKeepsDevicesUsable()
    {
        Skip.If(!GpuSmoke.Enabled, GpuSmoke.Reason);
        Skip.IfNot(OperatingSystem.IsLinux(), "DMA-BUF requires Linux.");
        using var temp = new MakoKaraGenerator.TestSupport.TemporaryDirectory();
        var path = temp.FilePath("cancelled.mp4");
        using var first = VulkanSkiaRenderDevice.Create();
        using var second = VulkanSkiaRenderDevice.Create();
        using var encoder = VulkanGpuZeroCopyEncoder.TryCreateMulti([first, second],
            new(path, 1920, 1080, 30, 1, 20, null, null));
        Skip.If(encoder is null, "Vulkan DMA-BUF and VAAPI are required.");

        uint slot = encoder!.AcquireLaneSlot(0);
        encoder.GetPackedNv12Surface(0).Canvas.Clear(SKColors.Blue);
        encoder.GetPackedNv12Surface(1).Canvas.Clear(SKColors.Red);
        // 第一通道会执行 Submit(false)，但复制入口已取消，不会产生保护本次绘制的 fence。
        // 另一通道还留有未提交的 Skia 绘制。两种情况下底层图像都必须活到绘制结束。
        encoder.Cancel();
        Assert.Throws<OperationCanceledException>(() => encoder.FlushAndCopyLaneSlot(0, slot));
        encoder.ReleaseLaneSlot(0, slot);
        encoder.Dispose();
        encoder.Dispose();
        Assert.False(File.Exists(path));
        foreach (var device in new[] { first, second })
        {
            using var surface = device.CreateSurface(new SKImageInfo(32, 32, SKColorType.Bgra8888, SKAlphaType.Premul));
            surface.Canvas.Clear(SKColors.Green);
            device.FlushAndSubmit(surface);
            using var image = surface.Snapshot();
            using var pixels = SKBitmap.FromImage(image);
            Assert.Equal(SKColors.Green, pixels.GetPixel(0, 0));
        }
    }

    [SkippableFact]
    public void VulkanDeviceCreatesSurfaceFlushesAndReadsPixelsWhenEnabled()
    {
        // GPU smoke is opt-in because the normal rendering test suite must remain
        // runnable on hosts without a Vulkan loader or graphics queue.
        Skip.If(!GpuSmoke.Enabled, GpuSmoke.Reason);

        using var device = SkiaRenderDeviceFactory.Create(new(SkiaRenderBackend.Vulkan));
        Assert.Equal("vulkan", device.Info.Backend);

        var imageInfo = new SKImageInfo(64, 64, SKColorType.Bgra8888, SKAlphaType.Premul);
        using var surface = device.CreateSurface(imageInfo);
        surface.Canvas.Clear(SKColors.Red);
        using (var paint = new SKPaint { Color = SKColors.Blue, IsAntialias = true })
            surface.Canvas.DrawCircle(32, 32, 12, paint);

        device.FlushAndSubmit(surface);

        byte[] pixels = new byte[imageInfo.BytesSize];
        GCHandle handle = GCHandle.Alloc(pixels, GCHandleType.Pinned);
        try
        {
            Assert.True(device.ReadPixels(surface, imageInfo, handle.AddrOfPinnedObject(), imageInfo.RowBytes));
        }
        finally
        {
            handle.Free();
        }

        Assert.Equal((byte)0, pixels[0]);
        Assert.Equal((byte)0, pixels[1]);
        Assert.Equal((byte)255, pixels[2]);
        Assert.Equal((byte)255, pixels[3]);

        int center = (32 * imageInfo.Width + 32) * 4;
        Assert.Equal((byte)255, pixels[center]);
        Assert.Equal((byte)0, pixels[center + 1]);
        Assert.Equal((byte)0, pixels[center + 2]);
        Assert.Equal((byte)255, pixels[center + 3]);
    }
}
