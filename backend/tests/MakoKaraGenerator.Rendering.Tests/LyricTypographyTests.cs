using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class LyricTypographyTests
{
    private static LyricStyle Style => LyricStyle.Default with { FontFamilyName = TestFonts.Cjk, FontSizePx = 36 };

    private static LyricLine Mixed(float size = 72) =>
        LyricLine.Create("line", "歌AA歌", new TimeRange(0, 3_000_000), TimingStatus.Imported,
        [
            LyricToken.Create("t0", "歌", new(0, 1_000_000), TimingStatus.Imported),
            LyricToken.Create("t1", "AA", new(1_000_000, 2_000_000), TimingStatus.Imported) with
            {
                StyleOverride = new() { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = size },
            },
            LyricToken.Create("t2", "歌", new(2_000_000, 3_000_000), TimingStatus.Imported),
        ]);

    [Fact]
    public void Mixed_sizes_preserve_source_positions_and_use_real_run_widths_with_spacing()
    {
        using var geometry = new SkiaSceneGeometry();
        var style = Style with { LetterSpacingPx = 3 };
        var line = Mixed();
        var layout = geometry.GetLineLayout(line, style);
        var first = geometry.GetLayout("歌", SkiaSceneGeometry.LayoutOptionsFor(style));
        var second = geometry.GetLayout("AA", SkiaSceneGeometry.LayoutOptionsFor(
            style with { FontSizePx = 72, FontFamilyName = TestFonts.LigatureFfi }));
        Assert.Equal(line.Text, layout.Shaped.Text);
        Assert.Equal(2 * first.Width + second.Width + 6, layout.Shaped.Width, 3);
        Assert.Equal([0, 1, 2, 3], layout.Shaped.DrawUnits.Select(unit => unit.Utf16Start));
        Assert.Equal([36f, 72f, 72f, 36f], Enumerable.Range(0, 4).Select(i => layout.OptionsAt(i).FontSizePx));
        Assert.Equal(first.Width + 3, layout.Shaped.XAt(1), 3);
        Assert.Equal(first.Width + second.Width + 6, layout.Shaped.XAt(3), 3);
        foreach (var unit in layout.Shaped.DrawUnits)
        {
            Assert.Equal(layout.Shaped.XAt(unit.Utf16End), unit.X + unit.Advance, 3);
            Assert.Equal(layout.Shaped.XAt(unit.Utf16End), layout.Shaped.XWithin(unit.Utf16Start, 1), 3);
        }
        Assert.Equal(second.DrawUnits[0].FamilyName, layout.Shaped.DrawUnits[1].FamilyName);
        Assert.Same(layout, geometry.GetLineLayout(line, style));
    }

    [Fact]
    public void Ruby_spacing_preserves_each_base_font_and_uses_its_size_for_readings()
    {
        var line = Mixed() with
        {
            RubyAnnotations = [RubyAnnotation.Create("a", "t0", "うたうたい"), RubyAnnotation.Create("b", "t1", "READING")],
        };
        using var geometry = new SkiaSceneGeometry();
        var layout = geometry.GetLineLayout(line, Style);
        Assert.True(layout.SpacingStatus.HasFlag(Text.RubySpacingStatus.Adjusted));
        Assert.Equal(18, layout.Ruby[0].Options.FontSizePx);
        Assert.Equal(36, layout.Ruby[1].Options.FontSizePx);
        Assert.Equal(TestFonts.LigatureFfi, layout.Ruby[1].Options.FamilyName);
        Assert.Equal(72, layout.OptionsAt(1).FontSizePx);
        Assert.Equal(36, layout.OptionsAt(3).FontSizePx);
    }

    [Fact]
    public void Equal_typography_shapes_across_token_boundaries_but_never_splits_combining_marks()
    {
        using var geometry = new SkiaSceneGeometry();
        var style = Style with { FontFamilyName = TestFonts.LigatureFfi };
        var line = LyricLine.Create("line", "ffie\u0301A", tokens:
        [
            LyricToken.Create("a", "f"),
            LyricToken.Create("b", "fi") with { StyleOverride = new() { FontSizePx = 36 } },
            LyricToken.Create("c", "e"),
            LyricToken.Create("d", "\u0301A") with { StyleOverride = new() { FontSizePx = 72 } },
        ]);
        var layout = geometry.GetLineLayout(line, style);
        Assert.Equal([3, 2, 1], layout.Shaped.DrawUnits.Select(unit => unit.Utf16Length));
        Assert.Equal(36, layout.OptionsAt(1).FontSizePx);
        Assert.Equal(72, layout.OptionsAt(2).FontSizePx);
        Assert.False(layout.Run.Partition([new(0, 1), new(1, 2), new(3, 1), new(4, 2)])[0].CanTransformIndependently);
    }

    [Fact]
    public void Wipe_peak_feather_and_cache_track_overridden_size()
    {
        var cache = new SkiaSceneGeometry.LayoutCache();
        using var geometry = new SkiaSceneGeometry(null, false, cache, null);
        var line = Mixed();
        var layout = geometry.GetLineLayout(line, Style);
        var sample = LyricSampler.SampleLine(line, 1_500_000);
        var spec = new WipeSpec { Highlight = new() { WidthRatio = .5 } };
        var peak = Assert.Single(SkiaWipeRenderer.BuildHighlights(sample, layout.Shaped, _ => spec, 36));
        Assert.Equal(18, peak.HalfWidth);
        using var wipe = SkiaWipeRenderer.BuildWipe(sample, layout.Shaped, 0, new SKRect(0, 0, 500, 500), true, _ => .5, 36);
        var ramp = Assert.Single(wipe.Pieces, piece => piece.Constant is null);
        Assert.Equal(36, Math.Abs(ramp.Empty - ramp.Full), 3);
        Assert.True(cache.TryGetWipeMetrics(line, Style, out var before));
        var changed = Mixed(48);
        Assert.False(cache.TryGetWipeMetrics(changed, Style, out _));
        geometry.GetLineLayout(changed, Style);
        Assert.True(cache.TryGetWipeMetrics(changed, Style, out var after));
        Assert.True(before.TokenInkWidths[1] > after.TokenInkWidths[1]);
    }

    [Fact]
    public void Drawn_middle_token_uses_the_mixed_geometry_height()
    {
        var snapshot = new ProjectSnapshot { Name = "mixed", Lyrics = LyricsDocument.Create([Mixed()]),
            Composition = new() { CanvasWidth = 640, CanvasHeight = 360 },
            StyleOverride = new() { FontFamilyName = TestFonts.Cjk, FontSizePx = 36, Stroke = null, Shadow = null } };
        using SkiaRenderPipeline pipeline = new();
        var frame = pipeline.GetSceneFrame(snapshot, 1_500_000);
        var middle = frame.TokenGeometries.Single(token => token.WithRuby.TokenId.Value == "t1").BaseGeometry;
        var expected = middle.WorldInkCorners;
        using var pixels = pipeline.Render(RenderRequest.At(snapshot, frame.TimeUs) with { TransparentBackground = true });
        int top = pixels.Height, bottom = 0;
        int x1 = (int)Math.Ceiling(expected.Min(point => point.X)), x2 = (int)Math.Floor(expected.Max(point => point.X));
        for (int y = 0; y < pixels.Height; y++)
        for (int x = x1; x < x2; x++)
        {
            if (pixels.PixelMemory.Span[y * pixels.Stride + x * 4 + 3] < 100) continue;
            top = Math.Min(top, y);
            bottom = Math.Max(bottom, y + 1);
        }
        Assert.True(bottom - top > 36, $"actual={top}..{bottom}, expected={expected.Min(point => point.Y)}..{expected.Max(point => point.Y)} x={x1}..{x2}");
        Assert.InRange(top - expected.Min(point => point.Y), -2, 2);
        Assert.InRange(bottom - expected.Max(point => point.Y), -2, 2);
    }
}
