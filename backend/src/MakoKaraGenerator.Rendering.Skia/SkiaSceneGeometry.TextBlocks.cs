using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using System.Text;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    internal sealed record BlockRun(ShapedLine Shaped, TextLayoutOptions Options, LyricStyle Style, float OffsetX);
    internal sealed record BlockRow(ImmutableArray<BlockRun> Runs, SKRect Ink, SKRect Decorated, float OriginX = 0, float BaselineY = 0);
    internal sealed record BlockLayout(ImmutableArray<BlockRow> Rows, double Fit, SKRect Bounds)
    {
        internal ImmutableArray<CanvasPoint> Corners(SceneMatrix world)
        {
            var transform = world * SceneMatrix.RotateScale(0, Fit);
            return [transform.Map(new(Bounds.Left, Bounds.Top)), transform.Map(new(Bounds.Right, Bounds.Top)),
                transform.Map(new(Bounds.Right, Bounds.Bottom)), transform.Map(new(Bounds.Left, Bounds.Bottom))];
        }
    }

    // 字体回退可能依赖当前引擎。仅在本几何实例里复用排版，快照失效后释放关联。
    private readonly ConditionalWeakTable<ScheduledTextBlock, BlockLayout> _blockLayouts = new();

    internal BlockLayout GetBlockLayout(ScheduledTextBlock item)
        => _blockLayouts.GetValue(item, ArrangeTextBlock);

    private BlockLayout ArrangeTextBlock(ScheduledTextBlock item)
    {
        var block = item.Content;
        var layout = block.Layout;
        var style = BlockStyle(LyricStyle.Default, block.StyleOverride);
        var rows = block.Rows.Select(row => ShapeTextRow(row, BlockStyle(style, row.StyleOverride))).ToArray();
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
        var bounds = SKRect.Empty;
        for (int i = 0; i < rows.Length; i++)
        {
            var row = rows[i];
            var box = row.Decorated;
            float x = (float)(padding + Align(innerWidth - box.Width, layout.CrossAlign)) - box.Left;
            float y = (float)cursor - box.Top;
            rows[i] = row with { OriginX = x, BaselineY = y };
            box.Offset(x, y);
            bounds = i == 0 ? box : SKRect.Union(bounds, box);
            cursor += box.Height + layout.GapPx + block.Rows[i].SpaceAfterPx;
        }
        return new([.. rows], fit, bounds);

        static double Align(double space, StackAlignment alignment) => alignment switch
        {
            StackAlignment.Start => 0,
            StackAlignment.End => space,
            _ => space / 2,
        };
    }

    private static LyricStyle BlockStyle(LyricStyle parent, LyricStyleOverride? overlay)
        => overlay is null ? parent : LyricStyleResolver.Resolve(parent, lineOverride: overlay).Style;

    private BlockRow ShapeTextRow(TextBlockRow row, LyricStyle style)
    {
        var runs = ImmutableArray.CreateBuilder<BlockRun>();
        SKRect ink = SKRect.Empty, decorated = SKRect.Empty;
        // 同样式相邻片段整形一次，保留连字和字距。不同字号的片段共享基线。
        var text = new StringBuilder();
        float cursor = 0;
        var current = style;
        foreach (var span in row.Spans)
        {
            var next = BlockStyle(style, span.StyleOverride);
            if (current != next) Flush();
            current = next;
            text.Append(span.Text);
        }
        Flush();
        return new(runs.ToImmutable(), ink, decorated);

        void Flush()
        {
            if (text.Length == 0) return;
            var options = LayoutOptionsFor(current);
            var shaped = GetLayout(text.ToString(), options);
            text.Clear();
            if (!string.IsNullOrWhiteSpace(shaped.Text))
            {
                var b = shaped.InkBounds ?? new(0, -current.FontSizePx * .85f, shaped.Width, current.FontSizePx * .15f);
                var rect = new SKRect(cursor + b.Left, b.Top, cursor + b.Right, b.Bottom);
                ink = runs.Count == 0 ? rect : SKRect.Union(ink, rect);
                float extent = LayoutDecorationExtent(current);
                rect.Inflate(extent, extent);
                decorated = runs.Count == 0 ? rect : SKRect.Union(decorated, rect);
                runs.Add(new(shaped, options, current, cursor));
            }
            cursor += shaped.Width + options.LetterSpacingPx;
        }
    }
}
