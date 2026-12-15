using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    internal Task<BackendOperationResult<ProjectResolvedStyleResponse>> ReadResolvedStyleAsync(string? expectedRevision,
        string? branchId, string? lineId, string? tokenId, string? clipId, string? nodeId, string? targetKind, CancellationToken cancellationToken) =>
        ReadModelAsync(expectedRevision, () =>
        {
            BackendOperationResult<ProjectResolvedStyleResponse> Reject(BackendErrorCode code, string message, string field) =>
                BackendOperationResult<ProjectResolvedStyleResponse>.Rejected(new(code, message, field));
            bool valid = targetKind switch
            {
                null => IsStableId(branchId) && IsStableId(lineId),
                "project" => branchId is null && nodeId is null && clipId is null,
                "branch" => IsStableId(branchId) && nodeId is null && clipId is null,
                "node" => IsStableId(nodeId) && branchId is null && clipId is null,
                "clip" => IsStableId(branchId) && IsStableId(clipId) && nodeId is null,
                _ => false,
            };
            if (!valid || targetKind is not null && (lineId is not null || tokenId is not null)
                || tokenId is not null && !IsStableId(tokenId) || clipId is not null && !IsStableId(clipId)
                || nodeId is not null && !IsStableId(nodeId))
                return Reject(BackendErrorCode.InvalidRequest, "样式目标与身份字段不匹配。", "query");
            Project project = Workspace.Project;
            try
            {
                GuardNodeCreationTree(project);
                var tree = project.LyricPresentation.WithDefaultPrograms(project.Lyrics);
                if (tree.Nodes.Length > OrchestrationNodeCreationLimits.MaxNodes) throw new ReadModelBudgetExceededException();
                if (targetKind is not null)
                {
                    var targetClip = clipId is null ? null : tree.FindProgram(branchId!)?.Clips.FirstOrDefault(item => item.Id == clipId);
                    string? targetNode = nodeId ?? targetClip?.ContainerId;
                    if (clipId is not null && targetClip is null || targetNode is not null && tree.FindNode(targetNode) is null)
                        return Reject(BackendErrorCode.ResourceNotFound, "目标片段或节点不存在。", "target");
                    List<string> targetPath = targetNode is null ? [] : StyleNodePath(tree, targetNode);
                    branchId ??= NodeBranchId(tree, targetPath);
                    var owner = project.Lyrics.Branches.FirstOrDefault(item => item.Id == branchId);
                    if (branchId is not null && owner is null)
                        return Reject(BackendErrorCode.ResourceNotFound, "目标分支不存在。", "branchId");
                    return Resolve(new(branchId, null, null, clipId, targetClip?.ContainerId, targetNode, null, [.. targetPath], targetKind), owner);
                }
                var branch = project.Lyrics.Branches.FirstOrDefault(item => item.Id == branchId);
                var line = branch?.Lines.FirstOrDefault(item => item.Id == lineId);
                var program = tree.FindProgram(branchId!);
                if (line is null || program is null || tokenId is not null && !line.Tokens.Any(token => token.Id == tokenId))
                    return Reject(BackendErrorCode.ResourceNotFound, "样式来源、行、元素或展示程序不存在。", "target");
                var clip = program.Clips.SingleOrDefault(item => item.LineIds.Contains(line.Id));
                if (clipId is not null && clipId != clip?.Id)
                    return Reject(BackendErrorCode.InvalidRequest, "clipId 必须等于该行实际所属片段。", "clipId");
                string containerId = clip?.ContainerId ?? program.DefaultContainerId;
                var container = tree.FindNode(containerId);
                if (container?.Layout is not { } layout || !Under(tree, containerId, program.RootContainerId))
                    return Reject(BackendErrorCode.CommandRejected, "该行容器归属已失效。", "target");
                string actualNodeId = containerId;
                string contextKind = "container";
                if (branch!.TimingMode == LyricBranchTimingMode.Independent && EffectivePolicy(program, branch) == LyricBranchAnimationPolicy.Karaoke)
                {
                    var occurrence = LyricDisplayScheduleBuilder.Build(branch, program, tree).SingleOrDefault(item => item.Line.Id == line.Id);
                    if (occurrence is { SlotIndex: >= 0 })
                    {
                        if (occurrence.SlotIndex >= layout.SlotIds.Length) return Reject(BackendErrorCode.CommandRejected, "该行实际槽位已失效。", "target");
                        actualNodeId = layout.SlotIds[occurrence.SlotIndex]; contextKind = "scheduledSlot";
                    }
                }
                if (nodeId is not null && nodeId != actualNodeId)
                    return Reject(BackendErrorCode.InvalidRequest, "nodeId 必须等于该行实际推导的容器或槽位。", "nodeId");
                var path = StyleNodePath(tree, actualNodeId);
                // Runtime resolves from the dynamic text element, so even its direct container
                // and slot are ancestors and require IncludeDescendants=true.
                string textNodeId = SceneDefinitionBuilder.TextId(branchId!, lineId!);
                path.Add(textNodeId);
                return Resolve(new(branchId, lineId, tokenId, clip?.Id, containerId, actualNodeId, textNodeId, [.. path], contextKind), branch);
            }
            catch (InvalidNodeCreationTreeException)
            { return Reject(BackendErrorCode.CommandRejected, "样式上下文展示树存在失效引用。", "target"); }
            catch (Exception error) when (error is ArgumentException or InvalidOperationException or MakoKaraGenerator.Core.StyleExpressions.StyleExpressionException)
            { return Reject(BackendErrorCode.CommandRejected, "静态样式上下文或来源无效：" + error.Message, "target"); }

            BackendOperationResult<ProjectResolvedStyleResponse> Resolve(ResolvedStyleContextDto context, LyricBranch? owner)
            {
                ReadModelBudget budget = new();
                budget.Item(project.PresetApplications.Items.Length + context.NodePath.Length);
                budget.Text(ProjectSessionId, RevisionText, context.BranchId, context.LineId, context.TokenId,
                    context.ClipId, context.ContainerId, context.NodeId, context.TextNodeId);
                budget.Text(context.NodePath);
                foreach (var application in project.PresetApplications.Items)
                { budget.Text(application.Id); budget.Item(application.Identities.Length + application.Snapshot.Properties.Length); }
                var resolver = new PresetStyleResolver(project.StyleOverride, project.Lyrics, project.PresetApplications, project.LyricPresentation, project.Performers);
                var resolved = context.LineId is null ? resolver.ResolveTarget(owner, context.NodePath, context.ClipId)
                    : resolver.ResolveLyrics(context.LineId, context.TokenId, context.ClipId, context.NodePath);
                ResolvedStylePropertySourceDto[] sources = [.. LyricStylePropertyExtensions.All.Select(property =>
                {
                    string name = LyricStylePropertyExtensions.ToJsonName(property), source = resolved.Sources[property];
                    budget.Item(); budget.Text(name, source); return new ResolvedStylePropertySourceDto(name, source);
                })];
                var lyricLine = owner?.Lines.FirstOrDefault(l => l.Id == context.LineId);
                var lyricToken = lyricLine?.Tokens.FirstOrDefault(t => t.Id == context.TokenId);
                var ids = owner is null ? [] : PerformerColorResolver.ResolvePerformerIds(owner, lyricLine, lyricToken);
                budget.Item(ids.Length);
                var table = ids.IsEmpty ? null : project.Performers.ToDictionary(p => p.Id);
                var effective = table is null ? [] : ids.Where(table.ContainsKey).Select(id => table[id]).ToArray();
                var style = resolved.Style.ContainsExpressions
                    ? resolved.Style.EvaluateExpressions([.. effective.Select(p => p.Color)]) : resolved.Style;
                return BoundedReadModel(new ProjectResolvedStyleResponse(ProjectSessionId, RevisionText,
                    context, ProjectCanonicalStyle(style, budget), sources, HasExpressions: resolved.HasExpressions,
                    EffectivePerformers: [.. effective.Select(p => ProjectPerformer(p, budget))]));
            }
        }, cancellationToken, "resolved-style");

    private static List<string> StyleNodePath(LyricPresentationDefinition tree, string id)
    {
        List<string> path = [];
        for (string? cursor = id; cursor is not null;)
        {
            if (path.Contains(cursor) || tree.FindNode(cursor) is not { } node)
                throw new ArgumentException("样式节点父链循环或失效。", nameof(id));
            if (path.Count >= OrchestrationNodeCreationLimits.MaxDepth) throw new ReadModelBudgetExceededException();
            path.Add(cursor);
            cursor = node.ParentId;
        }
        path.Reverse();
        return path;
    }

    private static string? NodeBranchId(LyricPresentationDefinition tree, List<string> path) =>
        path.AsEnumerable().Reverse().Select(id => tree.Programs.FirstOrDefault(program => program.RootContainerId == id))
            .FirstOrDefault(program => program is not null)?.BranchId;
}
