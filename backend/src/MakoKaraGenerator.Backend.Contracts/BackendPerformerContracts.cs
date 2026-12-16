using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

public sealed record PerformerDto(string Id, string Name, StyleColorDto Color);
public sealed record PerformersReadModelDto(long Revision, PerformerDto[] Performers);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record PerformerTargetDto(string Kind, string BranchId, [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? LineId = null, [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TokenId = null);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record AddPerformerCommandDto(string Name, StyleColorDto Color, string? Id = null) : ProjectCommandDto("performers.add");

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record UpdatePerformerCommandDto(string PerformerId, string? Name = null, StyleColorDto? Color = null) : ProjectCommandDto("performers.update");

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record RemovePerformerCommandDto(string PerformerId) : ProjectCommandDto("performers.remove");

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ReorderPerformersCommandDto(string[] PerformerIds) : ProjectCommandDto("performers.reorder");

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record SetLyricPerformersCommandDto(PerformerTargetDto[] Targets, string Mode, string[]? PerformerIds = null) : ProjectCommandDto("lyrics.setPerformers");
