using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V24ShaderSlotTests
{
    private static ResourceCatalog Catalog()
    {
        var resources = new ResourceCatalog("test", "sha256:" + new string('a', 64), ["ink"], ["color"], ["image", "other"]);
        var types = new[] { UniformValueKind.Float, UniformValueKind.Float2, UniformValueKind.Float3,
            UniformValueKind.Float4, UniformValueKind.Color, UniformValueKind.Texture };
        var metadata = new ShaderMetadata(ParameterValues.Empty, types.ToImmutableDictionary(kind => ("node", kind.ToString())));
        return resources.WithShaderDefinitions(ImmutableDictionary<string, ShaderMetadata>.Empty.Add("ink", metadata).Add("color", metadata));
    }

    [Fact]
    public void 绑定在声明阶段校验节点与类型且求值期间隔离阶段()
    {
        var catalog = Catalog();
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => catalog.Graph("color")).Code);
        var resources = catalog.BeginShaderDeclarations();
        var graph = resources.Graph("color");
        Assert.Equal("ShaderSlotTypeMismatch", Assert.Throws<EffectOutputException>(() => graph.Color("node", "Float4")).Code);
        Assert.Equal("ShaderSlotUnknown", Assert.Throws<EffectOutputException>(() => graph.Texture("other", "Texture")).Code);
        var scalar = graph.Float("node", "Float");
        var v2 = graph.Float2("node", "Float2");
        var v3 = graph.Float3("node", "Float3");
        var v4 = graph.Float4("node", "Float4");
        var color = graph.Color("node", "Color");
        var texture = graph.Texture("node", "Texture");
        var material = resources.Material("ink");
        var ink = material.Float("node", "Float");
        var frame = V2GraphOutputContractTests.Frame(resources: resources);
        frame.Source.CloseDeclarations();
        Assert.Equal("InvalidOutputStage", Assert.Throws<EffectOutputException>(() => graph.Float("node", "Float")).Code);
        Assert.Throws<EffectOutputException>(() => resources.Material("ink"));

        var target = frame.Geometry[0].WithRuby;
        var output = new TextOutput(frame, ["graph.params.dynamic", "image.graph", "image.graph.weight", "material.uniform", "style.fill"]);
        var first = output.AppendGraph(target, graph, .8);
        var second = output.AppendGraph(target, graph);
        first.Set(scalar, .12345);
        first.Set(v2, new Vector2(1, 2));
        first.Set(v3, 3, 4, 5);
        first.Set(v4, 6, 7, 8, 9);
        first.Set(color, new ColorRgba(1, 1, 0, 1));
        first.Set(texture, resources.GetImage("image"));
        output.SetGraphWeight(first, .5);
        second.Set(scalar, .6);
        first.Set(scalar, .7);
        output.SetFill(target, TextState.Both, material.Value);
        output.BindMaterial(target, MaterialSlot.UnsungFill, material).Set(ink, .3);
        var writes = output.Complete().Writes;
        var stages = writes.OfType<TextWrite.GraphBinding>().ToArray();
        var a = stages.Last(item => item.Stage == 1);
        Assert.Equal(.5, a.Weight);
        Assert.Equal(6, a.Value.Uniforms.Values.Count);
        Assert.Equal(.7, a.Value.Uniforms.Values[("node", "Float")].Numbers.Single());
        Assert.Equal(resources.GetImage("image"), a.Value.Uniforms.Values[("node", "Texture")].Image);
        var b = stages.Last(item => item.Stage == 2);
        Assert.Equal(.6, Assert.Single(b.Value.Uniforms.Values).Value.Numbers.Single());
        Assert.Equal(.3, Assert.Single(writes.OfType<TextWrite.MaterialUniform>()).Value.Numbers.Single());
        Assert.Throws<EffectOutputException>(() => first.Set(scalar, 1));
    }

    [Theory]
    [InlineData("slot", "ShaderSlotOwnerMismatch")]
    [InlineData("image", "InvalidImageResource")]
    [InlineData("capability", "UndeclaredCapability")]
    [InlineData("resource", "ShaderResourceMismatch")]
    [InlineData("range", "ShaderUniformNativeRange")]
    public void 非法声明或写入锁存失败(string mode, string code)
    {
        var resources = Catalog().BeginShaderDeclarations();
        var graph = resources.Graph("color");
        var slot = graph.Float("node", "Float");
        var texture = graph.Texture("node", "Texture");
        var wrong = resources.Material("ink").Float("node", "Float");
        var foreign = Catalog().BeginShaderDeclarations().Graph("color");
        var frame = V2GraphOutputContractTests.Frame(resources: resources);
        frame.Source.CloseDeclarations();
        var output = new TextOutput(frame, mode == "capability" ? ["image.graph", "image.graph.weight"]
            : ["graph.params.dynamic", "image.graph", "image.graph.weight"]);
        var error = Assert.Throws<EffectOutputException>(() =>
        {
            var stage = output.AppendGraph(frame.Geometry[0].WithRuby, mode == "resource" ? foreign : graph);
            if (mode == "image")
                stage.Set(texture, new ResourceCatalog("test", "sha256:" + new string('b', 64), [], [], ["image"]).GetImage("image"));
            else stage.Set(mode == "slot" ? wrong : slot, 1e90);
        });
        Assert.Equal(code, error.Code);
        Assert.Same(error, Assert.Throws<EffectOutputException>(() => output.Complete()));
    }
}
