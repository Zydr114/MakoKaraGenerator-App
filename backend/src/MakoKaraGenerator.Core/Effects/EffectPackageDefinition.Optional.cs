using System.Collections.Immutable;

namespace MakoKaraGenerator.Core.Effects;

public sealed partial class EffectPackageDefinition
{
    // 先对完整清单检查依赖、循环和两条分支，再将获准的输出交给编译器和各阶段 writer。
    private static void ResolveOptionalRequirements(EffectPackageContents contents,
        ImmutableArray<EffectExportDefinition>.Builder exports, CancellationToken token)
    {
        if (contents.OptionalRequires.IsEmpty) return;
        var controllers = exports.OfType<EffectControllerDefinition>().ToArray();
        var available = EffectPackageProfiles.CapabilitiesFor(contents.Profile);
        // 新增权限要求显式顶层 requires，既有 2.10 包对未知可选能力的回退保持原样。
        bool Granted(string capability) => capability is not (EffectPackageProfiles.Api210R1 or "token.typography" or "cluster.font" or "typography.read"
            or "cluster.glyph" or "cluster.glyphLayers" or "resources.fontHandle" or EffectGlyphSet.Capability
            or "sweep.mask" or "visuals.attachment" or "cluster.style")
            && available.Contains(capability);
        var byController = new Dictionary<string, List<EffectOptionalRequirement>>(StringComparer.Ordinal);
        foreach (var item in contents.OptionalRequires)
        {
            token.ThrowIfCancellationRequested();
            string path = $"manifest.json.optionalRequires.{item.Capability}.fallback.outputs";
            var ids = item.FallbackOutputs.ToHashSet(StringComparer.Ordinal);
            var matches = controllers.Where(controller => controller.Outputs.Any(output => ids.Contains(output.Id))).ToArray();
            if (matches.Length != 1) throw EffectOptionalRequirement.InvalidOutputs(path);
            var owner = matches[0];
            var selected = owner.Outputs.Where(output => ids.Contains(output.Id)).ToArray();
            if (selected.Length != ids.Count || selected.Any(output => !output.DependsOn.All(ids.Contains)
                || output.Requires.Any(capability => !contents.Requires.Contains(capability, StringComparer.Ordinal)))
                || controllers.Any(other => other != owner && other.Outputs.Any(output => output.Requires.Contains(item.Capability))))
                throw EffectOptionalRequirement.InvalidOutputs(path);
            if (!byController.TryGetValue(owner.Id, out var branch)) byController.Add(owner.Id, branch = []);
            branch.Add(item);
        }
        for (int i = 0; i < exports.Count; i++)
        {
            if (exports[i] is not EffectControllerDefinition controller || !byController.TryGetValue(controller.Id, out var branch)) continue;
            var missing = branch.Where(item => !Granted(item.Capability)).ToArray();
            var fallback = missing.SelectMany(item => item.FallbackOutputs).ToHashSet(StringComparer.Ordinal);
            bool Active(EffectOutputDefinition output) => missing.Length == 0 || fallback.Contains(output.Id);
            exports[i] = new EffectControllerDefinition(controller.Id, controller.Name, controller.EntryType, controller.ParameterIds,
                controller.BindingKinds, [.. controller.Outputs.Where(Active)], [.. controller.TopologicalOutputs.Where(Active)],
                controller.MediaQueries, [.. contents.Requires, .. branch.Select(item => item.Capability).Where(Granted)]);
        }
    }
}
