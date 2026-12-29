using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    /// <summary>
    /// 单个元素的扫字与锚定区间：原始 Advance 区间与安全钳位后的非空白墨迹区间（契约 A1）。
    /// </summary>
    /// <param name="AdvanceLeft">整行整形得到的 Advance 起点。</param>
    /// <param name="AdvanceRight">整行整形得到的 Advance 终点。</param>
    /// <param name="InkLeft">安全钳位至 Advance 区间内的非空白墨迹起点；无墨迹或共享字簇/RTL 时回退为 <see cref="AdvanceLeft"/>。</param>
    /// <param name="InkRight">安全钳位至 Advance 区间内的非空白墨迹终点；无墨迹或共享字簇/RTL 时回退为 <see cref="AdvanceRight"/>。</param>
    internal readonly record struct TokenWipeSpan(
        float AdvanceLeft,
        float AdvanceRight,
        float InkLeft,
        float InkRight);

    // 分词后的路径沿用既有 XAt 边界。完整 RTL run 的 XAt(text.Length) 会返回 Width，
    // 只有整行方向可由所有已整形元素确认时才改用最右端至最左端的完整有向区间。
    internal static (float Start, float End) SweepAdvance(ShapedLine shaped, int start, int end)
    {
        var elements = shaped.Elements;
        if (start == 0 && end == shaped.Text.Length && elements.Count > 1 && elements[0].X > elements[^1].X)
        {
            for (int i = 1; i < elements.Count; i++)
                if (elements[i].X > elements[i - 1].X) return (shaped.XAt(start), shaped.XAt(end));
            return (elements[0].X + elements[0].Advance, elements[^1].X);
        }
        return (shaped.XAt(start), shaped.XAt(end));
    }

    /// <summary>
    /// 统一纯几何辅助：计算覆盖 <c>[utf16Start, utf16End)</c> 的元素 Advance 区间与安全钳位后的非空白墨迹区间。
    /// </summary>
    /// <remarks>
    /// 视觉扫字（硬切/羽化）、扫字线高亮峰、注音居中锚定与 SDK v2 <c>TokenGeometrySample.ProgressPath</c>
    /// 统一使用本函数，守住「播放头横坐标 == 逐字换色像素边界」不变量并防止斜体墨迹越界。
    /// </remarks>
    internal static TokenWipeSpan ResolveTokenWipeSpan(ShapedLine shaped, int utf16Start, int utf16End)
        => ResolveTokenWipeSpan(shaped, utf16Start, utf16End, null, default);

    // 复用一份行索引，避免为每个字反复执行 XAt 和全行方向扫描。
    private sealed class AdvanceIndex
    {
        private readonly float[] _positions;
        public bool Forward { get; } = true;

        public AdvanceIndex(ShapedLine shaped)
        {
            _positions = new float[shaped.Text.Length + 1];
            Array.Fill(_positions, shaped.Width);
            for (int i = shaped.Elements.Count - 1; i >= 0; i--)
            {
                var element = shaped.Elements[i];
                if (i > 0 && element.X < shaped.Elements[i - 1].X) Forward = false;
                _positions.AsSpan(element.Utf16Start, element.Utf16Length).Fill(element.X);
            }
        }

        public (float, float) Span(ShapedLine shaped, int start, int end) =>
            start == 0 && end == shaped.Text.Length ? SweepAdvance(shaped, start, end)
                : (_positions[start], _positions[end]);
    }

    private static TokenWipeSpan ResolveTokenWipeSpan(ShapedLine shaped, int utf16Start, int utf16End,
        AdvanceIndex? advances, ImmutableArray<int> indices)
    {
        var (advLeft, advRight) = advances?.Span(shaped, utf16Start, utf16End) ?? SweepAdvance(shaped, utf16Start, utf16End);

        // 非正向（RTL / 零宽）或缺少绘制单元时回退至原始 Advance 区间。
        if (utf16End <= utf16Start || !(advRight > advLeft) || shaped.DrawUnits.IsDefaultOrEmpty)
        {
            return new(advLeft, advRight, advLeft, advRight);
        }

        // 视觉 RTL / 非单调排版行（如希伯来文、阿拉伯文）保守回退至原始 Advance 区间。
        if (advances is { Forward: false }) return new(advLeft, advRight, advLeft, advRight);
        if (advances is null)
            for (int i = 1; i < shaped.Elements.Count; i++)
                if (shaped.Elements[i].X < shaped.Elements[i - 1].X)
                    return new(advLeft, advRight, advLeft, advRight);

        float rawInkLeft = float.PositiveInfinity;
        float rawInkRight = float.NegativeInfinity;
        bool hasInk = false;

        int count = indices.IsDefault ? shaped.DrawUnits.Length : indices.Length;
        for (int i = 0; i < count; i++)
        {
            var unit = shaped.DrawUnits[indices.IsDefault ? i : indices[i]];
            if (unit.Utf16End <= utf16Start || unit.Utf16Start >= utf16End)
            {
                continue;
            }

            // 跨越元素边界的共享连字字簇（例如 ffi 拆成多个元素）无法分离单元素墨迹，保守回退至 Advance。
            if (unit.Utf16Start < utf16Start || unit.Utf16End > utf16End)
            {
                return new(advLeft, advRight, advLeft, advRight);
            }

            foreach (ShapedGlyph glyph in unit.Glyphs)
            {
                if (glyph.InkBounds is not { } ink)
                {
                    continue;
                }

                if (!float.IsFinite(ink.Left) || !float.IsFinite(ink.Right) || !(ink.Right > ink.Left))
                {
                    continue;
                }

                if (ink.Left < rawInkLeft) rawInkLeft = ink.Left;
                if (ink.Right > rawInkRight) rawInkRight = ink.Right;
                hasInk = true;
            }
        }

        if (!hasInk || !(rawInkRight > rawInkLeft))
        {
            return new(advLeft, advRight, advLeft, advRight);
        }

        float inkLeft = Math.Clamp(rawInkLeft, advLeft, advRight);
        float inkRight = Math.Clamp(rawInkRight, advLeft, advRight);

        return inkRight > inkLeft
            ? new(advLeft, advRight, inkLeft, inkRight)
            : new(advLeft, advRight, advLeft, advRight);
    }

    internal static float WipeFontSize(TextFrameSample sample, TokenSample token, float defaultSize)
        => sample.Line is { } line && (uint)token.Index < (uint)line.Tokens.Length
            ? line.Tokens[token.Index].StyleOverride?.Typography?.FontSizePx ?? defaultSize : defaultSize;

    internal sealed record RubyWipeSegmentMetrics(string SegmentId, float Left, float Right);

    internal sealed record RubyWipeMetrics(
        string Id,
        int TokenIndex,
        float FontSizePx,
        float TotalWidth,
        ImmutableArray<RubyWipeSegmentMetrics> Segments);

    internal sealed record LineWipeMetrics(
        float FontSizePx,
        ImmutableArray<float> TokenInkWidths,
        ImmutableArray<RubyWipeMetrics> Ruby);

    internal static LineWipeMetrics BuildLineWipeMetrics(LyricLine line, LyricStyle style, LineLayout layout)
    {
        float fontSizePx = LayoutOptionsFor(style).FontSizePx;
        var tokenWidths = ImmutableArray.CreateBuilder<float>(line.Tokens.Length);
        int textLength = layout.Shaped.Text.Length;
        int offset = 0;
        for (int i = 0; i < line.Tokens.Length; i++)
        {
            int len = line.Tokens[i].Text.Length;
            if (len > 0 && offset + len <= textLength)
            {
                TokenWipeSpan span = ResolveTokenWipeSpan(layout.Shaped, offset, offset + len);
                tokenWidths.Add(MathF.Abs(span.InkRight - span.InkLeft));
            }
            else
            {
                tokenWidths.Add(0f);
            }
            offset += len;
        }

        var rubyMetrics = ImmutableArray.CreateBuilder<RubyWipeMetrics>(layout.Ruby.Length);
        foreach (RubyLayout entry in layout.Ruby)
        {
            var segs = ImmutableArray.CreateBuilder<RubyWipeSegmentMetrics>(entry.Segments.Length);
            foreach (RubyLayoutSegment seg in entry.Segments)
                segs.Add(new RubyWipeSegmentMetrics(seg.Id, seg.Left, seg.Right));
            rubyMetrics.Add(new RubyWipeMetrics(
                entry.Id,
                entry.TokenIndex,
                entry.Options.FontSizePx,
                entry.Shaped.Width,
                segs.MoveToImmutable()));
        }

        return new LineWipeMetrics(fontSizePx, tokenWidths.MoveToImmutable(), rubyMetrics.MoveToImmutable());
    }

    /// <summary>
    /// 基于真实排版宽度与扫字样式（羽化宽度与高亮峰宽），精确判断当前时刻是否仍处于该行的不夹值扫字外推过渡窗口内。
    /// 返回 <see langword="false"/> 表示所有正文与注音元素的扫字过渡均已彻底落出区间，画面关于时刻严格恒定（0 像素误差）。
    /// </summary>
    internal static bool HasActiveWipeTransition(SceneLineSample scene, LyricStyle projectLyricStyle, long timeUs, LayoutCache? layouts)
    {
        if (scene.Content.Lyric is not { } line || string.IsNullOrEmpty(line.Text))
            return false;

        LyricStyle lineStyle = StaticStyleProjection.DrawingSeed(LineBaseStyle(projectLyricStyle, scene));
        bool anyNonZeroWipe = EffectiveWipeRatio(lineStyle.Wipe) > 0d;
        if (!anyNonZeroWipe)
        {
            for (int i = 0; i < line.Tokens.Length; i++)
            {
                if (line.Tokens[i].StyleOverride is { } overlay
                    && EffectiveWipeRatio(ResolveElementStyle(lineStyle, overlay).Wipe) > 0d)
                {
                    anyNonZeroWipe = true;
                    break;
                }
            }
        }
        if (!anyNonZeroWipe)
            return false;

        if (layouts is null || !layouts.TryGetWipeMetrics(line, lineStyle, out LineWipeMetrics? metrics))
            return true;

        if (scene.Frame.HasTokens && scene.Frame.TokensMatchLineText)
        {
            foreach (TokenSample token in scene.Frame.Tokens)
            {
                if (token.Source != ProgressSource.FromToken)
                    continue;
                WipeSpec tokenWipe = token.Index < line.Tokens.Length && line.Tokens[token.Index].StyleOverride is { } overlay
                    ? ResolveElementStyle(lineStyle, overlay).Wipe
                    : lineStyle.Wipe;
                double ratio = EffectiveWipeRatio(tokenWipe);
                if (ratio <= 0d)
                    continue;
                float widthPx = (float)(ratio * WipeFontSize(scene.Frame, token, metrics.FontSizePx));
                float inkWidth = token.Index < metrics.TokenInkWidths.Length ? metrics.TokenInkWidths[token.Index] : 0f;
                if (!(inkWidth > 0f))
                    continue;

                if (token.ActiveSegment is { } piece)
                {
                    if (!piece.InGap)
                    {
                        float segSpan = inkWidth * (float)Math.Abs(piece.WeightEnd - piece.WeightStart);
                        if (IsWithinExtrapolatedWipeWindow(timeUs, piece.SegmentTime, segSpan, widthPx))
                            return true;
                    }
                }
                else if (token.Time is { } tokenRange
                    && IsWithinExtrapolatedWipeWindow(timeUs, tokenRange, inkWidth, widthPx))
                {
                    return true;
                }
            }
        }

        if (!scene.Frame.RubySegments.IsEmpty)
        {
            foreach (RubyTextSegmentSample rubySeg in scene.Frame.RubySegments)
            {
                if (rubySeg.Source == ProgressSource.Unavailable || rubySeg.Time is not { } rubyRange)
                    continue;

                RubyWipeMetrics? entry = null;
                for (int i = 0; i < metrics.Ruby.Length; i++)
                {
                    if (metrics.Ruby[i].Id == rubySeg.RubyId)
                    {
                        entry = metrics.Ruby[i];
                        break;
                    }
                }
                if (entry is null)
                    return true;

                WipeSpec rubyWipe = entry.TokenIndex < line.Tokens.Length && line.Tokens[entry.TokenIndex].StyleOverride is { } overlay
                    ? ResolveElementStyle(lineStyle, overlay).Wipe
                    : lineStyle.Wipe;
                double rubyRatio = EffectiveWipeRatio(rubyWipe);
                if (rubyRatio <= 0d)
                    continue;
                float rubyWidthPx = (float)(rubyRatio * entry.FontSizePx);

                float segSpan;
                if (entry.Segments.Length == 1)
                {
                    segSpan = entry.TotalWidth;
                }
                else
                {
                    segSpan = -1f;
                    for (int i = 0; i < entry.Segments.Length; i++)
                    {
                        if (entry.Segments[i].SegmentId == rubySeg.SegmentId)
                        {
                            segSpan = MathF.Abs(entry.Segments[i].Right - entry.Segments[i].Left);
                            break;
                        }
                    }
                    if (segSpan < 0f)
                        return true;
                }

                if (IsWithinExtrapolatedWipeWindow(timeUs, rubyRange, segSpan, rubyWidthPx))
                    return true;
            }
        }

        return false;
    }

    private static double EffectiveWipeRatio(WipeSpec wipe)
        => Math.Max(wipe.FeatherRatio, wipe.Highlight?.WidthRatio ?? 0d);

    private static bool IsWithinExtrapolatedWipeWindow(long timeUs, Core.Time.TimeRange range, float spanPx, float wipeWidthPx)
    {
        long durationUs = range.EndUs - range.StartUs;
        if (durationUs <= 0 || !(spanPx > 0f) || !(wipeWidthPx > 0f)
            || !float.IsFinite(spanPx) || !float.IsFinite(wipeWidthPx))
            return false;

        double halfSpanDuration = ((double)wipeWidthPx * 0.5d / spanPx) * durationUs;
        if (!double.IsFinite(halfSpanDuration) || halfSpanDuration >= long.MaxValue / 4d)
            return true;

        // 额外预留 2ms 吸收单精度浮点与整数设备像素外扩边界，保证零像素误差。
        long marginUs = (long)Math.Ceiling(halfSpanDuration) + 2_000L;
        long windowStart = range.StartUs > long.MinValue + marginUs ? range.StartUs - marginUs : long.MinValue;
        long windowEnd = range.EndUs < long.MaxValue - marginUs ? range.EndUs + marginUs : long.MaxValue;
        return timeUs >= windowStart && timeUs <= windowEnd;
    }
}
