using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Application.Editing;

/// <summary>歌词层级内的稳定标注目标。</summary>
public sealed record PerformerTarget(string Kind, string BranchId, string? LineId, string? TokenId);

/// <summary>准备不可变候选工程。批量标注从同一原始快照解析所有目标。</summary>
public static class PerformerEditUseCase
{
    /// <summary>演唱者表与一次标注的最大人数。</summary>
    public const int MaxPerformers = 64;
    /// <summary>新演唱者显示名的 UTF-16 长度上限。</summary>
    public const int MaxNameLength = 64;
    /// <summary>单次批量标注的最大目标数。</summary>
    public const int MaxTargets = 1000;

    private static void RequireId(string? id)
    {
        if (string.IsNullOrWhiteSpace(id) || id.Length > 128) throw new ArgumentException("身份必须是 1..128 个字符的非空白文本。");
    }

    private static string Name(string name)
    {
        if (string.IsNullOrWhiteSpace(name) || name.Length > MaxNameLength) throw new ArgumentException("演唱者名称必须是 1..64 个字符的非空白文本。");
        return name.Trim();
    }

    private static int Index(Project project, string id)
    {
        RequireId(id);
        for (int i = 0; i < project.Performers.Length; i++)
            if (project.Performers[i].Id == id) return i;
        throw new ArgumentException("指定演唱者不存在。");
    }

    /// <summary>添加稳定身份的演唱者。</summary>
    public static Project Add(Project project, string name, RgbaColor color, string? id)
    {
        id ??= "perf_" + Guid.NewGuid().ToString("N");
        RequireId(id);
        if (project.Performers.Length >= MaxPerformers || project.Performers.Any(p => p.Id == id))
            throw new ArgumentException("演唱者数量达到上限或身份已存在。");
        return project with { Performers = project.Performers.Add(PerformerDefinition.Create(id, Name(name), color)) };
    }

    /// <summary>更新名称或颜色。</summary>
    public static Project Update(Project project, string id, string? name, RgbaColor? color)
    {
        if (name is null && color is null) throw new ArgumentException("至少需要提供名称或颜色。");
        int index = Index(project, id);
        var current = project.Performers[index];
        var next = current with { Name = name is null ? current.Name : Name(name), Color = color ?? current.Color };
        return current == next ? project : project with { Performers = project.Performers.SetItem(index, next) };
    }

    /// <summary>移除演唱者并保留原始歌词标注。</summary>
    public static Project Remove(Project project, string id) =>
        project with { Performers = project.Performers.RemoveAt(Index(project, id)) };

    /// <summary>以完整身份排列重排列表。</summary>
    public static Project Reorder(Project project, string[] ids)
    {
        if (ids is null || ids.Length != project.Performers.Length || ids.Distinct().Count() != ids.Length)
            throw new ArgumentException("排序必须是演唱者身份的精确排列。");
        var sorted = ids.Select(id => project.Performers[Index(project, id)]).ToImmutableArray();
        return sorted.SequenceEqual(project.Performers) ? project : project with { Performers = sorted };
    }

    /// <summary>以统一快照的继承值准备批量标注。</summary>
    public static Project SetPerformers(Project project, PerformerTarget[] targets, string mode, string[]? performerIds)
    {
        if (targets is null || targets.Length is < 1 or > MaxTargets || targets.Distinct().Count() != targets.Length)
            throw new ArgumentException("必须指定 1..1000 个唯一歌词目标。");
        foreach (var target in targets)
        {
            if (target is null) throw new ArgumentException("缺少歌词目标。");
            RequireId(target.BranchId);
            if (target.LineId is not null) RequireId(target.LineId);
            if (target.TokenId is not null) RequireId(target.TokenId);
            string kind = target.TokenId is null ? target.LineId is null ? "branch" : "line" : "token";
            if (target.Kind != kind || kind == "token" && target.LineId is null) throw new ArgumentException("目标身份与层级不匹配。");
        }
        if (mode is not ("inherit" or "clear" or "set" or "add" or "remove" or "toggle"))
            throw new ArgumentException("未知演唱者标注模式。");
        if (mode is "inherit" or "clear" ? performerIds is not null : performerIds is null or { Length: 0 or > MaxPerformers })
            throw new ArgumentException("演唱者列表与标注模式不匹配。");
        ImmutableArray<string> requested = performerIds is null ? [] : [.. performerIds.Distinct()];
        foreach (string id in requested)
        {
            RequireId(id);
            if (mode is "set" or "add") _ = Index(project, id);
        }

        var document = project.Lyrics;
        var remaining = targets.ToHashSet();
        var branchIds = targets.Select(t => t.BranchId).ToHashSet();
        var lineIds = targets.Where(t => t.LineId is not null).ToLookup(t => t.BranchId, t => t.LineId);
        var tokenLines = targets.Where(t => t.TokenId is not null).Select(t => (t.BranchId, t.LineId)).ToHashSet();
        foreach (var branch in project.Lyrics.Branches.Where(b => branchIds.Contains(b.Id)))
        {
            var changed = branch;
            if (remaining.Remove(new("branch", branch.Id, null, null)))
                changed = changed with { PerformerIds = Resolve(branch) };
            var targetLines = lineIds[branch.Id].ToHashSet();
            ImmutableArray<LyricLine>.Builder? lines = null;
            for (int l = 0; targetLines.Count != 0 && l < branch.Lines.Length; l++)
            {
                var line = branch.Lines[l];
                if (!targetLines.Remove(line.Id)) continue;
                var next = line;
                if (remaining.Remove(new("line", branch.Id, line.Id, null)))
                    next = next with { PerformerIds = Resolve(branch, line) };
                ImmutableArray<LyricToken>.Builder? tokens = null;
                bool editTokens = tokenLines.Contains((branch.Id, line.Id));
                for (int t = 0; editTokens && t < line.Tokens.Length; t++)
                {
                    var token = line.Tokens[t];
                    if (!remaining.Remove(new("token", branch.Id, line.Id, token.Id))) continue;
                    var updated = token with { PerformerIds = Resolve(branch, line, token) };
                    if (updated != token) (tokens ??= line.Tokens.ToBuilder())[t] = updated;
                }
                if (tokens is not null) next = next with { Tokens = tokens.MoveToImmutable() };
                if (next != line) (lines ??= branch.Lines.ToBuilder())[l] = next;
            }
            if (lines is not null) changed = changed with { Lines = lines.MoveToImmutable() };
            document = document.ReplaceBranch(changed);
        }
        if (remaining.Count != 0) throw new ArgumentException("指定的歌词目标不存在。");
        return ReferenceEquals(document, project.Lyrics) ? project : project with { Lyrics = document };

        ImmutableArray<string>? Resolve(LyricBranch branch, LyricLine? line = null, LyricToken? token = null)
        {
            if (mode == "inherit") return null;
            if (mode == "clear") return [];
            if (mode == "set") return requested;
            var current = PerformerColorResolver.ResolvePerformerIds(branch, line, token);
            if (current.Length > MaxPerformers) throw new ArgumentException("已有演唱者标注超过编辑上限。");
            var result = current.Distinct().ToList();
            foreach (string id in requested)
            {
                if (result.Contains(id))
                {
                    if (mode is "remove" or "toggle") result.Remove(id);
                }
                else if (mode is "add" or "toggle")
                {
                    if (mode == "toggle") _ = Index(project, id);
                    result.Add(id);
                }
            }
            if (result.Count > MaxPerformers) throw new ArgumentException("演唱者标注超过 64 位。");
            return [.. result];
        }
    }
}
