using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrant
{
    internal sealed record UserResponse(string RequestId, string Action, bool Accepted, string? DraftId, string? DraftRevision);
    internal volatile McpUserRequestDto? PendingRequest;
    internal volatile UserResponse? LastUserResponse;
}

internal sealed partial class McpGrants
{
    internal async Task<BackendOperationResult<McpUserRequestDto>> RequestUserAsync(
        McpGrant grant, string action, string revision, Func<bool> canWrite)
    {
        static BackendOperationResult<McpUserRequestDto> Denied(BackendErrorCode code, string message) =>
            BackendOperationResult<McpUserRequestDto>.Rejected(new(code, message));
        if (action is not ("new" or "open" or "recover" or "recent" or "close" or "shareDraft"))
            return Denied(BackendErrorCode.InvalidRequest, "未知的用户操作。");
        if (action == "shareDraft" && !grant.AllowLibrary)
            return Denied(BackendErrorCode.ResourceUnauthorized, "分享草稿需要本次授权允许访问库。");
        var summary = await projects.ReadSummaryAsync(grant.Owner, grant.Project).ConfigureAwait(false);
        if (summary is null || revision != summary.ProjectRevision)
            return Denied(BackendErrorCode.RevisionConflict, "请先核对工程修订。");
        lock (_gate)
        {
            if (!canWrite()) return Denied(BackendErrorCode.ReadOnlySession, "授权已暂停或失效。");
            if (grant.PendingRequest is not null)
                return Denied(BackendErrorCode.SessionConflict, "已有请求等待用户处理。");
            var request = new McpUserRequestDto(Guid.NewGuid().ToString("N"), action, revision);
            grant.PendingRequest = request;
            return BackendOperationResult<McpUserRequestDto>.Success(request);
        }
    }

    internal Task<BackendOperationResult<McpStatusResponse>> RespondAsync(string owner, string id, McpUserResponseRequest input) =>
        projects.Receipts.ExecuteAsync(owner, input.Metadata, "POST /api/v1/mcp/grants/{id}/respond",
            new { id, input.PendingRequestId, input.Accept, input.DraftId, input.ExpectedDraftRevision },
            () => RespondCoreAsync(owner, id, input));

    private async Task<BackendOperationResult<McpStatusResponse>> RespondCoreAsync(string owner, string id, McpUserResponseRequest input)
    {
        static BackendOperationResult<McpStatusResponse> Denied(BackendErrorCode code, string message) =>
            BackendOperationResult<McpStatusResponse>.Rejected(new(code, message));
        McpGrant grant;
        McpUserRequestDto request;
        lock (_gate)
        {
            if (!_grants.TryGetValue(id, out grant!) || grant.Owner != owner || !Live(grant))
                return Denied(BackendErrorCode.SessionNotFound, "授权不存在或已失效。");
            if (grant.PendingRequest is not { } pending || pending.RequestId != input.PendingRequestId)
                return Denied(BackendErrorCode.SessionConflict, "此请求已处理或不属于当前授权。");
            request = pending;
            if (!grant.TryEnter()) return Denied(BackendErrorCode.SessionConflict, "Agent 正在写入，请稍后再处理。");
        }
        try
        {
            bool share = input.Accept && request.Action == "shareDraft";
            if (share ? string.IsNullOrWhiteSpace(input.DraftId) || string.IsNullOrWhiteSpace(input.ExpectedDraftRevision)
                : input.DraftId is not null || input.ExpectedDraftRevision is not null)
                return Denied(BackendErrorCode.InvalidRequest, "仅接受分享草稿时需要草稿及修订。");
            if (share)
            {
                if (!grant.AllowLibrary) return Denied(BackendErrorCode.ResourceUnauthorized, "未授予库权限。");
                var result = await projects.ReadAuthorDraftAsync(owner, input.DraftId!).ConfigureAwait(false);
                if (result.Error is { } failure) return BackendOperationResult<McpStatusResponse>.Rejected(failure);
                if (result.Response!.DraftRevision != input.ExpectedDraftRevision)
                    return Denied(BackendErrorCode.RevisionConflict, "草稿已修改，请重新选择。");
            }
            // A stale request may always be dismissed, but never accepted for a changed project.
            if (input.Accept && (await projects.ReadSummaryAsync(owner, grant.Project).ConfigureAwait(false))?.ProjectRevision != request.ProjectRevision)
                return Denied(BackendErrorCode.RevisionConflict, "工程已修改，请拒绝原请求并让 Agent 重新核对。");
            lock (_gate)
            {
                if (!Live(grant) || grant.PendingRequest != request)
                    return Denied(BackendErrorCode.SessionConflict, "授权或请求已失效。");
                if (share)
                {
                    grant.Drafts.TryAdd(input.DraftId!, 0);
                }
                else if (input.Accept)
                {
                    // Only the GUI may ask to save/discard, close, pick a file or enter a new project.
                    grant.Paused = true;
                    grant.WriteEpoch++;
                }
                grant.LastUserResponse = new(request.RequestId, request.Action, input.Accept, input.DraftId, input.ExpectedDraftRevision);
                grant.PendingRequest = null;
                return BackendOperationResult<McpStatusResponse>.Success(Status(owner));
            }
        }
        finally { grant.Exit(); }
    }
}
