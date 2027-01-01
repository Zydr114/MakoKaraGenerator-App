using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server;

/// <summary>Per-process delegation. A grant never selects a different owner or project after issuance.</summary>
internal sealed partial class McpGrant(string owner, long epoch, McpGrantDto grant)
{
    public string Owner => owner;
    public long Epoch => epoch;
    public string Id => grant.GrantId;
    public string Project => grant.ProjectSessionId;
    public bool AllowEdit => grant.AllowEdit;
    public bool Local => grant.Local;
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
    };
}

internal sealed class McpGrants(ProjectSessionRegistry projects, ClientRegistry clients, TimeProvider clock)
{
    private readonly Lock _gate = new();
    public DateTimeOffset Now => clock.GetUtcNow();
    private readonly Dictionary<string, McpGrant> _grants = new(StringComparer.Ordinal);
    // The GUI receipt contains only a public descriptor. Recreate its credential in this host only.
    private readonly byte[] _key = RandomNumberGenerator.GetBytes(32);
    private string Token(string id) => id + "." + Convert.ToHexStringLower(HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes(id)));

    public async Task<BackendOperationResult<McpCreateGrantResponse>> CreateAsync(
        string owner, McpCreateGrantRequest input, string endpoint)
    {
        var receipt = await projects.Receipts.ExecuteAsync(owner, input.Metadata, "POST /api/v1/mcp/grants",
            new { input.ProjectSessionId, input.AllowEdit, input.AllowLibrary, input.Local, endpoint },
            () => IssueAsync(owner, input, endpoint)).ConfigureAwait(false);
        if (receipt.Error is { } error) return BackendOperationResult<McpCreateGrantResponse>.Rejected(error);
        McpGrantDto descriptor = receipt.Response!;
        return BackendOperationResult<McpCreateGrantResponse>.Success(new(descriptor, descriptor.Local ? "" : Token(descriptor.GrantId), endpoint));
    }

    private async Task<BackendOperationResult<McpGrantDto>> IssueAsync(string owner, McpCreateGrantRequest input, string endpoint)
    {
        string id = input.ProjectSessionId;
        if (input.AllowLibrary && !input.AllowEdit)
            return BackendOperationResult<McpGrantDto>.Rejected(new(BackendErrorCode.InvalidRequest, "效果包和模板库权限需要先开启编辑。"));
        var summary = await projects.ReadSummaryAsync(owner, id).ConfigureAwait(false);
        if (summary is null) return BackendOperationResult<McpGrantDto>.Rejected(ProjectSessionRegistry.MissingSessionError(id));
        if (input.AllowEdit && summary.IsReadOnly)
            return BackendOperationResult<McpGrantDto>.Rejected(new(BackendErrorCode.ReadOnlySession, "只读工程不能授予编辑权限。"));
        lock (_gate)
        {
            Prune();
            if (clients.ActiveDelegationEpoch(owner) is not long epoch || !projects.TryGet(owner, id, out _))
                return BackendOperationResult<McpGrantDto>.Rejected(ProjectSessionRegistry.MissingSessionError(id));
            if (input.Local && _grants.Values.Any(g => g.Local))
                return BackendOperationResult<McpGrantDto>.Rejected(new(BackendErrorCode.SessionConflict, "此实例已有本机 MCP 工程，请先断开原连接。"));
            if (input.AllowEdit && _grants.Values.Any(g => g.Project == id && g.AllowEdit))
                return BackendOperationResult<McpGrantDto>.Rejected(new(BackendErrorCode.SessionConflict, "此工程已有可编辑的 Agent 授权。"));
            if (_grants.Values.Count(g => g.Owner == owner) >= 8)
                return BackendOperationResult<McpGrantDto>.Rejected(new(BackendErrorCode.ResourceQuotaExceeded, "请先撤销不再使用的 Agent 授权。"));
            McpGrantDto descriptor = new(Guid.NewGuid().ToString("N"), id, input.AllowEdit, false,
                input.Local ? DateTimeOffset.MaxValue : clock.GetUtcNow().AddHours(4), 0,
                Local: input.Local, AllowLibrary: input.AllowLibrary, Endpoint: input.Local ? endpoint : null);
            _grants.Add(descriptor.GrantId, new(owner, epoch, descriptor));
            return BackendOperationResult<McpGrantDto>.Success(descriptor);
        }
    }

    public McpStatusResponse Status(string owner)
    {
        lock (_gate)
        {
            Prune();
            return new([.. _grants.Values.Where(g => g.Owner == owner).Select(g => g.Snapshot())]);
        }
    }

    public void Revoke(string owner, string id)
    {
        lock (_gate)
            if (_grants.TryGetValue(id, out var grant) && grant.Owner == owner) _grants.Remove(id);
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
        foreach (var grant in _grants.Values.Where(g => !Live(g)).ToArray()) _grants.Remove(grant.Id);
    }
}
