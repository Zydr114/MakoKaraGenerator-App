using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;
using MakoKaraGenerator.Rendering;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;
using static MakoKaraGenerator.Rendering.Skia.SkiaGradientFactory;
using static MakoKaraGenerator.Rendering.Skia.SkiaWipeRenderer;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private void DrawRuby(SKCanvas canvas, IReadOnlyList<RubyLayout> ruby, TextFrameSample sample,
        TextLineContent line, LyricStyle lineStyle, Composition composition, float origin, float baseline, bool antialias, LyricStyle? familyStyle = null,
        CapturePaint? capture = null, ImmutableArray<int> drawUnitIndices = default, LineSpan? lineSpan = null,
        ImmutableArray<PreparedTransientShadow> transientShadows = default, float? originalOpacity = null)
    {
        IReadOnlyList<HighlightPeak> previousHighlight = _wipe.RubyHighlight;
        try
        {
            foreach (RubyLayout entry in ruby)
            {
                // 注音按自己的分段进度叠高亮，峰宽按注音字号（P3 设计 §7.2、§10.3）。
                LyricStyle style = Style(entry);
                _wipe.RubyHighlight = BuildRubyHighlights(entry, sample, style.Wipe.Highlight);
                DrawSegments(entry, style);
            }
        }
        finally
        {
            _wipe.RubyHighlight = previousHighlight;
        }

        // 注音继承所属元素的样式，装饰按注音比例缩放（P3 设计 §7.2）。
        LyricStyle Style(RubyLayout entry) => (familyStyle ?? (line.Tokens[entry.TokenIndex].StyleOverride is { } overlay
            ? ResolveElementStyle(lineStyle, overlay) : lineStyle)).ScaleDecorations(entry.Scale);

        void DrawSegments(RubyLayout entry, LyricStyle style)
        {
            float x = origin + entry.X, y = baseline + entry.Baseline;
            bool transientState = capture?.Recipe.IncludeShadow != false && TransientShadowsDiffer(transientShadows);
            DrawRubyWipe(canvas, entry, sample, style, x, canvas.LocalClipBounds, transientState || WipeEdges(style, capture),
                transientState || WipeStatesDiffer(style, capture), capture, Draw);
            void Draw(bool sung)
            {
                DrawStyledLine(canvas, entry.Shaped, entry.Options, x, y,
                    sung ? style.SungFill.Color : style.UnsungFill.Color,
                    sung ? style.SungFill.Gradient : style.UnsungFill.Gradient,
                    style, composition, antialias, drawUnitIndices, capture, sungPass: sung, rubyGlyph: true,
                    lineSpan: lineSpan ?? new LineSpan(origin, entry.BaseWidth), transientShadows: transientShadows,
                    transientShadowScale: (float)entry.Scale, originalOpacity: originalOpacity);
            }
        }
    }

    private void DrawRubyWipe(SKCanvas canvas, RubyLayout entry, TextFrameSample sample, LyricStyle style, float x,
        SKRect bounds, bool edges, bool statesDiffer, CapturePaint? capture, Action<bool> draw)
    {
        // Aggregate shaping is shared by all segments; only sung/unsung clips vary.
        for (int i = 0; i < entry.Segments.Length; i++)
        {
            RubyLayoutSegment segment = entry.Segments[i];
            if (segment.Right <= segment.Left) continue;
            RubyTextSegmentSample state = sample.RubySegments.FirstOrDefault(value =>
                value.RubyId == entry.Id && value.SegmentId == segment.Id);
            double progress = state.Source == ProgressSource.Unavailable ? 0d : state.Progress;
            float start = x + segment.Left;
            float end = x + segment.Right;
            float split = entry.Segments.Length == 1 ? x + entry.Shaped.Width * (float)progress
                : start + (end - start) * (float)progress;
            SKRect clip = canvas.LocalClipBounds;
            float left = segment.Left == 0 ? bounds.Left : start;
            float right = segment.Right == entry.Shaped.Width ? bounds.Right : end;
            // 羽化：带宽按注音字号；分段区间与硬切换相同（单段时取整个注音宽度），首段向左、两态装饰不同时末段向右的延伸取端点处的 m。
            if (FeatheredSegment(state, sample.TimeUs, entry.Segments.Length == 1 ? x : start, entry.Segments.Length == 1 ? x + entry.Shaped.Width : end,
                (float)(style.Wipe.FeatherRatio * entry.Options.FontSizePx), new(left, clip.Top, right, clip.Bottom),
                segment.Left == 0, edges && segment.Right == entry.Shaped.Width) is { } wipe)
            {
                using (wipe)
                {
                    canvas.Save();
                    canvas.ClipRect(new(left, clip.Top, right, clip.Bottom), antialias: false);
                    _wipe.DrawWiped(canvas, wipe, () => statesDiffer, capture, draw);
                    canvas.Restore();
                }
                continue;
            }
            // 两态装饰不同时，末段唱完后已唱一侧延到右边界，与正文行尾一致（行首本来就延到左边界）。
            if (edges && progress >= 1d && segment.Right == entry.Shaped.Width) split = right;
            DrawPart(false);
            if (progress > 0d) DrawPart(true);
            void DrawPart(bool sung)
            {
                if (capture?.RequestedSungPass is { } requested && requested != sung || !sung && capture?.SungOnly == true)
                    return;
                SKRect part = sung ? new(left, clip.Top, Math.Min(right, split), clip.Bottom)
                    : new(Math.Max(left, progress > 0d ? split : left), clip.Top, right, clip.Bottom);
                if (part.IsEmpty) return;
                canvas.Save();
                canvas.ClipRect(part, antialias: false);
                if (!canvas.IsClipEmpty) draw(sung);
                canvas.Restore();
            }
        }
    }
}
