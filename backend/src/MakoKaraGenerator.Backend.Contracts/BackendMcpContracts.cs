using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>当前 GUI 客户端签发的工程授权摘要，不含 Agent 凭证。</summary>
public sealed record McpGrantDto(string GrantId, string ProjectSessionId, bool AllowEdit, bool Attached,
    DateTimeOffset ExpiresAtUtc, int CheckpointCount);

/// <summary>当前客户端可管理的授权列表。</summary>
public sealed record McpStatusResponse(McpGrantDto[] Grants, string ProtocolVersion = BackendProtocol.Version);

/// <summary>只允许显式选择工程会话和是否允许写入。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record McpCreateGrantRequest([property: JsonRequired] string ProjectSessionId,
    [property: JsonRequired] bool AllowEdit, [property: JsonRequired] RequestMetadataDto Metadata);

/// <summary>签发授权的私密回执，凭证仅用于对应宿主的 MCP 端点。</summary>
public sealed record McpCreateGrantResponse(McpGrantDto Grant, string Token, string Endpoint,
    string ProtocolVersion = BackendProtocol.Version);
