using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>Opaque save permission. Only the GUI can select a new target.</summary>
public sealed class DelegatedSaveTarget
{
    private readonly string _owner;
    private readonly ProjectSession _session;
    private readonly string? _original;
    internal string Path { get; }
    internal string? HandleId { get; }

    internal DelegatedSaveTarget(string owner, ProjectSession session, string path, string? handleId)
    {
        _owner = owner;
        _session = session;
        _original = session.Workspace.DirectoryPath;
        Path = path;
        HandleId = handleId;
    }

    internal bool Matches(string owner, ProjectSession session) =>
        _owner == owner && _session == session &&
        (ProjectDirectoryHandles.PathComparer.Equals(session.Workspace.DirectoryPath, _original) ||
         ProjectDirectoryHandles.PathComparer.Equals(session.Workspace.DirectoryPath, Path));
}

public sealed partial class ProjectSessionRegistry
{
    public async Task<BackendOperationResult<DelegatedSaveTarget>> BindSaveTargetAsync(
        string clientId, string sessionId, string? handleId)
    {
        if (!TryGet(clientId, sessionId, out var session))
            return BackendOperationResult<DelegatedSaveTarget>.Rejected(MissingSessionError(sessionId));
        await session.Writer.WaitAsync().ConfigureAwait(false);
        try
        {
            if (session.SaveOutstanding || session.IsClosed || session.IsClosing || session.ClosePending || session.IsReadOnly)
                return Reject<DelegatedSaveTarget>(BackendErrorCode.SessionConflict, "工程正在保存、关闭或只读，无法授予保存权限。");
            var target = ResolveSaveTarget(clientId, session, handleId);
            ProjectDirectoryHandles.EnsureNoLinks(target.Path);
            return BackendOperationResult<DelegatedSaveTarget>.Success(new(clientId, session, target.Path, handleId));
        }
        catch (Exception error) { return PersistenceFailure<DelegatedSaveTarget>(error); }
        finally { session.Writer.Release(); }
    }

    public Task<BackendOperationResult<JobResponse>> StartDelegatedSaveAsync(string clientId, string sessionId,
        SaveProjectRequest request, DelegatedSaveTarget target, Func<bool> canWrite)
    {
        ArgumentNullException.ThrowIfNull(target);
        if (request.TargetHandleId is not null)
            return Task.FromResult(Reject<JobResponse>(BackendErrorCode.ResourceUnauthorized, "目标只能由用户选择。"));
        var bound = request with { TargetHandleId = target.HandleId };
        return Receipts.ExecuteAsync(clientId, request.Metadata, $"project-sessions:{sessionId}:delegated-save",
            bound with { Metadata = null }, () => StartSaveCoreAsync(clientId, sessionId, bound, target, canWrite));
    }
}
