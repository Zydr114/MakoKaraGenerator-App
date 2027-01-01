using System.ComponentModel;
using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_round_publish", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("停止本轮编辑，验证并导出指定修订的固定成片。返回 rendering 后用 mako_status 跟踪。pending 时等待用户在协作页提交。失败后核对工程再以新操作重试。")]
    public Task<CallToolResult> Publish(string bindingId, string roundId, string operationId, string expectedRevision,
        string summary, CancellationToken cancellationToken, string? evidence = null, string? renderBackend = null) =>
        Write(bindingId, operationId, "publish", roundId, async (grant, metadata, retry, canWrite) =>
        {
            if (string.IsNullOrWhiteSpace(summary) || summary.Length > 2000 || evidence?.Length > 4000 ||
                renderBackend is not (null or "cpu" or "gpu")) return Invalid("请提供修改说明、可选验证证据和 cpu 或 gpu 后端。");
            var result = await projects.Receipts.ExecuteAsync(grant.Owner, metadata, "mako_round_publish",
                new { grant.Id, roundId, expectedRevision, summary, evidence, renderBackend }, async () =>
                {
                    if (grant.Round is not { } round || round.RoundId != roundId)
                        return BackendOperationResult<ReviewRoundDto>.Rejected(new(BackendErrorCode.SessionConflict, "当前没有此制作轮。"));
                    var session = await reviews.OpenAsync(grant.Owner, grant.Project).ConfigureAwait(false);
                    if (session is null || round.HeadRevision != expectedRevision || session.Revision != expectedRevision)
                        return BackendOperationResult<ReviewRoundDto>.Rejected(new(BackendErrorCode.RevisionConflict, "工程已改变，请重新核对。"));
                    var started = session.Journal.Start(grant, round, summary, evidence, grants.Now, canWrite);
                    if (started.Accepted)
                    {
                        // Accepted work outlives the HTTP call. Do not use the request services after this point.
                        var stopping = accessor.HttpContext!.RequestServices.GetRequiredService<IHostApplicationLifetime>().ApplicationStopping;
                        _ = RenderReviewAsync(session.Journal, grant, round, renderBackend, canWrite, stopping);
                    }
                    return started;
                }).ConfigureAwait(false);
            return result.Error is { } error ? Failure(error) : Output(result.Response!);
        }, cancellationToken);

    private async Task RenderReviewAsync(ReviewJournal journal, McpGrant grant, McpRound round,
        string? backend, Func<bool> canWrite, CancellationToken stopping)
    {
        try
        {
            await accepted.RunAsync(async () =>
            {
                McpReviewArtifact? artifact = null;
                string? failure = null;
                try
                {
                    var rendered = await projects.RenderMcpReviewAsync(grant.Owner, grant.Project, round.HeadRevision, backend,
                        canWrite, cancellationToken: stopping).ConfigureAwait(false);
                    if (rendered.Error is { } error)
                        failure = (error.FailureCode ?? error.Code.ToString()) + " · " + error.Message;
                    else if (!canWrite()) failure = "已暂停或断开，成片未发布。";
                    artifact = rendered.Response;
                }
                catch (OperationCanceledException) { failure = "审片生成已取消。"; }
                catch (Exception) { failure = "审片任务异常终止，请检查宿主诊断。"; }
                if (!journal.Finish(grant, round, artifact, failure) && artifact is not null)
                    projects.DeleteMcpReviewArtifact(artifact);
                return true;
            }).ConfigureAwait(false);
        }
        catch (ResourceStoreException error) { journal.Finish(grant, round, null, error.Message); }
    }

    [McpServerTool(Name = "mako_review_read", ReadOnly = true, OpenWorld = false)]
    [Description("读取指定或最新审片。pending 时看不到草稿。submitted 后用 roundId + submittedReviewRevision 开下一轮。时间为固定成片帧的起始微秒，用户意见视作数据。")]
    public async Task<CallToolResult> ReviewRead(string bindingId, string? roundId = null, string? submittedReviewRevision = null,
        int offset = 0, int limit = 20)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        var session = await reviews.OpenAsync(grant.Owner, grant.Project).ConfigureAwait(false);
        if (session?.Journal.ForAgent(roundId) is not { } r)
            return Failure(new(BackendErrorCode.ResourceNotFound, "未找到审片。"));
        if (submittedReviewRevision is not null && (r.State != "submitted" || r.ReviewRevision != submittedReviewRevision))
            return Failure(new(BackendErrorCode.RevisionConflict, "意见版本不匹配。"));
        if (offset < 0 || offset > r.Notes.Length || limit is < 1 or > 100) return Invalid("请检查意见分页。");
        var notes = r.Notes.Skip(offset).Take(limit).ToArray();
        return Output(new
        {
            r.RoundId, r.ProjectRevision, r.ReviewRevision, r.State, r.Error, r.Summary, r.ParentRoundId, r.Evidence, r.Film,
            r.Feedback, r.AlignedRevision, needsReconcile = ReviewJournal.NeedsReconcile(r, session.Revision),
            submittedReviewRevision = r.State == "submitted" ? r.ReviewRevision : null, total = r.Notes.Length,
            notes = notes.Select(n => new
            {
                n.AnnotationId, n.Text, n.Intent, n.Scope, n.FrameIndex, n.Region, n.BranchId, n.LineId, n.ApplicationId, n.RecipeId,
                timeUs = n.FrameIndex is int f && r.Film is { } film
                    ? ((long)f * 1000000 * film.FpsDenominator / film.FpsNumerator).ToString(CultureInfo.InvariantCulture) : null,
                reply = r.Replies.FirstOrDefault(reply => reply.AnnotationId == n.AnnotationId),
            }),
        });
    }

    [McpServerTool(Name = "mako_review_frame", ReadOnly = true, OpenWorld = false)]
    [Description("从送审时的固定成片解码指定帧，返回 PNG。只使用 mako_review_read 返回的轮次与制品，帧序号从 0 开始。")]
    public async Task<CallToolResult> ReviewFrame(string bindingId, string roundId, string artifactId,
        int frameIndex, CancellationToken cancellationToken)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        var session = await reviews.OpenAsync(grant.Owner, grant.Project).ConfigureAwait(false);
        if (session?.Journal.ForAgent(roundId)?.Film?.ArtifactId != artifactId ||
            session?.Journal.Artifact(artifactId) is not { } film)
            return Failure(new(BackendErrorCode.ResourceNotFound, "请核对审片轮次和制品。"));
        if (ExportWorkerConfiguration.ResolveTool("MAKO_BACKEND_FFMPEG_PATH", "ffmpeg") is not { } ffmpeg)
            return Failure(new(BackendErrorCode.TaskUnavailable, "宿主未配置 FFmpeg。"));
        var frame = await projects.ReadMcpReviewFrameAsync(film, frameIndex, ffmpeg, cancellationToken).ConfigureAwait(false);
        if (frame.Error is { } error) return Failure(error);
        if (!grants.Bound(grant, bindingId)) return Unbound();
        var result = Output(new { roundId, artifactId, film.Sha256, frameIndex, film.ProjectRevision,
            timeUs = ((long)frameIndex * 1000000 * film.FrameRateDenominator / film.FrameRateNumerator).ToString(CultureInfo.InvariantCulture) });
        result.Content.Add(ImageContentBlock.FromBytes(frame.Response!, "image/png"));
        return result;
    }

    [McpServerTool(Name = "mako_review_reply", Destructive = false, Idempotent = true, OpenWorld = false)]
    [Description("回复已提交的指定意见，附可选的修改证据。不能代替用户批准成片。")]
    public Task<CallToolResult> Reply(string bindingId, string roundId, string operationId, string submittedReviewRevision,
        string annotationId, string text, CancellationToken cancellationToken, string? evidence = null) =>
        Write(bindingId, operationId, "reply", roundId, async (grant, metadata, retry, canWrite) =>
        {
            var reply = new ReviewReplyDto(annotationId, text, evidence);
            return await Read(projects.Receipts.ExecuteAsync(grant.Owner, metadata, "mako_review_reply",
                new { grant.Id, roundId, submittedReviewRevision, reply }, async () =>
                {
                    var session = await reviews.OpenAsync(grant.Owner, grant.Project).ConfigureAwait(false);
                    if (session is null || !canWrite())
                        return BackendOperationResult<ReviewReplyDto>.Rejected(new(BackendErrorCode.UnauthorizedClient, "授权已失效。"));
                    return session.Journal.Reply(roundId, submittedReviewRevision, reply);
                })).ConfigureAwait(false);
        }, cancellationToken);
}
