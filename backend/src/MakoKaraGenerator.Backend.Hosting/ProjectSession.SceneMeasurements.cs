using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    internal sealed record SceneMeasurementCapture(Project Project, ProjectSnapshot Snapshot, string Revision,
        byte[] Source, string SourceSha256, BackendProjectRuntimeInputLease? RuntimeLease = null);

    internal async Task<(SceneMeasurementCapture? Capture, BackendErrorResponse? Error)> CaptureSceneMeasurementAsync(
        string expectedRevision, CancellationToken token)
    {
        await Writer.WaitAsync(token).ConfigureAwait(false);
        try
        {
            if (MutationBlocked) return (null, new(BackendErrorCode.SessionClosing, "工程会话正在关闭。"));
            if (!TryParseRevision(expectedRevision, out long revision)) return (null, new(BackendErrorCode.InvalidRequest, "expectedRevision无效。", "expectedRevision"));
            if (revision != ProjectRevision) return (null, new(BackendErrorCode.RevisionConflict, "工程修订已经改变。", "expectedRevision"));
            var project = Workspace.Project;
            var snapshot = ProjectSnapshot.FromProject(project);
            var tree = snapshot.LyricPresentation;
            if (tree.Nodes.Length > ProjectGeometryReferenceLimits.MaxNodes || tree.Programs.Length > 1024 || tree.LineOverrides.Length > 20000)
                return (null, new(BackendErrorCode.ResourceTooLarge, "完整测量源超过预算。", FailureCode: "SceneMeasurementBudgetExceeded"));
            var nodes = tree.Nodes.ToDictionary(node => node.Id, StringComparer.Ordinal);
            foreach (var node in tree.Nodes)
            {
                var current = node; HashSet<string> path = new(StringComparer.Ordinal);
                while (true)
                {
                    if (!path.Add(current.Id) || path.Count > ProjectGeometryReferenceLimits.MaxDepth)
                        return (null, new(BackendErrorCode.ResourceTooLarge, "测量树超过深度预算或包含循环。", FailureCode: "SceneMeasurementBudgetExceeded"));
                    if (current.ParentId is null) break;
                    if (!nodes.TryGetValue(current.ParentId, out current!)) return (null, new(BackendErrorCode.CommandRejected, "测量源父节点不存在。"));
                }
            }
            var projected = snapshot.LyricPresentation.WithDefaultPrograms(snapshot.Lyrics);
            if (projected.Nodes.Length > ProjectGeometryReferenceLimits.MaxNodes)
                return (null, new(BackendErrorCode.ResourceTooLarge, "投影测量树超过节点预算。", FailureCode: "SceneMeasurementBudgetExceeded"));
            var references = SceneTreeGeometryResolver.Resolve(projected.Nodes, snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight);
            if (references.Values.Any(value => !ValidReference(value)))
                return (null, new(BackendErrorCode.CommandRejected, "测量源固定参考不可逆或非有限。", FailureCode: "SceneMeasurementGeometryInvalid"));
            byte[] source = [];
            return (new(project, snapshot, RevisionText, source, WorkerProtocol.ComputeSha256(source),
                AcquireProjectRuntimeInput(snapshot)), null);
        }
        catch (SnapshotContractException error)
        { return (null, new(BackendErrorCode.CommandRejected, "当前工程不支持静态测量。", FailureCode: error.Code)); }
        finally { Writer.Release(); }
    }
}
