using System.Runtime.CompilerServices;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using static MakoKaraGenerator.Rendering.Tests.V2RenderPackageHelper;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class VisualAttachmentRenderingTests
{
    [Fact]
    public async Task 下划线指南示例与清单声明可严格编译()
    {
        static string Guide([CallerFilePath] string file = "") =>
            Path.Combine(Path.GetDirectoryName(file)!, "../../../docs/style-reference/guide-sweep-attachment.md");
        string text = File.ReadAllText(Guide()).ReplaceLineEndings("\n");
        string Block(string lang, int index = 1) => text.Split("```" + lang + "\n", StringSplitOptions.None)[index]
            .Split("```", StringSplitOptions.None)[0];
        var requires = JsonNode.Parse(Block("json"))!.AsArray().Select(item => item!.GetValue<string>()).ToArray();
        var package = await CompileControllerAsync(Block("csharp"), requires, "Underline", outputs: JsonNode.Parse(Block("json", 2))!.AsArray());
        Assert.Empty(package.Artifact.Diagnostics);
    }

    [Theory]
    [InlineData(true)] [InlineData(false)]
    public void 前奏已熄灭的倒数单元可独立选择是否继承透明度(bool inherit)
    {
        var style = LeadInStyleSpec.InlineCountdownText with { Effects = new() { ParticipateInTextEffects = true } };
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(style: style));
        using var renderer = new SkiaRenderPipeline();
        const long time = 11_000_000;
        var scene = renderer.GetSceneFrame(snapshot, time);
        var line = scene.Lines.Single(l => l.CueId == "cue-first");
        var unit = line.LeadIn!.Units[0];
        Assert.Equal(0, unit.UnitOpacity);
        var target = scene.TokenGeometries.Single(t => t.WithRuby.TokenId.Value == unit.SyntheticTokenId);
        var basis = new PreparedRenderFrame(snapshot, time, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition), scene, []);
        var placement = new VisualAttachment(time, new TextTarget.Base(target.BaseOnly), target.BaseGeometry,
            SweepMask.Full, target.BaseGeometry.AdvanceBounds.Center, GeometryFollow.Full, inherit, null);
        var source = new DynamicVisualBatch(new("controller"), new("accent"), OverlayLayer.AboveText)
        {
            Placement = VisualLayer.AboveText, Transforms = [Affine2.Identity],
            Mesh = Mesh.Grid(new(-5, -5, 5, 5), 1, 1, ColorRgba.White),
        };
        var batch = new AttachedBatch(source.InstanceId, source.Id, source.Layer, [new(source, placement)]);
        var frame = basis.WithOverlayOutput([batch], [], owners: [new(source.InstanceId, "hash", null)]);
        using var pixels = renderer.Render(RenderRequest.At(snapshot, time) with { PreparedFrame = frame, TransparentBackground = true });
        var point = target.BaseGeometry.MapPoint(placement.Origin);
        Assert.True(pixels.TryGetPixel((int)point.X, (int)point.Y, out var center));
        Assert.Equal(inherit ? 0 : 255, center.Alpha);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 共用词元逐簇扫字与附着网格在变形后同步且透明度只乘一次(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = CreateControllerContents("""
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed record State : PreparedEffect;
            public sealed class PackEffect : IPureKaraokeEffect, IPureVisualEffect
            {
                public PreparedEffect Declare(DeclareContext source) => new State
                {
                    VisualOutputs = [
                        new(new("sweep"), VisualPrimitiveKind.DynamicPath, VisualLayer.AboveText, 16),
                        new(new("accent"), VisualPrimitiveKind.Mesh2D, VisualLayer.AboveText, 8)]
                };

                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    foreach (var unit in frame.Clusters)
                    {
                        output.MultiplyOpacity(unit.Target, .5);
                        if (frame.TimeUs == 1500000) output.AppendDeformer(unit.Target, Deform.Wave(7, .055));
                        output.AppendTransform(unit.Target, Affine2.Translation(0, -32));
                    }
                }

                public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
                {
                    foreach (var unit in frame.FinalGeometry.Tokens[0].Clusters)
                    {
                        var rect = unit.Geometry.AdvanceBounds;
                        var s = frame.Sweep.Get(unit.Target);
                        var y = rect.Top - 14;
                        var p = new Path2Builder().MoveTo(new(rect.Left, y - 5)).LineTo(new(rect.Right, y - 5))
                            .LineTo(new(rect.Right, y + 5)).LineTo(new(rect.Left, y + 5)).Close().Build();
                        output.DrawSweptPath(new("sweep"), p, new(1,0,0,1), s, SweepRegion.Sung, featherPx: 4);
                        var v = -.5 * rect.Height - 38;
                        output.DrawAttachedMesh2D(new("accent"), unit.Target, Mesh.Grid(new(-16,v-6,16,v+6), 1, 1, new ColorRgba(0,0,1,1)),
                            clip: new(-16, v - 6, 0, v + 6));
                    }
                }
            }
            """, ["cluster.opacity", "cluster.affine", "geometry.deformer", "sweep.ink", "sweep.mask", "visuals.attachment",
                "visuals.dynamicPath", "visuals.mesh2d"], outputs: new JsonArray(
                Output("move", "VisualTransform", "cluster", "cluster.affine", "geometry.deformer"),
                Output("opacity", "StyleModulation", "cluster", "cluster.opacity"),
                Output("sweep", "Overlay", "canvas", "visuals.dynamicPath", "sweep.mask"),
                Output("accent", "Overlay", "canvas", "visuals.mesh2d", "visuals.attachment")));
        var token = LyricToken.Create("token", "OO", new(0, 4_000_000), TimingStatus.Confirmed);
        var line = LyricLine.Create("line", token.Text, new(0, 5_000_000), TimingStatus.Confirmed, [token]);
        var project = Project.Create("Sweep", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 5_000_000),
            LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
                { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 64, Shadow = null, Stroke = null, Glow = null }));
        var snapshot = ProjectSnapshot.FromProject(project with
        {
            Effects = new([package], [new ProjectEffectInstance
            {
                Id = "sweep", Name = "sweep", PackageId = package.PackageId, Revision = package.Revision, ExportId = "effect",
            }]),
        });
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false);
        byte[]? original = null;
        foreach (long time in new long[] { 1_500_000, 2_500_000, 1_500_000 })
        {
            var prepared = await BaseMaterialPackageFixture.Prepare(source, snapshot, time);
            var family = Assert.Single(prepared.FinalGeometry);
            Assert.Equal(2, family.Clusters.Length);
            Assert.Equal(2, prepared.OverlayBatches.Length);
            Assert.All(prepared.OverlayBatches, batch => Assert.Equal(2, Assert.IsType<AttachedBatch>(batch).Items.Length));
            using var pixels = renderer.Render(RenderRequest.At(snapshot, time) with { PreparedFrame = prepared, TransparentBackground = true });
            var first = family.Clusters[0].Geometry;
            var last = family.Clusters[1].Geometry;
            var p = first.MapPoint(new(first.AdvanceBounds.Center.X - 4, first.AdvanceBounds.Top - 14));
            var q = last.MapPoint(new(last.AdvanceBounds.Center.X + 4, last.AdvanceBounds.Top - 14));
            Assert.True(pixels.TryGetPixel((int)p.X, (int)p.Y, out var sung));
            Assert.True(pixels.TryGetPixel((int)q.X, (int)q.Y, out var unsung));
            Assert.InRange(sung.Alpha, 125, 130);
            Assert.InRange(sung.Red, 250, 255);
            Assert.Equal(0, unsung.Alpha);
            var center = first.AdvanceBounds.Center;
            var blue = first.MapPoint(new(center.X - 8, first.AdvanceBounds.Top - 38));
            var hidden = first.MapPoint(new(center.X + 8, first.AdvanceBounds.Top - 38));
            Assert.True(pixels.TryGetPixel((int)blue.X, (int)blue.Y, out var mesh));
            Assert.True(pixels.TryGetPixel((int)hidden.X, (int)hidden.Y, out var clipped));
            Assert.InRange(mesh.Alpha, 125, 130);
            Assert.InRange(mesh.Blue, 250, 255);
            Assert.Equal(0, clipped.Alpha);
            if (original is null) original = pixels.PixelMemory.ToArray();
            else if (time == 1_500_000) Assert.Equal(original, pixels.PixelMemory.ToArray());
        }
    }
}
