using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class ClusterFontTests
{
    private static string Monospace => OperatingSystem.IsWindows() ? "Consolas" : "DejaVu Sans Mono";

    [Theory]
    [InlineData("i", 1)]
    [InlineData("ffi", 3)]
    public void 宽字形与拆开的连字保持静态字位并居中(string text, int glyphCount)
    {
        using var geometry = new SkiaSceneGeometry();
        TextLayoutOptions options = new() { FamilyName = TestFonts.LigatureFfi, FontSizePx = 72, LetterSpacingPx = 2 };
        var line = geometry.GetLayout("A" + text + "Z", options);
        Assert.Equal(3, line.DrawUnits.Length);
        var source = line.DrawUnits[1];
        var drawing = geometry.ResolveClusterFont(line, 1, options, Monospace);
        var expected = geometry.GetLayout(text, options with { FamilyName = Monospace, LetterSpacingPx = 0 });
        Assert.Equal(expected.DrawUnits[0].FamilyName, drawing.Unit.FamilyName);
        Assert.Equal(glyphCount, drawing.Unit.Glyphs.Length);
        Assert.Equal(source, drawing.Unit with { FamilyName = source.FamilyName, Glyphs = source.Glyphs });
        Assert.Equal(options.FontSizePx, drawing.Options.FontSizePx);
        Assert.True(expected.Width > source.Advance);
        float dx = source.X + (source.Advance - expected.Width) / 2;
        foreach (var (actual, original) in drawing.Unit.Glyphs.Zip(expected.DrawUnits.SelectMany(unit => unit.Glyphs)))
        {
            Assert.Equal(original.GlyphId, actual.GlyphId);
            Assert.Equal(original.X + dx, actual.X);
            Assert.Equal(original.Y, actual.Y);
            Assert.Equal(original.InkBounds!.Value.Left + dx, actual.InkBounds!.Value.Left);
        }
        Assert.Same(source, geometry.ResolveClusterFont(line, 1, options, source.FamilyName).Unit);
        Assert.Same(line, geometry.GetLayout("A" + text + "Z", options));
    }
}
