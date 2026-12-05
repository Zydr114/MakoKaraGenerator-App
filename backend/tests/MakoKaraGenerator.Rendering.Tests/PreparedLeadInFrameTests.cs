using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting.Projection;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class PreparedLeadInFrameTests
{
    [Theory]
    [InlineData(true, false)] [InlineData(false, false)] [InlineData(true, true)]
    public void ParticipatingUnitsPrecedeLyricsAndUseIndependentEmphasisClock(bool participate, bool sync)
    {
        var style = LeadInStyleSpec.VolumeBars with { Effects = new() { ParticipateInTextEffects = participate, SyncSingingEmphasis = sync } };
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(style: style));
        using var renderer = new SkiaRenderPipeline();
        var frame = renderer.GetSceneFrame(snapshot, 11_500_000);
        var line = frame.Lines.Single(l => l.CueId == "cue-first");
        var tokens = FrameProjection.Tokens(frame).Where(t => t.BindingId.Value == line.BindingId).ToArray();
        var geometry = frame.TokenGeometries.Where(t => t.WithRuby.BindingId.Value == line.BindingId).ToArray();
        var ids = line.LeadIn!.Units.Select(u => u.SyntheticTokenId).ToArray();
        string[] expected = [.. participate ? ids : Array.Empty<string>(), "first-a", "first-b"];
        Assert.Equal(expected, tokens.Select(t => t.TokenId.Value));
        Assert.Equal(expected, geometry.Select(t => t.WithRuby.TokenId.Value));
        foreach (var token in tokens.Take(participate ? ids.Length : 0))
        {
            var sample = geometry.Single(g => g.WithRuby == token.WithRuby);
            Assert.Equal(sync ? Fx.ProgressSource.Token : Fx.ProgressSource.Missing, token.Performance.ProgressSource);
            Assert.Equal(sync, token.Performance.TimeRange.HasValue);
            Assert.Equal(sample.BaseGeometry, Assert.Single(sample.Clusters).Geometry);
        }
        Assert.Empty(frame.MarkGeometries);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task ImmediateExitControllerUsesSingingEmphasisClock(bool sync)
    {
        const string controller = """
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;
            public sealed class PackEffect : IPureKaraokeEffect
            {
                public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    foreach (var token in frame.Presentations.TokensInBinding)
                        if (token.Performance.IsSung) output.MultiplyOpacity(token.WithRuby, 0);
                }
            }
            """;
        var package = V2RenderPackageHelper.CreateControllerContents(controller, ["token.opacity"],
            outputs: [V2RenderPackageHelper.Output("exit", "StyleModulation", "tokenFamily")]);
        var instance = new ProjectEffectInstance { Id = "exit", Name = "Exit on token completion",
            PackageId = package.PackageId, Revision = package.Revision, ExportId = "effect", Subscription = new("project") };
        var style = LeadInStyleSpec.VolumeBars with { Effects = new() { ParticipateInTextEffects = true, SyncSingingEmphasis = sync } };
        var project = LeadInFixture.Create(style: style);
        var snapshot = ProjectSnapshot.FromProject(project with { Effects = new([package], [instance]) });
        var compiled = await V2DirectAndMaterialPackageFixture.Compile(snapshot);
        await using var session = await V2DirectAndMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await V2DirectAndMaterialPackageFixture.Prepare(session, snapshot, 11_500_000);
        var line = frame.Scene.Lines.Single(l => l.CueId == "cue-first");
        var lead = line.LeadIn!;
        using var renderer = new SkiaRenderPipeline();
        using var pixels = renderer.Render(RenderRequest.At(snapshot, frame.TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
        foreach (var unit in lead.Units)
        {
            var cell = lead.Geometry!.UnitRects[unit.Index];
            bool shouldExit = sync && unit.ActiveSlice!.Value.EndUs <= frame.TimeUs;
            Assert.Equal(shouldExit, frame.TokenStyles.Any(t => t.Target.TokenId.Value == unit.SyntheticTokenId));
            Assert.Equal(shouldExit ? 0 : 255, LeadInRenderingTests.Pixel(pixels, line, cell.CenterX, cell.CenterY)[3]);
        }
    }

    [Fact]
    public void PreparedFamilyTransformAndOpacityMoveOnlySelectedUnit()
    {
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create()) with { EffectInputsFingerprint = "lead-unit" };
        using var renderer = new SkiaRenderPipeline();
        var scene = renderer.GetSceneFrame(snapshot, 9_000_000);
        var line = scene.Lines.Single(l => l.CueId == "cue-first");
        var token = scene.TokenGeometries.First().WithRuby;
        var prepared = new PreparedRenderFrame(snapshot, scene.TimeUs, Fx.OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition),
            scene, [new(token, Fx.Affine2.Translation(0, -50))], [new(token, new Fx.StyleUpdate(opacityFactor: .5))]);
        using var pixels = renderer.Render(RenderRequest.At(snapshot, scene.TimeUs) with { PreparedFrame = prepared, TransparentBackground = true });
        var first = line.LeadIn!.Geometry!.UnitRects[0];
        Assert.Equal(0, LeadInRenderingTests.Pixel(pixels, line, first.CenterX, first.CenterY)[3]);
        Assert.InRange(LeadInRenderingTests.Pixel(pixels, line, first.CenterX, first.CenterY - 50)[3], (byte)123, (byte)130);
        var next = line.LeadIn.Geometry.UnitRects[1];
        Assert.Equal(255, LeadInRenderingTests.Pixel(pixels, line, next.CenterX, next.CenterY)[3]);
    }
}
