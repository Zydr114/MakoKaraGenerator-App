using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    private async Task<bool> ApprovedDeliveryAsync(McpGrant grant, string expectedRevision) =>
        await ApprovedJournalAsync(grant, expectedRevision).ConfigureAwait(false) is not null;

    private static bool Approved(ReviewJournal journal, string revision) =>
        journal.ForAgent() is { State: "approved" } review && !ReviewJournal.NeedsReconcile(review, revision);

    private async Task<ReviewJournal?> ApprovedJournalAsync(McpGrant grant, string expectedRevision)
    {
        if (!grant.AllowEdit || grant.Round is not null) return null;
        var session = await reviews.OpenAsync(grant.Owner, grant.Project).ConfigureAwait(false);
        return session?.Revision == expectedRevision && Approved(session.Journal, expectedRevision) ? session.Journal : null;
    }

    [McpServerTool(Name = "mako_job_start", Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("按精确修订启动 analysis 音频分析、validation 工程验证、export 正式导出或 save 工程保存。制作轮内传 roundId；用户批准且工程未变化时，除 analysis 外可省略 roundId 交付。用 mako_job_read 查询 jobId。分析须另行采用，成片须另行读回，保存仅限 GUI 已授权目标。")]
    public Task<CallToolResult> JobStart(string bindingId, string expectedRevision, string operationId,
        string kind, CancellationToken cancellationToken, string? roundId = null,
        [Description("仅 validation。普通与透明各验证多少帧，默认 3。")] int? framesPerOutput = null,
        [Description("validation 或 export 可指定 gpu 或 cpu。")] string? renderBackend = null,
        [Description("以下仅用于 export，format 默认 opaqueMp4，按部署能力选择。")] string? format = null,
        bool? includeAudio = null, string? quality = null, string? videoEncoder = null,
        AudioMatrixDto? audioMatrix = null, string? verificationMode = null,
        MotionBlurSettingsDto? motionBlur = null, ExportEncodingOptionsDto? encodingOptions = null)
    {
        if (kind is not ("export" or "analysis" or "validation" or "save") || string.IsNullOrWhiteSpace(expectedRevision)
            || (kind != "validation" && framesPerOutput is not null)
            || (kind is "analysis" or "save" && renderBackend is not null)
            || (kind != "export" && (format is not null || includeAudio is not null || quality is not null ||
                videoEncoder is not null || audioMatrix is not null || verificationMode is not null ||
                motionBlur is not null || encodingOptions is not null)))
            return Task.FromResult(Invalid("请核对 kind、工程修订和该任务支持的选项。"));

        return Write(bindingId, operationId, "job:" + kind, roundId, async (grant, metadata, retry, canWrite) =>
        {
            // Only a real receipt can be replayed after the round ends. The registry checks
            // the full payload and original deadline before returning the original acceptance.
            ReviewJournal? approved = null;
            if (!retry || !grant.StartedJobRequests.Contains(operationId))
            {
                if (roundId is null)
                {
                    approved = await ApprovedJournalAsync(grant, expectedRevision).ConfigureAwait(false);
                    if (kind == "analysis" || approved is null)
                        return Failure(new(BackendErrorCode.SessionConflict, "请提供制作轮次，或确认当前工程版本已批准交付。"));
                }
                else if (grant.Round is not { } round || round.RoundId != roundId)
                    return Failure(new(BackendErrorCode.SessionConflict, "请核对当前制作轮。"));
                else if (expectedRevision != round.HeadRevision)
                    return Failure(new(BackendErrorCode.RevisionConflict, "请核对当前修订。"));
            }
            bool CanRegister() => canWrite() && (approved is null || Approved(approved, expectedRevision));
            if (!CanRegister()) return Failure(new(BackendErrorCode.ReadOnlySession, "用户已暂停或撤销写入。"));
            if (kind == "save" && !grant.AllowSave)
                return Failure(new(BackendErrorCode.ResourceUnauthorized, "用户未授权保存工程。"));

            // The registry owns the native receipt and captures the source under the project writer.
            // An accepted submission survives a transport disconnect, as it does for the GUI.
            var started = await (kind switch
            {
                "save" => projects.StartDelegatedSaveAsync(grant.Owner, grant.Project,
                    new(expectedRevision, Metadata: metadata), grant.SaveTarget!, CanRegister),
                "analysis" => projects.StartAnalysisAsync(grant.Owner, grant.Project,
                    new(expectedRevision, metadata), canRegister: CanRegister),
                "validation" => projects.StartValidationAsync(grant.Owner, grant.Project,
                    new(expectedRevision, framesPerOutput ?? 3, metadata, renderBackend), canRegister: CanRegister),
                _ => projects.StartExportAsync(grant.Owner, grant.Project,
                    new(expectedRevision, format ?? "opaqueMp4", includeAudio ?? true, metadata, quality ?? "standard",
                        renderBackend, videoEncoder, audioMatrix, verificationMode, motionBlur, encodingOptions),
                    canRegister: CanRegister),
            }).ConfigureAwait(false);
            if (started.Error is { } error) return Failure(error);
            var job = started.Response!;
            grant.TrackJob(job.JobId, kind);
            grant.StartedJobRequests.Add(operationId);
            return Output(JobForAgent(job));
        }, cancellationToken);
    }

    private CallToolResult UnknownJob() => Failure(new(BackendErrorCode.JobNotFound, "当前绑定没有此任务。"));

    // Never transfer a GUI asset handle, file path or session summary in a job response.
    private static JobResponse JobForAgent(JobResponse job) => job with
    {
        Result = null,
        FailureReportRef = null, // Only mako_job_read can provide the reference for a verified redacted report.
        ExportInput = job.ExportInput is { Audio: { } audio } export
            ? export with { Audio = audio with { AssetId = "" } } : job.ExportInput,
        AnalysisInput = job.AnalysisInput is { } analysis
            ? analysis with { Audio = analysis.Audio with { AssetId = "" } } : null,
    };

    [McpServerTool(Name = "mako_job_cancel", Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("仅请求取消当前授权创建的任务。检查返回状态并轮询 mako_job_read，已完成的结果仍然保留。")]
    public Task<CallToolResult> JobCancel(string bindingId, string jobId, string operationId, CancellationToken cancellationToken) =>
        Write(bindingId, operationId, "job:cancel", null, async (grant, metadata, _, canWrite) =>
        {
            if (grant.JobKind(jobId) is null) return UnknownJob();
            if (!canWrite()) return Failure(new(BackendErrorCode.ReadOnlySession, "用户已暂停或撤销写入。"));
            var result = await projects.CancelJobAsync(grant.Owner, jobId, metadata).ConfigureAwait(false);
            return result.Error is { } error ? Failure(error) : Output(JobForAgent(result.Response!));
        }, cancellationToken);

    [McpServerTool(Name = "mako_audio_plan", ReadOnly = true, OpenWorld = false)]
    [Description("按音轨矩阵试算升降调、分离阶段和文件数量。outputMode 为 multitrack 或 separateFiles，recipe 为 original、backing、instrumental 或 guide。实际可用性由导出准入检查。")]
    public CallToolResult AudioPlan(string bindingId, AudioMatrixDto audioMatrix)
    {
        if (!grants.Bound(Grant, bindingId)) return Unbound();
        try { return Output(AudioExportPlanner.Create(audioMatrix)); }
        catch (ArgumentException error) { return Invalid(error.Message); }
    }

}
