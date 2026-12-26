using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Core.Tests;

public sealed class EffectOptionalRequirementTests
{
    private static EffectPackageDefinition Read(string capability, Action<JsonObject>? change = null)
        => EffectPackageDefinition.Read(SdkV2PackageFixture.Contents(manifest =>
        {
            manifest["optionalRequires"] = new JsonArray(new JsonObject
            {
                ["capability"] = capability,
                ["fallback"] = new JsonObject { ["kind"] = "authorBranch", ["outputs"] = new JsonArray("scale") },
            });
            var outputs = manifest["exports"]![0]!["outputs"]!.AsArray();
            outputs.Add(new JsonObject { ["id"] = "light", ["kind"] = "StyleModulation", ["target"] = "tokenFamily",
                ["requires"] = new JsonArray(capability), ["dependsOn"] = new JsonArray() });
            change?.Invoke(manifest);
        }));

    [Theory]
    [InlineData("cluster.opacity", "cluster")]
    [InlineData("line.opacity", "line")]
    [InlineData("timeline.events.v2", "tokenFamily")]
    public void SDK22新增能力严格按清单次版本启用且旧档可选分支受限(string capability, string target)
    {
        foreach (string version in new[] { "2.0.9", "2.1.9" })
        {
            var exception = Assert.Throws<EffectPackageException>(() => SdkV2PackageFixture.Contents(manifest =>
            {
                manifest["sdkVersion"] = version;
                manifest["requires"]!.AsArray().Add(capability);
            }));
            Assert.Equal("PackageCapabilityUnsupported", exception.Code);
        }

        EffectControllerDefinition Controller(string version) => Assert.Single(Read(capability, manifest =>
        {
            manifest["sdkVersion"] = version;
            manifest["exports"]![0]!["outputs"]![1]!["target"] = target;
        }).Controllers);
        var previous = Controller("2.1.9");
        Assert.DoesNotContain(capability, previous.Capabilities);
        Assert.Equal("scale", Assert.Single(previous.Outputs).Id);
        var current = Controller("2.2.0");
        Assert.Contains(capability, current.Capabilities);
        Assert.Equal(2, current.Outputs.Length);
    }

    [Theory]
    [InlineData("style.glow", true)]
    [InlineData("style.future", false)]
    public void 可选能力只在支持时授予否则限制到已验证回退(string capability, bool enabled)
    {
        var definition = Read(capability);
        Assert.DoesNotContain(capability, definition.Requires);
        Assert.Equal("scale", Assert.Single(Assert.Single(definition.OptionalRequires).FallbackOutputs));
        var controller = Assert.Single(definition.Controllers);
        Assert.Equal(enabled, controller.Capabilities.Contains(capability));
        Assert.Equal(enabled ? 2 : 1, controller.Outputs.Length);
        Assert.Equal("scale", controller.Outputs[0].Id);
        Assert.Equal(controller.Outputs.ToArray(), controller.TopologicalOutputs.ToArray());
    }

    [Theory]
    [InlineData("old", "PackageProfileMismatch")]
    [InlineData("required", "PackageCapabilityDuplicate")]
    [InlineData("duplicate", "PackageCapabilityDuplicate")]
    [InlineData("unknownField", "PackageSemanticUnknownField")]
    [InlineData("kind", "PackageOptionalFallbackKindInvalid")]
    [InlineData("missing", "PackageOptionalFallbackOutputsInvalid")]
    [InlineData("empty", "PackageOptionalFallbackOutputsInvalid")]
    [InlineData("primary", "PackageOptionalFallbackOutputsInvalid")]
    [InlineData("dependency", "PackageOptionalFallbackOutputsInvalid")]
    public void 即使主能力可用也拒绝非法回退(string variant, string code)
    {
        var error = Assert.Throws<EffectPackageException>(() => Read("style.glow", manifest =>
        {
            var entry = manifest["optionalRequires"]![0]!;
            var fallback = entry["fallback"]!;
            switch (variant)
            {
                case "old": manifest["sdkVersion"] = "2.0.1"; break;
                case "required": manifest["requires"]!.AsArray().Add("style.glow"); break;
                case "duplicate": manifest["optionalRequires"]!.AsArray().Add(entry.DeepClone()); break;
                case "unknownField": fallback["foreign"] = true; break;
                case "kind": fallback["kind"] = "outputBypass"; break;
                case "missing": fallback["outputs"] = new JsonArray("outside"); break;
                case "empty": fallback["outputs"] = new JsonArray(); break;
                case "primary": fallback["outputs"] = new JsonArray("light"); break;
                case "dependency": manifest["exports"]![0]!["outputs"]![0]!["dependsOn"] = new JsonArray("light"); break;
            }
        }));
        Assert.Equal(code, error.Code);
    }
}
