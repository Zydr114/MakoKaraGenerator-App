using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpGrants
{
    // The internal desktop picker issues a one-use import capability. Project, recent and save
    // handles deliberately live in a different registry and can never become import roots.
    private sealed record Selection(string Handle, long Epoch, McpImportDirectory Directory);
    private readonly Dictionary<string, Selection> _selections = new(StringComparer.Ordinal);
    internal sealed record ImportHandle(string HandleId, string DisplayPath);

    internal BackendOperationResult<ImportHandle> SelectImportDirectory(string owner, string directory)
    {
        var epoch = clients.ActiveDelegationEpoch(owner);
        if (epoch is null) return Unavailable();
        McpImportDirectory root;
        try { root = McpImportDirectory.Bind(directory); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            return BackendOperationResult<ImportHandle>.Rejected(new(BackendErrorCode.PathNotAllowed,
                "请选择有效的本地素材目录，不允许文件系统根目录、链接和网络路径。"));
        }

        lock (_gate)
        {
            if (clients.ActiveDelegationEpoch(owner) != epoch) return Unavailable();
            foreach (string key in _selections.Keys.Where(k => clients.ActiveDelegationEpoch(k) != _selections[k].Epoch).ToArray())
                _selections.Remove(key);
            string id = "mcp-dir-" + Guid.NewGuid().ToString("N");
            _selections[owner] = new(id, epoch.Value, root);
            return BackendOperationResult<ImportHandle>.Success(new(id, directory));
        }

        static BackendOperationResult<ImportHandle> Unavailable() => BackendOperationResult<ImportHandle>.Rejected(
            new(BackendErrorCode.UnauthorizedClient, "请重新连接后再选择导入目录。"));
    }

    private static BackendOperationResult<Issued> InvalidSelection() => BackendOperationResult<Issued>.Rejected(
        new(BackendErrorCode.ResourceUnauthorized, "导入目录授权不可用，请重新选择。", "importDirectoryHandleId"));

    private void Remove(McpGrant grant)
    {
        _grants.Remove(grant.Id);
        grant.CloseInbox();
    }
}

internal sealed partial class McpGrant
{
    private readonly object _files = new();
    private string? _inboxPath;
    private bool _closed;
    internal McpImportDirectory? Inbox { get; private set; }
    internal bool AllowImportDirectory => WorkspaceDirectory is not null;

    // Only the path of a new, empty directory may be handed to the Agent. Never serialize a
    // desktop-selected directory or expose a GUI file handle in MCP output.
    internal object? LocalFiles()
    {
        if (!AllowEdit) return null;
        lock (_files)
        {
            if (_closed) return null;
            if (Inbox is null)
            {
                string? path = null;
                try
                {
                    path = Directory.CreateTempSubdirectory("makokara-inbox-").FullName;
                    Inbox = McpImportDirectory.Bind(path);
                    _inboxPath = path;
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
                {
                    if (path is not null) DeleteEmpty(path);
                }
            }
            return new
            {
                inboxPath = _inboxPath,
                workspace = AllowImportDirectory,
                hint = "本机文件优先用 mako_asset_import。将副本放入 inboxPath 后传 relativePath，或以 directory=workspace 从用户选定目录导入。只移除自己创建的临时副本，无需转录 Base64。",
            };
        }
    }

    internal void CloseInbox()
    {
        lock (_files)
        {
            _closed = true;
            if (_inboxPath is not null) DeleteEmpty(_inboxPath);
        }
    }

    // A user may have put other data here. Only remove an empty temporary directory.
    private static void DeleteEmpty(string path)
    {
        try { Directory.Delete(path, recursive: false); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }
}
