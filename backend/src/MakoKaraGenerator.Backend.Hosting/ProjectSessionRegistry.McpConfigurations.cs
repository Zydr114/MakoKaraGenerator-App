using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed record McpConfigurationReceipt(ScriptConfigurationCommandResponse Command, string? BackupId);

public sealed partial class ProjectSessionRegistry
{
    public async Task<BackendOperationResult<AuthorDraftResponse>> SaveMcpDraftConfigurationAsync(string owner,
        string projectId, string revision, string draftId, AuthorDraftConfigurationRequest request, Func<bool> canWrite)
    {
        if (!TryGet(owner, projectId, out var session))
            return BackendOperationResult<AuthorDraftResponse>.Rejected(MissingSessionError(projectId));
        using McpTemplateWriter writer = new(this, owner, projectId, session, revision, canWrite);
        return await AuthorWorkflows.SaveAuthorConfigurationAsync(owner, draftId, request, writer.AcquireAsync,
            CancellationToken.None).ConfigureAwait(false);
    }

    public async Task<BackendOperationResult<McpConfigurationReceipt>> WriteMcpConfigurationAsync(string owner,
        string projectId, string revision, string libraryRevision, RequestMetadataDto metadata,
        ScriptConfigurationCommandDto? command, string? restoreBackupId, Func<bool> canWrite)
    {
        if (_persistence is null || !TryGet(owner, projectId, out var session))
            return BackendOperationResult<McpConfigurationReceipt>.Rejected(MissingSessionError(projectId));
        string root = Path.Combine(_persistence.StateRoot, "collaboration", "configuration-backups");
        string? backupId = null;
        ScriptConfiguration? restore = null;
        using McpTemplateWriter writer = new(this, owner, projectId, session, revision, canWrite);
        try
        {
            if (restoreBackupId is not null)
            {
                if (command is not null || !Guid.TryParseExact(restoreBackupId, "N", out var id))
                    return Reject<McpConfigurationReceipt>(BackendErrorCode.InvalidRequest, "恢复时只提供原备份编号。");
                var directory = Path.Combine(root, id.ToString("N"));
                ProjectDirectoryHandles.EnsurePathHasNoLinks(directory);
                ProjectDirectoryHandles.EnsureNoLinks(directory);
                var loaded = ScriptConfigurationLibrary.Load(ScriptConfigurationLibrary.ResolvePath(directory));
                if (loaded.VersionMismatch || loaded.Issues.Count > 0 || loaded.Configurations.Count != 1)
                    return Reject<McpConfigurationReceipt>(BackendErrorCode.ResourceNotFound, "配置备份缺失或无效。");
                restore = loaded.Configurations[0];
                // Recovery always creates a new identity. Never replace an intervening GUI edit.
                command = new ScriptConfigurationCopyCommandDto("copy", restore.Id, restore.Name);
            }
            if (command is null)
                return Reject<McpConfigurationReceipt>(BackendErrorCode.InvalidRequest, "请提供配置命令或备份编号。");
            var result = await AuthorWorkflows.ExecuteScriptConfigurationCommandAsync(owner,
                new(libraryRevision, metadata, command), restore, BeforeCommit, CancellationToken.None).ConfigureAwait(false);
            return result.Error is { } error ? BackendOperationResult<McpConfigurationReceipt>.Rejected(error)
                : BackendOperationResult<McpConfigurationReceipt>.Success(new(result.Response!, backupId));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException or EffectPackageException)
        { return Reject<McpConfigurationReceipt>(BackendErrorCode.CommandRejected, "无法读写配置备份，操作已取消。"); }

        async Task<BackendErrorResponse?> BeforeCommit(ScriptConfiguration? previous)
        {
            if (previous is not null)
            {
                var key = Guid.NewGuid().ToString("N");
                var directory = Path.Combine(root, key);
                ProjectDirectoryHandles.EnsurePathHasNoLinks(directory);
                Directory.CreateDirectory(directory);
                ProjectDirectoryHandles.EnsureNoLinks(root);
                bool keep = false;
                try
                {
                    string path = ScriptConfigurationLibrary.ResolvePath(directory);
                    ScriptConfigurationLibrary.Save(path, [previous]);
                    if (DirectoryBytes(root) > _persistence.MaxMcpCheckpointStorageBytes)
                        return new(BackendErrorCode.ResourceQuotaExceeded, "配置备份空间不足，已取消修改。");
                    var check = ScriptConfigurationLibrary.Load(path);
                    if (check.VersionMismatch || check.Issues.Count > 0 || check.Configurations.Count != 1 ||
                        check.Configurations[0].Package.Revision != previous.Package.Revision)
                        return new(BackendErrorCode.CommandRejected, "配置备份校验失败。");
                    if (await writer.AcquireAsync().ConfigureAwait(false) is { } conflict) return conflict;
                    keep = true;
                    backupId = key;
                    return null;
                }
                finally { if (!keep) Directory.Delete(directory, recursive: true); }
            }
            return await writer.AcquireAsync().ConfigureAwait(false);
        }
    }
}
