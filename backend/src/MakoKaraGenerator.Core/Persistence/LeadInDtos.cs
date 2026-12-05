namespace MakoKaraGenerator.Core.Persistence;

internal sealed class LeadInStyleDto
{
    public required LeadInPlacementDto Placement { get; set; }
    public required string Retention { get; set; }
    public required LeadInShapeDto Shape { get; set; }
    public required LeadInAnimationDto Animation { get; set; }
    public required LeadInAppearanceDto Appearance { get; set; }
    public required LeadInEffectPolicyDto Effects { get; set; }
}

internal sealed class LeadInPlacementDto
{
    public required string Position { get; set; }
    public required string GapMode { get; set; }
    public required double GapPx { get; set; }
    public required double OffsetXPx { get; set; }
    public required double OffsetYPx { get; set; }
}

internal sealed class LeadInShapeDto
{
    public required string Kind { get; set; }
    public required int Count { get; set; }
    public required string SizeMode { get; set; }
    public required double SizeRatio { get; set; }
    public required double FixedSizePx { get; set; }
    public required double SpacingRatio { get; set; }
    public required double HeightRatio { get; set; }
    public required double ColumnWidthRatio { get; set; }
    public required string VerticalAlign { get; set; }
    public required double CornerRadiusRatio { get; set; }
    public required List<string> MarkTexts { get; set; }
    public string? SvgXml { get; set; }
    public required string SvgColorMode { get; set; }
}

internal sealed class LeadInAnimationDto
{
    public required string Mode { get; set; }
    public required string Direction { get; set; }
    public required int FlashCount { get; set; }
    public required double FlashDurationRatio { get; set; }
    public required double FlashMinOpacity { get; set; }
    public required double FlashTransitionRatio { get; set; }
    public required double FeatherRatio { get; set; }
    public required double ExtinguishTransitionRatio { get; set; }
    public required double SlideAngleDeg { get; set; }
    public required double SlideDistancePx { get; set; }
    public required long WaitingTimeUs { get; set; }
    public required long TimeOffsetUs { get; set; }
}

internal sealed class LeadInAppearanceDto
{
    public required string Mode { get; set; }
    public SceneTextAppearanceDto? Custom { get; set; }
    public required float Opacity { get; set; }
}

internal sealed class LeadInEffectPolicyDto
{
    public required bool ParticipateInTextEffects { get; set; }
    public required bool SyncSingingEmphasis { get; set; }
}

/// <summary>前奏自定义外观：字形、待唱外观、已过外观与不透明度。</summary>
internal sealed class SceneTextAppearanceDto
{
    public TypographySpecDto? Typography { get; set; }
    public TextAppearanceDto? Pending { get; set; }
    public SungAppearanceDto? Elapsed { get; set; }
    public float? Opacity { get; set; }
}

internal sealed class LyricLeadInDto
{
    public string? Id { get; set; }
    public string? Name { get; set; }
    public bool Enabled { get; set; } = true;
    public string? TargetLineId { get; set; }
    public LeadInStyleDto? StyleOverride { get; set; }
    public long DurationUs { get; set; }
    public string? Origin { get; set; }
}
internal sealed class LeadInGenerationDto
{
    public bool IncludeOpening { get; set; } = true;
    public bool IncludeLongGaps { get; set; } = true;
    public long GapThresholdUs { get; set; }
    public long DurationUs { get; set; }
    public List<string>? ExcludedLineIds { get; set; }
}
