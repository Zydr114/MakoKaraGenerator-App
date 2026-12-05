using System.Text;
using System.Text.Json;
using MakoKaraGenerator.Application.Editing;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSession
{
    private static LeadInStyleSpec CoreLeadInStyle(LeadInStyleSpecDto value)
    {
        var placement = value.Placement;
        var shape = value.Shape;
        var animation = value.Animation;
        var appearance = value.Appearance;
        var effects = value.Effects;
        return new()
        {
            Retention = Enum.Parse<LeadInRetentionMode>(value.Retention),
            Placement = new()
            {
                Position = Enum.Parse<LeadInPosition>(placement.Position),
                GapMode = Enum.Parse<LeadInSizeMode>(placement.GapMode),
                GapPx = placement.GapPx,
                OffsetXPx = placement.OffsetXPx,
                OffsetYPx = placement.OffsetYPx,
            },
            Shape = new()
            {
                Kind = Enum.Parse<LeadInShapeKind>(shape.Kind),
                Count = shape.Count,
                SizeMode = Enum.Parse<LeadInSizeMode>(shape.SizeMode),
                SizeRatio = shape.SizeRatio,
                FixedSizePx = shape.FixedSizePx,
                SpacingRatio = shape.SpacingRatio,
                HeightRatio = shape.HeightRatio,
                ColumnWidthRatio = shape.ColumnWidthRatio,
                VerticalAlign = Enum.Parse<LeadInVerticalAlign>(shape.VerticalAlign),
                CornerRadiusRatio = shape.CornerRadiusRatio,
                MarkTexts = [.. shape.MarkTexts],
                SvgXml = shape.SvgXml,
                SvgColorMode = Enum.Parse<LeadInSvgColorMode>(shape.SvgColorMode),
            },
            Animation = new()
            {
                Mode = Enum.Parse<LeadInAnimationMode>(animation.Mode),
                Direction = Enum.Parse<LeadInDirection>(animation.Direction),
                FlashCount = animation.FlashCount,
                FlashDurationRatio = animation.FlashDurationRatio,
                FlashMinOpacity = animation.FlashMinOpacity,
                FlashTransitionRatio = animation.FlashTransitionRatio,
                FeatherRatio = animation.FeatherRatio,
                ExtinguishTransitionRatio = animation.ExtinguishTransitionRatio,
                SlideAngleDeg = animation.SlideAngleDeg,
                SlideDistancePx = animation.SlideDistancePx,
                WaitingTimeUs = ParseTime(animation.WaitingTimeUs),
                TimeOffsetUs = ParseTime(animation.TimeOffsetUs),
            },
            Appearance = new()
            {
                Mode = Enum.Parse<LeadInAppearanceMode>(appearance.Mode),
                Custom = appearance.Custom is null ? null : CoreSceneAppearance(appearance.Custom),
                Opacity = appearance.Opacity,
            },
            Effects = new()
            {
                ParticipateInTextEffects = effects.ParticipateInTextEffects,
                SyncSingingEmphasis = effects.SyncSingingEmphasis,
            },
        };

        static long ParseTime(string value) => TryParseMicroseconds(value, out long time) ? time : throw new JsonException();
    }

    private static LeadInStyleSpecDto ProjectLeadInStyle(LeadInStyleSpec value, ReadModelBudget budget)
    {
        var placement = value.Placement;
        var shape = value.Shape;
        var animation = value.Animation;
        var appearance = value.Appearance;
        var effects = value.Effects;
        if (shape.SvgXml is { } svg && Encoding.UTF8.GetByteCount(svg) > LeadInShapeSpec.MaximumSvgBytes)
            throw new ReadModelBudgetExceededException();
        budget.Item(6 + shape.MarkTexts.Length);
        budget.Text(shape.SvgXml);
        foreach (string text in shape.MarkTexts) budget.Text(text);
        return new(
            new(
                placement.Position.ToString(), placement.GapMode.ToString(), placement.GapPx, placement.OffsetXPx,
                placement.OffsetYPx),
            value.Retention.ToString(),
            new(
                shape.Kind.ToString(), shape.Count, shape.SizeMode.ToString(), shape.SizeRatio, shape.FixedSizePx,
                shape.SpacingRatio, shape.HeightRatio, shape.ColumnWidthRatio, shape.VerticalAlign.ToString(),
                shape.CornerRadiusRatio, shape.MarkTexts.ToArray(), shape.SvgXml, shape.SvgColorMode.ToString()),
            new(
                animation.Mode.ToString(), animation.Direction.ToString(), animation.FlashCount,
                animation.FlashDurationRatio, animation.FlashMinOpacity, animation.FlashTransitionRatio,
                animation.FeatherRatio, animation.ExtinguishTransitionRatio, animation.SlideAngleDeg,
                animation.SlideDistancePx, Us(animation.WaitingTimeUs), Us(animation.TimeOffsetUs)),
            new(
                appearance.Mode.ToString(),
                appearance.Custom is { } custom ? ProjectSceneAppearance(custom, budget) : null,
                appearance.Opacity),
            new(
                effects.ParticipateInTextEffects, effects.SyncSingingEmphasis));
    }

    private static SceneTextAppearanceDto ProjectSceneAppearance(SceneTextAppearance appearance, ReadModelBudget budget)
        => new(ProjectTypography(appearance.Typography, budget), ProjectAppearance(appearance.Pending, budget),
            ProjectSungAppearance(appearance.Elapsed, budget), appearance.Opacity);
    private static SceneTextAppearance CoreSceneAppearance(SceneTextAppearanceDto? value)
    {
        if (value?.Typography is not { } t || value.Pending is null || value.Elapsed is null
            || t.FallbackFamilyNames is null || t.FallbackFamilyNames.Length > StyleEditingLimits.MaxFallbacks
            || t.FontFamilyName?.Length > StyleEditingLimits.MaxFontLength
            || t.FallbackFamilyNames.Any(n => n is null || n.Length > StyleEditingLimits.MaxFontLength)) throw new JsonException();
        CheckSceneGradient(value.Pending.Shadow?.Gradient);
        if (value.Elapsed.Shadow is { Kind: StyleFollowKind.Set, Value: { } elapsedShadow }) CheckSceneGradient(elapsedShadow.Gradient);
        return new() { Typography = CoreTypography(t), Pending = CoreAppearance(value.Pending, SceneMaterial),
            Elapsed = CoreSungAppearance(value.Elapsed, SceneMaterial), Opacity = value.Opacity };
    }
    private static void CheckSceneGradient(StyleGradientDto? gradient)
    {
        if (gradient is null) return;
        if (gradient.Stops is null || gradient.Stops.Length > StyleEditingLimits.MaxStops || gradient.Stops.Any(s => s?.Color is null)) throw new JsonException();
    }
    private static MaterialSpec SceneMaterial(StyleMaterialDto value) { CheckSceneMaterial(value); return CoreMaterial(value); }
    private static void CheckSceneMaterial(StyleMaterialDto? value)
    {
        if (value is GradientStyleMaterialDto { Gradient: { } gradient }) CheckSceneGradient(gradient);
        else if (value is not SolidStyleMaterialDto { Color: not null }) throw new JsonException("新外观材质仅接受静态solid/gradient。");
    }
}
