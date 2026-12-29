using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using System.Globalization;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry : ITextClusterProvider
{
    ImmutableArray<(int Start, int End)> ITextClusterProvider.GetIndivisibleRanges(TextLinePresentation row)
    {
        lock (_synchronizationRoot)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            var shaped = GetRichTextLayout(row).Shaped;
            return [.. shaped.DrawUnits.Where(unit => unit.Utf16Length > 1)
                .Select(unit => (unit.Utf16Start, unit.Utf16End))];
        }
    }

    internal sealed record InlineRun(TextRun Run, PresetStyleResolution Resolution, ImmutableArray<int> DrawUnitIndices)
    {
        internal LyricStyle Style => Resolution.Style;
        internal ShapedLine Shaped => Run.Shaped;
        internal TextLayoutOptions Options => Run.Options;
        internal float OffsetX => Run.OffsetX;
    }
    // 整形区间包括纯空白，绘制批次可能按颜色拆开同一区间。二者的索引不互换。
    internal sealed record InlineRow(ImmutableArray<TextRun> ShapeRuns, ImmutableArray<InlineRun> Runs,
        SKRect Ink, SKRect Decorated,
        float OriginX = 0, float BaselineY = 0);
    internal sealed record BlockLayout(ImmutableArray<InlineRow> Rows, double Fit);

    // 字体回退可能依赖当前引擎。仅在本几何实例里复用排版，快照失效后释放关联。
    private readonly ConditionalWeakTable<ScheduledTextBlock, BlockLayout> _blockLayouts = new();

    internal BlockLayout GetBlockLayout(ScheduledTextBlock item)
        => _blockLayouts.GetValue(item, ArrangeTextBlock);

    private readonly ConditionalWeakTable<InlineRow, LineLayout> _inlineLayouts = new();

    internal LineLayout GetRichTextLayout(TextLinePresentation text)
        => _inlineLayouts.GetValue(GetBlockLayout(text.Block).Rows[text.RowIndex],
            static row => LineLayout.Compose(row.ShapeRuns) with { InlineRuns = row });

    // 复用块内排版的原点、基线和共同缩放。墨迹坐标保持未缩放，父级和 Fit 只体现在世界矩阵中。
    private SceneLineSample MeasureRichText(SceneLineSample scene, TextLinePresentation text)
    {
        var layout = GetBlockLayout(text.Block);
        var row = layout.Rows[text.RowIndex];
        var ink = row.Ink;
        ink.Offset(row.OriginX, row.BaselineY);
        var world = scene.ParentMatrix * SceneMatrix.RotateScale(0, layout.Fit);
        return scene with
        {
            Geometry = new()
            {
                LineId = text.Line.Id, ElementId = scene.ElementId, ContainerId = scene.ContainerId, BindingId = scene.BindingId,
                Placement = ScenePlacement.Default, OriginX = row.OriginX, BaselineY = row.BaselineY,
                Pivot = world.Map(new(ink.MidX, ink.MidY)), WorldMatrix = world, Scale = layout.Fit,
                TopLeft = new(ink.Left, ink.Top), BottomRight = new(ink.Right, ink.Bottom),
            },
        };
    }

    private BlockLayout ArrangeTextBlock(ScheduledTextBlock item)
    {
        var block = item.Content;
        var layout = block.Layout;
        var rows = block.Rows.Select((row, index) => ShapeTextRow(row, item.SpanStyles[index])).ToArray();
        double width = rows.Max(row => row.Decorated.Width), height = 0;
        for (int i = 0; i < rows.Length; i++)
        {
            if (i > 0) height += layout.GapPx + block.Rows[i - 1].SpaceAfterPx;
            height += rows[i].Decorated.Height;
        }

        // 标题和正文共用一个缩放因子，长标题不会改变两者的字号比例。只缩小，不放大。
        double padding = layout.PaddingPx;
        double fit = Math.Min(1, Math.Min(item.Reference.Width / (width + 2 * padding), item.Reference.Height / (height + 2 * padding)));
        double innerWidth = item.Reference.Width / fit - 2 * padding, innerHeight = item.Reference.Height / fit - 2 * padding;
        double cursor = padding + Align(innerHeight - height, layout.MainAlign);
        for (int i = 0; i < rows.Length; i++)
        {
            var row = rows[i];
            var box = row.Decorated;
            float x = (float)(padding + Align(innerWidth - box.Width, layout.CrossAlign)) - box.Left;
            float y = (float)cursor - box.Top;
            rows[i] = row with { OriginX = x, BaselineY = y };
            cursor += box.Height + layout.GapPx + block.Rows[i].SpaceAfterPx;
        }
        return new([.. rows], fit);

        static double Align(double space, StackAlignment alignment) => alignment switch
        {
            StackAlignment.Start => 0,
            StackAlignment.End => space,
            _ => space / 2,
        };
    }

    // 歌词和独立文字共用区间整形，只有独立文字需要额外生成片段绘制批次。
    private ImmutableArray<TextRun> ShapeIntervals(string text, LyricStyle[] styles, Func<int, int> lengthAt,
        Action<TextRun, int[], int, int>? onRun = null)
    {
        var shapeRuns = ImmutableArray.CreateBuilder<TextRun>();
        // 跨片段的组合音标、代理对或 ZWJ 序列使用首字符的排版，避免在换字号处拆分。
        var starts = StringInfo.ParseCombiningCharacters(text);
        var boundaries = new int[styles.Length + 1];
        int offset = 0;
        for (int i = 0; i < styles.Length; i++)
        {
            offset += lengthAt(i);
            int position = Array.BinarySearch(starts, offset);
            boundaries[i + 1] = position >= 0 ? offset : ~position < starts.Length ? starts[~position] : text.Length;
        }

        float cursor = 0;
        int drawUnitStart = 0;
        for (int first = 0; first < styles.Length;)
        {
            if (boundaries[first] == boundaries[first + 1]) { first++; continue; }
            var style = styles[first];
            int end = first + 1;
            while (end < styles.Length && (boundaries[end] == boundaries[end + 1] || styles[end].Typography == style.Typography)) end++;
            var run = ShapeRun(text[boundaries[first]..boundaries[end]], style, boundaries[first], drawUnitStart, cursor);
            shapeRuns.Add(run);
            onRun?.Invoke(run, boundaries, first, end);
            cursor += run.Shaped.Width + run.Options.LetterSpacingPx;
            drawUnitStart += run.Shaped.DrawUnits.Length;
            first = end;
        }
        return shapeRuns.ToImmutable();
    }

    private InlineRow ShapeTextRow(TextBlockRow row, ImmutableArray<PresetStyleResolution> styles)
    {
        var runs = ImmutableArray.CreateBuilder<InlineRun>();
        SKRect ink = SKRect.Empty, decorated = SKRect.Empty;
        var text = string.Concat(row.Spans.Select(span => span.Text));
        var shapeRuns = ShapeIntervals(text, [.. styles.Select(item => item.Style)], i => row.Spans[i].Text!.Length, PaintRun);
        return new(shapeRuns, runs.ToImmutable(), ink, decorated);

        void PaintRun(TextRun run, int[] boundaries, int first, int end)
        {
            var shaped = run.Shaped;
            if (!string.IsNullOrWhiteSpace(shaped.Text))
            {
                List<TextSpan> ranges = [];
                List<PresetStyleResolution> paints = [];
                for (int i = first; i < end; i++)
                {
                    int length = boundaries[i + 1] - boundaries[i];
                    if (length == 0) continue;
                    if (paints.Count > 0 && ReferenceEquals(paints[^1], styles[i]))
                        ranges[^1] = ranges[^1] with { Length = ranges[^1].Length + length };
                    else
                    {
                        ranges.Add(new(boundaries[i] - boundaries[first], length));
                        paints.Add(styles[i]);
                    }
                }
                if (paints.Count == 1) Add(run, paints[0], default);
                else
                {
                    foreach (var part in run.Partition(ranges))
                    {
                        // 连字只交给起始片段绘制一次，保留整形引擎给出的完整字形。
                        int start = boundaries[first] + ranges[part.SourceIndex].Start;
                        ImmutableArray<int> owned = [.. part.DrawUnitIndices.Where(i => run.SourceRange(i).Start >= start)];
                        if (!owned.IsEmpty) Add(run, paints[part.SourceIndex], owned);
                    }
                }
            }
        }

        void Add(TextRun run, PresetStyleResolution resolution, ImmutableArray<int> indices)
        {
            SKRect rect = SKRect.Empty;
            if (indices.IsDefault)
            {
                var bounds = run.Shaped.InkBounds ?? new(0, -run.Options.FontSizePx * .85f, run.Shaped.Width, run.Options.FontSizePx * .15f);
                rect = new(bounds.Left, bounds.Top, bounds.Right, bounds.Bottom);
            }
            else
            {
                foreach (int index in indices)
                foreach (var glyph in run.Shaped.DrawUnits[index].Glyphs)
                    if (glyph.InkBounds is { } b)
                    {
                        SKRect glyphRect = new(b.Left, b.Top, b.Right, b.Bottom);
                        rect = rect.IsEmpty ? glyphRect : SKRect.Union(rect, glyphRect);
                    }
                if (rect.IsEmpty) return;
            }
            rect.Offset(run.OffsetX, 0);
            ink = runs.Count == 0 ? rect : SKRect.Union(ink, rect);
            float extent = LayoutDecorationExtent(resolution.Style);
            rect.Inflate(extent, extent);
            decorated = runs.Count == 0 ? rect : SKRect.Union(decorated, rect);
            runs.Add(new(run, resolution, indices));
        }
    }
}
