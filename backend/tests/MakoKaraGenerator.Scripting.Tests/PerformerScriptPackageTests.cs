using System.Text.Json.Nodes;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Execution;
using MakoKaraGenerator.Scripting.Projection;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class PerformerScriptPackageTests
{
    private const string Source = """
        using System.Collections.Immutable;
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;

        public sealed record PerformerData(SourcePerformer Singer, PerformerId SingerId, TokenId Duet,
            bool IsSameCast, ColorRgba Primary, StrokeValue DarkStroke, StrokeValue LightStroke) : PreparedEffect;

        public sealed class PackEffect : IPureKaraokeEffect<PerformerData>, IPureVisualEffect<PerformerData>
        {
            public PerformerData Declare(DeclareContext source)
            {
                var singer = source.Content.Performers[0];
                var targets = source.Content.FindTokensByPerformer(singer.Id);
                var colors = source.Content.GetPerformerColors(targets[0]);
                return new PerformerData(singer, singer.Id, targets[0],
                    source.Content.SamePerformers(targets[0], targets[1]),
                    PerformerPalette.PrimaryOr(colors, ColorRgba.Transparent),
                    new StrokeValue(2, MaterialValue.Solid(ColorRgba.Black)),
                    new StrokeValue(2, MaterialValue.Solid(ColorRgba.White)))
                {
                    VisualOutputs = [new VisualOutputDeclaration(
                        new OutputId("cast-dots"), VisualPrimitiveKind.Dots, OverlayLayer.AboveText)]
                };
            }

            public void Evaluate(in TextFrame frame, PerformerData data, TextOutput output)
            {
                if (!data.IsSameCast || !frame.Content.HasPerformer(data.Duet, data.Singer.Id)) return;
                foreach (var token in frame.Presentations.TokensInBinding)
                {
                    if (token.TokenId != data.Duet) continue;
                    var colors = frame.Content.GetPerformerColors(token.TokenId);
                    var accent = data.Primary.ShiftHue(90).WithAlpha(.5);
                    var contrast = accent.ContrastColor(ColorRgba.Black, ColorRgba.White);
                    var strokes = ImmutableArray.CreateBuilder<StrokeValue>(1);
                    strokes.Add(contrast == ColorRgba.Black ? data.DarkStroke : data.LightStroke);
                    output.SetFill(token.WithRuby, TextState.Unsung, MaterialValue.Gradient(GradientValue.HardStops(colors)));
                    output.SetFill(token.WithRuby, TextState.Sung, MaterialValue.Solid(accent));
                    output.SetStrokes(token.WithRuby, TextState.Both, strokes.ToArray());
                }
            }

            public void EvaluateVisuals(in VisualFrame frame, PerformerData data, VisualOutput output)
            {
                if (!frame.Content.HasPerformer(data.Duet, data.SingerId)) return;
                var colors = frame.Content.GetPerformerColors(data.Duet);
                var dots = ImmutableArray.Create(
                    new Dot(new Point2(10, 20), 4, PerformerPalette.Pick(colors, -1, ColorRgba.Transparent)),
                    new Dot(new Point2(20, 20), 4, PerformerPalette.Sample(colors, .25, ColorRgba.Transparent)),
                    new Dot(new Point2(30, 20), 4, PerformerPalette.Blend(colors, ColorRgba.Transparent)));
                output.DrawDots(new OutputId("cast-dots"), dots, OverlayLayer.AboveText);
            }
        }
        """;

    [Fact]
    public async Task 演唱者效果包通过真实编译和纯度分析并产出文字样式与圆点()
    {
        using TemporaryDirectory temp = new();
        string archive = temp.FilePath("performer-coloring.mkfx");
        await EffectPackageTransfer.WriteArchiveAsync(archive, PackageContents());
        var imported = await EffectPackageTransfer.ReadArchiveAsync(archive, EffectPackageProfiles.V2);

        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var package = await CompiledEffectPackage.CompileAsync(EffectPackageDefinition.Read(imported), compiler);
        Assert.True(package.Succeeded, string.Join('\n', package.Artifact.Diagnostics));
        Assert.Empty(package.Artifact.Diagnostics);

        const string fingerprint = "performer-coloring";
        var snapshot = Snapshot() with { EffectInputsFingerprint = fingerprint };
        var instance = new EffectInstanceId("performer-effect");
        var effect = package.CreateEffect("scale", instance, new EffectBinding.Project(), 0);
        var factory = new PureFrameSourceFactory([effect], fingerprint, static () => new TokenGeometry());
        await using var session = await factory.CreateAsync(snapshot);
        var frame = await session.PrepareAsync(500_000, OutputMode.Opaque, RenderTarget.FromComposition(snapshot.Composition));
        Assert.Empty(frame.Diagnostics);

        ColorRgba red = new(1, 0, 0, 1);
        ColorRgba blue = new(0, 0, 1, 128 / 255d);
        var style = Assert.Single(frame.TokenStyles);
        Assert.Equal(new TokenId("duet"), style.Target.TokenId);
        var gradient = Assert.IsType<MaterialValue.GradientMaterial>(style.Update.Unsung.Fill).Value;
        Assert.Equal<GradientStop>([new(0, red), new(.5, red), new(.5, blue), new(1, blue)], gradient.Stops);
        var accent = red.ShiftHue(90).WithAlpha(.5);
        Assert.Equal(accent, Assert.IsType<MaterialValue.SolidMaterial>(style.Update.Sung.Fill).Color);
        foreach (var state in new[] { style.Update.Unsung, style.Update.Sung })
        {
            var stroke = Assert.Single(Assert.IsType<StrokesUpdate>(state.Strokes).Layers);
            Assert.Equal(2, stroke.WidthPx);
            Assert.Equal(accent.ContrastColor(ColorRgba.Black, ColorRgba.White),
                Assert.IsType<MaterialValue.SolidMaterial>(stroke.Material).Color);
        }

        var batch = Assert.Single(frame.DotBatches);
        Assert.Equal(instance, batch.InstanceId);
        Assert.Equal(new OutputId("cast-dots"), batch.Id);
        Assert.Equal(OverlayLayer.AboveText, batch.Layer);
        Assert.Equal<Dot>(
            [new Dot(new(10, 20), 4, blue),
             new Dot(new(20, 20), 4, ColorRgba.MixOklch(red, blue, .25)),
             new Dot(new(30, 20), 4, PerformerPalette.Blend([red, blue], ColorRgba.Transparent))],
            batch.Dots);
    }

    private static EffectPackageContents PackageContents()
    {
        var files = V2PackageTestHelper.Files(source: Source);
        var manifest = V2PackageTestHelper.Manifest(files, ["style.fill", "style.stroke", "visuals.dots"]);
        var export = manifest["exports"]![0]!.AsObject();
        export["bindingKinds"] = new JsonArray("project");
        export["outputs"] = JsonNode.Parse("""
            [
              {"id":"appearance","kind":"StyleModulation","target":"tokenFamily","requires":[],"dependsOn":[]},
              {"id":"cast-dots","kind":"Overlay","target":"canvas","requires":["visuals.dots"],"dependsOn":[]}
            ]
            """);
        return EffectPackageContents.CreateSupported(V2PackageTestHelper.Bytes(manifest), V2PackageTestHelper.Inputs(files));
    }

    private static ProjectSnapshot Snapshot()
    {
        var line = LyricLine.Create("line", "合唱", new(0, 1_000_000), TimingStatus.Edited,
            [LyricToken.Create("duet", "合", new(0, 500_000), TimingStatus.Edited),
             LyricToken.Create("peer", "唱", new(500_000, 1_000_000), TimingStatus.Edited)]) with { PerformerIds = ["a", "b"] };
        var project = Project.Create("演唱者分色包", lyrics: LyricsDocument.Create([line])) with
        {
            Performers = [PerformerDefinition.Create("a", "甲", new(255, 0, 0, 255)),
                          PerformerDefinition.Create("b", "乙", new(0, 0, 255, 128))],
        };
        return ProjectSnapshot.FromProject(project);
    }

    private sealed class TokenGeometry : ILineGeometryProvider
    {
        public LineRenderGeometry? GetLineGeometry(ProjectSnapshot snapshot, string lineId) => null;

        public SceneFrame GetSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId = null)
        {
            var scene = LyricSceneSampler.SampleFrame(snapshot, timeUs);
            var geometry = new GeometrySample
            {
                AdvanceBounds = new(0, 0, 20, 20), Baseline = new(0, 15),
                BaseWorldMatrix = Affine2.Identity, CanTransformIndependently = true,
            };
            return scene with
            {
                TokenGeometries = [.. FrameProjection.Tokens(scene).Select(token => new TokenGeometrySample
                {
                    BranchId = token.BranchId, LineId = token.LineId, WithRuby = token.WithRuby, BaseOnly = token.BaseOnly,
                    BaseGeometry = geometry, FamilyGeometry = geometry,
                })],
            };
        }
    }
}
