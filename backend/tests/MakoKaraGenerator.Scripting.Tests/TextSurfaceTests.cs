using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed partial class TextSurfaceTests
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

    [Fact]
    public void 残影从旧到新只引用当前表面且截断时重新计算实际输出数()
    {
        var frame = Frame(timeUs: 200000);
        frame.Source.DeclareHistory(4, 40000);
        frame.Source.CloseDeclarations();
        Assert.Throws<EffectOutputException>(() => frame.Source.DeclareCut(123));
        var scene = frame.FinalGeometry;
        int calls = 0;
        var history = new GeometryHistory(frame.Source, scene, 100000, time =>
        {
            calls++;
            var token = scene.Tokens[0];
            var then = token.FamilyGeometry with { BaseWorldMatrix = Affine2.Translation(time / 10000d, 40) };
            return scene with { TimeUs = time, Tokens = [token with { FamilyGeometry = then }] };
        });
        var surface = frame.TextSurfaces.Get(Family);
        var output = new VisualOutput(Owner, [CapabilityNames.VisualsTextSurface, CapabilityNames.VisualsAfterimages,
            CapabilityNames.GeometryHistory], [new(Id, VisualPrimitiveKind.TextSurface, VisualLayer.BehindText, 8)],
            ResourceCatalog.Empty) { Scope = scene, History = history };
        output.DrawAfterimages(Id, surface, 4, 40000, .5);
        var batch = Assert.IsType<TextSurfaceBatch>(Assert.Single(output.Complete()));
        Assert.Equal(200000, batch.Source.TimeUs);
        Assert.Equal([.25, .5], batch.Opacities.ToArray());
        Assert.Equal([Affine2.Translation(2, 20), Affine2.Translation(6, 20)], batch.Transforms.ToArray());
        Assert.Null(history.At(80000, Family));
        Assert.Null(history.At(120000, Family with { BindingId = new("other") }));
        Assert.Throws<EffectOutputException>(() => history.At(180000, Family));
        Assert.Equal(2, calls);
        history.Invalidate();
        Assert.Throws<EffectOutputException>(() => history.At(120000, Family));
    }

    private static VisualOutput Output(VisualFrame frame, int vertices, VisualLayer layer = VisualLayer.AboveText)
        => new(Owner, [CapabilityNames.VisualsTextSurface], [new(Id, VisualPrimitiveKind.TextSurface, layer, vertices)],
            ResourceCatalog.Empty) { Scope = frame.FinalGeometry };

    private static VisualFrame Frame(bool grant = true, long timeUs = 0, bool replacement = false)
    {
        ContentCatalog content = new([], [], [], []);
        DeclareContext source = new(content, new(content, [], [], [], []), ParameterValues.Empty, AudioFeatures.NotAnalyzed,
            ResourceCatalog.Empty, 0, TimelineIndex.Empty, new(1920, 1080), Owner)
            { GrantedCapabilities = replacement ? [CapabilityNames.VisualsReplacement, CapabilityNames.VisualsTextSurface] : grant ? [CapabilityNames.VisualsTextSurface, CapabilityNames.GeometryHistory] : [] };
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
        ParticleFrame lease = new(Owner, timeUs, [], new(new(0, timeUs), []));
        return new(source, timeUs, new EffectBinding.Project(), OutputMode.Transparent,
            new() { TimeUs = timeUs, Presentations = new(), Tokens = [token] }, lease);
    }
}
