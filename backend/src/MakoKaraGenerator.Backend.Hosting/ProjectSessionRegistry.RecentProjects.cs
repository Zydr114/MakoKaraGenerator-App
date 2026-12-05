using System.Diagnostics;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    /// <summary>为桌面端选中的工程路径创建当前客户端可用的句柄。</summary>
    public BackendOperationResult<ProjectPathGrantResponse> CreateDesktopProjectGrant(string clientId, string absolutePath, string access)
    {
        try
        {
            using IDisposable? clientPin = PinProjectFileClient(clientId);
            return GrantProjectPath(clientId, absolutePath, access);
        }
        catch (ResourceStoreException error) { return PersistenceFailure<ProjectPathGrantResponse>(error); }
    }

    /// <summary>读取最近工程及其当前格式信息。</summary>
    public RecentProjectsResponse ReadRecentProjects(string clientId)
    {
        using IDisposable? clientPin = PinProjectFileClient(clientId);
        return ListRecentProjects();
    }

    /// <summary>为最近打开或保存过的工程创建路径句柄。</summary>
    public Task<BackendOperationResult<ProjectPathGrantResponse>> CreateRecentProjectGrantAsync(string clientId, string entryId,
        RecentProjectOpenGrantRequest request, CancellationToken cancellationToken = default)
    {
        if (request.Metadata is { } metadata)
            return Receipts.ExecuteAsync(clientId, metadata, $"recent-projects:{entryId}:open-grant", request.Access,
                () => Task.FromResult(CreateGrant()), cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        return Task.FromResult(CreateGrant());

        BackendOperationResult<ProjectPathGrantResponse> CreateGrant()
        {
            try
            {
                using IDisposable? clientPin = PinProjectFileClient(clientId);
                string? path = RecentProjects.TryGetPath(entryId);
                return path is null
                    ? Reject<ProjectPathGrantResponse>(BackendErrorCode.ResourceNotFound, "这条最近工程记录已不存在。")
                    : GrantProjectPath(clientId, path, request.Access);
            }
            catch (ResourceStoreException error) { return PersistenceFailure<ProjectPathGrantResponse>(error); }
        }
    }

    /// <summary>从最近工程列表移除指定条目，并返回更新后的列表。</summary>
    public RecentProjectsResponse RemoveRecentProject(string clientId, string entryId)
    {
        using IDisposable? clientPin = PinProjectFileClient(clientId);
        RecentProjects.Remove(entryId);
        return ListRecentProjects();
    }

    /// <summary>清空最近工程列表，并返回更新后的列表。</summary>
    public RecentProjectsResponse ClearRecentProjects(string clientId)
    {
        using IDisposable? clientPin = PinProjectFileClient(clientId);
        RecentProjects.Clear();
        return ListRecentProjects();
    }

    private RecentProjectStore RecentProjects => _recentProjects
        ?? throw new ResourceStoreException(BackendErrorCode.CommandNotSupported, "最近工程列表尚未配置。");

    private RecentProjectsResponse ListRecentProjects() =>
        new(Project.CurrentSchemaVersion, LyricsDocument.CurrentSchemaVersion, ProductVersion.Current, RecentProjects.List());

    private IDisposable? PinProjectFileClient(string clientId)
    {
        if (string.IsNullOrWhiteSpace(clientId))
            throw new ResourceStoreException(BackendErrorCode.UnauthorizedClient, "缺少客户端标识。");
        return Clients is null ? null : Clients.TryPinClient(clientId)
            ?? throw new ResourceStoreException(BackendErrorCode.UnauthorizedClient, "客户端已不存在，请重新连接。");
    }

    private BackendOperationResult<ProjectPathGrantResponse> GrantProjectPath(string clientId, string path, string access)
    {
        if (_persistenceStopping)
            return Reject<ProjectPathGrantResponse>(BackendErrorCode.SessionClosing, "服务正在关闭，请稍后重试。");
        BackendOperationResult<ProjectDirectoryHandles.Handle> grant = Handles.CreateDirectGrant(clientId, path, access);
        if (grant.Response is not { } handle)
            return BackendOperationResult<ProjectPathGrantResponse>.Rejected(grant.Error!);
        return BackendOperationResult<ProjectPathGrantResponse>.Success(new(handle.Response.HandleId, handle.Response.CanWrite,
            handle.Path, RecentProjectStore.Peek(handle.Path)));
    }

    private void RecordRecentProject(string path, string name)
    {
        try { RecentProjects.Record(path, name, _timeProvider.GetUtcNow()); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { Trace.TraceWarning("无法更新最近工程列表：{0}", error.Message); }
    }
}
