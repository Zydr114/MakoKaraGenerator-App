using System.Text.Json.Serialization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>持久审片身份与视频时间基。来源指纹不包含主机路径，任务 ID 仅供关联诊断。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record McpReviewArtifact(string ArtifactId, string ProjectRevision, string Format, string ContentType,
    int Width, int Height, int FrameRateNumerator, int FrameRateDenominator, int FrameCount, long DurationUs,
    long SizeBytes, string Sha256, bool IncludeAudio, string SourceSha256, string ValidationJobId, string ExportJobId);

public sealed partial class ProjectSessionRegistry
{
    public string McpCollaborationRoot => Path.Combine(_persistence!.StateRoot, "collaboration");

    // Worker 固定输入包含运行时音频路径。以内容地址替换该路径，重开或移动工程仍可核对来源。
    private static string ReviewFingerprint(ProjectSnapshot snapshot) =>
        ProjectRuntimeInputCodec.ComputeFixedSourceSha256(snapshot with { AudioPath = snapshot.AudioMedia?.RelativePath });

    public async Task<string?> McpProjectFingerprintAsync(string clientId, string sessionId, string expectedRevision,
        CancellationToken cancellationToken = default)
    {
        if (!TryGet(clientId, sessionId, out ProjectSession session)) return null;
        Project project;
        await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (CheckPersistenceMutation(session, expectedRevision, allowReadOnly: true) is not null) return null;
            project = session.Workspace.Project;
        }
        finally { session.Writer.Release(); }
        try
        {
            return await Task.Run(() => ReviewFingerprint(ProjectSnapshot.FromProject(project)), cancellationToken).ConfigureAwait(false);
        }
        catch (Exception error) when (error is SnapshotContractException or EffectPackageException or ArgumentException) { return null; }
    }

    /// <summary>在送审修订仍然有效时原子发布完整工程副本。此路径不启动验证、编码或导出任务。</summary>
    public async Task<BackendOperationResult<ReviewPreviewDto>> CaptureMcpReviewAsync(
        string clientId, string sessionId, string expectedRevision, string? renderBackend = null,
        Func<bool>? canPublish = null, CancellationToken cancellationToken = default)
    {
        if (_persistence is null) return Reject<ReviewPreviewDto>(BackendErrorCode.TaskUnavailable, "审片需要持久化工程宿主。");
        if (!TryGet(clientId, sessionId, out ProjectSession session))
            return BackendOperationResult<ReviewPreviewDto>.Rejected(MissingSessionError(sessionId));
        if (renderBackend is not (null or "cpu" or "gpu"))
            return BackendOperationResult<ReviewPreviewDto>.Rejected(InvalidRenderBackend());

        await _reviewWrites.WaitAsync(cancellationToken).ConfigureAwait(false);
        string? staging = null;
        BackendProjectRuntimeInputLease? inputs = null;
        IDisposable? audio = null;
        try
        {
            using IDisposable? client = PinProjectFileClient(clientId);
            Project project;
            ProjectSnapshot snapshot;
            long audioDuration;
            await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                if (CheckSession() is { } error) return BackendOperationResult<ReviewPreviewDto>.Rejected(error);
                project = session.Workspace.Project;
                snapshot = ProjectSnapshot.FromProject(project);
                audioDuration = session.AudioDurationUs;
                inputs = session.AcquireProjectRuntimeInput(snapshot);
                if (!string.IsNullOrEmpty(session.AudioAssetId)) audio = _resources.AcquireReference(clientId, session.AudioAssetId);
            }
            finally { session.Writer.Release(); }

            string backend = renderBackend ?? (ScriptBackendRequirement.RequiresVulkan(snapshot) ? "gpu" : _renderBackends?.DefaultBackend ?? "cpu");
            if (ScriptBackendError(snapshot, backend) is { } backendError)
                return BackendOperationResult<ReviewPreviewDto>.Rejected(backendError);
            string id = "preview-" + Guid.NewGuid().ToString("N");
            string pending = Path.Combine(ReviewRoot, ReviewPending + id);
            staging = pending;
            var preview = await Task.Run(() => StageReview(id, pending, project, snapshot, audioDuration, backend, cancellationToken),
                cancellationToken).ConfigureAwait(false);
            await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                if (CheckSession() is { } error) return BackendOperationResult<ReviewPreviewDto>.Rejected(error);
                Directory.Move(pending, Path.Combine(ReviewRoot, id));
                staging = null;
                return BackendOperationResult<ReviewPreviewDto>.Success(preview);
            }
            finally { session.Writer.Release(); }
        }
        catch (ResourceStoreException error) { return PersistenceFailure<ReviewPreviewDto>(error); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or SnapshotContractException
            or InvalidDataException or EffectPackageException or ArgumentException or OverflowException)
        { return Reject<ReviewPreviewDto>(BackendErrorCode.TaskExecutionFailed, "固定审片副本失败，请检查工程时长、磁盘空间与源资源。"); }
        finally
        {
            if (staging is not null) ClearReviewStaging(staging);
            audio?.Dispose();
            inputs?.Dispose();
            _reviewWrites.Release();
        }

        BackendErrorResponse? CheckSession()
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (Volatile.Read(ref _stopping) != 0) return new(BackendErrorCode.SessionClosing, "宿主正在停止。");
            if (!TryGet(clientId, sessionId, out ProjectSession current) || !ReferenceEquals(current, session))
                return MissingSessionError(sessionId);
            if (CheckPersistenceMutation(session, expectedRevision) is { } error) return error;
            return canPublish is null || canPublish() ? null : new(BackendErrorCode.UnauthorizedClient, "协作授权已失效，未发布审片。");
        }
    }
}
