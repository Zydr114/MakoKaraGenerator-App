using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V25VisualOutputTests
{
    private static readonly OutputId Id = new("quad");
    private static readonly Mesh2D Quad = Mesh.Grid(new(0, 0, 1, 1), 1, 1);
    private static readonly EffectInstanceId Owner = new("mesh");

    [Fact]
    public void 每实例按完整网格计费且顶点超限使本次请求失败()
    {
        VisualOutput output = new(Owner, [CapabilityNames.VisualsInstances],
            [new(Id, VisualPrimitiveKind.Instances, VisualLayer.AboveText, 7)], ResourceCatalog.Empty);
        var failure = Assert.Throws<EffectOutputException>(() => output.DrawInstances(Id, Quad, [Affine2.Identity, Affine2.Identity]));
        Assert.Equal("VisualOutputBudgetExceeded", failure.Code);
        Assert.Same(failure, Assert.Throws<EffectOutputException>(() => output.Complete()));
        long charged = 0;
        VisualOutput accepted = new(Owner, [CapabilityNames.VisualsInstances],
            [new(Id, VisualPrimitiveKind.Instances, VisualLayer.AboveText, 8)], ResourceCatalog.Empty, null, bytes => charged += bytes);
        accepted.DrawInstances(Id, Quad, [Affine2.Identity, Affine2.Translation(10, 10)]);
        var batch = Assert.Single(accepted.Complete());
        Assert.Equal(8, batch.ItemCount);
        Assert.Equal(256 + 2 * (4 * 64 + 6 * 8 + 64), charged);
        Assert.Equal(OverlayMemoryCost.Estimate(batch), charged);
    }

    [Fact]
    public void 扩展层校验作用域与权限且旧声明不能冒用动态类型()
    {
        VisualOutputDeclaration scoped = new(Id, VisualPrimitiveKind.Mesh2D, VisualLayer.AboveLine, 4);
        Assert.Equal("InvalidVisualDeclaration", Assert.Throws<EffectOutputException>(() =>
            new VisualOutput(Owner, [], [new(Id, VisualPrimitiveKind.Mesh2D, OverlayLayer.AboveText)], ResourceCatalog.Empty)).Code);
        VisualOutput denied = new(Owner, [CapabilityNames.VisualsMesh2D], [scoped], ResourceCatalog.Empty);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => denied.DrawMesh2D(Id, Quad)).Code);
        VisualOutput authorized = new(Owner, [CapabilityNames.VisualsMesh2D, CapabilityNames.VisualsLayersExtended], [scoped], ResourceCatalog.Empty);
        Assert.Equal("InvalidVisualTarget", Assert.Throws<EffectOutputException>(() => authorized.DrawMesh2D(Id, Quad)).Code);
        var foreign = new ResourceCatalog("other", "sha256:" + new string('a', 64), [], [], ["test.png"]).GetImage("test.png");
        VisualOutput textured = new(Owner, [CapabilityNames.VisualsMesh2D],
            [new(Id, VisualPrimitiveKind.Mesh2D, VisualLayer.AboveText, 4, foreign)], ResourceCatalog.Empty);
        Assert.Equal("InvalidSpriteResource", Assert.Throws<EffectOutputException>(() => textured.DrawMesh2D(Id, Quad)).Code);
    }

    [Fact]
    public void 开放填充与退化实例无效()
    {
        VisualOutput invalid = new(Owner, [CapabilityNames.VisualsInstances, CapabilityNames.VisualsDynamicPath],
            [new(Id, VisualPrimitiveKind.Instances, VisualLayer.AboveText, 4),
             new(new("path"), VisualPrimitiveKind.DynamicPath, VisualLayer.BehindText, 5)], ResourceCatalog.Empty);
        Assert.Equal("InvalidOverlay", Assert.Throws<EffectOutputException>(() => invalid.DrawInstances(Id, Quad, [default])).Code);
        var open = new Path2Builder().MoveTo(new(0,0)).LineTo(new(1,0)).LineTo(new(0,1)).Build();
        Assert.Equal("InvalidOverlay", Assert.Throws<EffectOutputException>(() => invalid.DrawPath(new("path"), open, ColorRgba.White)).Code);
    }
}
