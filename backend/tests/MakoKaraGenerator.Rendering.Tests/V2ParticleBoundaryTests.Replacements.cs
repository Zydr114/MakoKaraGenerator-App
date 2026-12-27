using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class V2ParticleBoundaryTests
{
    private static EffectPackageContents ReplacementPackage(string evaluate, string visual, string[] targets) => TextPackage($$"""
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;
        public sealed class BoundaryText : IPureKaraokeEffect, IPureVisualEffect
        {
            public PreparedEffect Declare(DeclareContext input) => PreparedEffect.Empty;
            public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
            {
                {{evaluate}}
            }
            public void EvaluateVisuals(in VisualFrame frame, PreparedEffect data, VisualOutput output)
            {
                {{visual}}
            }
        }
        """, ["visuals.replacement", "visuals.textSurface"], targets, "2.9.0");

    [Fact]
    public async Task ReplacementTransactionArbitratesEachUnitAndReplaysAfterSeek()
    {
        var package = ReplacementPackage("""
            if (frame.Source.InstanceId.Value == "whole")
            {
                foreach (var line in frame.LineGeometry) output.RequestReplacement(line.Target);
            }
            else
            {
                foreach (var token in frame.Geometry)
                    if (token.WithRuby.TokenId.Value == "a") output.RequestReplacement(token.BaseOnly);
            }
            """, """
            foreach (var target in frame.Replacements.GrantedTargets)
            {
                if (!frame.Replacements.IsGranted(target)) continue;
                var surface = frame.TextSurfaces.Get(target);
                output.ReplaceWithMesh(target, Mesh.Grid(surface.Bounds, 2, 1), surface);
            }
            """, ["line", "baseToken"]);
        var snapshot = ProjectSnapshot.FromProject(BoundaryProject() with
            { Effects = new([package], [Instance(package, "whole"), Instance(package, "winner")]) });
        var compiled = await Compile(snapshot);
        await using var session = await Factory(snapshot, compiled).CreateAsync(snapshot);
        foreach (long time in new[] { 350_000L, 2_500_000L, 820_000L, 350_000L })
        {
            var frame = await Prepare(session, snapshot, time);
            var token = frame.FinalGeometry.FirstOrDefault(t => t.WithRuby.TokenId.Value == "a");
            if (token is null)
            {
                Assert.Empty(frame.ConflictDiagnostics);
                Assert.All(frame.Replacements, value => Assert.Equal("whole", value.InstanceId.Value));
                continue;
            }
            var conflict = Assert.Single(frame.ConflictDiagnostics);
            Assert.Equal("ReplacementConflict", conflict.Code);
            Assert.Equal("whole", conflict.Previous.InstanceId.Value);
            Assert.Equal("winner", conflict.Effective.InstanceId.Value);
            Assert.Equal(time, conflict.TimeUs);
            Assert.Equal(token.WithRuby.BindingId, conflict.BindingId);
            Assert.Equal(token.BaseGeometry.DrawUnits.ToArray(), conflict.DrawUnits.ToArray());
            var winner = Assert.Single(frame.Replacements, value => value.InstanceId.Value == "winner");
            Assert.Equal(new TextTarget.Base(token.BaseOnly), winner.Target);
            var sibling = Assert.Single(frame.Replacements, value => value.InstanceId.Value == "whole" && value.BindingId == winner.BindingId);
            Assert.Equal("b", Assert.IsType<TextTarget.Family>(sibling.Target).Value.TokenId.Value);
            Assert.Empty(winner.DrawUnits.Intersect(sibling.DrawUnits));
            Assert.All(frame.Replacements, value => Assert.Equal(6, value.Mesh.Vertices.Length));
            Assert.Empty(frame.OverlayBatches);
        }
    }

    [Fact]
    public async Task ReplacementTransactionLeavesOnlyRubyWithEarlierFamilyOwner()
    {
        var package = ReplacementPackage("""
            foreach (var token in frame.Geometry)
            {
                if (frame.Source.InstanceId.Value == "base") output.RequestReplacement(token.BaseOnly);
                else output.RequestReplacement(token.WithRuby);
            }
            """, """
            foreach (var target in frame.Replacements.GrantedTargets)
            {
                var surface = frame.TextSurfaces.Get(target, TextSurfaceParts.All);
                output.ReplaceWithMesh(target, Mesh.Grid(surface.Bounds, 1, 1), surface);
            }
            """, ["tokenFamily", "baseToken"]);
        var line = LyricLine.Create("line", "AB", new(0, 1_000_000), TimingStatus.Edited,
            [LyricToken.Create("a", "AB", new(0, 1_000_000), TimingStatus.Edited)]) with
            { RubyAnnotations = [RubyAnnotation.Create("reading", "a", "xy")] };
        var project = Project.Create("replacement", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 1_000_000),
            LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with
            { FontFamilyName = "DejaVu Sans", FontSizePx = 48, Glow = null, Shadow = null, Stroke = null }));
        var snapshot = ProjectSnapshot.FromProject(project with
            { Effects = new([package], [Instance(package, "lost"), Instance(package, "family"), Instance(package, "base")]) });
        var compiled = await Compile(snapshot);
        await using var session = await Factory(snapshot, compiled).CreateAsync(snapshot);
        var frame = await Prepare(session, snapshot, 500_000);
        Assert.Equal(2, frame.ConflictDiagnostics.Length);
        Assert.DoesNotContain(frame.Replacements, value => value.InstanceId.Value == "lost");
        var basic = Assert.Single(frame.Replacements, value => value.InstanceId.Value == "base");
        Assert.All(basic.Clusters, c => Assert.Null(c.RubyId));
        var ruby = frame.Replacements.Where(value => value.InstanceId.Value == "family").ToArray();
        Assert.NotEmpty(ruby);
        Assert.All(ruby, value => Assert.NotNull(Assert.Single(value.Clusters).RubyId));
        var token = Assert.Single(frame.FinalGeometry);
        Assert.Equal(token.FamilyGeometry.DrawUnits.Length, frame.Replacements.Sum(value => value.DrawUnits.Length));
    }

    [Theory]
    [InlineData("MissingReplacement")]
    [InlineData("DuplicateReplacement")]
    [InlineData("ReplacementNotGranted")]
    [InlineData("UndeclaredPackageOutput")]
    public async Task ReplacementTransactionRejectsIncompleteOrUnauthorizedFrames(string code)
    {
        const string draw = """
            foreach (var token in frame.FinalGeometry.Tokens)
            {
                var t = token.WithRuby;
                var s = frame.TextSurfaces.Get(t);
                output.ReplaceWithMesh(t, Mesh.Grid(s.Bounds, 1, 1), s);
            }
            """;
        const string request = "foreach (var token in frame.Geometry) output.RequestReplacement(token.WithRuby);";
        var package = ReplacementPackage(code == "ReplacementNotGranted" ? "" : request,
            code switch { "MissingReplacement" => "", "DuplicateReplacement" => draw + draw, _ => draw },
            code == "UndeclaredPackageOutput" ? ["line"] : ["tokenFamily"]);
        var snapshot = ProjectSnapshot.FromProject(BoundaryProject() with { Effects = new([package], [Instance(package, "invalid")]) });
        var compiled = await Compile(snapshot);
        await using var session = await Factory(snapshot, compiled).CreateAsync(snapshot);
        var failure = await Assert.ThrowsAsync<EffectFailureException>(async () => await Prepare(session, snapshot, 350_000));
        Assert.Equal(code, failure.Code);
        Assert.Equal("invalid", failure.InstanceId.Value);
    }
}
