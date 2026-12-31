using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class WipeClipTests
{
    [Theory]
    [InlineData(false, false, true)]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    public void AdjacentFeatherExtensionsRequireUnbrokenDeviceCoverage(bool gap, bool rotate, bool full)
    {
        using var bitmap = new SKBitmap(72, 48);
        using var canvas = new SKCanvas(bitmap);
        canvas.Clear(SKColors.Transparent);
        canvas.ClipRect(new(2, 2, 70, 46));
        canvas.Translate(12.25f, 9.75f);
        canvas.Scale(1.25f, 0.75f);
        if (rotate) canvas.RotateDegrees(11);
        using var wipe = new SkiaWipeRenderer.WipePartition(new SKPath());
        wipe.AddSung(new(5.5f, -40, 19.75f, 80));
        wipe.AddSung(new(-30, -40, 5.5f, 80));
        wipe.AddSung(new(gap ? 23 : 19.75f, -40, 80, 80));
        Assert.Equal(full, wipe.CoversClip(canvas.TotalMatrix, canvas.DeviceClipBounds));
        using var path = new SKPath(wipe.Sung);
        path.Transform(canvas.TotalMatrix);
        using var clip = new SKRegion(canvas.DeviceClipBounds);
        using var expected = new SKRegion();
        expected.SetPath(path, clip);
        new SkiaWipeRenderer(() => true).DrawWiped(canvas, wipe, () => true, null, sung =>
            canvas.DrawColor(sung ? SKColors.Blue : SKColors.Red, SKBlendMode.Plus));
        for (int y = 0; y < bitmap.Height; y++)
        for (int x = 0; x < bitmap.Width; x++)
            Assert.Equal(!clip.Contains(x, y) ? SKColor.Empty :
                expected.Contains(x, y) ? SKColors.Blue : SKColors.Red, bitmap.GetPixel(x, y));
    }

    [Fact]
    public void VulkanHardWipeSharesOneDeviceMaskUnderTransform()
    {
        using var bitmap = new SKBitmap(64, 32);
        using var canvas = new SKCanvas(bitmap);
        canvas.Clear(SKColors.Transparent);
        canvas.Translate(12.25f, 5.75f);
        canvas.RotateDegrees(13);
        using var wipe = new SkiaWipeRenderer.WipePartition(new SKPath());
        wipe.Sung.AddRect(new(-50, -50, 11.5f, 50));
        wipe.Sung.AddRect(new(22, -50, 31.75f, 50));
        using var path = new SKPath(wipe.Sung);
        path.Transform(canvas.TotalMatrix);
        using var clip = new SKRegion(canvas.DeviceClipBounds);
        using var expected = new SKRegion();
        expected.SetPath(path, clip);
        int selections = 0;
        var renderer = new SkiaWipeRenderer(() => { selections++; return true; });
        renderer.DrawWiped(canvas, wipe, () => true, null, sung =>
            canvas.DrawColor(sung ? SKColors.Blue : SKColors.Red, SKBlendMode.Plus));
        Assert.Equal(1, selections);
        for (int y = 0; y < bitmap.Height; y++)
        for (int x = 0; x < bitmap.Width; x++)
            Assert.Equal(expected.Contains(x, y) ? SKColors.Blue : SKColors.Red, bitmap.GetPixel(x, y));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void HardWipeSkipsClippedAndUnrequestedPasses(bool vulkan)
    {
        using var bitmap = new SKBitmap(32, 16);
        using var canvas = new SKCanvas(bitmap);
        using var wipe = new SkiaWipeRenderer.WipePartition(new SKPath());
        wipe.Sung.AddRect(new(-1, -1, 33, 17));
        var renderer = new SkiaWipeRenderer(() => vulkan);
        var calls = new List<bool>();
        renderer.DrawWiped(canvas, wipe, () => true, null, calls.Add);
        Assert.Equal([true], calls);
        calls.Clear();
        var unsung = new CapturePaint(GraphInputSource.TargetColor,
            new(false, false, false, false, SceneCaptureRegion.Fill), null, RequestedSungPass: false);
        renderer.DrawWiped(canvas, wipe, () => true, unsung, calls.Add);
        Assert.Empty(calls);
        Assert.Equal(new SKRectI(0, 0, 32, 16), canvas.DeviceClipBounds);
    }
}
