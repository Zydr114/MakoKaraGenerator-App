using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class TextSurfaceTests
{
    private static readonly EffectInstanceId Owner = new("mirror");
    private static readonly OutputId Id = new("image");
    private static readonly TokenFamilyTarget Family = new(new("word"), new("load"));

    [Fact]
    public void 引用按真实装载和独立字簇定位且离开本次求值失效()
    {
        var frame = Frame();
        var source = frame.TextSurfaces.Get(Family, TextSurfaceParts.All);
        Assert.Equal(new Rect2(12, 24, 31, 47), source.Bounds);
        Assert.Equal(new Rect2(12, 34, 31, 47), frame.TextSurfaces.Get(new BaseTokenTarget(Family.TokenId, Family.BindingId)).Bounds);
        var ruby = frame.FinalGeometry.Tokens[0].Clusters[1];
        Assert.Equal(new Rect2(12, 24, 19, 28), frame.TextSurfaces.Get(ruby.Target).Bounds);
        Assert.Throws<EffectOutputException>(() => frame.TextSurfaces.Get(new TokenFamilyTarget(Family.TokenId, new("other"))));
        var wrong = Output(Frame(), 4);
        Assert.Throws<EffectOutputException>(() => wrong.DrawTextSurface(Id, source, Affine2.Identity));
        var output = Output(frame, 4);
        frame.Particles.Invalidate();
        Assert.Throws<EffectOutputException>(() => source.Bounds);
        Assert.Throws<EffectOutputException>(() => output.DrawTextSurface(Id, source, Affine2.Identity));
        Assert.Throws<EffectOutputException>(() => Frame(false).TextSurfaces.Get(Family));
    }

    [Fact]
    public void 只有有界具名全局输出可复用文字且透明和网格同样计费()
    {
        var frame = Frame();
        var source = frame.TextSurfaces.Get(Family);
        var over = Output(frame, 3);
        Assert.Equal("VisualOutputBudgetExceeded",
            Assert.Throws<EffectOutputException>(() => over.DrawTextSurface(Id, source, Affine2.Identity, 0)).Code);
        Assert.Throws<EffectOutputException>(() => over.Complete());
        Assert.Throws<EffectOutputException>(() => Output(frame, 4).DrawTextInstances(Id, source, [Affine2.Identity, Affine2.Identity]));
        Assert.Throws<EffectOutputException>(() => Output(frame, 4).DrawTextSurface(Id, source, Affine2.Identity, double.NaN));
        Assert.Throws<EffectOutputException>(() => Output(frame, 4).DrawTextSurface(Id, source, default));
        Assert.Throws<EffectOutputException>(() => Output(frame, 4, VisualLayer.BehindLine));
        var output = Output(frame, 6);
        output.DrawMesh2D(Id, Mesh.Grid(source.Bounds, 1, 2), source);
        var batch = Assert.IsType<TextSurfaceBatch>(Assert.Single(output.Complete()));
        frame.Particles.Invalidate();
        Assert.True(batch.IsValid);
        Assert.Equal(6L, batch.ItemCount);
        Assert.True(OverlayMemoryCost.Estimate(batch) >= 6L * 64);
        Assert.Equal(new TextTarget.Family(Family), batch.Source.Target);
        Assert.Equal(TextSurfaceParts.FillAndStroke, batch.Source.Parts);
    }

    private static VisualOutput Output(VisualFrame frame, int vertices, VisualLayer layer = VisualLayer.AboveText)
        => new(Owner, [CapabilityNames.VisualsTextSurface], [new(Id, VisualPrimitiveKind.TextSurface, layer, vertices)],
            ResourceCatalog.Empty) { Scope = frame.FinalGeometry };

    private static VisualFrame Frame(bool grant = true)
    {
        ContentCatalog content = new([], [], [], []);
        DeclareContext source = new(content, new(content, [], [], [], []), ParameterValues.Empty, AudioFeatures.NotAnalyzed,
            ResourceCatalog.Empty, 0, TimelineIndex.Empty, new(1920, 1080), Owner)
            { GrantedCapabilities = grant ? [CapabilityNames.VisualsTextSurface] : [] };
        var basic = new GeometrySample { AdvanceBounds = new(1, 2, 22, 30), InkBounds = new(2, 14, 21, 27),
            Baseline = new(1, 25), BaseWorldMatrix = Affine2.Translation(10, 20), CanTransformIndependently = true };
        var ruby = basic with { InkBounds = new(2, 4, 9, 8) };
        TokenGeometrySample token = new()
        {
            WithRuby = Family, BaseOnly = new(Family.TokenId, Family.BindingId), BaseGeometry = basic, FamilyGeometry = basic,
            LineId = new("line"), BranchId = new("branch"), Clusters =
            [
                new(new(Family.TokenId, Family.BindingId, new("unit"), 0), [Family.TokenId], 0, 1, basic),
                new(new(Family.TokenId, Family.BindingId, new("ruby"), 0, new("reading")), [Family.TokenId], 0, 1, ruby),
            ]
        };
        ParticleFrame lease = new(Owner, 0, [], new(new(0, 0), []));
        return new(source, 0, new EffectBinding.Project(), OutputMode.Transparent,
            new() { TimeUs = 0, Presentations = new(), Tokens = [token] }, lease);
    }
}
