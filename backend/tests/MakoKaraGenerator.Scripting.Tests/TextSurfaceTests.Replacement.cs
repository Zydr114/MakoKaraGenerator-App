using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed partial class TextSurfaceTests
{
    private static VisualFrame Granted()
    {
        var frame = Frame(replacement: true);
        var token = Assert.Single(frame.FinalGeometry.Tokens);
        var geometry = new ReplacementGeometry([], [token]);
        var family = geometry.Get(Family);
        var allowed = token.Clusters.Select(c => geometry.Get(c.Target)).Append(family).ToImmutableDictionary(s => s.Target);
        return frame with { Grants = new([family.Target], allowed, family.DrawUnits.Length) };
    }

    private static VisualOutput ReplacementOutput(VisualFrame frame, int limit = 100, Action<long>? bytes = null) =>
        new(Owner, [CapabilityNames.VisualsTextSurface, CapabilityNames.VisualsReplacement], [], ResourceCatalog.Empty, new(limit), bytes)
        { Scope = frame.FinalGeometry, Grants = frame.Grants };

    [Fact]
    public void ReplacementRequiresCurrentGrantAndExactNonOverlappingSubmission()
    {
        var frame = Granted();
        Assert.Equal(new TextTarget.Family(Family), Assert.Single(frame.Replacements.GrantedTargets));
        var clusters = frame.FinalGeometry.Tokens[0].Clusters;
        var family = frame.TextSurfaces.Get(Family, TextSurfaceParts.All);
        var mesh = Mesh.Grid(family.Bounds, 1, 1);
        var missing = ReplacementOutput(frame);
        missing.ReplaceWithMesh(clusters[0].Target, mesh, frame.TextSurfaces.Get(clusters[0].Target));
        Assert.Equal("MissingReplacement", Assert.Throws<EffectOutputException>(() => missing.Complete()).Code);
        var duplicate = ReplacementOutput(frame);
        duplicate.ReplaceWithMesh(Family, mesh, family);
        Assert.Equal("DuplicateReplacement", Assert.Throws<EffectOutputException>(() =>
            duplicate.ReplaceWithMesh(clusters[0].Target, mesh, frame.TextSurfaces.Get(clusters[0].Target))).Code);
        Assert.Throws<EffectOutputException>(() => duplicate.Complete());
        Assert.Equal("InvalidReplacement", Assert.Throws<EffectOutputException>(() =>
            ReplacementOutput(frame).ReplaceWithMesh(clusters[0].Target, mesh, family)).Code);
        Assert.Equal("ReplacementNotGranted", Assert.Throws<EffectOutputException>(() =>
            ReplacementOutput(frame).ReplaceWithMesh(new TokenFamilyTarget(Family.TokenId, new("other")), mesh, family)).Code);
        Assert.Throws<EffectOutputException>(() => ReplacementOutput(frame).ReplaceWithMesh(Family, mesh, Granted().TextSurfaces.Get(Family)));
        Assert.Throws<EffectOutputException>(() => Frame().Replacements.IsGranted(Family));
        Assert.Throws<EffectOutputException>(() => Output(frame, 9).ReplaceWithMesh(Family, mesh, family));
        frame.Particles.Invalidate();
        Assert.Throws<EffectOutputException>(() => frame.Replacements.IsGranted(Family));
    }

    [Fact]
    public void ReplacementCanSubmitDisjointLeavesAndChargesSharedBudgets()
    {
        var frame = Granted();
        long bytes = 0;
        var output = ReplacementOutput(frame, 8, count => bytes += count);
        foreach (var cluster in frame.FinalGeometry.Tokens[0].Clusters)
        {
            Assert.True(frame.Replacements.IsGranted(cluster.Target));
            var source = frame.TextSurfaces.Get(cluster.Target);
            output.ReplaceWithMesh(cluster.Target, Mesh.Grid(source.Bounds, 1, 1), source);
        }
        Assert.Empty(output.Complete());
        Assert.Equal(2, output.ReplacementDraws.Count);
        Assert.True(bytes >= 8 * 64);
        var over = ReplacementOutput(frame, 3);
        var surface = frame.TextSurfaces.Get(Family);
        Assert.Equal("VisualOutputBudgetExceeded", Assert.Throws<EffectOutputException>(() =>
            over.ReplaceWithMesh(Family, Mesh.Grid(surface.Bounds, 1, 1), surface)).Code);
        Assert.Throws<EffectOutputException>(() => over.Complete());
    }
}
