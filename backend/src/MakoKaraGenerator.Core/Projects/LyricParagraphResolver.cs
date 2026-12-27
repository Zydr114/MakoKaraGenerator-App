using MakoKaraGenerator.Core.Lyrics;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>按源成员的实际演唱空档划分段落，保留未定时行在源中的下标。</summary>
public static class LyricParagraphResolver
{
    /// <summary>目标行所在段落的半开源下标区间，供编辑试样与播放使用相同的槽位起点。</summary>
    public static (int Start, int EndExclusive) Range(IReadOnlyList<LyricLine> lines, int lineIndex, LyricParagraphSettings? paragraphs)
    {
        ArgumentNullException.ThrowIfNull(lines);
        ArgumentOutOfRangeException.ThrowIfNegative(lineIndex);
        ArgumentOutOfRangeException.ThrowIfGreaterThanOrEqual(lineIndex, lines.Count);
        Validate(paragraphs);
        if (paragraphs is null) return (0, lines.Count);

        PerformanceCursor cursor = new();
        int start = 0;
        for (int i = 0; i < lines.Count; i++)
        {
            if (!cursor.Visit(lines[i]).HasGap(paragraphs.GapThresholdUs)) continue;
            if (i > lineIndex) return (start, i);
            start = i;
        }
        return (start, lines.Count);
    }

    internal static void Validate(LyricParagraphSettings? paragraphs)
    {
        if (paragraphs is { IsValid: false })
            throw new ArgumentException("分段停唱阈值必须为正，段首提前量不能为负。", nameof(paragraphs));
    }

    // 前奏和分段共用同一条演唱时间轴。重叠行取最晚终点，跨未定时行不推测停唱。
    internal struct PerformanceCursor
    {
        private long? _latestEndUs;
        private bool _unknown;

        internal PerformancePoint Visit(LyricLine line)
        {
            var endUs = LeadInTiming.Occupancy(line)?.EndUs;
            var result = new PerformancePoint(LeadInTiming.Anchor(line), endUs, _latestEndUs, _unknown);
            if (endUs is { } end) _latestEndUs = Math.Max(_latestEndUs ?? 0, end);
            _unknown = endUs is null;
            return result;
        }
    }

    internal readonly record struct PerformancePoint(LeadInAnchor? Anchor, long? EndUs, long? PreviousEndUs, bool UnknownPrecedingTime)
    {
        internal bool HasGap(long thresholdUs) => !UnknownPrecedingTime && PreviousEndUs is { } end
            && Anchor is { } anchor && anchor.TimeUs >= end && anchor.TimeUs - end >= thresholdUs;
    }
}
