using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>当前 GUI 客户端签发的工程授权摘要，不含 Agent 凭证。</summary>
public sealed record McpGrantDto(string GrantId, string ProjectSessionId, bool AllowEdit, bool Attached,
    DateTimeOffset ExpiresAtUtc, int CheckpointCount, bool Paused = false, string? LastEditRevision = null,
    bool Local = false, bool AllowLibrary = false, string? Endpoint = null, string? ActiveRoundId = null,
    bool AllowSave = false, bool AllowNetwork = false);

/// <summary>当前客户端可管理的授权列表。</summary>
public sealed record McpStatusResponse(McpGrantDto[] Grants, string ProtocolVersion = BackendProtocol.Version, int Port = 27643);

/// <summary>默认使用独立凭证，免令牌连接与模板库授权均需显式开启。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record McpCreateGrantRequest([property: JsonRequired] string ProjectSessionId,
    [property: JsonRequired] bool AllowEdit, [property: JsonRequired] RequestMetadataDto Metadata,
    bool Local = false, bool AllowLibrary = false, int? Port = null, bool AllowSave = false, string? SaveTargetHandleId = null,
    bool AllowNetwork = false);

/// <summary>显式设置写入暂停状态，读取和当前绑定不受影响。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record McpPauseRequest([property: JsonRequired] bool Paused,
    [property: JsonRequired] RequestMetadataDto Metadata);

/// <summary>签发授权的私密回执，本机免令牌模式的 Token 为空字符串。</summary>
public sealed record McpCreateGrantResponse(McpGrantDto Grant, string Token, string Endpoint,
    string ProtocolVersion = BackendProtocol.Version);
