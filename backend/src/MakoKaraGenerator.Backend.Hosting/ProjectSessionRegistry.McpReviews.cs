using System.Globalization;
using System.Text.Json.Serialization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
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

    /// <summary>按同一修订依次运行正式验证和导出。在存储固定副本前不会发布成片。</summary>
    public async Task<BackendOperationResult<McpReviewArtifact>> RenderMcpReviewAsync(
        string clientId, string sessionId, string expectedRevision, string? renderBackend = null,
        Func<bool>? canPublish = null, Action<string, string>? onJob = null, CancellationToken cancellationToken = default)
    {
        if (_persistence is null) return Reject<McpReviewArtifact>(BackendErrorCode.TaskUnavailable, "审片需要持久化工程宿主。");
        if (!TryGet(clientId, sessionId, out ProjectSession session))
            return BackendOperationResult<McpReviewArtifact>.Rejected(MissingSessionError(sessionId));
        BackendProjectRuntimeInputLease? inputs = null;
        IDisposable? audio = null;
        try
        {
            using IDisposable? client = PinProjectFileClient(clientId);
            Project project;
            ProjectSnapshot snapshot;
            await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                if (CheckPersistenceMutation(session, expectedRevision) is { } error)
                    return BackendOperationResult<McpReviewArtifact>.Rejected(error);
                project = session.Workspace.Project;
                snapshot = ProjectSnapshot.FromProject(project);
                inputs = session.AcquireProjectRuntimeInput(snapshot);
                if (!string.IsNullOrEmpty(session.AudioAssetId)) audio = _resources.AcquireReference(clientId, session.AudioAssetId);
            }
            finally { session.Writer.Release(); }

            CheckReviewGrant(canPublish, cancellationToken);
            bool includeAudio = audio is not null || snapshot.AudioMedia is not null || snapshot.AudioPath is not null;
            var format = AvailableExportFormats()
                .Where(item => item.Format is "opaqueWebmVp9" or "opaqueMp4" && (!includeAudio || item.SupportsAudio))
                .OrderByDescending(item => item.Format == "opaqueWebmVp9").FirstOrDefault();
            if (format is null) return Reject<McpReviewArtifact>(BackendErrorCode.TaskUnavailable,
                includeAudio ? "未部署支持工程音轨的 WebM 或 MP4 导出器。" : "未部署 WebM 或 MP4 导出器。");

            // 轮次操作已有自己的幂等回执，内部任务仍经过正式准入、固定输入、资源队列与任务账本。
            var validationStart = await StartValidationCoreAsync(clientId, sessionId,
                new(expectedRevision, Math.Min(3, ValidationCapabilities.MaxFramesPerOutput), RenderBackend: renderBackend),
                cancellationToken).ConfigureAwait(false);
            var validation = await AwaitReviewJobAsync(clientId, validationStart, onJob, cancellationToken).ConfigureAwait(false);
            if (validation.Error is { } validationError) return BackendOperationResult<McpReviewArtifact>.Rejected(validationError);
            var checkedJob = validation.Response!;
            if (checkedJob.ValidationResult is not { Passed: true } || checkedJob.Input is not { } checkedInput)
                return Reject<McpReviewArtifact>(BackendErrorCode.TaskExecutionFailed, "工程验证未通过，请查看验证报告。");
            var validationReport = ReadValidationResult(clientId, checkedJob.JobId);
            if (validationReport.Error is { } reportError) return BackendOperationResult<McpReviewArtifact>.Rejected(reportError);

            CheckReviewGrant(canPublish, cancellationToken);
            var exportStart = await StartExportCoreAsync(clientId, sessionId, new(expectedRevision, format.Format,
                includeAudio, RenderBackend: checkedInput.RenderBackend, VerificationMode: WorkerExportContract.FullDecodeVerificationMode),
                cancellationToken).ConfigureAwait(false);
            var exported = await AwaitReviewJobAsync(clientId, exportStart, onJob, cancellationToken).ConfigureAwait(false);
            if (exported.Error is { } exportError) return BackendOperationResult<McpReviewArtifact>.Rejected(exportError);
            var job = exported.Response!;
            if (job.Input is not { } input || job.ExportInput is not { } options || job.ExportResult is not { } result
                || input.SourceId != sessionId || input.SourceRevision != expectedRevision
                || checkedInput with { FramesPerOutput = input.FramesPerOutput } != input
                || options.Format != format.Format || options.IncludeAudio != includeAudio
                || result.Artifact.ContentType != format.ContentType || result.Artifact.SizeBytes <= 0)
                return Reject<McpReviewArtifact>(BackendErrorCode.TaskExecutionFailed, "验证和导出未能固定同一份工程输入。");
            if (result.FallbackDiagnosticCount > 0)
                return Reject<McpReviewArtifact>(BackendErrorCode.TaskExecutionFailed, "成片包含效果兜底，请检查导出诊断后重新送审。");
            CheckReviewGrant(canPublish, cancellationToken);
            var exportReport = ReadExportResult(clientId, job.JobId);
            if (exportReport.Error is { } exportReportError) return BackendOperationResult<McpReviewArtifact>.Rejected(exportReportError);
            var media = AcquireExportRead(clientId, job.JobId);
            if (media.Error is { } mediaError) return BackendOperationResult<McpReviewArtifact>.Rejected(mediaError);
            using var lease = media.Response!;
            var plan = CompositionFramePlan.Create(long.Parse(input.OutputDurationUs!, CultureInfo.InvariantCulture),
                new(input.FrameRateNumerator, input.FrameRateDenominator));
            var artifact = new McpReviewArtifact("film-" + Guid.NewGuid().ToString("N"), expectedRevision, format.Format,
                format.ContentType, input.CanvasWidth, input.CanvasHeight, input.FrameRateNumerator, input.FrameRateDenominator,
                plan.TotalFrames, plan.VideoDurationUs, lease.Artifact.SizeBytes, lease.Artifact.Sha256, includeAudio,
                ReviewFingerprint(snapshot), checkedJob.JobId, job.JobId);
            await StoreReviewAsync(artifact, project, lease.Stream, input, options,
                validationReport.Response!, exportReport.Response!, canPublish, cancellationToken).ConfigureAwait(false);
            return BackendOperationResult<McpReviewArtifact>.Success(artifact);
        }
        catch (ResourceStoreException error) { return PersistenceFailure<McpReviewArtifact>(error); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or SnapshotContractException
            or InvalidDataException or EffectPackageException or ArgumentException or OverflowException)
        { return Reject<McpReviewArtifact>(BackendErrorCode.TaskExecutionFailed, "固定审片副本失败，请检查磁盘空间、源资源与任务报告。"); }
        finally
        {
            audio?.Dispose();
            inputs?.Dispose();
        }
    }

    private void CheckReviewGrant(Func<bool>? canPublish, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (Volatile.Read(ref _stopping) != 0)
            throw new ResourceStoreException(BackendErrorCode.SessionClosing, "宿主正在停止。");
        if (canPublish is not null && !canPublish())
            throw new ResourceStoreException(BackendErrorCode.UnauthorizedClient, "协作授权已失效，未发布审片成片。");
    }

    private async Task<BackendOperationResult<JobResponse>> AwaitReviewJobAsync(string clientId,
        BackendOperationResult<JobResponse> accepted, Action<string, string>? onJob, CancellationToken cancellationToken)
    {
        if (!accepted.Accepted) return accepted;
        if (!TryFindJob(clientId, accepted.Response!.JobId, out var job))
            return Reject<JobResponse>(BackendErrorCode.JobNotFound, "审片任务已过期。");
        try
        {
            onJob?.Invoke(accepted.Response.Kind, job.Id);
            await job.Completion.WaitAsync(cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            if (!job.Completion.IsCompleted) job.Cancel();
            throw;
        }
        var response = job.Read();
        return response.State == "succeeded" ? BackendOperationResult<JobResponse>.Success(response)
            : BackendOperationResult<JobResponse>.Rejected(response.Error is { } error
                ? error with { FailureCode = error.FailureCode ?? response.FailureCode }
                : new(BackendErrorCode.TaskExecutionFailed, "审片任务未完成。"));
    }
}
