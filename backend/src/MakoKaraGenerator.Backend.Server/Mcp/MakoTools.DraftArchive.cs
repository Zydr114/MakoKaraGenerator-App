using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;
using ModelContextProtocol.Server;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class MakoTools
{
    [McpServerTool(Name = "mako_draft_delete", Destructive = true, Idempotent = true, OpenWorld = false)]
    [Description("仅移除本授权新建的草稿，保留完整备份。恢复时传原 draftId、expectedDraftRevision 以及 restore=true 和新的 operationId。不能移除用户共享的草稿。")]
    public Task<CallToolResult> DraftDelete(string bindingId, string roundId, string expectedRevision, string operationId,
        string draftId, string expectedDraftRevision, CancellationToken cancellationToken, bool restore = false) =>
        LibraryWrite<AuthorDraftDeleteResponse>(bindingId, roundId, expectedRevision, operationId, "mako_draft_delete",
            new { draftId, expectedDraftRevision, restore }, async (grant, canWrite) =>
            {
                // Shared drafts are editable but remain under human lifecycle control.
                if (string.IsNullOrWhiteSpace(draftId) || !grant.CreatedDrafts.Contains(draftId)
                    || restore == grant.Drafts.ContainsKey(draftId))
                    return BackendOperationResult<AuthorDraftDeleteResponse>.Rejected(new(BackendErrorCode.ResourceUnauthorized,
                        "只能移除本授权新建的草稿或恢复本授权移除的草稿。", "draftId"));
                var result = await projects.MoveMcpDraftAsync(grant.Owner, grant.Project, expectedRevision,
                    draftId, expectedDraftRevision, restore, canWrite).ConfigureAwait(false);
                if (result.Accepted)
                {
                    if (restore) grant.Drafts.TryAdd(draftId, 0);
                    else grant.Drafts.TryRemove(draftId, out _);
                }
                return result;
            }, cancellationToken, r => new { r.DraftId, r.DraftRevision, restored = restore });
}
