using MakoKaraGenerator.Scripting.V2;
using Xunit;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class StyleWriterContractTests
{
    private static readonly TokenFamilyTarget Target = new(new("token"), new("binding"));
    private static readonly MaterialValue White = MaterialValue.Solid(new(1, 1, 1, 1));
    private static readonly MaterialValue Red = MaterialValue.Solid(new(1, 0, 0, 1));
    private static readonly StyleView Basis = TestStyles.View(White, White, new(2, White), new(new(0, 0, 0, .5)), .5);
    private static readonly BaselineStyles Baseline = new([new(Target.TokenId, Basis)]);
    private static TextOutput Output(bool independent = true, params string[] capabilities)
    {
        var frame = V2PackageTestHelper.CreateTextFrame(independent: independent, baseline: Baseline);
        return new(in frame, [.. capabilities.Length == 0
            ? [CapabilityNames.StyleFill, CapabilityNames.StyleStroke, CapabilityNames.StyleShadow, CapabilityNames.TokenOpacity]
            : capabilities]);
    }
    [Fact]
    public void 写入需要声明能力真实装载目标且结束后不能复用()
    {
        var undeclared = Output(capabilities: [CapabilityNames.TokenAffine]);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => undeclared.SetFill(new TextTarget.Family(Target), TextState.Sung, Red)).Code);
        Assert.Equal("TargetOutsideBinding", Assert.Throws<EffectOutputException>(() => Output().SetFill(new TextTarget.Family(new TokenFamilyTarget(Target.TokenId, new("wrong"))), TextState.Sung, Red)).Code);
        var output = Output();
        output.SetFill(new TextTarget.Family(Target), TextState.Sung, Red);
        var write = Assert.IsType<TextWrite.Fill>(Assert.Single(output.Complete().Writes));
        Assert.Equal(Red, write.Material);
        Assert.Equal("InvalidOutputStage", Assert.Throws<EffectOutputException>(() => output.SetShadow(new TextTarget.Family(Target), TextState.Unsung, null)).Code);
        Assert.Equal(White, Baseline.Get(Target).Sung.Fill);
    }
    [Fact]
    public void 临时光阴影保留状态权重与精确调用顺序()
    {
        var output = Output(capabilities: [CapabilityNames.StyleGlowTransient, CapabilityNames.StyleShadowTransient]);
        var target = new TextTarget.Family(Target);
        var glow = new GlowValue(new(1, .2, .1, 1), blurRadiusPx: 5, spreadPx: 2);
        var shadow = new ShadowValue(new(0, 0, 0, .5), distancePx: 3);
        output.AddGlow(target, TextState.Both, glow, .25);
        output.CrossFadeGlow(target, TextState.Sung, glow, .75);
        output.AddShadow(target, TextState.Unsung, shadow, .5);
        var writes = output.Complete().Writes;
        Assert.Collection(writes,
            item => Assert.Equal(TextState.Unsung, Assert.IsType<TextWrite.TransientGlow>(item).State),
            item => Assert.Equal(TextState.Sung, Assert.IsType<TextWrite.TransientGlow>(item).State),
            item => Assert.True(Assert.IsType<TextWrite.TransientGlow>(item).CrossFade),
            item => Assert.Equal(.5, Assert.IsType<TextWrite.TransientShadow>(item).Weight));
        Assert.Equal(.25, Assert.IsType<TextWrite.TransientGlow>(writes[0]).Weight);
        Assert.Equal(.75, Assert.IsType<TextWrite.TransientGlow>(writes[2]).Weight);
    }
    [Fact]
    public void 临时装饰要求次版本能力并拒绝非法权重()
    {
        var target = new TextTarget.Family(Target);
        var glow = new GlowValue(new(1, 1, 1, 1));
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => Output().AddGlow(target, TextState.Unsung, glow)).Code);
        Assert.Equal("InvalidTransientStyleWeight", Assert.Throws<EffectOutputException>(() =>
            Output(capabilities: [CapabilityNames.StyleGlowTransient]).AddGlow(target, TextState.Unsung, glow, double.NaN)).Code);
        var failed = Output(capabilities: [CapabilityNames.StyleGlowTransient]);
        var error = Assert.Throws<EffectOutputException>(() => failed.CrossFadeGlow(target, TextState.Unsung, glow, 1.01));
        Assert.Same(error, Assert.Throws<EffectOutputException>(() => failed.Complete()));
    }
    [Fact]
    public void GlowSlot在Declare固定范围并拒绝外部槽与超限写入()
    {
        var frame = V2PackageTestHelper.CreateTextFrame();
        var slot = frame.Source.GlowSlot("entrance", maxBlurPx: 8, maxSpreadPx: 3, GlowScope.Shared);
        Assert.Equal(GlowScope.PerFamily, frame.Source.GlowSlot("default", 8, 3).Scope);
        Assert.Equal(GlowScope.PerCluster, frame.Source.GlowSlot("single", 8, 3, GlowScope.PerCluster).Scope);
        Assert.Throws<ArgumentOutOfRangeException>(() => frame.Source.GlowSlot("invalid", 8, 3, (GlowScope)42));
        frame.Source.CloseDeclarations();
        Assert.Equal("InvalidOutputStage", Assert.Throws<EffectOutputException>(() => frame.Source.GlowSlot("late", 1, 1)).Code);
        var output = new TextOutput(in frame, [CapabilityNames.StyleGlowTransient]);
        var target = new TextTarget.Family(Target);
        output.Glow(target, TextState.Unsung, slot, new(new(1, .4, .1, 1), blurRadiusPx: 8, spreadPx: 3), .5);
        var write = Assert.IsType<TextWrite.TransientGlow>(Assert.Single(output.Complete().Writes));
        Assert.Equal(slot.Id, write.SlotId);
        Assert.Equal(GlowScope.Shared, write.Scope);

        var tooLarge = new TextOutput(in frame, [CapabilityNames.StyleGlowTransient]);
        Assert.Equal("GlowSlotRangeExceeded", Assert.Throws<EffectOutputException>(() => tooLarge.Glow(target, TextState.Unsung,
            slot, new(new(1, 1, 1, 1), blurRadiusPx: 8.01))).Code);
        var foreign = new GlowSlot(new("other"), slot.Id, slot.MaxBlurPx, slot.MaxSpreadPx);
        var wrongOwner = new TextOutput(in frame, [CapabilityNames.StyleGlowTransient]);
        Assert.Equal("UndeclaredGlowSlot", Assert.Throws<EffectOutputException>(() => wrongOwner.Glow(target, TextState.Unsung,
            foreign, new(new(1, 1, 1, 1)))).Code);
    }
    [Fact]
    public void 零权重仍校验临时光和阴影的采样范围()
    {
        var target = new TextTarget.Family(Target);
        var glow = Output(capabilities: [CapabilityNames.StyleGlowTransient]);
        var shadow = Output(capabilities: [CapabilityNames.StyleShadowTransient]);
        Assert.Equal("UnsupportedNativeStyleValues", Assert.Throws<EffectOutputException>(() =>
            glow.AddGlow(target, TextState.Unsung, new(ColorRgba.White, blurRadiusPx: double.MaxValue), 0)).Code);
        Assert.Equal("UnsupportedNativeStyleValues", Assert.Throws<EffectOutputException>(() =>
            shadow.AddShadow(target, TextState.Sung, new(ColorRgba.Black, distancePx: 1e10), 0)).Code);
        Assert.Throws<EffectOutputException>(() => glow.Complete());
        Assert.Throws<EffectOutputException>(() => shadow.Complete());
    }

    [Fact]
    public void 临时写入共用固定图材质事务预算并累计两态记录()
    {
        var output = Output(capabilities: [CapabilityNames.StyleGlowTransient]);
        var target = new TextTarget.Family(Target);
        var glow = new GlowValue(new(1, 1, 1, 1));
        for (int index = 0; index < 128; index++) output.AddGlow(target, TextState.Both, glow);
        var error = Assert.Throws<EffectOutputException>(() => output.AddGlow(target, TextState.Unsung, glow));
        Assert.Equal("GraphOutputBudgetExceeded", error.Code);
        Assert.Same(error, Assert.Throws<EffectOutputException>(() => output.Complete()));
    }
    [Fact]
    public void 未写入与显式关闭分开且后项Set可以恢复静态基线()
    {
        var output = Output();
        var target = new TextTarget.Family(Target);
        output.SetFill(target, TextState.Sung, Red); output.SetFill(target, TextState.Sung, White);
        output.SetStrokes(target, TextState.Unsung); output.SetShadow(target, TextState.Unsung, null);
        output.MultiplyOpacity(target, .5); output.MultiplyOpacity(target, .5);
        var writes = output.Complete().Writes;
        Assert.Equal(6, writes.Length);
        Assert.Equal(White, Assert.IsType<TextWrite.Fill>(writes[1]).Material);
        Assert.Empty(Assert.IsType<TextWrite.Strokes>(writes[2]).Layers);
        Assert.Null(Assert.IsType<TextWrite.Shadow>(writes[3]).Value);
        Assert.Equal(Basis, new StyleUpdate().Apply(Basis));
        Assert.Equal(White, new StyleUpdate(sung: new(fill: Red)).Then(new(sung: new(fill: White))).Apply(Basis).Sung.Fill);
    }
    [Theory]
    [InlineData(-1)]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    public void 非法alpha系数报告而不夹值(double value) => Assert.Throws<ArgumentOutOfRangeException>(() => new StyleUpdate(opacityFactor: value));
    [Fact]
    public void 最终alpha越界与系数组合溢出均失败()
    {
        Assert.Equal("InvalidStyleOpacity", Assert.Throws<EffectOutputException>(() => new StyleUpdate(opacityFactor: 3).Apply(Basis)).Code);
        Assert.Equal("InvalidStyleOpacity", Assert.Throws<EffectOutputException>(() => new StyleUpdate(opacityFactor: 1e300).Then(new(opacityFactor: 1e300))).Code);
    }
    [Fact]
    public void 共享字簇拒绝独立样式写入()
    {
        var output = Output(independent: false);
        Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => output.SetFill(new TextTarget.Family(Target), TextState.Sung, White)).Code);
        var changed = Output(independent: false);
        Assert.Equal("UnsupportedGlyphPartition", Assert.Throws<EffectOutputException>(() => changed.SetFill(new TextTarget.Family(Target), TextState.Sung, Red)).Code);
    }
    [Fact]
    public void 渐变保持色标原序硬边与完整参数且不猜基色()
    {
        GradientValue value = new([new(0, new(1, 0, 0, 1)), new(.5, new(1, 0, 0, 1)), new(.5, new(0, 1, 0, 1)), new(1, new(0, 0, 1, .5))],
            GradientKind.Radial, 31, GradientCoordinateSpace.Canvas, GradientColorSpace.Hsv, GradientHuePath.Longer, .3, .7, .4, .8);
        Assert.Equal(value, new GradientValue([.. value.Stops], value.Kind, value.AngleDegrees, value.CoordinateSpace, value.ColorSpace,
            value.HuePath, value.CenterX, value.CenterY, value.RadiusX, value.RadiusY));
        Assert.Equal(value, ((MaterialValue.GradientMaterial)MaterialValue.Gradient(value)).Value);
        var style = TestStyles.View(White, MaterialValue.Gradient(value), null, null, 1);
        Assert.Equal("BaselineMaterialNotSolid", Assert.Throws<EffectOutputException>(() => style.RequireSungSolidColor()).Code);
        Assert.Throws<ArgumentException>(() => new GradientValue([new(0, default), new(.8, default), new(.2, default), new(1, default)]));
        Assert.Throws<ArgumentException>(() => new GradientValue([new(.1, default), new(1, default)]));
        Assert.Throws<ArgumentOutOfRangeException>(() => new GradientStop(double.NaN, default));
    }
    [Fact]
    public void 分层渐变按颜色与分界展开为硬边色标且坐标只有画布整行按单字()
    {
        ColorRgba red = new(1, 0, 0, 1), green = new(0, 1, 0, .5), blue = new(0, 0, 1, 1);
        var bands = GradientValue.Bands([red, green, blue], [.25, .75], GradientKind.Radial, 10, GradientCoordinateSpace.Glyph, .4, .6, .3, .2);
        Assert.Equal(new GradientValue([new(0, red), new(.25, red), new(.25, green), new(.75, green), new(.75, blue), new(1, blue)],
            GradientKind.Radial, 10, GradientCoordinateSpace.Glyph, GradientColorSpace.LinearRgb, GradientHuePath.Shorter, .4, .6, .3, .2), bands);
        // 单层即整段纯色的两个色标。
        Assert.Equal(new GradientValue([new(0, red), new(1, red)]), GradientValue.Bands([red], []));
        Assert.Throws<ArgumentException>(() => GradientValue.Bands([], []));
        Assert.Throws<ArgumentException>(() => GradientValue.Bands([red, blue], []));
        Assert.Throws<ArgumentException>(() => GradientValue.Bands([red, blue], [0]));
        Assert.Throws<ArgumentException>(() => GradientValue.Bands([red, blue], [1]));
        Assert.Throws<ArgumentException>(() => GradientValue.Bands([red, blue], [double.NaN]));
        Assert.Throws<ArgumentException>(() => GradientValue.Bands([red, green, blue], [.5, .5]));
        Assert.Throws<ArgumentException>(() => GradientValue.Bands([red, green, blue], [.6, .4]));
        // 「演唱进度」坐标已删除（D-P3-7）：枚举只剩三档，旧数值不再是合法坐标。
        Assert.Equal([GradientCoordinateSpace.Canvas, GradientCoordinateSpace.Line, GradientCoordinateSpace.Glyph], Enum.GetValues<GradientCoordinateSpace>());
        Assert.Throws<ArgumentOutOfRangeException>(() => new GradientValue([new(0, red), new(1, blue)], coordinateSpace: (GradientCoordinateSpace)3));
    }
    [Fact]
    public void 包材质仅可引用固定资源修订()
    {
        var handle = new ResourceCatalog("package", "sha256:" + new string('a', 64), ["glass"], [], []).GetMaterial("glass");
        var output = Output();
        Assert.Equal("InvalidMaterialResource", Assert.Throws<EffectOutputException>(() => output.SetFill(new TextTarget.Family(Target), TextState.Sung,
            MaterialValue.PackageExport(handle, ParameterValues.Empty))).Code);
    }
}
