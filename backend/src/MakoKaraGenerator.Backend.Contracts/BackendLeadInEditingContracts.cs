namespace MakoKaraGenerator.Backend.Contracts;

public sealed record LeadInGenerationSettingsDto(bool IncludeOpening, bool IncludeLongGaps, string GapThresholdUs,
    string DurationUs, string[] ExcludedLineIds);
public sealed record SetLeadInGenerationCommandDto(string? BranchId, LeadInGenerationSettingsDto? Settings)
    : ProjectCommandDto("orchestration.setLeadInGeneration");
public sealed record PreviewLeadInGenerationCommandDto(string? BranchId, LeadInGenerationSettingsDto? Settings)
    : ProjectCommandDto("orchestration.previewLeadInGeneration");
public sealed record ApplyLeadInGenerationCommandDto(string? BranchId, LeadInGenerationSettingsDto? Settings, string[]? SelectedLineIds)
    : ProjectCommandDto("orchestration.applyLeadInGeneration");
public sealed record DeleteLeadInAndExcludeCommandDto(string? BranchId, string? LeadInId)
    : ProjectCommandDto("orchestration.deleteLeadInAndExclude");
/// <summary>前奏提示的完整外观：字形、待唱与已过两态外观、不透明度；不含扫字样式与布局。</summary>
public sealed record SceneTextAppearanceDto(StyleTypographyDto Typography, StyleAppearanceDto Pending, StyleSungAppearanceDto Elapsed, float Opacity);
public sealed record LeadInGenerationAnchorDto(string TimeUs, string TimingStatus, bool UsesLineTime, bool HasMissingPrefix);
public sealed record LeadInGenerationCandidateDto(string TargetLineId, string Status, string Reason,
    ProjectOrchestrationLeadInDto? Existing, ProjectOrchestrationLeadInDto? Proposed, string? StartUs, string? EndUs,
    LeadInGenerationAnchorDto? Anchor);
public sealed record LeadInGenerationDiagnosticDto(string Code, string Severity, string Message, string? Location);
public sealed record LeadInGenerationCommandResultDto(string Operation, string BranchId, LeadInGenerationSettingsDto? Settings,
    LeadInGenerationCandidateDto[] Candidates, LeadInGenerationDiagnosticDto[] Diagnostics, string[] SelectedLineIds, bool Changed);
