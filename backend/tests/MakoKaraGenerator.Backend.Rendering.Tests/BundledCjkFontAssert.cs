using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Rendering.Tests;

internal static class BundledCjkFontAssert
{
    internal static void AssertCoverage(string shapeSample = "歌詞")
    {
        byte[] bytes = PackageFontFixture.FontBytes();
        using SKData data = SKData.CreateCopy(bytes);
        using SKTypeface typeface = SKTypeface.FromData(data);
        Assert.NotNull(typeface);
        Assert.Equal(PackageFontFixture.Family, typeface.FamilyName);
        using SKStreamAsset stream = typeface.OpenStream();
        Assert.NotNull(stream);
        Assert.True(stream.Length > 0);
        Assert.NotEqual(0, typeface.GetGlyph('歌'));
        Assert.NotEqual(0, typeface.GetGlyph('詞'));
        using SkiaTextLayoutEngine engine = new([bytes]);
        var shape = engine.Shape(shapeSample, new() { FamilyName = PackageFontFixture.Family, FontSizePx = 32 });
        Assert.NotEmpty(shape.Elements);
        Assert.All(shape.Elements, element =>
        {
            Assert.False(element.HasMissingGlyph);
            Assert.False(element.IsFallback);
            Assert.Equal(PackageFontFixture.Family, element.FamilyName);
        });
    }
}
