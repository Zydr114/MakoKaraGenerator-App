using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.MkfxCli.Commands;
using MakoKaraGenerator.MkfxCli.Runtime;
using MakoKaraGenerator.MkfxCli.Verification;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.MkfxCli.Tests;

public sealed class TypographyTests : IDisposable
{
    private readonly DirectoryInfo _temp = Directory.CreateTempSubdirectory("mkfx-typography-");
    private string Package => Path.Combine(_temp.FullName, "Accent");

    public void Dispose() => _temp.Delete(true);

    private async Task<CheckCommand.PackageCheckResult> CheckAsync(JsonObject root)
    {
        await File.WriteAllTextAsync(Path.Combine(Package, "manifest.json"), root.ToJsonString());
        return await CheckCommand.CheckSingleAsync(PackagePathResolver.ResolvePackageDirectory(Package),
            compiler: null, strict: true, CancellationToken.None);
    }

    [Theory]
    [InlineData("cluster.font", "cluster")]
    [InlineData("cluster.glyph", "cluster")]
    [InlineData("cluster.style", "cluster")]
    [InlineData("token.typography", "baseToken")]
    public async Task TypographyAndShapesRequireAnExplicitOutputButNotOpacity(string capability, string target)
    {
        Assert.Equal(0, InitCommand.Run([Package, "--flat", "--quiet"]));
        var root = JsonNode.Parse(await File.ReadAllTextAsync(Path.Combine(Package, "manifest.json")))!.AsObject();
        var outputs = root["exports"]![0]!["outputs"]!.AsArray();
        var write = outputs[1]!;
        write["target"] = target;
        root["requires"] = new JsonArray(capability, "typography.read");
        var missing = await CheckAsync(root);
        Assert.False(missing.Ok);
        Assert.Contains(missing.Errors, error => error.Contains(capability) && error.Contains("StyleModulation/" + target));
        write["requires"] = new JsonArray(capability);
        var correct = await CheckAsync(root);
        Assert.True(correct.Ok, string.Join('\n', correct.Errors));
        var definition = EffectPackageDefinition.Read(await EffectPackageStorage.ReadSupportedDirectoryAsync(Package));
        Assert.Contains(VerifyConfigLoader.BuildAutomatic(definition).Variants, v => v.SampleRubySegments);
    }

    [Theory]
    [InlineData("sweep.mask", "visuals.dynamicPath")]
    [InlineData("visuals.attachment", "visuals.mesh2d")]
    public async Task LocalVisualsRequireBothPlacementAndPrimitiveOnTheSameOverlay(string placement, string primitive)
    {
        Assert.Equal(0, InitCommand.Run([Package, "--flat", "--quiet"]));
        var root = JsonNode.Parse(await File.ReadAllTextAsync(Path.Combine(Package, "manifest.json")))!.AsObject();
        var write = JsonNode.Parse("""{"id":"line","kind":"Overlay","target":"canvas","dependsOn":[]}""")!;
        root["exports"]![0]!["outputs"] = new JsonArray(write);
        root["requires"] = new JsonArray(placement, primitive);
        write["requires"] = new JsonArray(primitive);
        var missing = await CheckAsync(root);
        Assert.Contains(missing.Errors, e => e.Contains(placement) && e.Contains("Overlay/canvas"));
        if (placement == "sweep.mask")
        {
            Assert.Contains(missing.Errors, e => e.Contains("sweep.ink"));
            root["requires"]!.AsArray().Add("sweep.ink");
        }
        write["requires"] = new JsonArray(placement);
        Assert.Contains((await CheckAsync(root)).Errors, e => e.Contains(placement) && e.Contains("Overlay/canvas"));
        write["requires"] = new JsonArray(placement, primitive);
        var correct = await CheckAsync(root);
        Assert.True(correct.Ok, string.Join('\n', correct.Errors));
    }

    [Fact]
    public async Task LayerAndBodyCapabilitiesMustShareOneClusterOutput()
    {
        Assert.Equal(0, InitCommand.Run([Package, "--flat", "--quiet"]));
        var root = JsonNode.Parse(await File.ReadAllTextAsync(Path.Combine(Package, "manifest.json")))!.AsObject();
        var outputs = root["exports"]![0]!["outputs"]!.AsArray();
        var write = outputs[1]!;
        write["target"] = "cluster";
        write["requires"] = new JsonArray("cluster.glyph");
        var layers = write.DeepClone();
        layers["id"] = "layers";
        layers["requires"] = new JsonArray("cluster.glyphLayers");
        outputs.Add(layers);
        root["requires"] = new JsonArray("cluster.glyph", "cluster.glyphLayers", "cluster.opacity");
        var split = await CheckAsync(root);
        Assert.Contains(split.Errors, error => error.Contains("cluster.glyphLayers") && error.Contains("StyleModulation/cluster"));
        outputs.Remove(layers);
        write["requires"] = new JsonArray("cluster.glyph", "cluster.glyphLayers");
        var combined = await CheckAsync(root);
        Assert.True(combined.Ok, string.Join('\n', combined.Errors));
        var missingOpacity = write.DeepClone();
        missingOpacity["id"] = "another";
        missingOpacity["requires"] = new JsonArray();
        outputs.Add(missingOpacity);
        root["requires"] = write["requires"]!.DeepClone();
        Assert.Contains((await CheckAsync(root)).Errors, error => error.Contains("cluster.opacity"));
    }

    [Fact]
    public void TypographyAndPureHelpersAreDiscoverableFromTheCompiledSdk()
    {
        var index = new SdkApiIndex();
        ApiContract Contract(string query)
        {
            var method = index.Describe(Assert.Single(index.Search(query, true).Results));
            return Assert.IsType<ApiContract>(ApiContracts.Lookup(method.DeclaringType, method.Name, method.Signature));
        }
        var read = Contract("TextFrame.GetTypography");
        Assert.Equal(["typography.read"], read.Requires);
        Assert.Empty(read.Outputs);
        var write = Assert.Single(Contract("TypographyOutput.Set").Outputs);
        Assert.Equal("baseToken", write.Target);
        Assert.Equal(["token.typography"], write.Requires);
        Assert.Equal(["cluster.font"], Assert.Single(Contract("TextOutput.SetFontFamily").Outputs).Requires);
        Assert.Equal(["resources.fontHandle"], Contract("FontHandle.FaceIndex").Requires);
        Assert.Equal(["resources.fontHandle"], Contract("ResourceCatalog.GetFont").Requires);
        Assert.Equal(["resources.fontHandle"], Contract("TypographyContext.GetFont").Requires);
        Assert.Equal(["cluster.font", "resources.fontHandle"], Contract("TextOutput.SetFont").Requires);
        Assert.Equal(["cluster.font"], Assert.Single(Contract("TextOutput.SetFont").Outputs).Requires);
        Assert.Equal(["token.typography", "resources.fontHandle"], Contract("TypographyOutput.SetFont").Requires);
        Assert.Equal(["resources.glyphSet"], Contract("ResourceCatalog.GetGlyphSet").Requires);
        Assert.Equal(["resources.glyphSet"], Contract("GlyphSet.TryGetGlyph").Requires);
        Assert.Equal(["resources.glyphSet"], Contract("GlyphSet.Entries").Requires);
        Assert.Equal(["resources.glyphSet"], Contract("GlyphShape.FromGlyphSet").Requires);
        Assert.Empty(Contract("GlyphShape.FromMask").Requires);
        Assert.Equal(["cluster.glyph"], Contract("TextOutput.SetGlyphShape").Requires);
        var face = Contract("TextOutput.SetGlyphFace");
        Assert.Equal(["cluster.glyph"], face.Requires);
        Assert.Equal(["cluster.glyph", "cluster.glyphLayers"], face.Outputs[1].Requires);
        Assert.Equal(["cluster.style"], Contract("TextOutput.SetClusterFill").Requires);
        Assert.Equal(["cluster.style"], Contract("TextOutput.SetClusterStrokes").Requires);
        Assert.Equal(["sweep.ink"], Contract("VisualFrame.Sweep").Requires);
        Assert.Equal(["visuals.sprites", "resources.svg.atlas", "sweep.mask", "sweep.ink"],
            Contract("VisualOutput.DrawSweptAtlasSprite").Requires);
        Assert.Equal(["visuals.dynamicPath", "sweep.mask"],
            Assert.Single(Contract("VisualOutput.DrawSweptPath").Outputs).Requires);
        Assert.Equal(["visuals.paths", "resources.svg.vector", "visuals.attachment"],
            Contract("VisualOutput.DrawAttachedVector").Requires);
        Assert.Equal(["geometry.outline"], Contract("VisualFrame.TryGetDrawnOutline").Requires);
        Assert.Empty(Contract("TextGeometryIndex.GetClusterText").Requires);
        Assert.Empty(Contract("GlyphStroke.Expand").Requires);
        Assert.Empty(Contract("LineAnimationWindow.Fit").Requires);
        Assert.Empty(Contract("SectionMap<T>.ForLine").Requires);
        Assert.Empty(Contract("BeatClock.Phase").Requires);
        Assert.Empty(Contract("SingingEnvelope.Pulse").Requires);
    }
}
