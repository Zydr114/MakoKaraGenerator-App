using System.Collections.Immutable;
using MakoKaraGenerator.Core.StyleExpressions;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>有效定义中某个表达式在目标上下文的求值错误。</summary>
public sealed record StyleEvaluationDiagnostic(LyricStyleProperty Property, string PropertyPath,
    StyleExpressionDiagnostic Error, StyleExpression Expression)
{
    /// <summary>稳定错误码。</summary>
    public string Code => Error.Code;
    /// <summary>面向作者的说明。</summary>
    public string Message => Error.Message;
}

public sealed partial record LyricStyle
{
    /// <summary>严格求值，用于需要异常语义的调用方。</summary>
    public LyricStyle EvaluateExpressions(ReadOnlySpan<RgbaColor> performerColors)
    {
        var style = EvaluateExpressions(performerColors, out var diagnostics);
        if (!diagnostics.IsEmpty) throw new StyleExpressionException([.. diagnostics.Select(item => item.Error)]);
        return style;
    }

    /// <summary>逐槽求值并保留诊断；单色材质回退为白色，装饰回退为自身的静态颜色。</summary>
    public LyricStyle EvaluateExpressions(ReadOnlySpan<RgbaColor> performerColors, out ImmutableArray<StyleEvaluationDiagnostic> diagnostics)
    {
        diagnostics = [];
        if (!ContainsExpressions) return this;
        var evaluator = new PaintEvaluator(performerColors);
        var unsung = Unsung with
        {
            Fill = evaluator.Fill(Unsung.Fill, LyricStyleProperty.UnsungFill),
            Strokes = evaluator.Strokes(Unsung.Strokes, LyricStyleProperty.UnsungStrokes),
            Shadow = evaluator.Shadow(Unsung.Shadow, LyricStyleProperty.UnsungShadowColor, LyricStyleProperty.UnsungShadowGradient),
            Glow = evaluator.Glow(Unsung.Glow, LyricStyleProperty.UnsungGlowColor),
        };
        var sung = Sung with
        {
            Fill = evaluator.Fill(Sung.Fill, LyricStyleProperty.SungFill),
            Strokes = Sung.Strokes.Value is { ContainsExpressions: true } strokes
                ? Followable.Set(evaluator.Strokes(strokes, LyricStyleProperty.SungStrokes)) : Sung.Strokes,
            Shadow = Sung.Shadow.Value is { ContainsExpressions: true } shadow
                ? Followable.Set<ShadowSpec?>(evaluator.Shadow(shadow, LyricStyleProperty.SungShadowColor, LyricStyleProperty.SungShadowGradient)) : Sung.Shadow,
            Glow = Sung.Glow.Value is { ContainsExpressions: true } glow
                ? Followable.Set<GlowSpec?>(evaluator.Glow(glow, LyricStyleProperty.SungGlowColor)) : Sung.Glow,
        };
        var wipe = Wipe.Highlight is { ColorExpression: { } expression } highlight
            ? Wipe with { Highlight = highlight with { Color = evaluator.Color(expression, LyricStyleProperty.WipeHighlightColor, highlight.Color), ColorExpression = null } }
            : Wipe;
        diagnostics = evaluator.Diagnostics.ToImmutable();
        return this with { Unsung = unsung, Sung = sung, Wipe = wipe };
    }

    private readonly ref struct PaintEvaluator(ReadOnlySpan<RgbaColor> colors)
    {
        private readonly ReadOnlySpan<RgbaColor> _colors = colors;
        public ImmutableArray<StyleEvaluationDiagnostic>.Builder Diagnostics { get; } = ImmutableArray.CreateBuilder<StyleEvaluationDiagnostic>();

        private void Report(StyleExpression expression, LyricStyleProperty property, string? path, ImmutableArray<StyleExpressionDiagnostic> errors)
        {
            foreach (var error in errors)
                Diagnostics.Add(new(property, path ?? LyricStylePropertyExtensions.ToJsonName(property), error, expression));
        }

        public RgbaColor Color(StyleExpression expression, LyricStyleProperty property, RgbaColor fallback, string? path = null)
        {
            if (expression.TryEvaluateColor(_colors, out var result, out var errors)) return result;
            Report(expression, property, path, errors);
            return fallback;
        }

        public FillSpec Fill(FillSpec fill, LyricStyleProperty property) =>
            fill.ContainsExpressions ? fill with { Material = Material(fill.Material, property, null) } : fill;

        public StrokeLayers Strokes(StrokeLayers layers, LyricStyleProperty property)
        {
            if (!layers.ContainsExpressions) return layers;
            var result = new StrokeSpec[layers.Count];
            for (int i = 0; i < result.Length; i++)
            {
                var layer = layers[i];
                result[i] = layer.ContainsExpressions ? layer with { Material = Material(layer.Material, property,
                    $"{LyricStylePropertyExtensions.ToJsonName(property)}[{i}].material") } : layer;
            }
            return StrokeLayers.Create(result);
        }

        private MaterialSpec Material(MaterialSpec material, LyricStyleProperty property, string? path) => material switch
        {
            MaterialSpec.ColorExpression expression => new MaterialSpec.Solid(Color(expression.Expression, property, RgbaColor.White, path)),
            MaterialSpec.Gradient { Value.ContainsExpressions: true } gradient => Gradient(gradient.Value, property, path, RgbaColor.White),
            _ => material,
        };

        private MaterialSpec Gradient(GradientSpec gradient, LyricStyleProperty property, string? path, RgbaColor fallback)
        {
            var expression = gradient.StopsExpression!;
            if (!expression.TryEvaluateStops(_colors, out var stops, out var errors))
            {
                Report(expression, property, path, errors);
                return new MaterialSpec.Solid(fallback);
            }
            return GradientSpec.TryGetSolidColor(stops.AsSpan(), out var color)
                ? new MaterialSpec.Solid(color) : new MaterialSpec.Gradient(gradient with { Stops = stops, StopsExpression = null });
        }

        public ShadowSpec? Shadow(ShadowSpec? shadow, LyricStyleProperty colorProperty, LyricStyleProperty gradientProperty)
        {
            if (shadow?.ContainsExpressions != true) return shadow;
            if (shadow.Gradient is { ContainsExpressions: true } gradient)
            {
                var material = Gradient(gradient, gradientProperty, null, shadow.Color);
                return material is MaterialSpec.Solid solid
                    ? shadow with { Color = solid.Color, Gradient = null, ColorExpression = null }
                    : shadow with { Gradient = ((MaterialSpec.Gradient)material).Value, ColorExpression = null };
            }
            return shadow with { Color = shadow.Gradient is null ? Color(shadow.ColorExpression!, colorProperty, shadow.Color) : shadow.Color,
                ColorExpression = null };
        }

        public GlowSpec? Glow(GlowSpec? glow, LyricStyleProperty property) => glow?.ColorExpression is { } expression
            ? glow with { Color = Color(expression, property, glow.Color), ColorExpression = null } : glow;
    }
}
