using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class GraphBindingBudgetTests
{
    private static readonly MaterialValue Ink = MaterialValue.Solid(ColorRgba.Black);

    [Fact]
    public void 字族基础字独立计数且空描边和多层描边与填充共用目标额度()
    {
        var frame = V2GraphOutputContractTests.Frame();
        var output = new TextOutput(frame, [CapabilityNames.StyleFill, CapabilityNames.StyleStroke]);
        var token = frame.Geometry[0];
        for (int i = 0; i < 128; i++)
            output.SetFill(token.WithRuby, TextState.Both, Ink);
        var stroke = new StrokeValue(2, Ink);
        for (int i = 0; i < 63; i++)
            output.SetStrokes(token.BaseOnly, TextState.Both, stroke, stroke);
        output.SetStrokes(token.BaseOnly, TextState.Both);
        output.SetFill(token.BaseOnly, TextState.Sung, Ink);
        var error = Assert.Throws<EffectOutputException>(() =>
            output.SetStrokes(token.BaseOnly, TextState.Unsung, stroke, stroke));
        Assert.Equal("GraphOutputBudgetExceeded", error.Code);
        Assert.True(error.IsEngineBudgetFailure);
        Assert.Contains("单实例求值", error.Message);
        Assert.Contains("单目标材质写入次数", error.Message);
        Assert.Contains("已用 255，本次申请 2，上限 256", error.Message);
        Assert.Contains("SetStrokes(Unsung, 2 层)", error.Message);
        Assert.Contains("基础字 token，装载 binding", error.Message);
        Assert.Same(error, Assert.Throws<EffectOutputException>(() => output.Complete()));
    }

    [Fact]
    public void 同一元素的不同装载及不同提示分别计数但不能换实例绕开同目标上限()
    {
        GraphBindingBudget budget = new(GraphBindingBudget.Scope.Frame);
        static TextWrite.Fill Fill(string binding) => new(new TokenFamilyTarget(new("t"), new(binding)), TextState.Sung, Ink);
        static TextWrite.Fill Mark(string cue) => new(new TextMarkTarget(new("mark"), new(cue), new("first")), TextState.Sung, Ink);
        foreach (var write in new[] { Fill("first"), Fill("exit"), Mark("cue1"), Mark("cue2") })
            for (int i = 0; i < 256; i++) budget.ChargeMaterial(write, default);
        var error = Assert.Throws<EffectOutputException>(() => budget.ChargeMaterial(Mark("cue1"), default));
        Assert.Contains("整帧跨实例合成", error.Message);
        Assert.Contains("标记 mark，提示 cue1，装载 first", error.Message);
        Assert.Contains("已用 256，本次申请 1，上限 256", error.Message);
    }

    [Fact]
    public void 图绑定和临时装饰及材质层互不挤占且层更新不占新层()
    {
        var frame = V2GraphOutputContractTests.Frame();
        var output = new TextOutput(frame, [CapabilityNames.ImageGraph, CapabilityNames.StyleFill,
            CapabilityNames.StyleGlowTransient, CapabilityNames.StyleShadowTransient, CapabilityNames.MaterialLayerTransient]);
        TextTarget target = frame.Geometry[0].WithRuby;
        var value = new GraphBindingValue(frame.Resources.GetGraph("first"), ParameterValues.Empty, GraphUniformValues.Empty, GraphTransformValues.Empty);
        for (int i = 0; i < 256; i++)
        {
            output.SetFill(target, TextState.Sung, Ink);
            output.BindGraph(target, value);
            if (i % 2 == 0) output.AddGlow(target, TextState.Sung, new(ColorRgba.White));
            else output.AddShadow(target, TextState.Sung, new(ColorRgba.Black));
            var layer = output.AddMaterialLayer(target, TextState.Both, MaterialPart.Fill, Ink);
            output.SetLayerOpacity(layer, .5);
        }
        var error = Assert.Throws<EffectOutputException>(() =>
            output.AddMaterialLayer(target, TextState.Sung, MaterialPart.Fill, Ink));
        Assert.Contains("临时材质层数超限", error.Message);
        Assert.Contains("已用 256，本次申请 1，上限 256", error.Message);
        Assert.Same(error, Assert.Throws<EffectOutputException>(() => output.Complete()));
    }

    [Fact]
    public void 不同实例的同号层独立限次且全部快照共用标量额度()
    {
        GraphBindingBudget budget = new(GraphBindingBudget.Scope.Frame);
        TextTarget target = new BaseTokenTarget(new("token"), new("binding"));
        var layer = new TextWrite.MaterialLayer(target, 1, TextState.Sung, MaterialPart.Fill, Ink, BlendMode.Normal, 1);
        for (int instance = 0; instance < 64; instance++)
            for (int i = 0; i < 256; i++) budget.ChargeLayer(new($"fx{instance}"), layer, default);
        var error = Assert.Throws<EffectOutputException>(() => budget.ChargeMaterial(new TextWrite.Fill(target, TextState.Sung, Ink), default));
        Assert.Contains("验证标量数超限", error.Message);
        Assert.Contains("已用 65536，本次申请 4，上限 65536", error.Message);
    }

    [Fact]
    public void 辉光声明有独立的上限和诊断()
    {
        var source = V2GraphOutputContractTests.Frame().Source;
        for (int i = 0; i < 256; i++) source.GlowSlot($"glow{i}", 1, 1);
        var error = Assert.Throws<EffectOutputException>(() => source.GlowSlot("extra", 1, 1));
        Assert.True(error.IsEngineBudgetFailure);
        Assert.Contains("GlowSlot", error.Message);
        Assert.Contains("已用 256，本次申请 1，上限 256", error.Message);
    }
}
