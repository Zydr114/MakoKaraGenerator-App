using System.Text.Json;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Persistence;

internal static partial class ProjectDtoMapper
{
    private static LeadInStyleDto ToDto(LeadInStyleSpec style) => new()
    {
        Retention = style.Retention.ToString(),
        Placement = new()
        {
            Position = style.Placement.Position.ToString(),
            GapMode = style.Placement.GapMode.ToString(),
            GapPx = style.Placement.GapPx,
            OffsetXPx = style.Placement.OffsetXPx,
            OffsetYPx = style.Placement.OffsetYPx,
        },
        Shape = new()
        {
            Kind = style.Shape.Kind.ToString(),
            Count = style.Shape.Count,
            SizeMode = style.Shape.SizeMode.ToString(),
            SizeRatio = style.Shape.SizeRatio,
            FixedSizePx = style.Shape.FixedSizePx,
            SpacingRatio = style.Shape.SpacingRatio,
            HeightRatio = style.Shape.HeightRatio,
            ColumnWidthRatio = style.Shape.ColumnWidthRatio,
            VerticalAlign = style.Shape.VerticalAlign.ToString(),
            CornerRadiusRatio = style.Shape.CornerRadiusRatio,
            MarkTexts = [.. style.Shape.MarkTexts],
            SvgXml = style.Shape.SvgXml,
            SvgColorMode = style.Shape.SvgColorMode.ToString(),
        },
        Animation = new()
        {
            Mode = style.Animation.Mode.ToString(),
            Direction = style.Animation.Direction.ToString(),
            FlashCount = style.Animation.FlashCount,
            FlashDurationRatio = style.Animation.FlashDurationRatio,
            FlashMinOpacity = style.Animation.FlashMinOpacity,
            FlashTransitionRatio = style.Animation.FlashTransitionRatio,
            FeatherRatio = style.Animation.FeatherRatio,
            ExtinguishTransitionRatio = style.Animation.ExtinguishTransitionRatio,
            SlideAngleDeg = style.Animation.SlideAngleDeg,
            SlideDistancePx = style.Animation.SlideDistancePx,
            WaitingTimeUs = style.Animation.WaitingTimeUs,
            TimeOffsetUs = style.Animation.TimeOffsetUs,
        },
        Appearance = new()
        {
            Mode = style.Appearance.Mode.ToString(),
            Custom = style.Appearance.Custom is { } custom ? ToDto(custom) : null,
            Opacity = style.Appearance.Opacity,
        },
        Effects = new()
        {
            ParticipateInTextEffects = style.Effects.ParticipateInTextEffects,
            SyncSingingEmphasis = style.Effects.SyncSingingEmphasis,
        },
    };

    private static LeadInStyleSpec MapLeadInStyle(LeadInStyleDto dto, string path, List<ProjectIssue> issues)
    {
        if (dto.Placement is null || dto.Shape?.MarkTexts is null || dto.Animation is null
            || dto.Appearance is null || dto.Effects is null)
            throw new JsonException($"{path} 缺少必需的前奏样式配置。");

        return new()
        {
            Retention = ReadLeadInEnum<LeadInRetentionMode>(dto.Retention),
            Placement = new()
            {
                Position = ReadLeadInEnum<LeadInPosition>(dto.Placement.Position),
                GapMode = ReadLeadInEnum<LeadInSizeMode>(dto.Placement.GapMode),
                GapPx = dto.Placement.GapPx,
                OffsetXPx = dto.Placement.OffsetXPx,
                OffsetYPx = dto.Placement.OffsetYPx,
            },
            Shape = new()
            {
                Kind = ReadLeadInEnum<LeadInShapeKind>(dto.Shape.Kind),
                Count = dto.Shape.Count,
                SizeMode = ReadLeadInEnum<LeadInSizeMode>(dto.Shape.SizeMode),
                SizeRatio = dto.Shape.SizeRatio,
                FixedSizePx = dto.Shape.FixedSizePx,
                SpacingRatio = dto.Shape.SpacingRatio,
                HeightRatio = dto.Shape.HeightRatio,
                ColumnWidthRatio = dto.Shape.ColumnWidthRatio,
                VerticalAlign = ReadLeadInEnum<LeadInVerticalAlign>(dto.Shape.VerticalAlign),
                CornerRadiusRatio = dto.Shape.CornerRadiusRatio,
                MarkTexts = [.. dto.Shape.MarkTexts],
                SvgXml = dto.Shape.SvgXml,
                SvgColorMode = ReadLeadInEnum<LeadInSvgColorMode>(dto.Shape.SvgColorMode),
            },
            Animation = new()
            {
                Mode = ReadLeadInEnum<LeadInAnimationMode>(dto.Animation.Mode),
                Direction = ReadLeadInEnum<LeadInDirection>(dto.Animation.Direction),
                FlashCount = dto.Animation.FlashCount,
                FlashDurationRatio = dto.Animation.FlashDurationRatio,
                FlashMinOpacity = dto.Animation.FlashMinOpacity,
                FlashTransitionRatio = dto.Animation.FlashTransitionRatio,
                FeatherRatio = dto.Animation.FeatherRatio,
                ExtinguishTransitionRatio = dto.Animation.ExtinguishTransitionRatio,
                SlideAngleDeg = dto.Animation.SlideAngleDeg,
                SlideDistancePx = dto.Animation.SlideDistancePx,
                WaitingTimeUs = dto.Animation.WaitingTimeUs,
                TimeOffsetUs = dto.Animation.TimeOffsetUs,
            },
            Appearance = new()
            {
                Mode = ReadLeadInEnum<LeadInAppearanceMode>(dto.Appearance.Mode),
                Custom = dto.Appearance.Custom is { } custom ? MapAppearance(custom, path + ".appearance.custom", issues) : null,
                Opacity = dto.Appearance.Opacity,
            },
            Effects = new()
            {
                ParticipateInTextEffects = dto.Effects.ParticipateInTextEffects,
                SyncSingingEmphasis = dto.Effects.SyncSingingEmphasis,
            },
        };
    }

    private static T ReadLeadInEnum<T>(string? name) where T : struct, Enum
    {
        if (Enum.TryParse<T>(name, ignoreCase: true, out var value)
            && Enum.GetName(value) is { } canonical && string.Equals(name, canonical, StringComparison.OrdinalIgnoreCase))
            return value;
        throw new JsonException($"未知的 {typeof(T).Name} 选项：{name}。");
    }

    private static SceneTextAppearanceDto ToDto(SceneTextAppearance appearance) => new()
    {
        Typography = ToDto(appearance.ToLyricStyle()).Typography, Pending = ToDto(appearance.Pending),
        Elapsed = ToDto(appearance.Elapsed), Opacity = appearance.Opacity,
    };
    private static SceneTextAppearance MapAppearance(SceneTextAppearanceDto dto, string path, List<ProjectIssue> issues)
    {
        var basis = SceneTextAppearance.Default;
        return new() { Typography = dto.Typography is null ? basis.Typography : MapTypographySpec(dto.Typography, basis.Typography, path + ".typography", issues),
            Pending = MapAppearance(dto.Pending, path + ".pending", issues),
            Elapsed = MapSungAppearance(dto.Elapsed, path + ".elapsed", issues),
            Opacity = MapRatio(dto.Opacity, basis.Opacity, path + ".opacity", issues) };
    }
    private static LyricLeadInDto ToDto(LyricLeadIn cue) => new() { Id = cue.Id, Name = cue.Name, Enabled = cue.Enabled,
        TargetLineId = cue.TargetLineId, StyleOverride = cue.StyleOverride is { } style ? ToDto(style) : null,
        DurationUs = cue.DurationUs, Origin = cue.Origin.ToString() };
    private static LyricLeadIn MapLeadIn(LyricLeadInDto cue, string programId, List<ProjectIssue> issues) => new() { Id = cue.Id ?? string.Empty, Name = cue.Name, Enabled = cue.Enabled,
        TargetLineId = cue.TargetLineId ?? string.Empty,
        StyleOverride = cue.StyleOverride is { } style ? MapLeadInStyle(style,
            $"project.lyricPresentation.programs[{programId}].leadIns[{cue.Id}].styleOverride", issues) : null,
        DurationUs = cue.DurationUs, Origin = ReadLeadInEnum<LeadInOrigin>(cue.Origin) };
    private static LeadInGenerationDto? ToDto(LeadInGenerationSettings? settings) => settings is null ? null : new()
    { IncludeOpening = settings.IncludeOpening, IncludeLongGaps = settings.IncludeLongGaps, DurationUs = settings.DurationUs,
        GapThresholdUs = settings.GapThresholdUs, ExcludedLineIds = [.. settings.ExcludedLineIds] };
    private static LeadInGenerationSettings? MapGeneration(LeadInGenerationDto? settings) => settings is null ? null : new()
    { IncludeOpening = settings.IncludeOpening, IncludeLongGaps = settings.IncludeLongGaps, DurationUs = settings.DurationUs,
        GapThresholdUs = settings.GapThresholdUs,
        ExcludedLineIds = settings.ExcludedLineIds is null ? [] : [.. settings.ExcludedLineIds] };
}
