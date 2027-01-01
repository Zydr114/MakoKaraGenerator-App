using System.Reflection;
using System.Text.Json;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.MkfxCli.Commands;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class ApiContractTests
{
    [Fact]
    public async Task ReplacementManifestFragmentIsAcceptedAndOnlyTargetsCapturableText()
    {
        var contract = Assert.IsType<ApiContract>(ApiContracts.Lookup("TextOutput", "RequestReplacement", ""));
        Assert.Equal(["visuals.textSurface", "visuals.replacement"], contract.Requires);
        Assert.Equal(["line", "tokenFamily", "baseToken", "cluster"], contract.Outputs.Select(o => o.Target));
        Assert.All(contract.Outputs, o => Assert.Equal("VisualTransform", o.Kind));
        Assert.Contains("GrantedTargets", contract.Notes);
        Assert.Contains("ReplaceWithMesh", contract.Notes);

        var temp = Directory.CreateTempSubdirectory("mkfx-api-contract-");
        try
        {
            string path = Path.Combine(temp.FullName, "Bend");
            Assert.Equal(0, InitCommand.Run([path, "--flat", "--quiet"]));
            string manifest = Path.Combine(path, "manifest.json");
            var root = JsonNode.Parse(await File.ReadAllTextAsync(manifest))!.AsObject();
            foreach (var field in JsonSerializer.SerializeToNode(contract.ManifestExample)!.AsObject())
                root[field.Key] = field.Value?.DeepClone();
            await File.WriteAllTextAsync(manifest, root.ToJsonString());
            var definition = EffectPackageDefinition.Read(await EffectPackageStorage.ReadSupportedDirectoryAsync(path));
            var output = Assert.Single(Assert.Single(definition.Controllers).Outputs);
            Assert.Equal("VisualTransform", output.Kind);
            Assert.Equal("line", output.Target);
            Assert.Equal(contract.Requires.Order(), output.Requires.Order());
        }
        finally { temp.Delete(true); }
    }

    [Fact]
    public void EverySdkOutputMethodHasKnownCapabilityNames()
    {
        foreach (var type in new[] { typeof(TextOutput), typeof(VisualOutput) })
        foreach (var method in type.GetMethods(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
        {
            var contract = Assert.IsType<ApiContract>(ApiContracts.Lookup(type.Name, method.Name, method.ToString()!));
            Assert.NotEmpty(contract.Outputs);
            foreach (string capability in contract.Requires.Concat(contract.Outputs.SelectMany(o => o.Requires)))
                Assert.Contains(capability, CapabilityNames.All);
        }
    }

    [Theory]
    [InlineData("VisualOutput", "DrawMesh2D", "TextSurface surface", "visuals.textSurface", "visuals.mesh2d")]
    [InlineData("VisualOutput", "DrawMesh2D", "TextTarget? target", "visuals.mesh2d", "visuals.textSurface")]
    [InlineData("TextOutput", "AppendGraph", "GraphResource graph", "graph.params.dynamic", "material.uniform")]
    [InlineData("TextOutput", "AppendGraph", "GraphHandle graph", "image.graph.weight", "graph.params.dynamic")]
    [InlineData("TextOutput", "AddMaterialLayer", "MaterialResource material", "graph.params.dynamic", "material.uniform")]
    [InlineData("TextOutput", "AddMaterialLayer", "MaterialValue material", "material.layer.transient", "graph.params.dynamic")]
    public void OverloadsKeepDifferentRequirements(string type, string method, string parameter, string expected, string excluded)
    {
        var contract = Assert.IsType<ApiContract>(ApiContracts.Lookup(type, method, parameter));
        Assert.Contains(expected, contract.Requires);
        Assert.DoesNotContain(excluded, contract.Requires);
    }

    [Fact]
    public void PerTargetAndReadOnlyRequirementsAreUnambiguous()
    {
        var opacity = Assert.IsType<ApiContract>(ApiContracts.Lookup("TextOutput", "MultiplyOpacity", ""));
        Assert.Empty(opacity.Requires);
        Assert.DoesNotContain(opacity.Outputs, o => o.Target == "textMark");
        Assert.Equal(["cluster.opacity"], opacity.Outputs.Single(o => o.Target == "cluster").Requires);
        var events = Assert.IsType<ApiContract>(ApiContracts.Lookup("VisualFrame", "Events", ""));
        Assert.Equal(["timeline.events.v2"], events.Requires);
        Assert.Empty(events.Outputs);
        var mesh = Assert.IsType<ApiContract>(ApiContracts.Lookup("Mesh", "FragmentsPadded", ""));
        Assert.Empty(mesh.Requires);
        Assert.Empty(mesh.Outputs);
        Assert.Null(ApiContracts.Lookup("TextOutput", "Unknown", ""));
    }
}
