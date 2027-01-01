using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class ReviewJournal
{
    private bool _manualStart;

    // Reserve the head without replacing the visible review until a verified snapshot and its journal are durable.
    internal async Task<BackendOperationResult<string>> StartByUserAsync(string owner, string project, string revision,
        ReviewChangeRequest input, ProjectSessionRegistry projects, McpGrants grants)
    {
        if (input.ExpectedReviewRevision != "0" || string.IsNullOrWhiteSpace(input.ExpectedRevision)
            || input.Notes is not null || input.Feedback is not null
            || !Guid.TryParseExact(input.RoundId, "D", out var roundId) || roundId == Guid.Empty)
            return Reject(BackendErrorCode.InvalidRequest, "请提供新轮次 UUID、当前工程修订和初始审片修订 0。");
        if (input.ExpectedRevision != revision)
            return Reject(BackendErrorCode.RevisionConflict, "工程已改变，请刷新后重试。");

        McpGrant? writer;
        string? parent;
        lock (_gate)
        {
            var current = _entries.FirstOrDefault(e => e.Round.State != "failed")?.Round;
            if (_manualStart || current?.State == "rendering")
                return Reject(BackendErrorCode.SessionConflict, "正在准备审片副本，请稍后重试。");
            if (current?.State == "pending")
            {
                if (!NeedsReconcile(current, revision)) return BackendOperationResult<string>.Success(current.ReviewRevision);
                if (current.Notes.Length > 0 || !string.IsNullOrWhiteSpace(current.Feedback))
                    return Reject(BackendErrorCode.SessionConflict, "上一轮仍有未提交的草稿，请先提交或清空草稿。");
            }
            if (_entries.Any(e => e.Round.RoundId == input.RoundId))
                return Reject(BackendErrorCode.SessionConflict, "该轮次标识已使用，请提供新的 UUID。");
            if (grants.ReserveReviewStart(owner, project, out writer) is { } error)
                return BackendOperationResult<string>.Rejected(error);
            _manualStart = true;
            parent = current?.RoundId;
        }

        ReviewPreviewDto? preview = null;
        bool published = false;
        try
        {
            var result = await projects.CaptureMcpReviewAsync(owner, project, revision).ConfigureAwait(false);
            if (result.Error is { } failure) return BackendOperationResult<string>.Rejected(failure);
            preview = result.Response!;
            var round = new ReviewRoundDto(input.RoundId, revision, "1", "pending", "", grants.Now, [], [],
                ParentRoundId: parent, Preview: preview);
            lock (_gate)
            {
                if (Save([new(round), .. _entries.Where(e => e.Round.State != "failed")]) is { } error)
                    return BackendOperationResult<string>.Rejected(error);
                published = true;
                return BackendOperationResult<string>.Success(round.ReviewRevision);
            }
        }
        finally
        {
            lock (_gate)
            {
                grants.ReleaseReviewStart(writer, published);
                _manualStart = false;
            }
            if (!published && preview is not null) projects.DiscardUnpublishedMcpReview(preview);
        }

        static BackendOperationResult<string> Reject(BackendErrorCode code, string message) =>
            BackendOperationResult<string>.Rejected(new(code, message));
    }
}
