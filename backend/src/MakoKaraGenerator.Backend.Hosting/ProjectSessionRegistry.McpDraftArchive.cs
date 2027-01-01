using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    /// <summary>移除委托草稿时整体移动目录。源码修订、在用配置和编译历史一起保留。</summary>
    public async Task<BackendOperationResult<AuthorDraftDeleteResponse>> MoveMcpDraftAsync(string owner, string projectId,
        string revision, string draftId, string expectedDraftRevision, bool restore, Func<bool> canWrite)
    {
        if (_persistence is null || !TryGet(owner, projectId, out var session))
            return BackendOperationResult<AuthorDraftDeleteResponse>.Rejected(MissingSessionError(projectId));
        string root = Path.Combine(_persistence.StateRoot, "collaboration", "draft-backups");
        using McpTemplateWriter writer = new(this, owner, projectId, session, revision, canWrite);
        return await AuthorWorkflows.MoveMcpDraftAsync(owner, draftId, expectedDraftRevision, root, restore,
            _persistence.MaxMcpCheckpointStorageBytes, DirectoryBytes, writer.AcquireAsync).ConfigureAwait(false);
    }
}

internal sealed partial class AuthorWorkflowCoordinator
{
    internal async Task<BackendOperationResult<AuthorDraftDeleteResponse>> MoveMcpDraftAsync(string clientId, string draftId,
        string expectedDraftRevision, string root, bool restore, long maxBytes, Func<string, long> measure,
        Func<Task<BackendErrorResponse?>> beforeCommit)
    {
        using var operation = TryEnterOperation();
        if (operation is null) return Closing<AuthorDraftDeleteResponse>();
        if (!AuthorReady(out var reason)) return BackendOperationResult<AuthorDraftDeleteResponse>.Rejected(reason!);
        if (!ValidDraftId(draftId))
            return AuthorReject<AuthorDraftDeleteResponse>(BackendErrorCode.InvalidRequest, "草稿身份无效。", "draftId");
        try
        {
            using var lease = await _authorDraftLocks.AcquireAsync(draftId, _authorStop.Token).ConfigureAwait(false);
            await _authorStorageGate.WaitAsync(_authorStop.Token).ConfigureAwait(false);
            try
            {
                string live = Path.Combine(_authorRoot!, draftId);
                string backup = Path.Combine(root, draftId);
                string source = restore ? backup : live, target = restore ? live : backup;
                ProjectDirectoryHandles.EnsurePathHasNoLinks(root);
                Directory.CreateDirectory(root);
                ProjectDirectoryHandles.EnsureNoLinks(root);
                ProjectDirectoryHandles.EnsurePathHasNoLinks(live);
                if (!TryReadAuthorDraft(clientId, draftId, out var document, out var error, restore ? root : null))
                    return BackendOperationResult<AuthorDraftDeleteResponse>.Rejected(error!);
                if (document!.DraftRevision != expectedDraftRevision)
                    return AuthorReject<AuthorDraftDeleteResponse>(BackendErrorCode.RevisionConflict, "草稿修订已改变。", "expectedDraftRevision");
                if (Directory.Exists(target) || File.Exists(target))
                    return AuthorReject<AuthorDraftDeleteResponse>(BackendErrorCode.RevisionConflict, "目标草稿已存在，不能覆盖。", "draftId");
                ProjectDirectoryHandles.EnsureNoLinks(source);
                long size = measure(source);
                if (restore)
                {
                    var (drafts, bytes) = GetAuthorUsage(clientId);
                    if (drafts >= MaxAuthorDraftsPerClient || size > MaxAuthorStorageBytesPerClient - bytes)
                        return AuthorReject<AuthorDraftDeleteResponse>(BackendErrorCode.ResourceQuotaExceeded, "恢复将超出草稿配额。", "draftId");
                }
                else if (size > maxBytes - measure(root))
                    return AuthorReject<AuthorDraftDeleteResponse>(BackendErrorCode.ResourceQuotaExceeded, "草稿备份空间不足。", "draftId");
                if (await beforeCommit().ConfigureAwait(false) is { } conflict)
                    return BackendOperationResult<AuthorDraftDeleteResponse>.Rejected(conflict);
                Directory.Move(source, target);
                return BackendOperationResult<AuthorDraftDeleteResponse>.Success(new(draftId, expectedDraftRevision));
            }
            finally { _authorStorageGate.Release(); }
        }
        catch (OperationCanceledException) when (_authorStop.IsCancellationRequested) { return Closing<AuthorDraftDeleteResponse>(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidDataException)
        {
            return AuthorReject<AuthorDraftDeleteResponse>(BackendErrorCode.CommandRejected,
                "无法安全移动草稿目录，已保留原文件。", "draftId");
        }
    }
}
