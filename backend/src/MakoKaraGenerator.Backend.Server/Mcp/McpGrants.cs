using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

/// <summary>Per-process delegation. A grant never selects a different owner or project after issuance.</summary>
internal sealed partial class McpGrant(string owner, long epoch, McpGrantDto grant, DelegatedSaveTarget? saveTarget = null,
    McpImportDirectory? workspaceDirectory = null)
{
    public string Owner => owner;
    public long Epoch => epoch;
    public string Id => grant.GrantId;
    public string Project => grant.ProjectSessionId;
    public bool AllowEdit => grant.AllowEdit;
    public DelegatedSaveTarget? SaveTarget => saveTarget;
    public bool AllowSave => grant.AllowSave && SaveTarget is not null;
    internal McpImportDirectory? WorkspaceDirectory => workspaceDirectory;
    public bool Local => grant.Local;
    public bool AllowNetwork => grant.AllowNetwork;
    public bool AllowLibrary => grant.AllowLibrary;
    public DateTimeOffset Expires => grant.ExpiresAtUtc;
    public string BindingId { get; } = Guid.NewGuid().ToString("N");
    public bool Attached { get; set; }
    public bool Paused { get; set; }
    public long WriteEpoch { get; set; }
    public volatile string? LastEditRevision;
    public McpGrantDto Snapshot() => grant with
    {
        Attached = Attached, CheckpointCount = CheckpointCount, Paused = Paused, LastEditRevision = LastEditRevision,
        ActiveRoundId = Round?.RoundId, PendingRequest = PendingRequest,
    };
}

internal sealed partial class McpGrants(ProjectSessionRegistry projects, ClientRegistry clients, TimeProvider clock,
    McpListener listener) : BackgroundService
{
    private static readonly System.Buffers.SearchValues<char> HandleDigits = System.Buffers.SearchValues.Create("0123456789abcdef");
    private readonly Lock _gate = new();
    private readonly SemaphoreSlim _lifecycle = new(1, 1);
    private sealed record Issued(McpGrantDto Grant, string Endpoint);
    public DateTimeOffset Now => clock.GetUtcNow();
    private readonly Dictionary<string, McpGrant> _grants = new(StringComparer.Ordinal);
    // The GUI receipt contains only a public descriptor. Recreate its credential in this host only.
    private readonly byte[] _key = RandomNumberGenerator.GetBytes(32);
    private string Token(string id) => id + "." + Convert.ToHexStringLower(HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes(id)));

    public async Task<BackendOperationResult<McpCreateGrantResponse>> CreateAsync(string owner, McpCreateGrantRequest input)
    {
        var receipt = await projects.Receipts.ExecuteAsync(owner, input.Metadata, "POST /api/v1/mcp/grants",
            new { input.ProjectSessionId, input.AllowEdit, input.AllowLibrary, input.Local, input.Port, input.AllowSave, input.SaveTargetHandleId, input.AllowNetwork, input.ImportDirectoryHandleId },
            () => IssueAsync(owner, input)).ConfigureAwait(false);
        if (receipt.Error is { } error) return BackendOperationResult<McpCreateGrantResponse>.Rejected(error);
        var (descriptor, endpoint) = receipt.Response!;
        return BackendOperationResult<McpCreateGrantResponse>.Success(new(descriptor, descriptor.Local ? "" : Token(descriptor.GrantId), endpoint));
    }

    private async Task<BackendOperationResult<Issued>> IssueAsync(string owner, McpCreateGrantRequest input)
    {
        string id = input.ProjectSessionId;
        if (input.Port is < 1024 or > 65535)
            return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.InvalidRequest, "MCP 端口范围为 1024 至 65535。", "port"));
        if (input.ImportDirectoryHandleId is { } selected &&
            (!input.AllowEdit || selected.Length != 40 || !selected.StartsWith("mcp-dir-", StringComparison.Ordinal)
            || selected.AsSpan(8).ContainsAnyExcept(HandleDigits)))
            return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.InvalidRequest,
                "导入目录需要可编辑授权和专用目录句柄。", "importDirectoryHandleId"));
        if (input.AllowNetwork && !input.AllowLibrary)
            return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.InvalidRequest, "访问官方效果市场与内置模型源需要库权限。", "allowNetwork"));
        if (input.AllowLibrary && !input.AllowEdit)
            return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.InvalidRequest, "效果包和模板库权限需要先开启编辑。"));
        if (input.AllowSave && !input.AllowEdit || input.SaveTargetHandleId is not null &&
            (!input.AllowSave || string.IsNullOrWhiteSpace(input.SaveTargetHandleId)))
            return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.InvalidRequest, "保存需要编辑权限和明确的保存授权。", "allowSave"));
        var summary = await projects.ReadSummaryAsync(owner, id).ConfigureAwait(false);
        if (summary is null) return BackendOperationResult<Issued>.Rejected(ProjectSessionRegistry.MissingSessionError(id));
        if (input.AllowEdit && summary.IsReadOnly)
            return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.ReadOnlySession, "只读工程不能授予编辑权限。"));

        DelegatedSaveTarget? saveTarget = null;
        if (input.AllowSave)
        {
            var target = await projects.BindSaveTargetAsync(owner, id, input.SaveTargetHandleId).ConfigureAwait(false);
            if (target.Error is { } saveError) return BackendOperationResult<Issued>.Rejected(saveError);
            saveTarget = target.Response;
        }

        // Never hold the synchronous authorization lock over socket I/O. Recheck the same
        // project and lease generation after binding, before making this grant visible.
        await _lifecycle.WaitAsync().ConfigureAwait(false);
        try
        {
            int port = input.Port ?? listener.Port;
            long? epoch;
            bool idle;
            Selection? selection = null;
            lock (_gate)
            {
                Prune();
                epoch = clients.ActiveDelegationEpoch(owner);
                if (epoch is null || !projects.TryGet(owner, id, out _))
                    return BackendOperationResult<Issued>.Rejected(ProjectSessionRegistry.MissingSessionError(id));
                if (input.ImportDirectoryHandleId is { } handle &&
                    (!_selections.TryGetValue(owner, out selection) || selection.Epoch != epoch || selection.Handle != handle))
                    return InvalidSelection();
                if (input.Local && _grants.Values.Any(g => g.Local))
                    return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.SessionConflict, "此实例已有本机 MCP 工程，请先断开原连接。"));
                if (input.AllowEdit && _grants.Values.Any(g => g.Project == id && g.AllowEdit))
                    return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.SessionConflict, "此工程已有可编辑的 Agent 授权。"));
                if (_grants.Values.Count(g => g.Owner == owner) >= 8)
                    return BackendOperationResult<Issued>.Rejected(new(BackendErrorCode.ResourceQuotaExceeded, "请先撤销不再使用的 Agent 授权。"));
                idle = _grants.Count == 0;
            }
            if (idle && listener.Listening) await listener.CloseAsync().ConfigureAwait(false);
            if (await listener.OpenAsync(port).ConfigureAwait(false) is { } error)
                return BackendOperationResult<Issued>.Rejected(error);
            lock (_gate)
            {
                if (listener.Stopping || clients.ActiveDelegationEpoch(owner) != epoch || !projects.TryGet(owner, id, out _))
                    return BackendOperationResult<Issued>.Rejected(ProjectSessionRegistry.MissingSessionError(id));
                if (selection is not null)
                {
                    if (_selections.GetValueOrDefault(owner) != selection) return InvalidSelection();
                    _selections.Remove(owner);
                }
                string endpoint = FormattableString.Invariant($"http://127.0.0.1:{port}/mcp");
                McpGrantDto descriptor = new(Guid.NewGuid().ToString("N"), id, input.AllowEdit, false,
                    input.Local ? DateTimeOffset.MaxValue : clock.GetUtcNow().AddHours(4), 0,
                    Local: input.Local, AllowLibrary: input.AllowLibrary, Endpoint: input.Local ? endpoint : null, AllowSave: input.AllowSave,
                    AllowNetwork: input.AllowNetwork, AllowImportDirectory: selection is not null);
                _grants.Add(descriptor.GrantId, new(owner, epoch.Value, descriptor, saveTarget, selection?.Directory));
                return BackendOperationResult<Issued>.Success(new(descriptor, endpoint));
            }
        }
        finally { _lifecycle.Release(); }
    }

    // GET /status is not a heartbeat. Expired leases, closed projects and Agent-initiated
    // detaches must release the port even when the GUI has stopped polling.
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
                if (listener.Listening) await CloseIfIdleAsync().ConfigureAwait(false);
        }
        finally
        {
            await _lifecycle.WaitAsync(CancellationToken.None).ConfigureAwait(false);
            try
            {
                lock (_gate)
                {
                    foreach (var grant in _grants.Values) grant.CloseInbox();
                    _grants.Clear();
                    _selections.Clear();
                }
                await listener.CloseAsync().ConfigureAwait(false);
            }
            finally { _lifecycle.Release(); }
        }
    }

    public async Task CloseIfIdleAsync()
    {
        await _lifecycle.WaitAsync().ConfigureAwait(false);
        try
        {
            lock (_gate)
            {
                Prune();
                if (_grants.Count != 0) return;
            }
            await listener.CloseAsync().ConfigureAwait(false);
        }
        finally { _lifecycle.Release(); }
    }

    public McpStatusResponse Status(string owner)
    {
        lock (_gate)
        {
            Prune();
            return new([.. _grants.Values.Where(g => g.Owner == owner).Select(g => g.Snapshot())], Port: listener.Port);
        }
    }

    public void Revoke(string owner, string id)
    {
        lock (_gate)
            if (_grants.TryGetValue(id, out var grant) && grant.Owner == owner) Remove(grant);
    }

    public Task<BackendOperationResult<McpStatusResponse>> SetPausedAsync(string owner, string id, McpPauseRequest input) =>
        projects.Receipts.ExecuteAsync(owner, input.Metadata, "POST /api/v1/mcp/grants/{id}/pause",
            new { id, input.Paused }, () => Task.FromResult(SetPaused(owner, id, input.Paused)));

    private BackendOperationResult<McpStatusResponse> SetPaused(string owner, string id, bool paused)
    {
        lock (_gate)
        {
            if (!_grants.TryGetValue(id, out var grant) || grant.Owner != owner || !Live(grant))
                return BackendOperationResult<McpStatusResponse>.Rejected(new(BackendErrorCode.SessionNotFound, "授权不存在或已失效。"));
            if (!grant.AllowEdit)
                return BackendOperationResult<McpStatusResponse>.Rejected(new(BackendErrorCode.ReadOnlySession, "只读授权没有写入权限。"));
            if (grant.Paused != paused)
            {
                grant.Paused = paused;
                grant.WriteEpoch++;
            }
            return BackendOperationResult<McpStatusResponse>.Success(Status(owner));
        }
    }

    public long? WriteEpoch(McpGrant grant, string bindingId)
    {
        lock (_gate)
            return grant.AllowEdit && !grant.Paused && Bound(grant, bindingId) ? grant.WriteEpoch : null;
    }

    public IDisposable? Authenticate(string? token, bool local, out McpGrant? identity)
    {
        identity = null;
        lock (_gate)
        {
            McpGrant? grant;
            if (local)
            {
                grant = _grants.Values.FirstOrDefault(x => x.Local);
                if (grant is null) return null;
            }
            else if (token is not { Length: 97 } || token[32] != '.'
                || !_grants.TryGetValue(token[..32], out grant) || grant.Local
                || !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(token), Encoding.UTF8.GetBytes(Token(grant.Id))))
                return null;
            if (!Live(grant)) return null;
            IDisposable? pin = clients.TryPinDelegatedOperation(grant.Owner, grant.Epoch);
            if (pin is not null) identity = grant;
            return pin;
        }
    }

    public bool Attach(McpGrant grant)
    {
        lock (_gate)
        {
            if (!Live(grant)) return false;
            grant.Attached = true;
            return true;
        }
    }

    public bool Bound(McpGrant grant, string? bindingId)
    {
        lock (_gate) return grant.Attached && grant.BindingId == bindingId && Live(grant);
    }

    private bool Live(McpGrant grant) => _grants.GetValueOrDefault(grant.Id) == grant && grant.Expires > clock.GetUtcNow()
        && clients.ActiveDelegationEpoch(grant.Owner) == grant.Epoch && projects.TryGet(grant.Owner, grant.Project, out _);

    private void Prune()
    {
        foreach (var grant in _grants.Values.Where(g => !Live(g)).ToArray()) Remove(grant);
    }
}
