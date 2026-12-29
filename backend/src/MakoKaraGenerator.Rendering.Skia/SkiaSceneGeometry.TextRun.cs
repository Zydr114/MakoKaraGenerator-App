using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaSceneGeometry
{
    // 相同字形参数的一次整形。歌词正文通常占整行，富文本在字号等参数变化时增加区间。
    // 源文本、绘制单元与基线上的位置各有独立坐标，字段、Token 和片段都不能当成字形下标。
    internal readonly record struct TextRun(ShapedLine Shaped, TextLayoutOptions Options,
        int Utf16Start, int DrawUnitStart, float OffsetX)
    {
        internal ImmutableArray<DrawUnitPartition> Partition(IReadOnlyList<TextSpan> spans)
            => GlyphPartitioner.Partition(Shaped, spans);

        internal TextSpan SourceRange(int localDrawUnit)
        {
            var unit = Shaped.DrawUnits[localDrawUnit];
            return new(Utf16Start + unit.Utf16Start, unit.Utf16Length);
        }
    }

    // 文字效果、整行捕获、绘制共享同一行坐标。混排时保留每个不可拆字簇的真实字体参数。
    internal sealed record LineLayout(TextRun Run, ImmutableArray<RubyLayout> Ruby, RubySpacingStatus SpacingStatus)
    {
        internal InlineRow? InlineRuns { get; init; }
        internal bool HasMixedFonts => !UnitOptions.IsDefault;
        internal ImmutableArray<TextLayoutOptions> UnitOptions { get; init; }
        internal ShapedLine Shaped => Run.Shaped;
        internal TextLayoutOptions OptionsAt(int drawUnitIndex)
            => UnitOptions.IsDefault ? Run.Options : UnitOptions[drawUnitIndex];

        internal static LineLayout Compose(ImmutableArray<TextRun> runs, bool includeTrailingTracking = false)
        {
            if (runs.Length == 1) return new(runs[0], [], RubySpacingStatus.Unchanged);
            var elements = new List<ShapedTextElement>();
            var units = ImmutableArray.CreateBuilder<ShapedDrawUnit>();
            var options = ImmutableArray.CreateBuilder<TextLayoutOptions>();
            TextInkBounds? ink = null;
            for (int i = 0; i < runs.Length; i++)
            {
                var run = runs[i];
                // 相邻区间的起点已由排版器计入字距，不能按文本长度二次分配。
                foreach (var element in run.Shaped.Elements)
                    elements.Add(element with { Utf16Start = run.Utf16Start + element.Utf16Start, X = run.OffsetX + element.X });
                foreach (var unit in run.Shaped.DrawUnits)
                {
                    units.Add(unit with
                    {
                        Utf16Start = run.Utf16Start + unit.Utf16Start, X = run.OffsetX + unit.X,
                        Glyphs = [.. unit.Glyphs.Select(glyph => glyph with
                        {
                            X = run.OffsetX + glyph.X,
                            InkBounds = glyph.InkBounds is { } bounds ? Offset(bounds, run.OffsetX) : null,
                        })],
                    });
                    options.Add(run.Options);
                }
                // 歌词的字位与同一整形区间内一致，前一个字簇的 Advance 包含与后继字簇的字距。
                // 区间起点已计入这段距离，只改度量，不要再次平移；字幕片段保留原有度量。
                if (includeTrailingTracking && i + 1 < runs.Length && run.Options.LetterSpacingPx != 0
                    && !run.Shaped.DrawUnits.IsEmpty && run.Shaped.Elements.Count != 0)
                {
                    float spacing = run.Options.LetterSpacingPx;
                    units[^1] = units[^1] with { Advance = units[^1].Advance + spacing };
                    elements[^1] = elements[^1] with { Advance = elements[^1].Advance + spacing };
                }
                if (run.Shaped.InkBounds is not { } local) continue;
                var box = Offset(local, run.OffsetX);
                ink = ink is { } previous ? new(Math.Min(previous.Left, box.Left), Math.Min(previous.Top, box.Top),
                    Math.Max(previous.Right, box.Right), Math.Max(previous.Bottom, box.Bottom)) : box;
            }
            var shaped = new ShapedLine(string.Concat(runs.Select(run => run.Shaped.Text)), elements,
                runs[^1].OffsetX + runs[^1].Shaped.Width, runs.All(run => run.Shaped.MappingIsExact),
                runs.Sum(run => run.Shaped.MissingGlyphCount), ink, units.ToImmutable());
            return new(new(shaped, runs[0].Options, 0, 0, 0), [], RubySpacingStatus.Unchanged) { UnitOptions = options.ToImmutable() };

            static TextInkBounds Offset(TextInkBounds box, float x)
                => box with { Left = box.Left + x, Right = box.Right + x };
        }
    }

    // 行的内联排版只在此选择，几何、绘制与捕获均读取同一份整形结果。
    internal LineLayout GetLineLayout(SceneLineSample scene, LyricStyle style)
    {
        if (scene.RichText is { } text) return GetRichTextLayout(text);
        if (scene.Content.Lyric is { } lyric) return GetLineLayout(lyric, style);
        return new(ShapeRun(scene.Content.Text, style), [], RubySpacingStatus.Unchanged);
    }

    private TextRun ShapeRun(string text, LyricStyle style, int utf16Start = 0, int drawUnitStart = 0, float offsetX = 0)
    {
        var options = LayoutOptionsFor(style);
        return new(GetLayout(text, options), options, utf16Start, drawUnitStart, offsetX);
    }
}
