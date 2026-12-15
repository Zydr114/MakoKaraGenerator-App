namespace MakoKaraGenerator.Core.Projects;

public sealed partial record LyricStyle
{
    /// <summary>按最终歌词目标求值颜色与色标，保留已唱跟随关系和渐变几何。</summary>
    public LyricStyle EvaluateExpressions(ReadOnlySpan<RgbaColor> performerColors)
    {
        if (!ContainsExpressions) return this;
        var unsung = Unsung with
        {
            Fill = Evaluate(Unsung.Fill, performerColors),
            Strokes = Evaluate(Unsung.Strokes, performerColors),
            Shadow = Evaluate(Unsung.Shadow, performerColors),
            Glow = Evaluate(Unsung.Glow, performerColors),
        };
        var sung = Sung with
        {
            Fill = Evaluate(Sung.Fill, performerColors),
            Strokes = Sung.Strokes.Value is { ContainsExpressions: true } strokes
                ? Followable.Set(Evaluate(strokes, performerColors)) : Sung.Strokes,
            Shadow = Sung.Shadow.Value is { ContainsExpressions: true } shadow
                ? Followable.Set<ShadowSpec?>(Evaluate(shadow, performerColors)) : Sung.Shadow,
            Glow = Sung.Glow.Value is { ContainsExpressions: true } glow
                ? Followable.Set<GlowSpec?>(Evaluate(glow, performerColors)) : Sung.Glow,
        };
        var wipe = Wipe.Highlight is { ColorExpression: { } expression } highlight
            ? Wipe with { Highlight = highlight with { Color = expression.EvaluateColor(performerColors), ColorExpression = null } }
            : Wipe;
        return this with { Unsung = unsung, Sung = sung, Wipe = wipe };
    }

    private static FillSpec Evaluate(FillSpec fill, ReadOnlySpan<RgbaColor> colors) =>
        fill.ContainsExpressions ? fill with { Material = Evaluate(fill.Material, colors) } : fill;

    private static StrokeLayers Evaluate(StrokeLayers layers, ReadOnlySpan<RgbaColor> colors)
    {
        if (!layers.ContainsExpressions) return layers;
        var result = new StrokeSpec[layers.Count];
        for (int i = 0; i < result.Length; i++)
        {
            var layer = layers[i];
            result[i] = layer.ContainsExpressions ? layer with { Material = Evaluate(layer.Material, colors) } : layer;
        }
        return StrokeLayers.Create(result);
    }

    private static MaterialSpec Evaluate(MaterialSpec material, ReadOnlySpan<RgbaColor> colors) => material switch
    {
        MaterialSpec.ColorExpression expression => new MaterialSpec.Solid(expression.Expression.EvaluateColor(colors)),
        MaterialSpec.Gradient { Value.ContainsExpressions: true } gradient => EvaluateGradient(gradient.Value, colors),
        _ => material,
    };

    private static MaterialSpec EvaluateGradient(GradientSpec gradient, ReadOnlySpan<RgbaColor> colors)
    {
        var stops = gradient.StopsExpression!.EvaluateStops(colors);
        var first = stops[0].Color;
        foreach (var stop in stops)
            if (stop.Color != first)
                return new MaterialSpec.Gradient(gradient with { Stops = stops, StopsExpression = null });
        return new MaterialSpec.Solid(first);
    }

    private static ShadowSpec? Evaluate(ShadowSpec? shadow, ReadOnlySpan<RgbaColor> colors)
    {
        if (shadow?.ContainsExpressions != true) return shadow;
        if (shadow.Gradient is { ContainsExpressions: true } gradient)
        {
            var material = EvaluateGradient(gradient, colors);
            return material is MaterialSpec.Solid solid
                ? shadow with { Color = solid.Color, Gradient = null, ColorExpression = null }
                : shadow with { Gradient = ((MaterialSpec.Gradient)material).Value, ColorExpression = null };
        }

        // 渐变优先于伴生单色，避免执行已被遮盖的表达式。
        return shadow with
        {
            Color = shadow.Gradient is null ? shadow.ColorExpression!.EvaluateColor(colors) : shadow.Color,
            ColorExpression = null,
        };
    }

    private static GlowSpec? Evaluate(GlowSpec? glow, ReadOnlySpan<RgbaColor> colors) =>
        glow?.ColorExpression is { } expression ? glow with { Color = expression.EvaluateColor(colors), ColorExpression = null } : glow;
}
