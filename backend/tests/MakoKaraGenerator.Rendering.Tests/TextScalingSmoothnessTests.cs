using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Text;
using SkiaSharp;
using Xunit.Abstractions;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TextScalingSmoothnessTests(ITestOutputHelper output)
{
    private static readonly TextLayoutOptions Options = new()
    {
        FamilyName = SkiaTextLayoutEngine.DefaultFamilyName,
        FontSizePx = 60,
    };

    [Theory]
    [InlineData("あ", SKPaintStyle.Fill, 0.08)]
    [InlineData("あ", SKPaintStyle.Stroke, 0.08)]
    [InlineData("朝", SKPaintStyle.Fill, 0.35)]
    [InlineData("朝", SKPaintStyle.Stroke, 0.35)]
    public void CentroidFollowsContinuousScaleAroundInkCenter(string text, SKPaintStyle style, double limit)
    {
        using var engine = new SkiaTextLayoutEngine();
        var line = engine.Shape(text, Options);
        Assert.False(line.HasMissingGlyphs);
        var bounds = line.InkBounds!.Value;
        const float pivot = 64;
        float x = pivot - (bounds.Left + bounds.Right) / 2;
        float y = pivot - (bounds.Top + bounds.Bottom) / 2;
        using var bitmap = new SKBitmap(128, 128);
        using var canvas = new SKCanvas(bitmap);
        var samples = new List<(float Scale, double X, double Y)>();
        for (int i = 0; i <= 60; i++)
        {
            float scale = 1 + i * 0.005f;
            canvas.Clear(SKColors.Transparent);
            canvas.Save();
            canvas.Scale(scale, scale, pivot, pivot);
            engine.DrawLine(canvas, line, Options, x, y, SKColors.White, style: style, strokeWidth: 3);
            canvas.Restore();
            var center = AlphaCentroid(bitmap);
            samples.Add((scale, center.X - pivot, center.Y - pivot));
        }

        // Fit the unscaled centroid. The pivot and scale of every frame are known.
        double scaleSquares = samples.Sum(p => (double)p.Scale * p.Scale);
        double offsetX = samples.Sum(p => p.Scale * p.X) / scaleSquares;
        double offsetY = samples.Sum(p => p.Scale * p.Y) / scaleSquares;
        double residual = samples.Max(p => Math.Sqrt(Math.Pow(p.X - p.Scale * offsetX, 2)
            + Math.Pow(p.Y - p.Scale * offsetY, 2)));
        output.WriteLine($"{text} {style}: maximum centroid residual = {residual:F5} px");
        Assert.True(residual < limit, $"Maximum centroid residual = {residual:F5} px");
    }

    private static (double X, double Y) AlphaCentroid(SKBitmap bitmap)
    {
        long mass = 0, momentX = 0, momentY = 0;
        var pixels = bitmap.Pixels;
        for (int y = 0; y < bitmap.Height; y++)
        for (int x = 0; x < bitmap.Width; x++)
        {
            byte alpha = pixels[y * bitmap.Width + x].Alpha;
            mass += alpha;
            momentX += x * alpha;
            momentY += y * alpha;
        }
        Assert.True(mass > 0);
        return (0.5 + (double)momentX / mass, 0.5 + (double)momentY / mass);
    }

    [Theory]
    [InlineData(SKBlendMode.SrcOver)]
    [InlineData(SKBlendMode.DstOut)]
    public void BlackAndWhiteHaveIdenticalEdgeCoverage(SKBlendMode blend)
    {
        using var engine = new SkiaTextLayoutEngine();
        var line = engine.Shape("あ朝", Options);
        byte[] Coverage(SKColor color)
        {
            using var bitmap = new SKBitmap(160, 96);
            using var canvas = new SKCanvas(bitmap);
            canvas.Clear(blend == SKBlendMode.DstOut ? SKColors.White : SKColors.Transparent);
            engine.DrawLine(canvas, line, Options, 8.25f, 70.5f, color, blendMode: blend);
            return bitmap.Pixels.Select(p => p.Alpha).ToArray();
        }
        var black = Coverage(SKColors.Black);
        Assert.Contains(black, alpha => alpha is > 0 and < 255);
        Assert.Equal(black, Coverage(SKColors.White));
    }

    [Theory]
    [InlineData("👩‍🚀")]
    [InlineData("夜 A 👩‍🚀 空")]
    public void ColorEmojiRetainsColorBetweenOutlineGlyphsAndSpaces(string text)
    {
        using var engine = new SkiaTextLayoutEngine();
        var line = engine.Shape(text, Options);
        Assert.False(line.HasMissingGlyphs);
        using var bitmap = new SKBitmap((int)Math.Ceiling(line.Width) + 24, 96);
        using var canvas = new SKCanvas(bitmap);
        canvas.Clear(SKColors.Transparent);
        engine.DrawLine(canvas, line, Options, 12, 72, SKColors.White);
        var pixels = bitmap.Pixels;
        foreach (var element in line.Elements)
        {
            int left = (int)Math.Ceiling(12 + element.X);
            int right = (int)Math.Floor(12 + element.XEnd);
            var interior = pixels.Where((_, i) => i % bitmap.Width >= left && i % bitmap.Width < right);
            if (element.Text == "👩‍🚀")
                Assert.Contains(interior, p => p.Alpha > 128 && Math.Max(p.Red, p.Green) - p.Blue > 32);
            else if (element.Text == " ")
                Assert.All(interior, p => Assert.Equal(0, p.Alpha));
            else
                Assert.Contains(interior, p => p == SKColors.White);
        }
    }

    [Theory]
    [InlineData((byte)255)]
    [InlineData((byte)128)]
    public void OverlappingEmojiAndOutlinesKeepGlyphOrder(byte alpha)
    {
        using var engine = new SkiaTextLayoutEngine();
        var options = Options with { LetterSpacingPx = -40 };
        var line = engine.Shape("夜👩‍🚀空", options);
        var color = SKColors.White.WithAlpha(alpha);
        byte[] Pixels(params int[] order)
        {
            using var bitmap = new SKBitmap(160, 96);
            using var canvas = new SKCanvas(bitmap);
            canvas.Clear(SKColors.Transparent);
            if (order.Length == 0)
                engine.DrawLine(canvas, line, options, 12, 72, color);
            foreach (int i in order)
                engine.DrawLine(canvas, line, options, 12, 72, color, drawUnitIndices: [i]);
            return bitmap.Bytes;
        }
        var expected = Pixels(0, 1, 2);
        Assert.False(expected.AsSpan().SequenceEqual(Pixels(0, 2, 1)));
        Assert.False(expected.AsSpan().SequenceEqual(Pixels(1, 0, 2)));
        Assert.Equal(expected, Pixels());
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void HorizontalGradientsUseCanvasCoordinates(bool perUnit)
    {
        using var engine = new SkiaTextLayoutEngine();
        var line = engine.Shape("朝朝", Options);
        const int x = 32;
        using var bitmap = new SKBitmap(180, 96);
        using var canvas = new SKCanvas(bitmap);
        canvas.Clear(SKColors.Transparent);
        using var forward = SKShader.CreateLinearGradient(new(x, 0), new(x + line.Width, 0),
            [SKColors.Red, SKColors.Blue], SKShaderTileMode.Clamp);
        using var reverse = SKShader.CreateLinearGradient(new(x, 0), new(x + line.Width, 0),
            [SKColors.Blue, SKColors.Red], SKShaderTileMode.Clamp);
        engine.DrawLine(canvas, line, Options, x, 72, SKColors.White, shader: forward,
            unitShader: perUnit ? unit => unit.Utf16Start == 0 ? forward : reverse : null);
        var pixels = bitmap.Pixels;
        foreach (var unit in line.DrawUnits)
        {
            var solid = pixels.Select((color, i) => (color, x: i % bitmap.Width))
                .Where(p => p.color.Alpha == 255 && p.x >= x + unit.X && p.x < x + unit.X + unit.Advance).ToArray();
            Assert.NotEmpty(solid);
            foreach (var p in solid)
            {
                double t = (p.x + 0.5 - x) / line.Width;
                if (perUnit && unit.Utf16Start != 0) t = 1 - t;
                Assert.InRange(Math.Abs(p.color.Blue - t * 255), 0, 1.5);
                Assert.InRange(Math.Abs(p.color.Red - (1 - t) * 255), 0, 1.5);
            }
        }
    }

    [Fact]
    public void OverlappingOutlinesCompositeTranslucentFillOnce()
    {
        using var engine = new SkiaTextLayoutEngine();
        var line = engine.Shape("朝", Options);
        using var bitmap = new SKBitmap(96, 96);
        using var canvas = new SKCanvas(bitmap);
        canvas.Clear(SKColors.Transparent);
        engine.DrawLine(canvas, line, Options, 12, 72, SKColors.White.WithAlpha(128), drawUnitIndices: [0, 0]);
        Assert.Equal(128, bitmap.Pixels.Max(p => p.Alpha));
    }

    [Fact]
    public void TouchingBlocksAtSubpixelOffsetHaveNoSeam()
    {
        using var engine = new SkiaTextLayoutEngine();
        var options = Options with { FontSizePx = 50 };
        var line = engine.Shape("██", options);
        Assert.Equal(2, line.Elements.Count);
        using var bitmap = new SKBitmap(200, 100);
        using var canvas = new SKCanvas(bitmap);
        canvas.Clear(SKColors.Transparent);
        const float originX = 20.5f;
        const float baselineY = 70f;
        engine.DrawLine(canvas, line, options, originX, baselineY, SKColors.White);
        int row = (int)(baselineY + (line.InkBounds!.Value.Top + line.InkBounds.Value.Bottom) / 2f);
        int seamX = (int)Math.Floor(originX + line.Elements[0].Advance);
        for (int x = seamX - 2; x <= seamX + 2; x++)
            Assert.Equal(255, bitmap.GetPixel(x, row).Alpha);
    }

    [Fact]
    public void FontEntryReleasesEvictedAndRemainingGlyphPaths()
    {
        using var entry = new SkiaTextLayoutEngine.FontEntry(SKTypeface.FromFamilyName(Options.FamilyName), 60);
        Assert.True(entry.SupportsVectorPaths);
        ushort[] ids = Enumerable.Range(0x4E00, 1400).Select(c => entry.Font.GetGlyph(c))
            .Where(id => id != 0).Distinct().Take(1025).ToArray();
        Assert.Equal(1025, ids.Length);
        var paths = new List<SKPath>();
        foreach (ushort id in ids.Take(1024))
        {
            Assert.True(entry.TryGetGlyphPath(id, out var path));
            Assert.NotNull(path);
            paths.Add(path);
        }
        ushort oldestId = ids[0];
        var oldest = paths[0];
        Assert.True(entry.TryGetGlyphPath(oldestId, out var hit));
        Assert.Same(oldest, hit);
        Assert.NotEqual(IntPtr.Zero, oldest.Handle);

        // Even a hit on the oldest entry does not change FIFO eviction order.
        Assert.True(entry.TryGetGlyphPath(ids[^1], out var newest));
        Assert.NotNull(newest);
        paths.Add(newest);
        Assert.Equal(IntPtr.Zero, oldest.Handle);
        Assert.All(paths.Skip(1), path => Assert.NotEqual(IntPtr.Zero, path.Handle));
        Assert.True(entry.TryGetGlyphPath(oldestId, out var recreated));
        Assert.NotNull(recreated);
        Assert.NotEqual(IntPtr.Zero, recreated.Handle);
        Assert.True(entry.TryGetGlyphPath(oldestId, out var reused));
        Assert.Same(recreated, reused);
        entry.Dispose();
        Assert.Equal(IntPtr.Zero, recreated.Handle);
        Assert.All(paths, path => Assert.Equal(IntPtr.Zero, path.Handle));
    }
}
