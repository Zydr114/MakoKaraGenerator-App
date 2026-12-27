using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V26MaterialLayerTests
{
    private static readonly MaterialValue Solid = MaterialValue.Solid(new(1, .25, .5, .8));

    [Fact]
    public void 同部件多层各自寻址且更新不取代初始追加次序()
    {
        var frame = V2GraphOutputContractTests.Frame();
        var output = new TextOutput(frame, [CapabilityNames.MaterialLayerTransient]);
        var first = output.AddMaterialLayer(frame.Geometry[0].WithRuby, TextState.Both, MaterialPart.Fill, Solid, BlendMode.Screen, .25);
        output.AddMaterialLayer(frame.Geometry[0].WithRuby, TextState.Sung, MaterialPart.Fill, Solid);
        output.SetLayerOpacity(first, .75);
        output.SetLayerBlendMode(first, BlendMode.SoftLight);
        var writes = output.Complete().Writes.OfType<TextWrite.MaterialLayer>().ToArray();
        Assert.Equal(4, writes.Length);
        Assert.Equal(writes[0].Id, writes[3].Id);
        Assert.NotEqual(writes[1].Id, writes[3].Id);
        Assert.Equal(.25, writes[0].Opacity);
        Assert.Equal(.75, writes[3].Opacity);
        Assert.Equal(BlendMode.SoftLight, writes[3].BlendMode);
        Assert.Throws<EffectOutputException>(() => output.SetLayerOpacity(first, .5));
    }

    [Theory]
    [InlineData("owner", "InvalidMaterialLayer")]
    [InlineData("blend", "InvalidBlendMode")]
    [InlineData("weight", "InvalidTransientStyleWeight")]
    [InlineData("part", "InvalidMaterialPart")]
    [InlineData("capability", "UndeclaredCapability")]
    [InlineData("uniform", "InvalidMaterialResource")]
    [InlineData("budget", "GraphOutputBudgetExceeded")]
    public void 非法写入锁存并累计完整预算(string reason, string code)
    {
        var frame = V2GraphOutputContractTests.Frame();
        var output = new TextOutput(frame, reason == "capability" ? [] : [CapabilityNames.MaterialLayerTransient, CapabilityNames.MaterialUniform]);
        var target = frame.Geometry[0].BaseOnly;
        var error = Assert.Throws<EffectOutputException>(() =>
        {
            var owner = reason == "owner" ? new TextOutput(frame, [CapabilityNames.MaterialLayerTransient]) : output;
            var layer = owner.AddMaterialLayer(target, TextState.Both, reason == "part" ? (MaterialPart)20 : MaterialPart.Stroke, Solid);
            if (reason == "budget") for (int i = 0; i < 256; i++) output.SetLayerOpacity(layer, .5);
            if (reason == "blend") output.SetLayerBlendMode(layer, (BlendMode)20);
            if (reason == "uniform") output.SetLayerUniform(layer, "node", "amount", UniformValue.Float(.5));
            output.SetLayerOpacity(layer, double.NaN);
        });
        Assert.Equal(code, error.Code);
        Assert.Same(error, Assert.Throws<EffectOutputException>(() => output.Complete()));
    }
}
