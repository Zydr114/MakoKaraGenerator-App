using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>当前 GUI 客户端签发的工程授权摘要，不含 Agent 凭证。</summary>
public sealed record McpGrantDto(string GrantId, string ProjectSessionId, bool AllowEdit, bool Attached,
    DateTimeOffset ExpiresAtUtc, int CheckpointCount, bool Paused = false, string? LastEditRevision = null,
    bool Local = false, bool AllowLibrary = false, string? Endpoint = null, string? ActiveRoundId = null,
    bool AllowSave = false, bool AllowNetwork = false, McpUserRequestDto? PendingRequest = null,
    bool AllowImportDirectory = false);

/// <summary>待用户处理的固定动作。没有文件路径、自由文本、草稿列表或应用指令。</summary>
public sealed record McpUserRequestDto(string RequestId, string Action, string ProjectRevision);

/// <summary>GUI 对一次请求的明确决定。仅接受分享草稿时可指定自己拥有的草稿及修订。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record McpUserResponseRequest([property: JsonRequired] string PendingRequestId,
    [property: JsonRequired] bool Accept, [property: JsonRequired] RequestMetadataDto Metadata,
    string? DraftId = null, string? ExpectedDraftRevision = null);

/// <summary>当前客户端可管理的授权列表。</summary>
public sealed record McpStatusResponse(McpGrantDto[] Grants, string ProtocolVersion = BackendProtocol.Version, int Port = 27643);

/// <summary>默认使用独立凭证，免令牌连接与模板库授权均需显式开启。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record McpCreateGrantRequest([property: JsonRequired] string ProjectSessionId,
    [property: JsonRequired] bool AllowEdit, [property: JsonRequired] RequestMetadataDto Metadata,
    bool Local = false, bool AllowLibrary = false, int? Port = null, bool AllowSave = false, string? SaveTargetHandleId = null,
    bool AllowNetwork = false, string? ImportDirectoryHandleId = null);

/// <summary>显式设置写入暂停状态，读取和当前绑定不受影响。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record McpPauseRequest([property: JsonRequired] bool Paused,
    [property: JsonRequired] RequestMetadataDto Metadata);

/// <summary>签发授权的私密回执，本机免令牌模式的 Token 为空字符串。</summary>
public sealed record McpCreateGrantResponse(McpGrantDto Grant, string Token, string Endpoint,
    string ProtocolVersion = BackendProtocol.Version);
