using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering;

/// <summary>解析行前奏的双态绘制外观，供测量、文字特效与绘制共用。</summary>
public static class LeadInStyleResolver
{
    /// <summary>使用目标行首个非空白元素的继承外观或前奏的独立外观。</summary>
    public static LyricStyle ResolveForLine(ProjectSnapshot snapshot, LyricLine line, LyricDisplayProgram program,
        LyricLeadIn cue, SceneLineSample? sample = null, SceneFrame? frame = null, PresetStyleResolver? resolver = null,
        double? explicitUnitSizePx = null)
        => Resolve(snapshot, line, cue.ResolveStyle(program), sample, frame, resolver, explicitUnitSizePx);

    internal static LyricStyle ResolveForBinding(ProjectSnapshot snapshot, SceneLineSample sample, SceneFrame frame,
        PresetStyleResolver resolver)
    {
        var leadIn = sample.LeadIn!;
        return leadIn.ResolvedStyle ?? Resolve(snapshot, sample.Frame.Line!, leadIn.Style, sample, frame, resolver,
            leadIn.Geometry?.UnitSizePx);
    }

    internal static PresetStyleResolution InheritedAppearance(ProjectSnapshot snapshot, LyricLine line, SceneLineSample? sample,
        SceneFrame? frame, PresetStyleResolver? resolver)
    {
        string? tokenId = line.Tokens.FirstOrDefault(token => !string.IsNullOrWhiteSpace(token.Text))?.Id;
        return sample is not null && frame is not null
            ? PresetSceneStyleProjection.LyricsForBinding(snapshot, sample, tokenId, frame, resolver)
            : PresetSceneStyleProjection.Lyrics(snapshot, line.Id, tokenId, frame, resolver);
    }

    private static LyricStyle Resolve(ProjectSnapshot snapshot, LyricLine line, LeadInStyleSpec spec,
        SceneLineSample? sample, SceneFrame? frame, PresetStyleResolver? resolver, double? explicitUnitSizePx)
    {
        if (spec.Appearance.Mode == LeadInAppearanceMode.Custom)
        {
            var custom = spec.Appearance.Custom!.ToLyricStyle();
            if (custom.ContainsExpressions)
            {
                var sourceSnapshot = sample is null ? snapshot : LayoutReferenceScene.StyleSource(snapshot, sample);
                custom = PresetSceneStyleProjection.Resolver(sourceSnapshot).ResolveLineAppearance(custom, "appearance.custom", line.Id).Style;
            }
            return custom with { Opacity = Math.Clamp(custom.Opacity * spec.Appearance.Opacity, 0f, 1f) };
        }

        var source = InheritedAppearance(snapshot, line, sample, frame, resolver).Style;
        double fontSize = Math.Max(1d, source.FontSizePx);
        double unitSize = UnitSize(fontSize, spec.Shape, explicitUnitSizePx);
        float scale = (float)Math.Clamp(unitSize / fontSize, 0.25d, 2d);
        var scaled = source.ScaleDecorations(scale);
        double strokeScale = ResolveStrokeScale(source, spec.Shape, unitSize);
        return scaled with
        {
            Unsung = scaled.Unsung with { Strokes = ScaleStrokes(source.Unsung.Strokes) },
            Sung = scaled.Sung with { Strokes = source.Sung.Strokes.FollowsUnsung ? source.Sung.Strokes
                : Followable.Set(ScaleStrokes(source.Sung.Strokes.Value!)) },
            Opacity = Math.Clamp(source.Opacity * spec.Appearance.Opacity, 0f, 1f),
        };

        StrokeLayers ScaleStrokes(StrokeLayers layers) => layers.Count == 0 ? layers : StrokeLayers.From(layers.Select(layer =>
            layer with { WidthPx = layer.WidthPx > 0f ? Math.Max(0.5f, (float)(layer.WidthPx * strokeScale)) : 0f }));
    }

    /// <summary>外描边累计宽度上限为单元宽度的半宽；绘制时各非零层至少半像素。</summary>
    public static double ResolveStrokeScale(LyricStyle sourceStyle, LeadInShapeSpec shape, double? explicitUnitSizePx = null)
    {
        double fontSize = Math.Max(1d, sourceStyle.FontSizePx);
        double unitSize = UnitSize(fontSize, shape, explicitUnitSizePx);
        double scale = Math.Clamp(unitSize / fontSize, 0.25d, 2d);
        double width = shape.Kind == LeadInShapeKind.VolumeBars ? unitSize * shape.ColumnWidthRatio : unitSize;
        return sourceStyle.MaxStrokeWidthPx > 0f ? Math.Min(scale, width * 0.5d / sourceStyle.MaxStrokeWidthPx) : scale;
    }

    private static double UnitSize(double fontSize, LeadInShapeSpec shape, double? explicitUnitSizePx)
        => explicitUnitSizePx ?? (shape.SizeMode == LeadInSizeMode.FixedPx ? shape.FixedSizePx : fontSize * shape.SizeRatio);
}
