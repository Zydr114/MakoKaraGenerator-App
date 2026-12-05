using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

public sealed record LeadInPlacementSpecDto(string Position, string GapMode, double GapPx, double OffsetXPx, double OffsetYPx);
public sealed record LeadInShapeSpecDto(string Kind, int Count, string SizeMode, double SizeRatio, double FixedSizePx,
    double SpacingRatio, double HeightRatio, double ColumnWidthRatio, string VerticalAlign, double CornerRadiusRatio,
    string[] MarkTexts, [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] string? SvgXml, string SvgColorMode);
public sealed record LeadInAnimationSpecDto(string Mode, string Direction, int FlashCount, double FlashDurationRatio,
    double FlashMinOpacity, double FlashTransitionRatio, double FeatherRatio, double ExtinguishTransitionRatio,
    double SlideAngleDeg, double SlideDistancePx, string WaitingTimeUs, string TimeOffsetUs);
public sealed record LeadInAppearanceSpecDto(string Mode,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] SceneTextAppearanceDto? Custom, float Opacity);
public sealed record LeadInEffectPolicyDto(bool ParticipateInTextEffects, bool SyncSingingEmphasis);
public sealed record LeadInStyleSpecDto(LeadInPlacementSpecDto Placement, string Retention, LeadInShapeSpecDto Shape,
    LeadInAnimationSpecDto Animation, LeadInAppearanceSpecDto Appearance, LeadInEffectPolicyDto Effects);

public sealed record SetProgramLeadInStyleCommandDto(string? BranchId, LeadInStyleSpecDto? Style)
    : ProjectCommandDto("orchestration.setProgramLeadInStyle");
public sealed record CreateOrchestrationLeadInCommandDto(string? BranchId, string? LeadInId, string? Name,
    string? TargetLineId, string? DurationUs, bool? Enabled,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] LeadInStyleSpecDto? StyleOverride = null)
    : ProjectCommandDto("orchestration.createLeadIn");
public sealed record UpdateOrchestrationLeadInCommandDto(string? BranchId, string? LeadInId, string? Name,
    string? TargetLineId, string? DurationUs, bool? Enabled,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] LeadInStyleSpecDto? StyleOverride = null)
    : ProjectCommandDto("orchestration.updateLeadIn");
public sealed record DeleteOrchestrationLeadInCommandDto(string? BranchId, string? LeadInId)
    : ProjectCommandDto("orchestration.deleteLeadIn");
public sealed record ProjectOrchestrationLeadInDto(string Id, string? Name, bool Enabled, string TargetLineId,
    string DurationUs, string Origin, string? StartUs, string? EndUs,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.Never)] LeadInStyleSpecDto? StyleOverride = null);
public sealed record OrchestrationLeadInCommandResultDto(string Operation, string? BranchId, string? LeadInId, bool Changed);
