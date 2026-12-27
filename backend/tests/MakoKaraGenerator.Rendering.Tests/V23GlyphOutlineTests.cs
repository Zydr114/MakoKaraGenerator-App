using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using static MakoKaraGenerator.Rendering.Tests.V2RenderPackageHelper;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V23GlyphOutlineTests
{
    [Fact]
    public void 整行连字和有孔字形沿用实际字距基线及字号()
    {
        using var engine = new SkiaTextLayoutEngine();
        var options = new TextLayoutOptions { FontSizePx = 60, FamilyName = TestFonts.LigatureFfi, LetterSpacingPx = 3 };
        var line = engine.Shape("ffiOO", options);
        Assert.Equal(3, line.DrawUnits[0].Utf16Length);
        var ligature = engine.GetOutline(line, options, 0, 17, 82).Outline;
        Assert.NotNull(ligature);
        var first = engine.GetOutline(line, options, 1, 17, 82).Outline;
        var second = engine.GetOutline(line, options, 2, 17, 82).Outline;
        Assert.NotNull(first);
        Assert.NotNull(second);
        Assert.InRange(first.Bounds.Left, 17 + line.DrawUnits[1].X, 17 + line.DrawUnits[1].X + 12);
        Assert.Equal(line.DrawUnits[2].X - line.DrawUnits[1].X, second.Bounds.Left - first.Bounds.Left, 4);
        Assert.Equal(first.Bounds.Top, second.Bounds.Top);
        Assert.Equal(2, first.Contours.Length);
        Assert.All(first.Contours, c => Assert.True(c.IsClosed));
        Assert.False(first.Contains(first.Bounds.Center));
        var spans = first.GetInkSpans(new(first.Bounds.Center.X, 0), new(first.Bounds.Center.X, 120));
        Assert.Equal(2, spans.Length);
        Assert.All(spans, span => Assert.True(first.Contains(span.Center)));
        var larger = options with { FontSizePx = 120 };
        var doubled = engine.GetOutline(engine.Shape("O", larger), larger, 0, 0, 0).Outline!;
        Assert.Equal(first.Bounds.Height * 2, doubled.Bounds.Height, .1);
    }

    [Fact]
    public void 空白彩色字和缺字均不给假轮廓且提取失败独立报告()
    {
        using var engine = new SkiaTextLayoutEngine();
        var options = new TextLayoutOptions { FamilyName = TestFonts.Cjk, FontSizePx = 48 };
        var line = engine.Shape(" 👩\u200D🚀\uDBFF\uDFFF", options);
        Assert.Equal(3, line.DrawUnits.Length);
        Assert.Equal(GlyphOutlineStatus.Whitespace, engine.GetOutline(line, options, 0, 0, 0).Status);
        Assert.Equal(GlyphOutlineStatus.NoVectorOutline, engine.GetOutline(line, options, 1, 0, 0).Status);
        Assert.Equal(GlyphOutlineStatus.MissingGlyph, engine.GetOutline(line, options, 2, 0, 0).Status);
        var failed = engine.GetOutline(engine.Shape("中", options), options, 0, double.NaN, 0);
        Assert.Equal(GlyphOutlineStatus.ExtractionFailed, failed.Status);
        Assert.Null(failed.Outline);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 编译包仅在授权后读取真实主字注音与冻结轮廓(bool granted)
    {
        const string script = """
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;

            public sealed class PackEffect : IPureKaraokeEffect
            {
                public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    foreach (var cluster in frame.Clusters)
                    {
                        if (frame.Shapes.GetStatus(cluster.Target) != GlyphOutlineStatus.Available) continue;
                        if (frame.Shapes.TryGetOutline(cluster, out var outline)
                            && frame.Shapes.TryGetOutline(cluster.Target, out var repeated)
                            && outline.TotalLength == repeated.TotalLength
                            && outline.Contours.Length == 2 && !outline.Contains(outline.Bounds.Center)
                            && cluster.Geometry.InkBounds is { } bounds
                            && System.Math.Abs(outline.Bounds.Center.X - bounds.Center.X) < 1.5
                            && System.Math.Abs(outline.Bounds.Center.Y - bounds.Center.Y) < 1.5)
                            output.MultiplyOpacity(cluster.Target, cluster.Target.RubyId is null ? .5 : .25);
                    }
                }
            }
            """;
        var package = CreateControllerContents(script,
            granted ? ["geometry.outline", "line.exit", "cluster.opacity"] : ["line.exit", "cluster.opacity"],
            outputs: new JsonArray(Output("style", "StyleModulation", "cluster", "cluster.opacity")), lineExitUs: 400_000,
            manifestChange: m => m["sdkVersion"] = "2.10.0");
        static LyricLine Line(int i)
        {
            long t = i * 1_000_000L;
            return LyricLine.Create("line-" + i, "OO", new(t, t + 1_000_000), TimingStatus.Confirmed,
                [LyricToken.Create("token-" + i, "OO", new(t, t + 1_000_000), TimingStatus.Confirmed)])
                with { RubyAnnotations = [RubyAnnotation.Create("ruby-" + i, "token-" + i, "O")] };
        }
        var project = Project.Create("Glyphs", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 3_000_000),
            LyricsDocument.Create([Line(0), Line(1)]),
            styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with { FontSizePx = 70, FontFamilyName = TestFonts.LigatureFfi }));
        var snapshot = ProjectSnapshot.FromProject(project with
        {
            Effects = new([package], [new ProjectEffectInstance
            {
                Id = "shapes", Name = "shapes", PackageId = package.PackageId, Revision = package.Revision, ExportId = "effect",
            }]),
        });
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var session = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        if (!granted)
        {
            var error = await Assert.ThrowsAsync<EffectFailureException>(async () => await BaseMaterialPackageFixture.Prepare(session, snapshot));
            Assert.Equal("UndeclaredCapability", error.Code);
            return;
        }
        foreach (long time in new long[] { 1_200_000, 500_000, 1_200_000 })
        {
            var frame = await BaseMaterialPackageFixture.Prepare(session, snapshot, time);
            Assert.Equal(time > 1_000_000 ? 2 : 1, frame.FinalGeometry.Length);
            foreach (var family in frame.FinalGeometry)
            {
                Assert.Equal(3, family.Clusters.Length);
                foreach (var cluster in family.Clusters)
                    Assert.Equal(cluster.Target.RubyId is null ? .5 : .25, frame.GetClusterOpacity(cluster.Target));
            }
        }
    }
}
