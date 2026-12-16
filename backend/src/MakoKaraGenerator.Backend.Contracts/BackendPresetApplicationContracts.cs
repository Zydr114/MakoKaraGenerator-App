using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

public static class PresetApplicationLimits
{
    public const int MaxIntentBytes = 64 * 1024;
}

[JsonConverter(typeof(PresetApplicationTargetJsonConverter))]
public sealed record PresetApplicationTargetDto(string Kind, string? BranchId = null, string? LineId = null, string? TokenId = null,
    string? NodeId = null, bool? IncludeDescendants = null, string[]? ClipIds = null);

[JsonConverter(typeof(ProjectCommandJsonConverter))]
public sealed record ApplyPresetApplicationCommandDto(string? TemplateLibraryId, string? TemplateId, string? TemplateRevision, PresetApplicationTargetDto[]? Targets,
    Dictionary<string, string>? BranchInputs) : ProjectCommandDto("presetApplications.apply");
[JsonConverter(typeof(ProjectCommandJsonConverter))]
public sealed record UpdatePresetApplicationCommandDto(string? ApplicationId, string? TemplateLibraryId, string? TemplateId, string? TemplateRevision,
    Dictionary<string, string>? BranchInputs) : ProjectCommandDto("presetApplications.update");
[JsonConverter(typeof(ProjectCommandJsonConverter))]
public sealed record SetPresetApplicationEnabledCommandDto(string? ApplicationId, bool? Enabled)
    : ProjectCommandDto("presetApplications.setEnabled");
[JsonConverter(typeof(ProjectCommandJsonConverter))]
public sealed record RemovePresetApplicationCommandDto(string[]? ApplicationIds)
    : ProjectCommandDto("presetApplications.remove");
[JsonConverter(typeof(ProjectCommandJsonConverter))]
public sealed record PatchRecipeOverrideCommandDto(string ApplicationId, string RecipeId, bool? Enabled = null, string? ParametersJson = null)
    : ProjectCommandDto("presetApplications.patchRecipeOverride");
[JsonConverter(typeof(ProjectCommandJsonConverter))]
public sealed record RestoreRecipeOverrideCommandDto(string ApplicationId, string? RecipeId = null, string? ParameterId = null)
    : ProjectCommandDto("presetApplications.restoreRecipeOverride");
[JsonConverter(typeof(ProjectCommandJsonConverter))]
public sealed record ForkPresetToTargetsCommandDto(string ApplicationId, PresetApplicationTargetDto[] Targets)
    : ProjectCommandDto("presetApplications.forkToTargets");

public sealed record ProjectPresetRecipeDto(string RecipeId, string Name, TemplateEffectTargetDto Target,
    string PackageId, string Revision, string ExportId, bool SnapshotEnabled,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] bool? OverrideEnabled,
    bool EffectiveEnabled, string SnapshotParametersJson, string OverrideParametersJson, string EffectiveParametersJson, bool HasOverrides);

public sealed record EffectPackageSchemaDto(string PackageId, string PackageRevision, string Name, string Version,
    bool StructureValid, EffectPackageParameterSchemaDto[] Parameters, EffectPackageExportSchemaDto[] Exports,
    EffectPackageFileSummaryDto[] Files);

public sealed record ProjectPresetApplicationSnapshotResponse(string ProjectSessionId, string ProjectRevision,
    string ApplicationId, FullTemplateDefinitionDto Definition, string ProtocolVersion = BackendProtocol.Version);

public sealed record ProjectPresetApplicationRecipesResponse(string ProjectSessionId, string ProjectRevision,
    string ApplicationId, ProjectPresetRecipeDto[] Recipes, EffectPackageSchemaDto[] Packages,
    string ProtocolVersion = BackendProtocol.Version);
