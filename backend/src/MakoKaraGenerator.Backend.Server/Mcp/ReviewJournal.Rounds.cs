using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class ReviewJournal
{
    public static bool NeedsReconcile(ReviewRoundDto round, string revision) =>
        (round.AlignedRevision ?? round.ProjectRevision) != revision;

    // The agent never receives an in-progress human draft, even via status or an old publish receipt.
    public ReviewRoundDto? ForAgent(string? roundId = null)
    {
        lock (_gate)
        {
            var round = _entries.FirstOrDefault(e => roundId is null || e.Round.RoundId == roundId)?.Round;
            return round?.State == "pending" ? round with { Feedback = null, Notes = [], ReviewRevision = "0" } : round;
        }
    }

    public BackendErrorResponse? CheckBegin(string? parent, string? submittedRevision, string revision)
    {
        lock (_gate)
        {
            var last = _entries.FirstOrDefault(e => e.Round.State != "failed")?.Round;
            if (last is null)
                return parent is null && submittedRevision is null ? null :
                    new(BackendErrorCode.InvalidRequest, "首轮不应填写父轮次或意见版本。");
            if (last.State != "submitted")
                return new(BackendErrorCode.SessionConflict, "请等待用户提交意见，批准后须由用户重新开启。");
            if (last.RoundId != parent || last.ReviewRevision != submittedRevision)
                return new(BackendErrorCode.RevisionConflict, "请重读已提交的意见并携带父轮次和正确的意见版本。");
            if (NeedsReconcile(last, revision))
                return new(BackendErrorCode.RevisionConflict, "工程与送审版不同，需用户先在协作页确认当前修订。");
            return null;
        }
    }

    public BackendOperationResult<ReviewRoundDto> Start(McpGrant grant, McpRound round, string summary, string? evidence,
        DateTimeOffset now, Func<bool> canWrite)
    {
        lock (_gate)
        {
            if (!canWrite() || grant.Round != round || _entries.FirstOrDefault()?.Round.State is "rendering" or "pending" or "approved")
                return BackendOperationResult<ReviewRoundDto>.Rejected(new(BackendErrorCode.SessionConflict, "当前状态不能送审。"));
            var last = _entries.FirstOrDefault(e => e.Round.State == "submitted")?.Round;
            if (round.ParentRoundId != last?.RoundId || round.SubmittedReviewRevision != last?.ReviewRevision)
                return BackendOperationResult<ReviewRoundDto>.Rejected(new(BackendErrorCode.RevisionConflict, "上一轮的意见版本已改变。"));
            var item = new ReviewRoundDto(round.RoundId, round.HeadRevision, "0", "rendering",
                summary, now, [], [], ParentRoundId: round.ParentRoundId, Evidence: evidence);
            // Only completed exports are durable. A failed attempt can retry this round without replacing prior films.
            _entries = [new(item), .. _entries.Where(e => e.Round.State != "failed")];
            grant.Round = null;
            return BackendOperationResult<ReviewRoundDto>.Success(item);
        }
    }

    public bool Finish(McpGrant grant, McpRound round, McpReviewArtifact? artifact, string? failure)
    {
        lock (_gate)
        {
            var head = _entries[0].Round;
            if (head.RoundId != round.RoundId || head.State != "rendering") return false;
            if (artifact is not null && failure is null)
            {
                var film = new ReviewFilmDto(artifact.ArtifactId, artifact.ContentType, artifact.Width, artifact.Height,
                    artifact.FrameRateNumerator, artifact.FrameRateDenominator, artifact.FrameCount,
                    artifact.DurationUs.ToString(CultureInfo.InvariantCulture), artifact.SizeBytes.ToString(CultureInfo.InvariantCulture),
                    artifact.Sha256, artifact.IncludeAudio);
                var pending = head with { Film = film, State = "pending", ReviewRevision = Next(head) };
                var error = Save([new(pending, artifact), .. _entries.Skip(1)]);
                if (error is null) return true;
                failure = error.Message;
            }
            grant.Round = round;
            _entries[0] = new(head with { State = "failed", Error = failure ?? "未能生成成片。" });
            return false;
        }
    }

    public BackendOperationResult<ReviewReplyDto> Reply(string roundId, string revision, ReviewReplyDto reply)
    {
        lock (_gate)
        {
            int index = Array.FindIndex(_entries, e => e.Round.RoundId == roundId);
            if (index < 0 || _entries[index].Round is not { State: "submitted" } round || round.ReviewRevision != revision)
                return BackendOperationResult<ReviewReplyDto>.Rejected(new(BackendErrorCode.RevisionConflict, "只能回复已提交的确切意见版本。"));
            if (string.IsNullOrWhiteSpace(reply.Text) || reply.Text.Length > 2000 || reply.Evidence?.Length > 2000 ||
                !round.Notes.Any(n => n.AnnotationId == reply.AnnotationId))
                return BackendOperationResult<ReviewReplyDto>.Rejected(new(BackendErrorCode.InvalidRequest, "请检查意见 ID、回复和证据。"));
            var updated = round with { Replies = [.. round.Replies.Where(r => r.AnnotationId != reply.AnnotationId), reply] };
            var entries = (Entry[])_entries.Clone();
            entries[index] = entries[index] with { Round = updated };
            var error = Save(entries);
            return error is null ? BackendOperationResult<ReviewReplyDto>.Success(reply) : BackendOperationResult<ReviewReplyDto>.Rejected(error);
        }
    }
}
