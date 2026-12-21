using System.Collections.Immutable;
using System.Text.Json;
using static MakoKaraGenerator.Core.Effects.EffectPackageJson;

namespace MakoKaraGenerator.Core.Effects;

/// <summary>包级可选能力。authorBranch 指向同包控制器中不依赖可选能力的输出。</summary>
/// <param name="Capability">大小写敏感的能力名。</param>
/// <param name="FallbackOutputs">回退分支允许写入的具名输出。</param>
public sealed record EffectOptionalRequirement(string Capability, ImmutableArray<string> FallbackOutputs)
{
    internal static ImmutableArray<EffectOptionalRequirement> Read(JsonElement root, EffectPackageProfile profile,
        ImmutableArray<string> required, CancellationToken token)
    {
        if (!root.TryGetProperty("optionalRequires", out var entries)) return [];
        const string field = "manifest.json.optionalRequires";
        if (!EffectPackageProfiles.SupportsV21(profile))
            throw Error("PackageProfileMismatch", field, "optionalRequires 需要 SDK 2.1。");
        var seen = required.ToHashSet(StringComparer.Ordinal);
        var result = ImmutableArray.CreateBuilder<EffectOptionalRequirement>();
        foreach (var item in Array(entries, field))
        {
            token.ThrowIfCancellationRequested();
            string path = $"{field}[{result.Count}]";
            Keys(item, path, ["capability", "fallback"], []);
            string capability = RequiredText(item, "capability", path);
            if (!seen.Add(capability))
                throw Error("PackageCapabilityDuplicate", path + ".capability", "能力不能重复声明或同时列为必需和可选。");
            var fallback = item.GetProperty("fallback");
            path += ".fallback";
            Keys(fallback, path, ["kind", "outputs"], []);
            if (RequiredText(fallback, "kind", path) != "authorBranch")
                throw Error("PackageOptionalFallbackKindInvalid", path + ".kind", "可选能力须指定 authorBranch。");
            var outputs = Strings(fallback.GetProperty("outputs"), path + ".outputs");
            if (outputs.IsEmpty) throw InvalidOutputs(path);
            result.Add(new(capability, outputs));
        }
        return result.ToImmutable();
    }

    internal static EffectPackageException InvalidOutputs(string path)
        => Error("PackageOptionalFallbackOutputsInvalid", path, "回退须指向同一控制器内明确、完整且不依赖可选能力的输出。");
}
