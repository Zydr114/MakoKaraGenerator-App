using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class VisualAttachmentTests
{
    private static readonly ResourceCatalog Assets = new("demo", "sha256:" + new string('a', 64), [], [],
        ["f.png"], ["arrow"], ImmutableDictionary<string, ImmutableArray<string>>.Empty.Add("icon", ["small"]));
    private static readonly Sprite Picture = new(Assets.GetImage("f.png"), Affine2.Identity, ColorRgba.White);
    private static readonly OutputId Image = new("image");
    private static readonly OutputId Vector = new("vector");
    private static readonly OutputId Atlas = new("atlas");
    private static readonly OutputId MeshId = new("mesh");

    private static VisualOutput Writer(VisualFrame frame, bool grant = true, bool declared = true,
        int limit = 20, Action<long>? charge = null) => new(new("sweep"),
        grant ? [CapabilityNames.SweepInk, CapabilityNames.SweepMask, CapabilityNames.VisualsAttachment,
            CapabilityNames.VisualsSprites, CapabilityNames.VisualsPaths, CapabilityNames.VisualsMesh2D,
            CapabilityNames.SvgVector, CapabilityNames.SvgAtlas] : [CapabilityNames.VisualsSprites],
        [
            new(Image, VisualPrimitiveKind.Sprites, OverlayLayer.AboveText),
            new(Vector, VisualPrimitiveKind.Paths, OverlayLayer.BehindText, VisualResourceKind.SvgVector),
            new(Atlas, VisualPrimitiveKind.Sprites, OverlayLayer.AboveText, VisualResourceKind.SvgAtlas),
            new(MeshId, VisualPrimitiveKind.Mesh2D, VisualLayer.AboveText, 6),
        ], Assets, new(limit), charge)
        {
            Scope = frame.FinalGeometry,
            AttachmentGeometry = frame.Particles.Geometry(in frame),
            AcceptsAttachment = (_, _) => declared,
        };

    [Fact]
    public void 扫字图元共享资源预算且同名追加保持顺序()
    {
        var frame = VisualSweepTests.Create();
        var target = frame.FinalGeometry.Tokens[0].Clusters[0].Target;
        long cost = 0;
        var writer = Writer(frame, charge: bytes => cost += bytes);
        var field = frame.Sweep.Get(target);
        writer.DrawSweptSprite(Image, Picture, field, SweepRegion.Sung);
        writer.DrawSweptSprite(Image, Picture, field, SweepRegion.Unsung);
        writer.DrawAttachedSprite(Image, target, Picture);
        writer.DrawSweptVector(Vector, new(Assets.GetVector("arrow"), Affine2.Identity, ColorRgba.White), field, SweepRegion.Front);
        writer.DrawSweptAtlasSprite(Atlas, new(Assets.GetSprite("icon", "small"), Affine2.Identity, ColorRgba.White), field, SweepRegion.AheadOfFront);
        writer.DrawSweptMesh2D(MeshId, Mesh.Grid(new(1, 2, 3, 4), 1, 1), field, SweepRegion.Full);
        var batches = writer.Complete();
        Assert.Equal(4, batches.Length);
        Assert.Equal(9, batches.Sum(item => item.ItemCount));
        Assert.Equal(cost, batches.Sum(OverlayMemoryCost.Estimate));
        var images = Assert.IsType<AttachedBatch>(batches.Single(item => item.Id == Image));
        Assert.Equal(10, images.Items[0].Attachment.Mask.Right);
        Assert.Equal(10, images.Items[1].Attachment.Mask.Left);
        Assert.Equal(new Point2(20, 5), images.Items[2].Attachment.Origin);
    }

    [Fact]
    public void 拒绝跨阶段遮罩和未声明能力及错误资源()
    {
        var frame = VisualSweepTests.Create();
        var target = frame.FinalGeometry.Tokens[0].Clusters[0].Target;
        var writer = Writer(frame);
        var foreign = new ResourceCatalog("other", Assets.Revision!, [], [], ["f.png"]);
        var picture = new Sprite(foreign.GetImage("f.png"), Affine2.Identity, ColorRgba.White);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() =>
            Writer(frame, grant: false).DrawAttachedSprite(Image, target, Picture)).Code);
        Assert.Equal("UndeclaredPackageOutput", Assert.Throws<EffectOutputException>(() =>
            Writer(frame, declared: false).DrawAttachedSprite(Image, target, Picture)).Code);
        Assert.Equal("InvalidVisualTarget", Assert.Throws<EffectOutputException>(() =>
            writer.DrawSweptSprite(Image, Picture, VisualSweepTests.Create().Sweep.Get(target), SweepRegion.Full)).Code);
        Assert.Equal("InvalidSpriteResource", Assert.Throws<EffectOutputException>(() => writer.DrawAttachedSprite(Image, target, picture)).Code);
        Assert.Equal("InvalidVisualTarget", Assert.Throws<EffectOutputException>(() =>
            writer.DrawAttachedSprite(Image, new BaseTokenTarget(target.TokenId, new("other")), Picture)).Code);
        writer.DrawAttachedSprite(Image, target, Picture);
        Assert.Equal("DuplicateOverlayBatch", Assert.Throws<EffectOutputException>(() => writer.DrawSprite(Image, Picture, OverlayLayer.AboveText)).Code);
        Assert.Single(writer.Complete());
    }

    [Fact]
    public void 同名追加的总顶点和图元限额不可绕过()
    {
        var frame = VisualSweepTests.Create();
        var target = frame.FinalGeometry.Tokens[0].Clusters[0].Target;
        var mesh = Mesh.Grid(new(1, 2, 3, 4), 1, 1);
        var writer = Writer(frame);
        writer.DrawAttachedMesh2D(MeshId, target, mesh);
        Assert.Equal("VisualOutputBudgetExceeded", Assert.Throws<EffectOutputException>(() => writer.DrawAttachedMesh2D(MeshId, target, mesh)).Code);
        Assert.Throws<EffectOutputException>(() => writer.Complete());
        writer = Writer(frame, limit: 1);
        writer.DrawAttachedSprite(Image, target, Picture);
        Assert.Equal("VisualOutputBudgetExceeded", Assert.Throws<EffectOutputException>(() => writer.DrawAttachedSprite(Image, target, Picture)).Code);
        Assert.Throws<EffectOutputException>(() => writer.Complete());
    }
}
