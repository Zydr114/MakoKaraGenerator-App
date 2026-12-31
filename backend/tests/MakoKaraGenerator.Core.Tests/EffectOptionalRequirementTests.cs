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
    public void 当前版本可选能力通过验证后授予对应输出(string capability, string target)
    {
        var current = Assert.Single(Read(capability, manifest =>
            manifest["exports"]![0]!["outputs"]![1]!["target"] = target).Controllers);
        Assert.Contains(capability, current.Capabilities);
        Assert.Equal(2, current.Outputs.Length);
    }

    [Theory]
    [InlineData("style.glow", true)]
    [InlineData("style.future", false)]
    [InlineData(EffectPackageProfiles.Api210R1, false)]
    [InlineData("cluster.font", false)]
    [InlineData("cluster.style", false)]
    [InlineData("token.typography", false)]
    [InlineData("typography.read", false)]
    [InlineData("resources.fontHandle", false)]
    [InlineData("resources.glyphSet", false)]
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
    [InlineData("token.typography", "baseToken", "cluster")]
    [InlineData("cluster.font", "cluster", "baseToken")]
    [InlineData("cluster.style", "cluster", "baseToken")]
    public void 排版写权限要求顶层声明与正确输出目标(string capability, string target, string wrong)
    {
        EffectPackageDefinition Parse(string kind, bool required) => EffectPackageDefinition.Read(SdkV2PackageFixture.Contents(manifest =>
        {
            if (required) manifest["requires"]!.AsArray().Add(capability);
            manifest["exports"]![0]!["outputs"]!.AsArray().Add(new JsonObject
            {
                ["id"] = "type", ["kind"] = "StyleModulation", ["target"] = kind,
                ["requires"] = new JsonArray(capability), ["dependsOn"] = new JsonArray(),
            });
        }));
        Assert.Contains(capability, Assert.Single(Parse(target, true).Controllers).Capabilities);
        Assert.Equal("PackageOutputTargetUnsupported", Assert.Throws<EffectPackageException>(() => Parse(wrong, true)).Code);
        Assert.Equal("PackageCapabilityMissing", Assert.Throws<EffectPackageException>(() => Parse(target, false)).Code);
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
