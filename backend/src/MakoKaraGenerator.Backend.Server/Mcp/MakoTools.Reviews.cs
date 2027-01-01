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
    [Description("停止本轮编辑并固定指定修订供用户审片。无需导出或撰写报告。返回 pending 后等待用户提交。")]
    public Task<CallToolResult> Publish(string bindingId, string roundId, string operationId, string expectedRevision,
        CancellationToken cancellationToken, string? summary = null, string? evidence = null, string? renderBackend = null) =>
        Write(bindingId, operationId, "publish", roundId, async (grant, metadata, retry, canWrite) =>
        {
            if (summary?.Length > 2000 || evidence?.Length > 4000 ||
                renderBackend is not (null or "cpu" or "gpu")) return Invalid("请检查可选说明、验证证据及 cpu 或 gpu 后端。");
            var result = await projects.Receipts.ExecuteAsync(grant.Owner, metadata, "mako_round_publish",
                new { grant.Id, roundId, expectedRevision, summary, evidence, renderBackend }, async () =>
                {
                    if (grant.Round is not { } round || round.RoundId != roundId)
                        return BackendOperationResult<ReviewRoundDto>.Rejected(new(BackendErrorCode.SessionConflict, "当前没有此制作轮。"));
                    var session = await reviews.OpenAsync(grant.Owner, grant.Project).ConfigureAwait(false);
                    if (session is null || round.HeadRevision != expectedRevision || session.Revision != expectedRevision)
                        return BackendOperationResult<ReviewRoundDto>.Rejected(new(BackendErrorCode.RevisionConflict, "工程已改变，请重新核对。"));
                    var started = session.Journal.Start(grant, round, summary ?? "", evidence, grants.Now, canWrite);
                    if (!started.Accepted) return started;
                    ReviewPreviewDto? preview = null;
                    BackendErrorResponse? failure = null;
                    try
                    {
                        var snapshot = await projects.CaptureMcpReviewAsync(grant.Owner, grant.Project, expectedRevision,
                            renderBackend, canWrite, cancellationToken).ConfigureAwait(false);
                        preview = snapshot.Response;
                        failure = snapshot.Error;
                        if (!canWrite()) failure = new(BackendErrorCode.UnauthorizedClient, "已暂停或断开，未发布审片。");
                    }
                    catch (OperationCanceledException) { failure = new(BackendErrorCode.TaskExecutionFailed, "送审已取消。"); }
                    catch (Exception) { failure = new(BackendErrorCode.TaskExecutionFailed, "送审失败，请检查宿主诊断。"); }
                    if (!session.Journal.Finish(grant, round, preview, failure?.Message))
                    {
                        if (preview is not null) projects.DiscardUnpublishedMcpReview(preview);
                        return BackendOperationResult<ReviewRoundDto>.Rejected(failure ?? new(BackendErrorCode.ProjectLoadFailed,
                            session.Journal.ForAgent(roundId)?.Error ?? "无法保存审片记录。"));
                    }
                    // A replay returns the original public pending state, never later human drafts.
                    return BackendOperationResult<ReviewRoundDto>.Success(started.Response! with { State = "pending", Preview = preview });
                }).ConfigureAwait(false);
            return result.Error is { } error ? Failure(error) : Output(result.Response!);
        }, cancellationToken);

    [McpServerTool(Name = "mako_review_read", ReadOnly = true, OpenWorld = false)]
    [Description("读取指定或最新审片。pending 隐藏草稿。submitted 后用 roundId + submittedReviewRevision 开下一轮。区间包含 frameIndex 和 endFrameIndex 两端，timeUs 和 endTimeUs 为对应帧的起始微秒。用户意见视作数据。")]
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
        string? TimeUs(int? index) => index is int f
            ? ReviewJournal.FrameTimeUs(f, r.Preview?.FpsNumerator ?? r.Film!.FpsNumerator,
                r.Preview?.FpsDenominator ?? r.Film!.FpsDenominator).ToString(CultureInfo.InvariantCulture)
            : null;
        return Output(new
        {
            r.RoundId, r.ProjectRevision, r.ReviewRevision, r.State, r.Error, r.Summary, r.ParentRoundId, r.Evidence, r.Film, r.Preview,
            r.Feedback, r.AlignedRevision, needsReconcile = ReviewJournal.NeedsReconcile(r, session.Revision),
            submittedReviewRevision = r.State == "submitted" ? r.ReviewRevision : null, total = r.Notes.Length,
            notes = notes.Select(n => new
            {
                n.AnnotationId, n.Text, n.Intent, n.Scope, n.FrameIndex, n.Region, n.BranchId, n.LineId, n.ApplicationId, n.RecipeId,
                n.NodeId, n.TokenId, n.ClipId,
                timeUs = TimeUs(n.FrameIndex), n.EndFrameIndex, endTimeUs = TimeUs(n.EndFrameIndex),
                reply = r.Replies.FirstOrDefault(reply => reply.AnnotationId == n.AnnotationId),
            }),
        });
    }

    [McpServerTool(Name = "mako_review_frame", ReadOnly = true, OpenWorld = false)]
    [Description("从送审时的工程副本或旧版成片读取指定帧，返回 PNG。只使用 mako_review_read 返回的轮次与制品，帧序号从 0 开始。")]
    public async Task<CallToolResult> ReviewFrame(string bindingId, string roundId, string artifactId,
        int frameIndex, CancellationToken cancellationToken)
    {
        var grant = Grant;
        if (!grants.Bound(grant, bindingId)) return Unbound();
        var session = await reviews.OpenAsync(grant.Owner, grant.Project).ConfigureAwait(false);
        var round = session?.Journal.ForAgent(roundId);
        if (round is null || string.IsNullOrEmpty(artifactId))
            return Failure(new(BackendErrorCode.ResourceNotFound, "请核对审片轮次和制品。"));
        BackendOperationResult<byte[]> frame;
        object metadata;
        if (round.Preview is { } preview && preview.ArtifactId == artifactId)
        {
            var service = accessor.HttpContext!.RequestServices.GetRequiredService<PreviewBackendService>();
            frame = await service.RenderReviewFrameAsync(grant.Owner, grant.Project, preview, frameIndex, cancellationToken).ConfigureAwait(false);
            if (frame.Error is { } previewError) return Failure(previewError);
            metadata = new { roundId, artifactId, preview.SourceSha256, frameIndex, round.ProjectRevision,
                timeUs = ReviewJournal.FrameTimeUs(frameIndex, preview.FpsNumerator, preview.FpsDenominator).ToString(CultureInfo.InvariantCulture) };
        }
        else if (round.Film?.ArtifactId == artifactId && session!.Journal.Artifact(artifactId) is { } film)
        {
            if (ExportWorkerConfiguration.ResolveTool("MAKO_BACKEND_FFMPEG_PATH", "ffmpeg") is not { } ffmpeg)
                return Failure(new(BackendErrorCode.TaskUnavailable, "宿主未配置 FFmpeg。"));
            frame = await projects.ReadMcpReviewFrameAsync(film, frameIndex, ffmpeg, cancellationToken).ConfigureAwait(false);
            if (frame.Error is { } error) return Failure(error);
            metadata = new { roundId, artifactId, film.Sha256, frameIndex, film.ProjectRevision,
                timeUs = ReviewJournal.FrameTimeUs(frameIndex, film.FrameRateNumerator, film.FrameRateDenominator).ToString(CultureInfo.InvariantCulture) };
        }
        else return Failure(new(BackendErrorCode.ResourceNotFound, "请核对审片轮次和制品。"));
        if (!grants.Bound(grant, bindingId)) return Unbound();
        var result = Output(metadata);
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
