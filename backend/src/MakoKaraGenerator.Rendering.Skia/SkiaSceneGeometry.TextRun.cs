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

    private TextRun ShapeRun(string text, LyricStyle style, int utf16Start = 0, int drawUnitStart = 0, float offsetX = 0)
    {
        var options = LayoutOptionsFor(style);
        return new(GetLayout(text, options), options, utf16Start, drawUnitStart, offsetX);
    }
}
