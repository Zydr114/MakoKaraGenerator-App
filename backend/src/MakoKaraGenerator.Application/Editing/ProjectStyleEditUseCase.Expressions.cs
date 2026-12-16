using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Application.Editing;

public static partial class ProjectStyleEditUseCase
{
    private static ProjectStyleEditError? ValidateExpressionContexts(Project source, Project candidate, StyleEditTarget[] targets)
    {
        var resolver = Resolver(candidate);
        PresetStyleResolver? original = null;
        var tree = candidate.LyricPresentation.WithDefaultPrograms(candidate.Lyrics);
        var selected = targets.ToHashSet();
        var kind = targets[0].Kind;

        ProjectStyleEditError? Check(PresetStyleResolution result, Func<PresetStyleResolver, PresetStyleResolution> previous, string context)
        {
            if (result.EvaluationDiagnostics.IsEmpty) return null;
            var before = previous(original ??= Resolver(source));
            foreach (var failure in result.EvaluationDiagnostics)
            {
                // 同一来源、同一槽的旧错误不阻塞对同组其他成员的修复。
                if (before.Sources[failure.Property] == result.Sources[failure.Property]
                    && before.EvaluationDiagnostics.Contains(failure)) continue;
                return new(ProjectStyleEditErrorCode.InvalidValue, Property: failure.Property,
                    Detail: $"{context} · {failure.PropertyPath} [{failure.Code}] {failure.Message}");
            }
            return null;
        }

        foreach (var target in targets)
        {
            if (kind is StyleEditTargetKind.Line or StyleEditTargetKind.Token) break;
            var branchId = target.BranchId;
            var clip = target.ClipId is null ? null : tree.FindProgram(branchId!)!.Clips.Single(item => item.Id == target.ClipId);
            var nodeId = target.NodeId ?? clip?.ContainerId;
            var path = nodeId is null ? [] : LyricStyleContext.NodePath(tree, nodeId);
            branchId ??= path.AsEnumerable().Reverse().Select(id => tree.Programs.FirstOrDefault(program => program.RootContainerId == id)?.BranchId)
                .FirstOrDefault(id => id is not null);
            LyricBranch? Owner(Project project) => project.Lyrics.Branches.FirstOrDefault(branch => branch.Id == branchId);
            var resolved = resolver.ResolveTarget(Owner(candidate), path, target.ClipId);
            if (Check(resolved, r => r.ResolveTarget(Owner(source), path, target.ClipId), nodeId ?? branchId ?? "project") is { } error)
                return error;
        }

        var branchIds = targets.Select(t => t.BranchId).ToHashSet();
        var lineIds = targets.Select(t => t.LineId).ToHashSet();
        foreach (var branch in candidate.Lyrics.Branches)
        {
            if (kind != StyleEditTargetKind.Project && kind != StyleEditTargetKind.Node && !branchIds.Contains(branch.Id)) continue;
            var program = tree.FindProgram(branch.Id)!;
            var context = new LyricStyleContext(tree, branch, program);
            foreach (var line in branch.Lines)
            {
                if (kind is StyleEditTargetKind.Line or StyleEditTargetKind.Token && !lineIds.Contains(line.Id)) continue;
                var (clip, _, node) = context.Locate(line.Id);
                if (kind == StyleEditTargetKind.Clip && !selected.Contains(new(kind, branch.Id, ClipId: clip?.Id))) continue;
                var path = LyricStyleContext.NodePath(tree, node);
                if (kind == StyleEditTargetKind.Node && !path.Any(id => selected.Contains(new(kind, NodeId: id)))) continue;
                path.Add(LyricStyleContext.TextNodeId(branch.Id, line.Id));

                ProjectStyleEditError? CheckLyrics(string? tokenId)
                {
                    PresetStyleResolution Resolve(PresetStyleResolver r) => r.ResolveLyrics(line.Id, tokenId, clip?.Id, path);
                    return Check(Resolve(resolver), Resolve, tokenId ?? line.Id);
                }

                if (kind != StyleEditTargetKind.Token && CheckLyrics(null) is { } lineError) return lineError;
                foreach (var token in line.Tokens)
                {
                    if (kind == StyleEditTargetKind.Token && !selected.Contains(new(kind, branch.Id, line.Id, token.Id))) continue;
                    if (CheckLyrics(token.Id) is { } tokenError) return tokenError;
                }
            }
        }
        return null;

        static PresetStyleResolver Resolver(Project project) => new(project.StyleOverride, project.Lyrics,
            project.PresetApplications, project.LyricPresentation, project.Performers);
    }
}
