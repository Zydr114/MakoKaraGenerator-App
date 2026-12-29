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
            var shaped = GetCaptionLayout(row).Shaped;
            return [.. shaped.DrawUnits.Where(unit => unit.Utf16Length > 1)
                .Select(unit => (unit.Utf16Start, unit.Utf16End))];
        }
    }

    internal sealed record BlockRun(TextRun Run, PresetStyleResolution Resolution, ImmutableArray<int> DrawUnitIndices)
    {
        internal LyricStyle Style => Resolution.Style;
        internal ShapedLine Shaped => Run.Shaped;
        internal TextLayoutOptions Options => Run.Options;
        internal float OffsetX => Run.OffsetX;
    }
    // 整形区间包括纯空白，绘制批次可能按颜色拆开同一区间。二者的索引不互换。
    internal sealed record BlockRow(ImmutableArray<TextRun> ShapeRuns, ImmutableArray<BlockRun> Runs,
        SKRect Ink, SKRect Decorated, SKRect CaptureBounds,
        float OriginX = 0, float BaselineY = 0);
    internal sealed record BlockLayout(ImmutableArray<BlockRow> Rows, double Fit, SKRect Bounds, SKRect CaptureBounds)
    {
        internal ImmutableArray<CanvasPoint> Corners(SceneMatrix world) => Map(world, Bounds);
        internal ImmutableArray<CanvasPoint> CaptureCorners(SceneMatrix world) => Map(world, CaptureBounds);

        private ImmutableArray<CanvasPoint> Map(SceneMatrix world, SKRect box)
        {
            var transform = world * SceneMatrix.RotateScale(0, Fit);
            return [transform.Map(new(box.Left, box.Top)), transform.Map(new(box.Right, box.Top)),
                transform.Map(new(box.Right, box.Bottom)), transform.Map(new(box.Left, box.Bottom))];
        }
    }

    // 字体回退可能依赖当前引擎。仅在本几何实例里复用排版，快照失效后释放关联。
    private readonly ConditionalWeakTable<ScheduledTextBlock, BlockLayout> _blockLayouts = new();

    internal BlockLayout GetBlockLayout(ScheduledTextBlock item)
        => _blockLayouts.GetValue(item, ArrangeTextBlock);

    private readonly ConditionalWeakTable<BlockRow, LineLayout> _captionLines = new();

    internal BlockRow GetCaptionRow(TextLinePresentation caption)
        => GetBlockLayout(caption.Block).Rows[caption.RowIndex];

    internal LineLayout GetCaptionLayout(TextLinePresentation caption)
        => _captionLines.GetValue(GetCaptionRow(caption), static row => LineLayout.Compose(row.ShapeRuns));

    // 复用块内排版的原点、基线和共同缩放。墨迹坐标保持未缩放，父级和 Fit 只体现在世界矩阵中。
    private SceneLineSample MeasureCaption(SceneLineSample scene, TextLinePresentation caption)
    {
        var layout = GetBlockLayout(caption.Block);
        var row = layout.Rows[caption.RowIndex];
        var ink = row.Ink;
        ink.Offset(row.OriginX, row.BaselineY);
        var world = scene.ParentMatrix * SceneMatrix.RotateScale(0, layout.Fit);
        return scene with
        {
            Geometry = new()
            {
                LineId = caption.Line.Id, ElementId = scene.ElementId, ContainerId = scene.ContainerId, BindingId = scene.BindingId,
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
        SKRect bounds = SKRect.Empty, capture = SKRect.Empty;
        for (int i = 0; i < rows.Length; i++)
        {
            var row = rows[i];
            var box = row.Decorated;
            float x = (float)(padding + Align(innerWidth - box.Width, layout.CrossAlign)) - box.Left;
            float y = (float)cursor - box.Top;
            rows[i] = row with { OriginX = x, BaselineY = y };
            box.Offset(x, y);
            bounds = i == 0 ? box : SKRect.Union(bounds, box);
            var pixels = row.CaptureBounds;
            pixels.Offset(x, y);
            capture = i == 0 ? pixels : SKRect.Union(capture, pixels);
            cursor += box.Height + layout.GapPx + block.Rows[i].SpaceAfterPx;
        }
        return new([.. rows], fit, bounds, capture);

        static double Align(double space, StackAlignment alignment) => alignment switch
        {
            StackAlignment.Start => 0,
            StackAlignment.End => space,
            _ => space / 2,
        };
    }

    private BlockRow ShapeTextRow(TextBlockRow row, ImmutableArray<PresetStyleResolution> styles)
    {
        var shapeRuns = ImmutableArray.CreateBuilder<TextRun>();
        var runs = ImmutableArray.CreateBuilder<BlockRun>();
        SKRect ink = SKRect.Empty, decorated = SKRect.Empty, capture = SKRect.Empty;
        var text = string.Concat(row.Spans.Select(span => span.Text));
        // 跨片段的组合音标、代理对或 ZWJ 序列使用首字符的排版，避免在换字号处拆分。
        var starts = StringInfo.ParseCombiningCharacters(text);
        var boundaries = new int[row.Spans.Length + 1];
        int offset = 0;
        for (int i = 0; i < row.Spans.Length; i++)
        {
            offset += row.Spans[i].Text!.Length;
            int position = Array.BinarySearch(starts, offset);
            boundaries[i + 1] = position >= 0 ? offset : ~position < starts.Length ? starts[~position] : text.Length;
        }

        float cursor = 0;
        int drawUnitStart = 0;
        for (int first = 0; first < styles.Length;)
        {
            if (boundaries[first] == boundaries[first + 1]) { first++; continue; }
            var style = styles[first].Style;
            int end = first + 1;
            while (end < styles.Length && (boundaries[end] == boundaries[end + 1] || styles[end].Style.Typography == style.Typography)) end++;
            var run = ShapeRun(text[boundaries[first]..boundaries[end]], style, boundaries[first], drawUnitStart, cursor);
            shapeRuns.Add(run);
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
            cursor += shaped.Width + run.Options.LetterSpacingPx;
            drawUnitStart += shaped.DrawUnits.Length;
            first = end;
        }
        return new(shapeRuns.ToImmutable(), runs.ToImmutable(), ink, decorated, capture);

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
            var pixels = rect;
            float reach = (float)CaptureDecorationExtent(resolution.Style.Unsung);
            if (!float.IsFinite(reach))
                throw new PreparedFrameException("UnsupportedNativeStyleValues", "字幕装饰的实际绘制范围超出后端精度。");
            pixels.Inflate(reach, reach);
            capture = runs.Count == 0 ? pixels : SKRect.Union(capture, pixels);
            float extent = LayoutDecorationExtent(resolution.Style);
            rect.Inflate(extent, extent);
            decorated = runs.Count == 0 ? rect : SKRect.Union(decorated, rect);
            runs.Add(new(run, resolution, indices));
        }
    }
}
