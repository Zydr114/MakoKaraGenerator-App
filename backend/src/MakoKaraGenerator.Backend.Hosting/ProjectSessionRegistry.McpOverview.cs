using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

// MCP 专用的有界投影，不加入 HTTP 合同。不返回正文、模板名称、样式值或文件路径。
public sealed record McpProjectOverview(string ProjectRevision, int CanvasWidth, int CanvasHeight,
    string PrimaryBranchId, int LineCount, string[] ProjectStyleOverrides,
    int BranchCount, bool BranchesTruncated, McpBranchOverview[] Branches,
    int ApplicationCount, bool ApplicationsTruncated, McpApplicationOverview[] Applications,
    int Offset, int TotalCount, int? NextOffset, McpLineTransform[] LineTransforms);

public sealed record McpBranchOverview(string BranchId, int LineCount, string[] StyleOverrides,
    string DefaultContainerId, string DefaultLayout, int SlotCount, int? MaxVisibleLines, string? RevealMode,
    string? RetentionPolicy, string? ConflictPolicy, int ClipCount, int LineTransformCount);

public sealed record McpApplicationOverview(string ApplicationId, bool Enabled, ProjectPresetApplicationTargetDto Target,
    bool TargetValid);

public sealed record McpLineTransform(string BranchId, string LineId, ProjectLineLocalTransformDto Transform);

public sealed partial class ProjectSessionRegistry
{
    public Task<BackendOperationResult<McpProjectOverview>> ReadMcpOverviewAsync(
        string clientId, string sessionId, string expectedRevision, int offset, int limit, CancellationToken cancellationToken) =>
        TryGet(clientId, sessionId, out ProjectSession session)
            ? session.ReadMcpOverviewAsync(expectedRevision, offset, limit, cancellationToken)
            : Task.FromResult(BackendOperationResult<McpProjectOverview>.Rejected(MissingSessionError(sessionId)));
}

public sealed partial class ProjectSession
{
    internal Task<BackendOperationResult<McpProjectOverview>> ReadMcpOverviewAsync(
        string expectedRevision, int offset, int limit, CancellationToken ct) =>
        ReadModelAsync(expectedRevision, () =>
        {
            const int summaries = 16;
            var project = Workspace.Project;
            var tree = project.LyricPresentation;
            if (PageError(offset, limit, tree.LineOverrides.Length) is { } invalid)
                return BackendOperationResult<McpProjectOverview>.Rejected(invalid);
            var branches = project.Lyrics.Branches;
            var applications = project.PresetApplications.Items;
            var counts = branches.Take(summaries).ToDictionary(b => b.Id, _ => 0, StringComparer.Ordinal);
            // 保持单句覆盖的存储次序，不为每条歌词查找一次覆盖，也不把整首歌词复制进响应。
            List<McpLineTransform> transforms = [];
            int total = 0;
            foreach (var line in tree.LineOverrides)
            {
                ct.ThrowIfCancellationRequested();
                if (line.LocalTransform is not { } t || t == LyricLocalTransform.Neutral) continue;
                if (counts.TryGetValue(line.BranchId, out int count)) counts[line.BranchId] = count + 1;
                if (total >= offset && transforms.Count < limit)
                    transforms.Add(new(line.BranchId, line.LineId, new(t.OffsetXRatio, t.OffsetYRatio, t.RotationDegrees, t.Scale)));
                total++;
            }
            if (PageError(offset, limit, total) is { } error) return BackendOperationResult<McpProjectOverview>.Rejected(error);

            static string[] Overrides(LyricStyleOverride? style) =>
                [.. TokenStyleSupport.SetProperties(style).Select(LyricStylePropertyExtensions.ToJsonName)];
            McpBranchOverview[] branchInfo = [.. branches.Take(summaries).Select(branch =>
            {
                var program = tree.FindProgram(branch.Id);
                // 尚未物化的新分支与 WithDefaultPrograms 使用同一默认节点和 Auto 布局。
                string containerId = program?.DefaultContainerId ?? LyricSceneIds.Regular(branch.Id);
                var layout = tree.FindNode(containerId)?.Layout;
                var animation = layout?.SlotAnimation;
                return new McpBranchOverview(branch.Id, branch.Lines.Length, Overrides(branch.StyleOverride),
                    containerId, (layout?.Kind ?? LyricContainerLayoutKind.Auto).ToString(), layout?.SlotIds.Length ?? 0,
                    animation?.MaxVisibleLines, animation?.RevealMode.ToString(), animation?.RetentionPolicy.ToString(),
                    animation?.ConflictPolicy.ToString(), program?.Clips.Length ?? 0, counts[branch.Id]);
            })];
            McpApplicationOverview[] appInfo = [.. applications.Take(summaries).Select(item =>
            {
                ct.ThrowIfCancellationRequested();
                var target = ProjectPresetTarget(item.Target, project, out bool valid);
                return new McpApplicationOverview(item.Id, item.Enabled, target, valid);
            })];
            return BoundedReadModel(new McpProjectOverview(RevisionText, project.Composition.CanvasWidth,
                project.Composition.CanvasHeight, project.Lyrics.PrimaryBranchId, branches.Sum(b => b.Lines.Length),
                Overrides(project.StyleOverride), branches.Length, branches.Length > branchInfo.Length, branchInfo,
                applications.Length, applications.Length > appInfo.Length, appInfo,
                offset, total, NextOffset(offset, transforms.Count, total), [.. transforms]));
        }, ct, "overview");
}
