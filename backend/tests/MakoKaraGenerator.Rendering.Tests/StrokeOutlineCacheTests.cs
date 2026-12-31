using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class StrokeOutlineCacheTests
{
    [Fact]
    public void RasterKeepsItsNativeStroke()
    {
        using var target = new SKBitmap(160, 100);
        using var canvas = new SKCanvas(target);
        using var source = GlyphPath();
        using var cache = new StrokeOutlineCache();
        using var paint = new SKPaint { IsAntialias = true, StrokeWidth = 6, Style = SKPaintStyle.Stroke };
        canvas.Translate(20, 80);
        cache.Draw(canvas, paint, source, source);
        Assert.Equal(0, cache.Count);
        Assert.Equal(SKPaintStyle.Stroke, paint.Style);
        Assert.Contains(target.Pixels, p => p.Alpha > 0);
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public void StrokeAndCachedOutlineGiveTheSameLinearPixels()
    {
        using var device = VulkanSkiaRenderDevice.Create();
        var info = SkiaColorSpaces.LinearColor(300, 155);
        using var cache = new StrokeOutlineCache();
        using var source = GlyphPath();
        using var shader = SKShader.CreateLinearGradient(new SKPoint(12, 23), new SKPoint(95, 98),
            [SKColors.Pink, SKColors.Indigo.WithAlpha(115)], SKShaderTileMode.Clamp);
        using var paint = new SKPaint { IsAntialias = true, Style = SKPaintStyle.Stroke };
        foreach (float scale in new[] { .5f, 2f / 3, 1, 1.25f })
        foreach (var join in new[] { SKStrokeJoin.Round, SKStrokeJoin.Bevel, SKStrokeJoin.Miter })
        foreach (float width in new[] { 3.125f, 7f })
        {
            paint.StrokeWidth = width;
            paint.StrokeJoin = join;
            var baseline = Draw(false, scale);
            int count = cache.Count;
            var result = Draw(true, scale);
            Assert.Equal(count + 2, cache.Count);
            Assert.True(baseline.AsSpan().SequenceEqual(result), $"Miss {scale} {join} {width}");
            Assert.True(baseline.AsSpan().SequenceEqual(Draw(true, scale)), $"Hit {scale} {join} {width}");
            Assert.Equal(count + 2, cache.Count);
        }

        byte[] Draw(bool useCache, float scale)
        {
            using var surface = device.CreateSurface(info);
            var canvas = surface.Canvas;
            canvas.Clear(SKColors.Transparent);
            canvas.Translate(.44f, 1.6f);
            canvas.Scale(scale);
            paint.Shader = null;
            canvas.Save();
            canvas.Translate(12.7f, 83.5f);
            if (useCache) cache.Draw(canvas, paint, source, source);
            else canvas.DrawPath(source, paint);
            canvas.Restore();

            paint.Shader = shader;
            using var translated = new SKPath();
            translated.AddPath(source, 120.33f, 87.62f);
            if (useCache) cache.Draw(canvas, paint, translated, source, 120.33f, 87.62f);
            else canvas.DrawPath(translated, paint);
            Assert.Equal(SKPaintStyle.Stroke, paint.Style);
            using var output = new SKBitmap(info);
            Assert.True(surface.ReadPixels(info, output.GetPixels(), output.RowBytes, 0, 0));
            return output.Bytes;
        }
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public void VulkanBypassesUnsupportedStrokesAndBoundsBothEntryAndPointCounts()
    {
        using var device = VulkanSkiaRenderDevice.Create();
        using var surface = device.CreateSurface(SkiaColorSpaces.LinearColor(160, 100));
        using var cache = new StrokeOutlineCache();
        using var source = GlyphPath();
        using var paint = new SKPaint { Style = SKPaintStyle.Stroke, StrokeWidth = 6, IsAntialias = false };
        var canvas = surface.Canvas;
        canvas.Translate(0, 80);
        cache.Draw(canvas, paint, source, source);
        paint.IsAntialias = true;
        paint.StrokeWidth = .5f;
        cache.Draw(canvas, paint, source, source);
        paint.StrokeWidth = 6;
        canvas.Save();
        canvas.RotateDegrees(15);
        cache.Draw(canvas, paint, source, source);
        canvas.Restore();
        Assert.Equal(0, cache.Count);

        for (int i = 0; i < StrokeOutlineCache.Capacity + 10; i++)
        {
            paint.StrokeWidth = 2 + i * .015625f;
            cache.Draw(canvas, paint, source, source);
            Assert.InRange(cache.Count, 1, StrokeOutlineCache.Capacity);
            Assert.InRange(cache.Points, 1, StrokeOutlineCache.PointBudget);
        }
        cache.Dispose();
        Assert.Equal(0, cache.Count);
        Assert.Equal(0, cache.Points);
    }

    private static SKPath GlyphPath()
    {
        using var face = SKTypeface.FromFamilyName(SkiaTextLayoutEngine.DefaultFamilyName);
        using var font = new SKFont(face, 64);
        using var glyph = font.GetGlyphPath(font.GetGlyph('B'));
        var path = new SKPath();
        path.AddPath(glyph);
        path.AddPath(glyph, 50.25f, 1.4f);
        return path;
    }
}
