using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class V2ParticleBoundaryTests
{
    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ReplacementRenderingKeepsPerGlyphLayersBoundedAcross1080pPackageSeeks(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var replace = ReplacementPackage("""
            foreach (var token in frame.Geometry) output.RequestReplacement(token.WithRuby);
            """, """
            foreach (var target in frame.Replacements.GrantedTargets)
            {
                var surface = frame.TextSurfaces.Get(target, TextSurfaceParts.All);
                var b = surface.Bounds;
                double dy = frame.TimeUs < 1_500_000 ? -170 : -30;
                var mesh = Mesh.Grid(new Rect2(b.Left, b.Top + dy, b.Right, b.Bottom + dy), 2, 2);
                output.ReplaceWithMesh(target, mesh, surface);
            }
            """, ["tokenFamily"]);
        var paint = V2RenderPackageHelper.CreateControllerContents("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed class PackEffect : IPureKaraokeEffect
            {
                public PreparedEffect Declare(DeclareContext input) => PreparedEffect.Empty;
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    var red = MaterialValue.Solid(new ColorRgba(1, 0, 0, 1));
                    foreach (var token in frame.Geometry)
                        output.AddMaterialLayer(token.WithRuby, TextState.Both, MaterialPart.Fill, red);
                }
            }
            """, ["material.layer.transient"], outputs: new JsonArray(
                V2RenderPackageHelper.Output("ink", "StyleModulation", "tokenFamily", "material.layer.transient")),
            packageId: "demo.replacement.ink");
        const string text = "ABABABABABAB";
        var tokens = text.Select((value, i) => LyricToken.Create($"t{i}", value.ToString(),
            new(100_000 + i * 200_000, 300_000 + i * 200_000), TimingStatus.Confirmed));
        var line = LyricLine.Create("line", text, new(0, 4_000_000), TimingStatus.Confirmed, tokens) with
            { RubyAnnotations = [RubyAnnotation.Create("reading", "t4", "xy")] };
        var project = Project.Create("replacement", Composition.Create(1920, 1080, FrameRate.Fps30, outputDurationUs: 4_000_000),
            LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 88, Glow = null, Shadow = null, Stroke = null }));
        var snapshot = ProjectSnapshot.FromProject(project with
            { Effects = new([paint, replace], [Instance(paint, "paint"), Instance(replace, "shift")]) });
        var compiled = await Compile(snapshot);
        await using var session = await Factory(snapshot, compiled).CreateAsync(snapshot);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false, graphPixelChecks: false);
        byte[]? first = null;
        foreach (long time in new[] { 1_310_000L, 2_530_000L, 530_000L, 1_310_000L })
        {
            var frame = await Prepare(session, snapshot, time);
            Assert.Equal(text.Length, frame.MaterialLayers.Length);
            Assert.Equal(text.Length, frame.Replacements.Length);
            using var pixels = BaseMaterialRuntimeTests.Render(renderer, snapshot, frame);
            Assert.Equal(1920, pixels.Width);
            Assert.Equal(1080, pixels.Height);
            long alpha = TextSurfaceRenderingTests.Alpha(pixels, 0, pixels.Width);
            long red = TextSurfaceRenderingTests.Alpha(pixels, 0, pixels.Width, 2);
            Assert.True(alpha > 0);
            Assert.InRange(red / (double)alpha, .99, 1.01);
            Assert.Equal(0, budget.Usage.ActiveSurfaces);
            Assert.True(budget.Usage.PeakBytes < 48 * 1024 * 1024, budget.Usage.ToString());
            if (first is null) first = pixels.PixelMemory.ToArray();
            else if (time == 1_310_000) Assert.True(first.AsSpan().SequenceEqual(pixels.PixelMemory.Span));
            else if (time == 2_530_000) Assert.False(first.AsSpan().SequenceEqual(pixels.PixelMemory.Span));
        }
    }
}
