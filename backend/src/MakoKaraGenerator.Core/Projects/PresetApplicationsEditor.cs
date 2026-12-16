using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>一次固定快照事务；库修改不调用这里，只有明确应用／更新才改变工程。</summary>
public static class PresetApplicationsEditor
{
    /// <summary>预演多选应用或替换，一个失败对象取消整次操作。</summary>
    public static bool TryApply(Project project, StyleTemplate preset, IEnumerable<ProjectEffectBinding> targets,
        IReadOnlyDictionary<string, string>? branchInputs, out Project result, out string reason)
        => TryApply(project, preset, targets, branchInputs, null, out result, out reason);

    /// <summary>使用工程内固定快照和覆写建立独立分配，全部目标一次生效。</summary>
    public static bool TryForkToTargets(Project project, string applicationId, IEnumerable<ProjectEffectBinding> targets,
        out Project result, out string reason)
    {
        ArgumentNullException.ThrowIfNull(project);
        var source = project.PresetApplications.Items.FirstOrDefault(item => item.Id == applicationId);
        if (source is null) { result = project; reason = "应用记录不存在。"; return false; }
        return TryApply(project, source.Snapshot, targets, source.BranchInputs, source, out result, out reason);
    }

    private static bool TryApply(Project project, StyleTemplate preset, IEnumerable<ProjectEffectBinding> targets,
        IReadOnlyDictionary<string, string>? branchInputs, PresetApplication? fork, out Project result, out string reason)
    {
        ArgumentNullException.ThrowIfNull(project); ArgumentNullException.ThrowIfNull(preset); ArgumentNullException.ThrowIfNull(targets);
        result = project; reason = string.Empty;
        try
        {
            _ = StyleTemplate.Create(preset.Id, preset.Name, preset.Kind, preset.Style, preset.Properties, preset.EffectRecipes, preset.Packages);
            var selected = targets.Distinct().ToArray(); if (selected.Length == 0) throw new ArgumentException("没有应用对象。");
            if (selected.Select(PresetApplications.ObjectKey).Distinct().Count() != selected.Length) throw new ArgumentException("同一节点的后代策略冲突。");
            var items = project.PresetApplications.Items.ToList();
            foreach (var target in selected)
            {
                var old = project.PresetApplications.Find(target);
                if (fork is not null && old is not null)
                {
                    reason = old == fork ? "不能向源应用自身复制。"
                        : $"目标已直接应用模板“{old.Snapshot.Name}”。每个目标只能分配一个模板，请先移除现有模板再复制。";
                    return false;
                }
                if (!PresetApplicationTargets.CanApply(project, preset, target, out reason)) return false;
                bool update = fork is null && old?.Snapshot.Id == preset.Id;
                var inputs = branchInputs;
                if (update && inputs is null && !old!.BranchInputs.IsEmpty)
                    inputs = old.BranchInputs.Where(pair => preset.EffectRecipes.Any(recipe => recipe.BranchInput == pair.Key))
                        .ToDictionary(StringComparer.Ordinal);
                if (inputs is not null && inputs.Values.Any(id => !project.Lyrics.Branches.Any(branch => branch.Id == id)))
                    throw new ArgumentException("订阅分支输入已失效。");
                var identities = new List<PresetEffectIdentity>();
                foreach (var recipe in preset.EffectRecipes)
                {
                    var bindings = PresetApplicationTargets.Resolve(project, target, recipe.Target);
                    var previous = update ? old!.Identities.Where(member => member.RecipeId == recipe.RecipeId).ToArray() : [];
                    foreach (var binding in bindings)
                    {
                        var identity = previous.FirstOrDefault(member => member.Binding.Equals(binding));
                        if (identity is null && previous.Length == 1 && bindings.Length == 1) identity = previous[0];
                        identities.Add(identity is null ? new(recipe.RecipeId, binding, "fx:" + Guid.NewGuid().ToString("N"), recipe.FixedSeed ?? NewSeed(), recipe.Enabled)
                            : new(recipe.RecipeId, binding, identity.InstanceId, identity.Seed, recipe.Enabled));
                    }
                }
                var application = new PresetApplication(old?.Id ?? "preset:" + Guid.NewGuid().ToString("N"), target, preset, identities, inputs,
                    enabled: fork?.Enabled ?? (!update || old!.Enabled),
                    recipeOverrides: update ? CompatibleOverrides(old!, preset) : fork?.RecipeOverrides);
                if (old is null) items.Add(application); else items[items.IndexOf(old)] = application;
            }
            result = Replace(project, new(items)); return true;
        }
        catch (Exception error) when (error is ArgumentException or EffectPackageException) { result = project; reason = error.Message; return false; }
    }

    /// <summary>更新同一预设，保留实例身份、种子、应用开关及兼容的配方覆写。</summary>
    public static bool TryUpdate(Project project, string applicationId, StyleTemplate snapshot,
        IReadOnlyDictionary<string, string>? branchInputs, out Project result, out string reason)
    {
        ArgumentNullException.ThrowIfNull(project); ArgumentNullException.ThrowIfNull(snapshot);
        var item = project.PresetApplications.Items.FirstOrDefault(application => application.Id == applicationId);
        if (item is null || item.Snapshot.Id != snapshot.Id) { result = project; reason = "更新对象不存在或预设身份不同；请选择替换预设。"; return false; }
        return TryApply(project, snapshot, [item.Target], branchInputs, out result, out reason);
    }

    private static Dictionary<string, PresetRecipeOverride> CompatibleOverrides(PresetApplication old, StyleTemplate snapshot)
    {
        Dictionary<string, PresetRecipeOverride> retained = new(StringComparer.Ordinal);
        foreach (var recipe in snapshot.EffectRecipes)
        {
            if (!old.RecipeOverrides.TryGetValue(recipe.RecipeId, out var overlay)) continue;
            if (overlay.Parameters is not { } parameters) { retained.Add(recipe.RecipeId, overlay); continue; }
            var package = snapshot.Packages.Single(p => p.PackageId == recipe.PackageId && p.Revision == recipe.Revision);
            var definition = EffectPackageDefinition.Read(package);
            var values = parameters.ToDictionary();
            // 参数约束彼此独立，逐键验证，避免一项过期丢失整条配方的微调。
            foreach (var (key, value) in values.ToArray())
            {
                try
                {
                    var single = new Dictionary<string, JsonElement> { [key] = value };
                    _ = definition.ResolveParameters(recipe.ExportId, JsonSerializer.SerializeToUtf8Bytes(single));
                }
                catch (EffectPackageException) { values.Remove(key); }
            }
            var retainedParameters = values.Count == 0 ? null : EffectParameterOverrides.Parse(JsonSerializer.Serialize(values));
            retained.Add(recipe.RecipeId, new(overlay.Enabled, retainedParameters));
        }
        return retained;
    }

    /// <summary>按键合并配方参数并更新明确指定的启停状态。</summary>
    public static bool TryPatchRecipeOverride(Project project, string applicationId, string recipeId,
        PresetRecipeOverride patch, out Project result, out string reason)
    {
        ArgumentNullException.ThrowIfNull(patch);
        return TryEditRecipeOverride(project, applicationId, recipeId, patch, null, out result, out reason);
    }

    /// <summary>恢复一个参数、整条配方，或在 recipeId 为空时恢复整个分配。</summary>
    public static bool TryRestoreRecipeOverride(Project project, string applicationId, string? recipeId, string? parameterId,
        out Project result, out string reason)
        => TryEditRecipeOverride(project, applicationId, recipeId, null, parameterId, out result, out reason);

    private static bool TryEditRecipeOverride(Project project, string applicationId, string? recipeId,
        PresetRecipeOverride? patch, string? parameterId, out Project result, out string reason)
    {
        ArgumentNullException.ThrowIfNull(project);
        result = project;
        reason = string.Empty;
        try
        {
            var item = project.PresetApplications.Items.FirstOrDefault(app => app.Id == applicationId)
                ?? throw new ArgumentException("应用记录不存在。");
            var overrides = item.RecipeOverrides;
            if (recipeId is null)
            {
                if (patch is not null || parameterId is not null) throw new ArgumentException("修改配方参数必须指定配方。");
                overrides = overrides.Clear();
            }
            else
            {
                if (!item.Snapshot.EffectRecipes.Any(recipe => recipe.RecipeId == recipeId))
                    throw new ArgumentException("快照中不存在该配方。");
                var current = overrides.GetValueOrDefault(recipeId);
                if (patch is not null)
                {
                    var parameters = (current?.Parameters ?? EffectParameterOverrides.Empty).Merge(patch.Parameters);
                    overrides = overrides.SetItem(recipeId, new(patch.Enabled ?? current?.Enabled, parameters));
                }
                else if (parameterId is null) overrides = overrides.Remove(recipeId);
                else if (current?.Parameters is { } parameters)
                {
                    var values = parameters.ToDictionary();
                    values.Remove(parameterId);
                    overrides = overrides.SetItem(recipeId, new(current.Enabled, EffectParameterOverrides.Parse(JsonSerializer.Serialize(values))));
                }
            }
            var updated = new PresetApplication(item.Id, item.Target, item.Snapshot, item.Identities, item.BranchInputs, item.Enabled, overrides);
            result = Replace(project, new(project.PresetApplications.Items.Replace(item, updated)));
            return true;
        }
        catch (Exception error) when (error is ArgumentException or EffectPackageException) { reason = error.Message; return false; }
    }

    /// <summary>移除直接应用；缺失的源对象也能明确移除，不删除祖先应用。</summary>
    public static Project Remove(Project project, IEnumerable<ProjectEffectBinding> targets)
    {
        ArgumentNullException.ThrowIfNull(project); ArgumentNullException.ThrowIfNull(targets);
        var keys = targets.Select(PresetApplications.ObjectKey).ToHashSet();
        return Replace(project, new(project.PresetApplications.Items.Where(item => !keys.Contains(PresetApplications.ObjectKey(item.Target)))));
    }

    /// <summary>切换整个应用；相同状态不产生历史。</summary>
    public static Project SetEnabled(Project project, string applicationId, bool enabled)
    {
        ArgumentNullException.ThrowIfNull(project);
        if (!project.PresetApplications.Items.Any(item => item.Id == applicationId)) throw new ArgumentException("应用记录不存在。", nameof(applicationId));
        return Replace(project, new(project.PresetApplications.Items.Select(item => item.Id == applicationId ? item with { Enabled = enabled } : item)));
    }

    /// <summary>一次替换应用集合，并注册完整固定资源；不创建重复实例真值。</summary>
    public static Project Replace(Project project, PresetApplications applications)
    {
        ArgumentNullException.ThrowIfNull(project); ArgumentNullException.ThrowIfNull(applications);
        var effects = project.Effects;
        foreach (var package in applications.Items.SelectMany(item => item.Snapshot.Packages)) effects = ProjectEffectsEditor.Register(effects, package);
        if (applications.Items.SelectMany(item => item.Identities).Any(identity => effects.Instances.Any(instance => instance.Id == identity.InstanceId)))
            throw new ArgumentException("预设实例身份与工程直接实例冲突。", nameof(applications));
        return project.PresetApplications.Equals(applications) && project.Effects.Equals(effects) ? project
            : project with { PresetApplications = applications, Effects = effects };
    }

    private static ulong NewSeed() => System.Buffers.Binary.BinaryPrimitives.ReadUInt64LittleEndian(RandomNumberGenerator.GetBytes(8));
}
