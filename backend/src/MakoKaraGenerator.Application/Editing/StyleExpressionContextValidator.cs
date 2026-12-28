using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Application.Editing;

/// <summary>在最终候选的实际装载路径上比较每个表达式槽位提交前后的诊断。</summary>
internal static class StyleExpressionContextValidator
{
    internal static ProjectStyleEditError? ValidatePatch(Project source, Project candidate, IReadOnlyList<StyleEditTarget> targets,
        LyricStyleProperty[] properties)
    {
        if (!Array.Exists(properties, CanChangeExpressionContext) || !HasExpressions(candidate)) return null;
        var scope = new Scope();
        foreach (var target in targets)
        {
            switch (target.Kind)
            {
                case StyleEditTargetKind.Project: scope.Project = true; break;
                case StyleEditTargetKind.Branch: scope.Branches.Add(target.BranchId!); break;
                case StyleEditTargetKind.Node: scope.InheritedNodes.Add(target.NodeId!); break;
                case StyleEditTargetKind.Clip: scope.Clips.Add(target.ClipId!); break;
                case StyleEditTargetKind.Line: scope.Lines.Add(target.LineId!); break;
                case StyleEditTargetKind.Token: scope.Tokens.Add(target.TokenId!); break;
            }
        }
        return Validate(source, candidate, scope, targets.Where(t => t.BranchId is not null).Select(t => t.BranchId!).ToHashSet());
    }

    // Effect leaves can reopen a disabled effect or replace a sung "follow unsung" override.
    // Only skip properties whose writes are independent of every expression slot.
    private static bool CanChangeExpressionContext(LyricStyleProperty property) => property switch
    {
        LyricStyleProperty.FontFamilyName or LyricStyleProperty.FallbackFamilyNames or LyricStyleProperty.FontSizePx
            or LyricStyleProperty.FontWeight or LyricStyleProperty.IsBold or LyricStyleProperty.IsItalic
            or LyricStyleProperty.LetterSpacingPx or LyricStyleProperty.RubyRelativeScale or LyricStyleProperty.RubyGapPx
            or LyricStyleProperty.WipeFeatherRatio or LyricStyleProperty.VerticalCenterRatio
            or LyricStyleProperty.HorizontalAlignment or LyricStyleProperty.Opacity or LyricStyleProperty.Scale => false,
        _ => true,
    };

    internal static ProjectStyleEditError? ValidateApplications(Project source, Project candidate)
    {
        if (ReferenceEquals(source, candidate) || !HasExpressions(candidate)) return null;
        var previous = source.PresetApplications.Items.ToDictionary(item => item.Id);
        var scope = new Scope();
        bool styleChanged = false;
        foreach (var item in candidate.PresetApplications.Items)
        {
            var old = previous.GetValueOrDefault(item.Id);
            if (!item.Enabled || ReferenceEquals(old, item)) continue;
            if (old is { Enabled: true } && old.Target.Equals(item.Target)
                && old.Snapshot.Style == item.Snapshot.Style && old.Snapshot.Properties.SequenceEqual(item.Snapshot.Properties)) continue;
            styleChanged = true;
            var target = item.Target;
            switch (target.Kind)
            {
                case ProjectEffectBindingKind.Project: scope.Project = true; break;
                case ProjectEffectBindingKind.Branch: scope.Branches.Add(target.Id!); break;
                case ProjectEffectBindingKind.Lines: scope.Lines.UnionWith(target.Ids); break;
                case ProjectEffectBindingKind.Tokens: scope.Tokens.UnionWith(target.Ids); break;
                case ProjectEffectBindingKind.Clips: scope.Clips.UnionWith(target.Ids); break;
                case ProjectEffectBindingKind.Node:
                    // 收窄后代策略也会在原先覆盖的槽位暴露上层定义。
                    if (target.IncludeDescendants || old is { Enabled: true, Target.IncludeDescendants: true })
                        scope.InheritedNodes.Add(target.Id!);
                    else scope.DirectNodes.Add(target.Id!);
                    break;
            }
        }
        return styleChanged ? Validate(source, candidate, scope) : null;
    }

    private static bool HasExpressions(Project project) => PresetStyleResolver.ContainsExpressionDefinitions(
        project.StyleOverride, project.Lyrics, project.PresetApplications, project.LyricPresentation);

    internal static ProjectStyleEditError? ValidateTextBlocks(Project source, Project candidate, IReadOnlyCollection<string> nodeIds)
    {
        if (nodeIds.Count == 0 || !HasExpressions(candidate)) return null;
        var scope = new Scope();
        scope.DirectNodes.UnionWith(nodeIds);
        return Validate(source, candidate, scope);
    }

    private sealed class Scope
    {
        public bool Project;
        public HashSet<string> Branches { get; } = [];
        public HashSet<string> DirectNodes { get; } = [];
        public HashSet<string> InheritedNodes { get; } = [];
        public HashSet<string> Clips { get; } = [];
        public HashSet<string> Lines { get; } = [];
        public HashSet<string> Tokens { get; } = [];
    }

    private static ProjectStyleEditError? Validate(Project source, Project candidate, Scope scope, HashSet<string>? knownBranches = null)
    {
        var tree = candidate.LyricPresentation.WithDefaultPrograms(candidate.Lyrics);
        var branches = candidate.Lyrics.Branches.ToDictionary(branch => branch.Id);
        var oldBranches = source.Lyrics.Branches.ToDictionary(branch => branch.Id);
        PresetStyleResolver? current = null, previous = null;
        ProjectStyleEditError? Check(Func<PresetStyleResolver, bool, PresetStyleResolution> resolve, string context)
        {
            var result = resolve(current ??= Resolver(candidate), false);
            if (result.EvaluationDiagnostics.IsEmpty) return null;
            var before = resolve(previous ??= Resolver(source), true);
            foreach (var failure in result.EvaluationDiagnostics)
            {
                if (before.Sources[failure.Property] == result.Sources[failure.Property]
                    && before.EvaluationDiagnostics.Contains(failure)) continue;
                return new(ProjectStyleEditErrorCode.InvalidValue, Property: failure.Property,
                    Detail: $"{context} · {failure.PropertyPath} [{failure.Code}] {failure.Message}");
            }
            return null;
        }

        ProjectStyleEditError? CheckTarget(string? branchId, IReadOnlyList<string>? path, string? clipId, string context) =>
            Check((r, old) => r.ResolveTarget(branchId is null ? null : (old ? oldBranches : branches)[branchId], path, clipId), context);

        if (scope.Project && CheckTarget(null, null, null, "project") is { } projectError) return projectError;

        // 源分支、节点自身和片段也可单独查询，即使没有歌词装载到该处。
        var roots = tree.Programs.ToLookup(p => p.RootContainerId);
        var nodePaths = new Dictionary<string, List<string>>();
        List<string> NodePath(string id)
        {
            if (!nodePaths.TryGetValue(id, out var path))
                nodePaths.Add(id, path = LyricStyleContext.NodePath(tree, id));
            return path;
        }
        var nodes = new HashSet<string>(scope.DirectNodes);
        if (scope.Project) nodes.UnionWith(tree.Nodes.Select(n => n.Id));
        if (scope.InheritedNodes.Count > 0 || !scope.Project && scope.Branches.Count > 0)
        {
            var children = tree.Nodes.ToLookup(n => n.ParentId);
            HashSet<string> Subtrees(IEnumerable<string> rootIds)
            {
                var selected = new HashSet<string>();
                var pending = new Stack<string>(rootIds);
                while (pending.TryPop(out var id))
                    if (selected.Add(id))
                        foreach (var child in children[id]) pending.Push(child.Id);
                return selected;
            }
            scope.InheritedNodes.UnionWith(Subtrees(scope.InheritedNodes));
            nodes.UnionWith(scope.InheritedNodes);
            if (!scope.Project)
                nodes.UnionWith(Subtrees(tree.Programs.Where(p => scope.Branches.Contains(p.BranchId)).Select(p => p.RootContainerId)));
        }

        foreach (string node in nodes)
        {
            // 旧工程允许保留指向已删除对象的分配，没有实际槽位可验证。
            if (tree.FindNode(node) is not { } target) continue;
            var path = NodePath(node);
            if (target.TextBlock is { } block)
            {
                // 字幕不继承歌词分支。移动、换模板和编辑行内外观都按稳定标识比较旧上下文。
                ProjectStyleEditError? CheckBlock(TextBlockRow? row, TextBlockSpan? span, string context) => Check((r, old) =>
                {
                    if (!old) return r.ResolveTextBlock(path, row, span);
                    if (source.LyricPresentation.FindNode(node)?.TextBlock is not { } previousBlock)
                        return r.ResolveTextBlock(path);
                    var oldRow = row is null ? null : previousBlock.Rows.FirstOrDefault(item => item.Id == row.Id);
                    var oldSpan = span is null ? null : oldRow?.Spans.FirstOrDefault(item => item.Id == span.Id);
                    return r.ResolveTextBlock(LyricStyleContext.NodePath(source.LyricPresentation, node), oldRow, oldSpan);
                }, context);
                if (CheckBlock(null, null, $"node {node}") is { } blockError) return blockError;
                foreach (var row in block.Rows)
                {
                    if (row.StyleOverride is not null && CheckBlock(row, null, $"node {node} / row {row.Id}") is { } rowError)
                        return rowError;
                    foreach (var span in row.Spans)
                        if (span.StyleOverride is not null
                            && CheckBlock(row, span, $"node {node} / row {row.Id} / span {span.Id}") is { } spanError)
                            return spanError;
                }
                continue;
            }
            var owner = path.AsEnumerable().Reverse().SelectMany(id => roots[id]).FirstOrDefault()?.BranchId;
            if (CheckTarget(owner, path, null, $"node {node}") is { } nodeError) return nodeError;
        }

        foreach (var branch in candidate.Lyrics.Branches)
        {
            if (knownBranches is { Count: > 0 } && !knownBranches.Contains(branch.Id)) continue;
            bool wholeBranch = scope.Project || scope.Branches.Contains(branch.Id);
            if (wholeBranch && CheckTarget(branch.Id, null, null, $"branch {branch.Id}") is { } branchError) return branchError;
            var program = tree.FindProgram(branch.Id)!;
            var clipLines = new HashSet<string>();
            foreach (var clip in program.Clips)
            {
                if (!wholeBranch && !scope.Clips.Contains(clip.Id) && !scope.InheritedNodes.Contains(clip.ContainerId)) continue;
                var path = NodePath(clip.ContainerId);
                if (CheckTarget(branch.Id, path, clip.Id, $"branch {branch.Id} / clip {clip.Id}") is { } clipError) return clipError;
                clipLines.UnionWith(clip.LineIds);
            }

            bool NodeCanReachLyrics(string container) => scope.InheritedNodes.Contains(container)
                || tree.FindNode(container)?.Layout?.SlotIds.Any(scope.InheritedNodes.Contains) == true;
            bool checkMountedNodes = scope.InheritedNodes.Count > 0 && (NodeCanReachLyrics(program.DefaultContainerId)
                || program.Clips.Any(clip => NodeCanReachLyrics(clip.ContainerId)));
            if (!wholeBranch && !checkMountedNodes && clipLines.Count == 0 && scope.Lines.Count == 0 && scope.Tokens.Count == 0) continue;
            LyricStyleContext? layout = null;
            foreach (var line in branch.Lines)
            {
                bool wholeLine = scope.Lines.Remove(line.Id) || wholeBranch || clipLines.Contains(line.Id);
                bool hasSelectedToken = !wholeLine && scope.Tokens.Count > 0 && line.Tokens.Any(token => scope.Tokens.Contains(token.Id));
                if (!wholeLine && !checkMountedNodes && !hasSelectedToken) continue;
                layout ??= new(tree, branch, program);
                var (clip, _, node) = layout.Locate(line.Id);
                wholeLine |= scope.InheritedNodes.Contains(node);
                if (!wholeLine && !hasSelectedToken) continue;
                List<string> path = [.. NodePath(node), LyricStyleContext.TextNodeId(branch.Id, line.Id)];
                string context = $"branch {branch.Id} / node {node}" + (clip is null ? "" : $" / clip {clip.Id}") + $" / line {line.Id}";
                ProjectStyleEditError? CheckLyrics(string? token) => Check((r, _) => r.ResolveLyrics(line.Id, token, clip?.Id, path),
                    token is null ? context : $"{context} / token {token}");
                if (wholeLine && CheckLyrics(null) is { } lineError) return lineError;
                foreach (var token in line.Tokens)
                    if ((scope.Tokens.Remove(token.Id) || wholeLine) && CheckLyrics(token.Id) is { } tokenError) return tokenError;
            }
        }
        return null;
    }

    private static PresetStyleResolver Resolver(Project project) => new(project.StyleOverride, project.Lyrics,
        project.PresetApplications, project.LyricPresentation, project.Performers);
}
