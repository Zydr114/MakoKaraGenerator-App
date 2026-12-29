using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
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
    public void 混排行内单个字簇换字体沿用元素字号并保留邻字像素()
    {
        var line = LyricLine.Create("line", "歌ffi声", new(0, 3_000_000), TimingStatus.Confirmed,
        [
            LyricToken.Create("a", "歌", new(0, 1_000_000), TimingStatus.Confirmed),
            LyricToken.Create("b", "ffi", new(1_000_000, 2_000_000), TimingStatus.Confirmed) with
                { StyleOverride = new() { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 96 } },
            LyricToken.Create("c", "声", new(2_000_000, 3_000_000), TimingStatus.Confirmed),
        ]);
        var snapshot = Snapshot("歌") with
        {
            Lyrics = LyricsDocument.Create([line]),
            StyleOverride = new() { FontFamilyName = TestFonts.Cjk, FontSizePx = 36, Stroke = null, Shadow = null },
        };
        using var renderer = new SkiaRenderPipeline();
        var scene = renderer.GetSceneFrame(snapshot, 1_500_000);
        var request = RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true };
        var frame = new PreparedRenderFrame(snapshot, scene.TimeUs, OutputMode.Transparent, request.ResolveTarget(), scene, []);
        var middle = Assert.Single(scene.TokenGeometries[1].Clusters);
        Assert.Equal(96, middle.Typography!.FontSizePx);
        var changed = frame.WithClusterFonts(ImmutableDictionary<TextClusterTarget, string>.Empty.Add(middle.Target, Monospace));
        byte[] Coverage(PreparedRenderFrame prepared, int index)
        {
            using var captured = renderer.CaptureSceneTarget(request with { PreparedFrame = prepared },
                new SceneCaptureTarget.Token(scene.TokenGeometries[index].WithRuby),
                new(false, false, false, false, SceneCaptureRegion.FillAndStroke),
                GraphInputSource.GlyphCoverage, new(0, 0, 640, 360), GraphExecutionBudget.Default);
            return SkiaTestReadback.Pixels(captured.Image);
        }
        foreach (int index in new[] { 0, 2 })
        {
            var before = Coverage(frame, index);
            Assert.True(before.AsSpan().ContainsAnyExcept((byte)0));
            Assert.Equal(before, Coverage(changed, index));
        }
        var after = Coverage(changed, 1);
        Assert.False(after.SequenceEqual(Coverage(frame, 1)));
        using var engine = new SkiaTextLayoutEngine();
        var expected = engine.Shape("ffi", new() { FamilyName = Monospace, FontSizePx = 96 }).InkBounds!.Value;
        var ys = Enumerable.Range(0, after.Length / 4).Where(i => after[4 * i + 3] > 100).Select(i => i / 640).ToArray();
        Assert.Equal((expected.Bottom - expected.Top) * middle.Geometry.BaseWorldMatrix.D, ys.Max() - ys.Min() + 1, 2d);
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
    [InlineData("i")]
    [InlineData("ffi")]
    public void 替换不影响原始字位与注音且整行和捕获均允许字形自然越界(string text)
    {
        var snapshot = Snapshot(text);
        using var renderer = new SkiaRenderPipeline();
        var scene = renderer.GetSceneFrame(snapshot, 500_000);
        var token = Assert.Single(scene.TokenGeometries);
        var cluster = token.Clusters[0];
        var request = RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true };
        var frame = new PreparedRenderFrame(snapshot, scene.TimeUs, OutputMode.Transparent, request.ResolveTarget(), scene, []);
        var changed = frame.WithClusterFonts(ImmutableDictionary<TextClusterTarget, string>.Empty.Add(cluster.Target, Monospace));
        var final = Assert.Single(changed.FinalGeometry);
        Assert.Equal(token.ProgressPath, final.ProgressPath);
        Assert.Equal(token.BaseGeometry.AdvanceBounds, final.BaseGeometry.AdvanceBounds);
        Assert.Equal(token.BaseGeometry.InkBounds, final.BaseGeometry.InkBounds);
        Assert.Equal(token.Ruby[0].Geometry.Baseline, final.Ruby[0].Geometry.Baseline);
        var before = V2GroupGraphPackageFixture.Pixels(snapshot, frame, renderer);
        var after = V2GroupGraphPackageFixture.Pixels(snapshot, changed, renderer);
        Assert.False(before.SequenceEqual(after));
        Assert.Equal(before, V2GroupGraphPackageFixture.Pixels(snapshot, frame, renderer));

        using var captured = renderer.CaptureSceneTarget(request with { PreparedFrame = changed },
            new SceneCaptureTarget.Token(token.WithRuby), new(false, false, false, false, SceneCaptureRegion.FillAndStroke),
            GraphInputSource.GlyphCoverage, new(0, 0, 640, 360), GraphExecutionBudget.Default);
        var pixels = SkiaTestReadback.Pixels(captured.Image);
        var expected = cluster.FontInkSource!(0, Monospace)!.Value;
        var matrix = final.BaseGeometry.BaseWorldMatrix;
        var xs = Enumerable.Range(0, pixels.Length / 4).Where(i => pixels[4 * i + 3] > 100).Select(i => i % 640).ToArray();
        Assert.Equal(matrix.Map(new(expected.Left, expected.Top)).X, xs.Min(), 2d);
        Assert.Equal(matrix.Map(new(expected.Right, expected.Bottom)).X, xs.Max() + 1, 2d);
        Assert.True(xs.Max() + 1 - xs.Min() > final.BaseGeometry.AdvanceBounds.Width);
        Assert.Equal(after, V2GroupGraphPackageFixture.Pixels(snapshot, changed, renderer));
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
