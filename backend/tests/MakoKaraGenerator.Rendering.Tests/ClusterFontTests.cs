using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class ClusterFontTests
{
    private static string Monospace => OperatingSystem.IsWindows() ? "Consolas" : "DejaVu Sans Mono";

    private static ProjectSnapshot Snapshot(string text)
    {
        var line = LyricLine.Create("line", text, new(0, 3_000_000), TimingStatus.Confirmed,
            [LyricToken.Create("token", text, new(0, 3_000_000), TimingStatus.Confirmed)])
            with { RubyAnnotations = [RubyAnnotation.Create("ruby", "token", "o")] };
        return ProjectSnapshot.FromProject(Project.Create("替换字形", new()
        {
            CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 3_000_000,
        }, LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
        {
            FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 72, Shadow = null, Glow = null, Stroke = null,
            UnsungColor = RgbaColor.White, SungColor = RgbaColor.White,
        })));
    }

    [Fact]
    public void 真实字簇记录字号与可选替换轮廓且保留原轮廓()
    {
        var geometry = new SkiaSceneGeometry();
        var scene = geometry.GetSceneFrame(Snapshot("AffiZ"), 500_000);
        var clusters = Assert.Single(scene.TokenGeometries).Clusters;
        var ligature = clusters[1];
        var ruby = clusters[^1];
        Assert.Equal(3, ligature.Utf16Length);
        Assert.Equal(72, ligature.Typography!.FontSizePx);
        Assert.Equal(TestFonts.LigatureFfi, ligature.Typography.FontFamilyName);
        Assert.NotNull(ruby.Target.RubyId);
        Assert.True(ruby.Typography!.FontSizePx < 72);
        Assert.Null(ruby.FontShapeSource);
        var original = ligature.ShapeSource!(1).Outline!;
        var copy = ligature.WithGeometry(ligature.Geometry);
        var changed = copy.FontShapeSource!(1, Monospace).Outline!;
        var ink = copy.FontInkSource!(1, Monospace)!.Value;
        Assert.True(changed.Bounds.Width > original.Bounds.Width);
        Assert.Equal(ink.Center.X, changed.Bounds.Center.X, 2d);
        Assert.Equal(ink.Center.Y, changed.Bounds.Center.Y, 2d);
        Assert.Same(original, ligature.ShapeSource!(1).Outline);
        geometry.Dispose();
        Assert.Null(copy.FontInkSource(1, Monospace));
        Assert.Null(copy.FontShapeSource(1, Monospace).Outline);
    }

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
