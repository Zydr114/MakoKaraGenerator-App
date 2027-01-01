using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.MkfxCli.Cli;
using MakoKaraGenerator.Runtime.Hosting.Authoring;

namespace MakoKaraGenerator.MkfxCli.Verification;

internal static class MaterialSlotSelection
{
    private static readonly IReadOnlyDictionary<string, TemplateMaterialSlot> ByName =
        TemplateMaterialSlots.All.ToDictionary(TemplateMaterialSlots.Name, StringComparer.OrdinalIgnoreCase);
    internal static readonly string Names = string.Join(", ", TemplateMaterialSlots.All.Select(TemplateMaterialSlots.Name));

    private static TemplateMaterialSlot[] Parse(IEnumerable<string> names, string source, bool scenario)
    {
        List<TemplateMaterialSlot> slots = [];
        foreach (string name in names)
        {
            if (name.Equals("fill", StringComparison.OrdinalIgnoreCase))
            {
                slots.Add(TemplateMaterialSlot.UnsungFill);
                slots.Add(TemplateMaterialSlot.SungFill);
                continue;
            }

            // 旧场景的 stroke 通过跟随关系覆盖两态首层，单选未唱首层用 unsungStroke。
            if (scenario && name.Equals("unsungStroke", StringComparison.OrdinalIgnoreCase))
            {
                slots.Add(TemplateMaterialSlot.Stroke);
                continue;
            }
            if (!ByName.TryGetValue(name, out var slot))
                throw new CliUsageException($"{source} 不支持槽位 '{name}'。可用：fill, {Names}{(scenario ? ", unsungStroke" : "")}。");
            slots.Add(slot);
            if (scenario && slot == TemplateMaterialSlot.Stroke)
                slots.Add(TemplateMaterialSlot.SungStroke);
        }
        return [.. slots.Distinct()];
    }

    internal static string ScenarioName(TemplateMaterialSlot slot) =>
        slot == TemplateMaterialSlot.Stroke ? "unsungStroke" : TemplateMaterialSlots.Name(slot);

    internal static TemplateMaterialSlot[] Scenario(EffectExportDefinition export, JsonObject? variant = null)
    {
        if (variant is null || !variant.TryGetPropertyValue("materialSlots", out var value))
        {
            if (export is not EffectMaterialDefinition mat) return [];
            return [.. TemplateMaterialSlots.All.Where(slot =>
                TemplateMaterialSlots.IsStroke(slot)
                    ? mat.Regions.Contains("stroke") && TemplateMaterialSlots.StrokeIndex(slot) == 0
                    : mat.Regions.Contains("fill"))];
        }

        if (export is not EffectMaterialDefinition material)
            throw new CliUsageException($"导出 '{export.Id}' 不支持 materialSlots，只有材质可以指定槽位。");
        if (value is not JsonArray { Count: > 0 } array ||
            array.Any(item => item is not JsonValue v || !v.TryGetValue<string>(out _)))
            throw new CliUsageException($"导出 '{export.Id}' 的 materialSlots 必须是非空字符串数组。");
        var slots = Parse(array.Select(item => item!.GetValue<string>()), $"导出 '{export.Id}' 的 materialSlots", scenario: true);
        foreach (var slot in slots)
        {
            if (!material.Regions.Contains(TemplateMaterialSlots.IsStroke(slot) ? "stroke" : "fill"))
                throw new CliUsageException($"导出 '{export.Id}' 不支持 materialSlots 中的 {ScenarioName(slot)}。");
        }
        return slots;
    }

    // 先验证整个请求，避免在长时间渲染后才发现最后一个导出不兼容。
    internal static IReadOnlyList<(ScriptConfiguration Configuration, TemplateMaterialSlot? Slot)> Workshop(
        EffectPackageDefinition definition, bool allExports, bool allSlots, IReadOnlyList<string> selectors)
    {
        if (allSlots && selectors.Count != 0)
            throw new CliUsageException("--all-material-slots 与 --material-slot 不能同时使用。");
        var requested = Parse(selectors.SelectMany(s => s.Split(',', StringSplitOptions.TrimEntries)), "--material-slot", scenario: false);
        List<(ScriptConfiguration Configuration, TemplateMaterialSlot? Slot)> result = [];
        foreach (var export in definition.Exports.Take(allExports ? definition.Exports.Length : 1))
        {
            var cfg = ScriptConfiguration.Create("mkfx-workshop-" + export.Id, export.Name, definition.Contents, export.Id);
            if (cfg.Kind != ScriptConfigurationKind.Material)
            {
                result.Add((cfg, null));
                continue;
            }
            var supported = ScriptSampleBuilder.MaterialSlots(cfg);
            var selected = allSlots ? supported : requested.Length > 0 ? requested : [supported.First()];
            foreach (var slot in selected)
            {
                if (!supported.Contains(slot))
                    throw new CliUsageException($"导出 '{export.Id}' 不支持 --material-slot {TemplateMaterialSlots.Name(slot)}。");
                result.Add((cfg, slot));
            }
        }
        if ((allSlots || requested.Length > 0) && result.All(row => row.Slot is null))
            throw new CliUsageException("工坊选中的导出中没有材质，无法指定材质槽位。混合包可使用 --all-exports。");
        return result;
    }
}
