using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>固定应用的共享纯投影，不编辑源工程，也不查询库。</summary>
public static class PresetApplicationsProjection
{
    /// <summary>按工程、分支、场景父链、片段、行、文字解析声明属性。</summary>
    public static LyricStyle ResolveLyrics(Project project, string lineId, string? tokenId = null,
        string? clipId = null, IReadOnlyList<string>? nodePath = null)
    {
        ArgumentNullException.ThrowIfNull(project);
        return new PresetStyleResolver(project.StyleOverride, project.Lyrics, project.PresetApplications, project.LyricPresentation, project.Performers)
            .ResolveLyrics(lineId, tokenId, clipId, nodePath).Style;
    }

    /// <summary>按提示组／标记节点自身绑定的模板解析标记外观；不继承工程或分支歌词预设。</summary>
    public static LyricStyle ResolveMark(Project project, LyricStyle appearance, IReadOnlyList<string> nodePath, string? branchId = null)
    {
        ArgumentNullException.ThrowIfNull(project);
        return new PresetStyleResolver(project.StyleOverride, project.Lyrics, project.PresetApplications, project.LyricPresentation, project.Performers)
            .ResolveMark(appearance, "style", null, "style", nodePath, branchId).Style;
    }

    /// <summary>按祖先先于局部的顺序产生现有执行实例；跳过顶层对象已失效的应用，同一范围配方不展开。</summary>
    public static ProjectEffects Effects(Project project) => Effects(project, includeMissingTargets: false);

    // 完整持久投影只用于源指纹；孤儿身份仍属于源，不能因跳过执行而从身份中丢失。
    internal static ProjectEffects Effects(Project project, bool includeMissingTargets)
    {
        ArgumentNullException.ThrowIfNull(project);
        var instances = project.PresetApplications.Items.Select((item, index) => (item, index))
            .Where(pair => includeMissingTargets || PresetApplicationTargets.Exists(project, pair.item.Target))
            .OrderBy(pair => Scope(pair.item.Target.Kind)).ThenBy(pair => NodeDepth(project, pair.item.Target)).ThenBy(pair => pair.index)
            .SelectMany(pair => pair.item.ProjectInstances(project.LyricPresentation));
        return new(project.Effects.Packages, project.Effects.Instances.Concat(instances), project.Effects.Budgets);
    }

    private static int Scope(ProjectEffectBindingKind kind) => kind switch
    { ProjectEffectBindingKind.Project => 0, ProjectEffectBindingKind.Branch => 1, ProjectEffectBindingKind.Node => 2,
        ProjectEffectBindingKind.Clips => 3, ProjectEffectBindingKind.Lines => 4, ProjectEffectBindingKind.Tokens => 5, _ => throw new ArgumentOutOfRangeException(nameof(kind)) };
    private static int NodeDepth(Project project, ProjectEffectBinding target)
    {
        if (target.Kind != ProjectEffectBindingKind.Node) return 0;
        int depth = 0; string? id = target.Id; HashSet<string> seen = new(StringComparer.Ordinal);
        while (id is not null && seen.Add(id)) { depth++; id = project.LyricPresentation.FindNode(id)?.ParentId; }
        return depth;
    }
}
