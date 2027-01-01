using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed record McpTemplateReceipt(TemplateLibraryCommandResponse Command, string? BackupId);

public sealed partial class ProjectSessionRegistry
{
    // Enter the project writer only for publication. Another writer might be resolving
    // personal templates, so never block while holding the library gate.
    private sealed class McpTemplateWriter(ProjectSessionRegistry registry, string clientId, string projectId,
        ProjectSession session, string expectedRevision, Func<bool> canWrite) : IDisposable
    {
        private bool _locked;

        internal async Task<BackendErrorResponse?> AcquireAsync()
        {
            _locked = await session.Writer.WaitAsync(0).ConfigureAwait(false);
            if (!_locked) return new(BackendErrorCode.SessionConflict, "工程正忙，请核对工程后重新提交。");
            if (!canWrite() || !registry.TryGet(clientId, projectId, out var current) || !ReferenceEquals(session, current))
                return new(BackendErrorCode.ReadOnlySession, "授权已暂停或工程不再可写。");
            return registry.CheckPersistenceMutation(session, expectedRevision);
        }

        public void Dispose() { if (_locked) session.Writer.Release(); }
    }

    /// <summary>导入仅创建新模板。与其他委托写入一样，发布前先核对当前工程与授权。</summary>
    public async Task<BackendOperationResult<TemplateImportResponse>> ImportMcpTemplatesAsync(string clientId,
        string projectId, string expectedRevision, TemplateImportRequest request, Func<bool> canWrite)
    {
        if (_persistence is null || !TryGet(clientId, projectId, out var session))
            return BackendOperationResult<TemplateImportResponse>.Rejected(MissingSessionError(projectId));
        using McpTemplateWriter writer = new(this, clientId, projectId, session, expectedRevision, canWrite);
        return await TemplateLibrary.ImportTemplatesAsync(clientId, "personal", request,
            beforeCommit: writer.AcquireAsync).ConfigureAwait(false);
    }

    /// <summary>在个人库提交之前固定旧模板的可导入副本，并复核工程与授权。GUI 的模板写入不创建协作副本。</summary>
    public async Task<BackendOperationResult<McpTemplateReceipt>> WriteMcpTemplateAsync(string clientId, string projectId,
        string expectedRevision, TemplateLibraryCommandRequest request, Func<bool> canWrite)
    {
        if (_persistence is null || !TryGet(clientId, projectId, out var session))
            return BackendOperationResult<McpTemplateReceipt>.Rejected(MissingSessionError(projectId));
        if (request.Command is not (CreateTemplateCommandDto or ReplaceTemplateCommandDto or CopyTemplateCommandDto
            or RenameTemplateCommandDto or DeleteTemplateCommandDto))
            return Reject<McpTemplateReceipt>(BackendErrorCode.CommandNotSupported, "不支持此个人模板命令。");

        string? backupId = null;
        using McpTemplateWriter writer = new(this, clientId, projectId, session, expectedRevision, canWrite);
        var operation = await TemplateLibrary.ExecuteTemplateLibraryCommandAsync(clientId, "personal", request,
            BeforeCommit, CancellationToken.None).ConfigureAwait(false);
        return operation.Error is { } error
            ? BackendOperationResult<McpTemplateReceipt>.Rejected(error)
            : BackendOperationResult<McpTemplateReceipt>.Success(new(operation.Response!, backupId));

        async Task<BackendErrorResponse?> BeforeCommit(PreparedTemplateLibraryEdit prepared)
        {
            if (prepared.Changed && request.Command is ReplaceTemplateCommandDto or RenameTemplateCommandDto or DeleteTemplateCommandDto)
            {
                // The personal library gate still holds the exact source used by the CAS.
                // Build and verify the self-contained backup off the project writer.
                string root = Path.Combine(_persistence.StateRoot, "collaboration", "template-backups");
                backupId = Guid.NewGuid().ToString("N");
                string path = Path.Combine(root, backupId + ".mktpl");
                try
                {
                    ProjectDirectoryHandles.EnsurePathHasNoLinks(root);
                    Directory.CreateDirectory(root);
                    ProjectDirectoryHandles.EnsureNoLinks(root);
                    long available = Math.Min(_persistence.MaxMcpCheckpointStorageBytes - DirectoryBytes(root),
                        TemplateTransferLimits.MaxArchiveBytes);
                    if (available <= 0) return Quota();
                    var previous = prepared.Source.Templates.Single(template => template.Id == prepared.TemplateId);
                    await StyleTemplateTransfer.WriteArchiveAsync(path, [previous], new()
                    {
                        MaximumBytes = TemplateTransferLimits.MaxExpandedBytes,
                        MaximumFileBytes = TemplateTransferLimits.MaxFileBytes,
                        MaximumFiles = TemplateTransferLimits.MaxEntries,
                    }).ConfigureAwait(false);
                    if (new FileInfo(path).Length > available)
                    {
                        File.Delete(path);
                        return Quota();
                    }
                }
                catch (Exception error) when (error is EffectPackageException or IOException or UnauthorizedAccessException or InvalidDataException)
                { return new(BackendErrorCode.CommandRejected, "无法写入或校验旧模板的 .mktpl 备份，已取消修改。"); }
            }
            return await writer.AcquireAsync().ConfigureAwait(false);
        }

        static BackendErrorResponse Quota() => new(BackendErrorCode.ResourceQuotaExceeded, "模板备份超过存储配额，已取消修改。");
    }
}
