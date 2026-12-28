using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Lyrics;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>已裁切的半开时段。规则暂时没有可用时段时保留工程内容并返回原因。</summary>
public sealed record TextBlockRange(long StartUs, long EndUs, string? Warning)
{
    /// <summary>指定合成时刻是否落在区间内。</summary>
    public bool IsVisible(long timeUs) => Warning is null && timeUs >= StartUs && timeUs < EndUs;
}

/// <summary>编辑预览、读取时段和成片渲染共用的文本块解析。</summary>
public static class TextBlockResolver
{
    private sealed record Boundaries(long? FirstVisible, long? FirstSung, long? LastSung);
    private static readonly ConditionalWeakTable<LyricBranch, ConditionalWeakTable<LyricPresentationDefinition, Boundaries>> Cache = new();

    private static Boundaries FindBoundaries(LyricBranch primary, LyricPresentationDefinition tree)
    {
        var times = primary.Lines.Where(line => line.Time is { IsValid: true }).Select(LeadInTiming.Occupancy).ToArray();
        long? first = times.Min(time => time?.StartUs);
        if (first is null) return new(null, null, null);
        var program = tree.FindProgram(primary.Id);
        long? visible = primary.TimingMode == LyricBranchTimingMode.None ? null : program is null ? primary.Lines.Where(line => line.Time is { IsValid: true }).Min(line => line.Time?.StartUs) :
            LyricDisplayScheduleBuilder.Build(primary, program, tree).Min(item => (long?)item.RevealTimeUs);
        return new(visible, first, times.Max(time => time?.EndUs));
    }

    /// <summary>先解析相对时间，再应用有符号偏移并裁切到成片范围，不猜测未确定的时长。</summary>
    public static TextBlockRange ResolveTime(TextBlockTiming timing, LyricsDocument lyrics,
        LyricPresentationDefinition tree, Composition composition)
    {
        ArgumentNullException.ThrowIfNull(timing);
        ArgumentNullException.ThrowIfNull(lyrics);
        ArgumentNullException.ThrowIfNull(tree);
        ArgumentNullException.ThrowIfNull(composition);
        long? start = 0, end = composition.OutputDurationUs;
        if (timing.Mode == TextBlockTimeMode.Custom)
        {
            start = timing.StartUs;
            end = timing.EndUs;
        }
        else if (timing.Mode != TextBlockTimeMode.FullDuration)
        {
            if (lyrics.PrimaryBranch is not { } primary)
                return new(0, 0, "缺少主歌词。可改用自定义区间。");
            var bounds = Cache.GetOrCreateValue(primary).GetValue(tree, key => FindBoundaries(primary, key));
            switch (timing.Mode)
            {
                case TextBlockTimeMode.BeforeFirstVisible:
                    end = bounds.FirstVisible;
                    break;
                case TextBlockTimeMode.BeforeFirstSung:
                    end = bounds.FirstSung;
                    break;
                case TextBlockTimeMode.AfterLastSung:
                    start = bounds.LastSung;
                    break;
                default:
                    throw new ArgumentOutOfRangeException(nameof(timing));
            }
            if (start is null || (end is null && timing.Mode != TextBlockTimeMode.AfterLastSung))
                return new(0, 0, "主歌词尚无可用时间。请先打轴或改用自定义区间。");
        }
        if (end is null)
            return new(0, 0, "成片时长未设置。请先设置输出时长或改用自定义区间。");

        long Clip(long value, long delta) => (long)Int128.Clamp((Int128)value + delta, 0, composition.OutputDurationUs ?? long.MaxValue);
        long from = Clip(start.Value, timing.StartOffsetUs);
        long to = Clip(end.Value, timing.EndOffsetUs);
        return to > from ? new(from, to, null)
            : new(from, from, "没有可用的显示时间。请调整偏移、歌词时间或显示模式。");
    }

    /// <summary>以字段标识代入文本，去掉空行和空片段，结果不写回工程。</summary>
    public static ImmutableArray<TextBlockRow> ResolveRows(SceneTextBlock block, ImmutableArray<SongField> fields)
    {
        ArgumentNullException.ThrowIfNull(block);
        var values = fields.ToDictionary(field => field.Id, field => field.Value, StringComparer.Ordinal);
        var rows = ImmutableArray.CreateBuilder<TextBlockRow>();
        foreach (var row in block.Rows)
        {
            bool hasFields = false, hasValue = false, hasText = false;
            var spans = ImmutableArray.CreateBuilder<TextBlockSpan>();
            foreach (var span in row.Spans)
            {
                string? text = span.Text;
                if (span.FieldId is { } key)
                {
                    hasFields = true;
                    text = values[key];
                    hasValue |= !string.IsNullOrWhiteSpace(text);
                }
                if (string.IsNullOrEmpty(text)) continue;
                hasText |= !string.IsNullOrWhiteSpace(text);
                spans.Add(span with { FieldId = null, Text = text });
            }
            if (hasText && (!row.HideWhenEmpty || !hasFields || hasValue))
                rows.Add(row with { Spans = spans.ToImmutable() });
        }
        return rows.ToImmutable();
    }
}
