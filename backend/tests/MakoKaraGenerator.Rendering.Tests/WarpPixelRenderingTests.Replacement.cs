using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class WarpPixelRenderingTests
{
    [Fact]
    public void ReplacementPlanChecksLoadAndDrawUnitsAndReservesMeshBudget()
    {
        var snapshot = PartitionSnapshot();
        using var renderer = TestRenderer();
        var scene = renderer.GetSceneFrame(snapshot, TimeUs);
        var token = Assert.Single(scene.TokenGeometries);
        var frame = Prepared(snapshot, scene);
        var catalog = new ReplacementGeometry(frame.FinalLineGeometry, frame.FinalGeometry);
        var family = catalog.Get(token.WithRuby);
        var basic = catalog.Get(token.BaseOnly);
        var ruby = catalog.Get(token.Clusters.First(c => c.Target.RubyId.HasValue).Target);
        Assert.Contains(ruby.DrawUnits.Single(), family.DrawUnits);
        Assert.DoesNotContain(ruby.DrawUnits.Single(), basic.DrawUnits);
        var bounds = new Rect2(0, 0, 100, 100);
        PreparedTextReplacement Value(ReplacementSelection s) => new(new("owner"), "hash", null, s.Target, s.BindingId,
            s.DrawUnits, s.Clusters, TextSurfaceParts.Fill, bounds, Mesh.Grid(bounds, 2, 2));
        var good = frame.WithReplacements([Value(basic), Value(ruby)]);
        Assert.Equal(2, good.Replacements.Length);
        Assert.Equal("VisualOutputBudgetExceeded", Assert.Throws<PreparedFrameException>(() =>
            good.WithOverlayOutput([], [], new VisualOutputBudget(17))).Code);
        Assert.Equal(2, good.WithOverlayOutput([], [], new VisualOutputBudget(18)).Replacements.Length);
        Assert.Equal("DuplicateReplacement", Assert.Throws<PreparedFrameException>(() =>
            frame.WithReplacements([Value(family), Value(ruby)])).Code);
        Assert.Equal("InvalidReplacementTarget", Assert.Throws<PreparedFrameException>(() =>
            frame.WithReplacements([Value(family) with { BindingId = new("another-load") }])).Code);
        Assert.Equal("InvalidReplacementTarget", Assert.Throws<PreparedFrameException>(() =>
            frame.WithReplacements([Value(family) with { DrawUnits = basic.DrawUnits }])).Code);
        var limited = frame.WithOverlayOutput([], [], new VisualOutputBudget(8));
        Assert.Equal("VisualOutputBudgetExceeded", Assert.Throws<PreparedFrameException>(() =>
            limited.WithReplacements([Value(family)])).Code);
    }
}
