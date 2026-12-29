using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    /// <summary>一条注音的布局；<paramref name="BaseWidth"/> 是所属底字整行的宽度，整行渐变的横向参考取它；
    /// <paramref name="Scale"/> 是样式和注音源解析后的最终比例，装饰按它缩放。</summary>
    internal sealed record RubyLayout(string Id, int TokenIndex, ShapedLine Shaped, TextLayoutOptions Options,
        float X, float Baseline, TextInkBounds Ink, ImmutableArray<RubyLayoutSegment> Segments, float BaseWidth = 0f, double Scale = 1d);

    internal sealed record RubyLayoutSegment(string Id, float Left, float Right);

    internal LineLayout GetLineLayout(LyricLine line, LyricStyle style)
    {
        if (line.RubyAnnotations.IsEmpty && !HasTokenTypography(line))
        {
            LineLayout layout = new(ShapeRun(line.Text, style), [], RubySpacingStatus.Unchanged);
            _layouts.RecordWipeMetrics(line, style, layout);
            return layout;
        }
        return _layouts.GetRuby(line, style, _layoutEngine, () => BuildLineLayout(line, style));
    }

    private static bool HasTokenTypography(LyricLine line) =>
        line.Tokens.Any(static token => token.StyleOverride?.Typography is { FontFamilyName.IsSet: true } or { FontSizePx: not null });

    // 即使打开了含不支持属性的旧工程，底字和注音也只继承允许逐元素排版的两个属性。
    private static LyricStyle TokenTypography(LyricStyle style, LyricToken token) =>
        token.StyleOverride?.Typography is { } typography ? style with
        {
            FontFamilyName = typography.FontFamilyName.IsSet ? typography.FontFamilyName.Value : style.FontFamilyName,
            FontSizePx = typography.FontSizePx ?? style.FontSizePx,
        } : style;

    private LineLayout ShapeLyrics(LyricLine line, LyricStyle style)
    {
        // 原文始终是整形依据。未分词或源区间失配时不能用 Token 列表重新拼出一行。
        if (!HasTokenTypography(line) || line.Text.Length == 0
            || string.Concat(line.Tokens.Select(token => token.Text)) != line.Text)
            return new(ShapeRun(line.Text, style), [], RubySpacingStatus.Unchanged);
        LyricStyle[] styles = [.. line.Tokens.Select(token => TokenTypography(style, token))];
        return LineLayout.Compose(ShapeIntervals(line.Text, styles, i => line.Tokens[i].Text.Length), includeTrailingTracking: true);
    }

    private LineLayout BuildLineLayout(LyricLine line, LyricStyle style)
    {
        var layout = ShapeLyrics(line, style);
        if (line.RubyAnnotations.IsEmpty) return layout;
        ShapedLine shaped = layout.Shaped;
        List<RubyLayout> ruby = MeasureRuby(line, style, shaped);
        if (ruby.Count < 2) return layout with { Ruby = [.. ruby.Select(annotation => annotation with { BaseWidth = shaped.Width })] };
        int offset = 0;
        TextSpan[] spans = [.. line.Tokens.Select(token =>
        {
            var span = new TextSpan(offset, token.Text.Length); offset = span.End; return span;
        })];
        var solved = RubySpacingSolver.Solve(shaped, spans,
            ruby.Select(annotation => new RubySpacingItem(annotation.TokenIndex, annotation.Ink,
                annotation.Shaped.InkBounds!.Value.Left,
                annotation.Shaped.Width - annotation.Shaped.InkBounds.Value.Right,
                annotation.Options.LetterSpacingPx)).ToArray());
        if (!ReferenceEquals(shaped, solved.Basis))
        {
            ruby = [.. ruby.Select((annotation, index) =>
            {
                float shift = solved.RubyOffsets[index];
                return annotation with { X = annotation.X + shift,
                    Ink = annotation.Ink with { Left = annotation.Ink.Left + shift, Right = annotation.Ink.Right + shift } };
            })];
        }
        return layout with
        {
            Run = layout.Run with { Shaped = solved.Basis },
            Ruby = [.. ruby.Select(annotation => annotation with { BaseWidth = solved.Basis.Width })],
            SpacingStatus = solved.Status,
        };
    }

    private List<RubyLayout> MeasureRuby(LyricLine line, LyricStyle style, ShapedLine shaped)
    {
        List<RubyLayout> result = [];
        if (line.RubyAnnotations.IsEmpty) return result;
        if (string.Concat(line.Tokens.Select(entry => entry.Text)) != line.Text) return result;
        Dictionary<string, (int Index, int Offset)> tokens = new(StringComparer.Ordinal);
        (int Index, int Offset)? nullToken = null;
        int tokenOffset = 0;
        for (int i = 0; i < line.Tokens.Length; i++)
        {
            var token = line.Tokens[i];
            if (token.Id is null) nullToken ??= (i, tokenOffset);
            else tokens.TryAdd(token.Id, (i, tokenOffset));
            tokenOffset = checked(tokenOffset + token.Text.Length);
        }
        TextInkBounds baseInk = shaped.InkBounds ?? new(0, -style.FontSizePx * .85f, shaped.Width, style.FontSizePx * .15f);
        foreach (RubyAnnotation annotation in line.RubyAnnotations)
        {
            var found = annotation.BaseTokenId is null ? nullToken
                : tokens.TryGetValue(annotation.BaseTokenId, out var match) ? match : ((int Index, int Offset)?)null;
            if (!annotation.IsValid || found is null) continue;
            (int index, int offset) = found.Value;
            LyricStyle elementStyle = line.Tokens[index].StyleOverride is { } overlay
                ? ResolveElementStyle(style, overlay) : style;
            double scale = elementStyle.Ruby.ResolveScale(annotation);
            double gap = elementStyle.Ruby.ResolveGap(annotation);
            var typography = TokenTypography(style, line.Tokens[index]);
            TextLayoutOptions options = LayoutOptionsFor(typography with { FontSizePx = typography.FontSizePx * (float)scale });
            ShapedLine ruby = GetLayout(annotation.Text, options);
            if (ruby.InkBounds is not { } ink) continue;
            TokenWipeSpan baseSpan = ResolveTokenWipeSpan(shaped, offset, offset + line.Tokens[index].Text.Length);
            float left = baseSpan.InkLeft, right = baseSpan.InkRight;
            float x = annotation.Alignment switch
            {
                RubyAlignment.Start => left - ink.Left,
                RubyAlignment.End => right - ink.Right,
                _ => (left + right - ink.Left - ink.Right) / 2,
            };
            float baseline = baseInk.Top - (float)gap - ink.Bottom;
            ImmutableArray<RubyLayoutSegment>.Builder segmentBuilder = ImmutableArray.CreateBuilder<RubyLayoutSegment>();
            // A segment boundary inside a grapheme or shaping cluster belongs to the
            // segment containing that cluster's first code unit. Never reshape a substring.
            List<(int Start, int End)> clusters = [];
            foreach (var range in ruby.Elements.Select(element => (Start: element.Utf16Start, End: element.Utf16End))
                .Concat(ruby.DrawUnits.Select(unit => (Start: unit.Utf16Start, End: unit.Utf16End))).OrderBy(range => range.Start))
            {
                if (clusters.Count > 0 && range.Start < clusters[^1].End)
                    clusters[^1] = (clusters[^1].Start, Math.Max(clusters[^1].End, range.End));
                else clusters.Add(range);
            }
            int segmentOffset = 0;
            int clusterIndex = 0;
            float segmentLeft = 0;
            foreach (RubyTextSegment segment in annotation.EffectiveSegments)
            {
                segmentOffset += segment.Text.Length;
                while (clusterIndex < clusters.Count && clusters[clusterIndex].End <= segmentOffset) clusterIndex++;
                int boundary = clusterIndex < clusters.Count && clusters[clusterIndex].Start < segmentOffset
                    ? clusters[clusterIndex].End : segmentOffset;
                float segmentRight = ruby.XAt(boundary);
                segmentBuilder.Add(new(segment.Id, segmentLeft, segmentRight));
                segmentLeft = segmentRight;
            }
            result.Add(new(annotation.Id, index, ruby, options, x, baseline,
                new(x + ink.Left, baseline + ink.Top, x + ink.Right, baseline + ink.Bottom), segmentBuilder.ToImmutable(), Scale: scale));
        }
        return result;
    }

    internal static TextInkBounds? GroupInk(TextInkBounds? baseInk, IReadOnlyList<RubyLayout> ruby)
    {
        TextInkBounds? result = baseInk;
        foreach (RubyLayout entry in ruby)
            result = result is not { } ink ? entry.Ink : new TextInkBounds(
                Math.Min(ink.Left, entry.Ink.Left), Math.Min(ink.Top, entry.Ink.Top),
                Math.Max(ink.Right, entry.Ink.Right), Math.Max(ink.Bottom, entry.Ink.Bottom));
        return result;
    }
}
