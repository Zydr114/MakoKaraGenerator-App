using System.Globalization;
using System.Text;

namespace MakoKaraGenerator.Core.Lyrics.Export;

/// <summary>
/// 导出 RhythmicaLyrics「春日向けテキスト」（春日向注音，单注音）格式。
/// </summary>
/// <remarks>
/// <para>
/// 标准写法：<c>[mm:ss:cc]正文{汉字|[mm:ss:cc]假名[mm:ss:cc]假名}[mm:ss:cc]</c>。
/// 带注音的块不额外在 <c>{</c> 前重复时间标签，读音侧首个时间标签同时表示该元素的起始时刻，
/// 行尾及停顿处写出显式收尾时间标签。
/// </para>
/// </remarks>
public sealed class KasugaRubyExporter : ILyricsExporter
{
    private const long MaximumKasugaTimeUs = 5_999_990_000L;

    /// <summary>导出器标识。</summary>
    public const string IdValue = "kasuga";

    /// <inheritdoc/>
    public string Id => IdValue;

    /// <inheritdoc/>
    public string DisplayName => "春日向注音（Kasuga）";

    /// <inheritdoc/>
    public LyricsExportPlan Plan(LyricsDocument document, LyricsExportOptions options)
    {
        ArgumentNullException.ThrowIfNull(document);
        ArgumentNullException.ThrowIfNull(options);

        LrcExportShared.Inspection inspection = LrcExportShared.Inspect(document, options);
        List<LyricsExportLoss> losses = [];

        if (LrcExportShared.DescribeStateLoss(inspection.StatefulItemCount) is { } stateLoss)
            losses.Add(stateLoss);

        int rounded = 0;
        int outOfRange = 0;
        int partialRubyTimes = 0;

        foreach (LyricLine line in document.Lines)
        {
            if (line.Time is not { IsValid: true } lineTime)
                continue;

            bool useTokens = !line.Tokens.IsEmpty && TokensCoverLineText(line) && line.Tokens.Any(t => t.Time is { IsValid: true });
            if (!useTokens)
            {
                CountTime(lineTime.StartUs, ref rounded, ref outOfRange);
                CountTime(lineTime.EndUs, ref rounded, ref outOfRange);
                continue;
            }

            long? openEnd = null;
            foreach (LyricToken token in line.Tokens)
            {
                RubyAnnotation? ruby = line.RubyAnnotations.FirstOrDefault(item => item.BaseTokenId == token.Id);
                if (token.Time is { IsValid: true } tokenTime)
                {
                    if (openEnd is { } prevEnd && prevEnd < tokenTime.StartUs)
                        CountTime(prevEnd, ref rounded, ref outOfRange);

                    if (ruby is null)
                    {
                        CountTime(tokenTime.StartUs, ref rounded, ref outOfRange);
                    }
                    else
                    {
                        RubyTextSegment[] segments = [.. ruby.EffectiveSegments];
                        int timedCount = segments.Count(seg => seg.Time is { IsValid: true });
                        if (timedCount == segments.Length && timedCount > 0)
                        {
                            foreach (RubyTextSegment seg in segments)
                                CountTime(seg.Time!.Value.StartUs, ref rounded, ref outOfRange);
                        }
                        else
                        {
                            CountTime(tokenTime.StartUs, ref rounded, ref outOfRange);
                            if (timedCount > 0)
                                partialRubyTimes += timedCount;
                        }
                    }

                    openEnd = tokenTime.EndUs;
                }
                else if (openEnd is { } prevEnd)
                {
                    CountTime(prevEnd, ref rounded, ref outOfRange);
                    openEnd = null;
                }
            }

            if (openEnd is { } finalEnd)
                CountTime(finalEnd, ref rounded, ref outOfRange);
        }

        if (rounded > 0)
            losses.Add(new("百分秒时间精度", rounded, "春日向时间标签精确到百分秒 [mm:ss:cc]，非 10 毫秒整数倍时间会四舍五入。"));
        if (outOfRange > 0)
            losses.Add(new("时间范围", outOfRange, "春日向时间标签最大为 [99:59:99]，越界时间会限制到该范围。"));
        if (partialRubyTimes > 0)
            losses.Add(new("部分注音片段时间", partialRubyTimes, "同一注音组内仅部分片段计时时，按整组正文起点写出单个时间标签。"));

        return new LyricsExportPlan(losses, inspection.ExportableLineCount, inspection.SkippedLineCount, inspection.Issues);
    }

    /// <inheritdoc/>
    public LyricsExportReport Export(LyricsDocument document, Stream output, LyricsExportOptions options)
    {
        ArgumentNullException.ThrowIfNull(document);
        ArgumentNullException.ThrowIfNull(output);
        ArgumentNullException.ThrowIfNull(options);

        LyricsExportPlan plan = Plan(document, options);
        using StreamWriter writer = new(output, new UTF8Encoding(options.WriteByteOrderMark), leaveOpen: true)
        {
            NewLine = options.NewLine,
        };

        int exported = 0;
        int skipped = 0;
        int rounded = 0;
        int writtenRubySegments = 0;
        int droppedRubySegmentTimes = 0;

        foreach (LyricLine line in document.Lines)
        {
            if (line.Time is not { IsValid: true } lineTime)
            {
                skipped++;
                continue;
            }

            bool useTokens = !line.Tokens.IsEmpty && TokensCoverLineText(line) && line.Tokens.Any(t => t.Time is { IsValid: true });
            if (!useTokens)
            {
                WriteTag(writer, lineTime.StartUs, ref rounded);
                if (!line.Tokens.IsEmpty && TokensCoverLineText(line))
                {
                    foreach (LyricToken token in line.Tokens)
                    {
                        RubyAnnotation? ruby = line.RubyAnnotations.FirstOrDefault(item => item.BaseTokenId == token.Id);
                        if (ruby is null)
                        {
                            writer.Write(token.Text);
                        }
                        else
                        {
                            writer.Write('{');
                            writer.Write(token.Text);
                            writer.Write('|');
                            foreach (RubyTextSegment seg in ruby.EffectiveSegments)
                            {
                                writer.Write(seg.Text);
                                writtenRubySegments++;
                                if (seg.Time is { IsValid: true }) droppedRubySegmentTimes++;
                            }
                            writer.Write('}');
                        }
                    }
                }
                else
                {
                    writer.Write(line.Text);
                }

                WriteTag(writer, lineTime.EndUs, ref rounded);
                writer.WriteLine();
                exported++;
                continue;
            }

            long? openEnd = null;
            foreach (LyricToken token in line.Tokens)
            {
                RubyAnnotation? ruby = line.RubyAnnotations.FirstOrDefault(item => item.BaseTokenId == token.Id);
                if (token.Time is { IsValid: true } tokenTime)
                {
                    if (openEnd is { } prevEnd && prevEnd < tokenTime.StartUs)
                        WriteTag(writer, prevEnd, ref rounded);

                    if (ruby is null)
                    {
                        WriteTag(writer, tokenTime.StartUs, ref rounded);
                        writer.Write(token.Text);
                    }
                    else
                    {
                        RubyTextSegment[] segments = [.. ruby.EffectiveSegments];
                        bool allTimed = segments.Length > 0 && segments.All(seg => seg.Time is { IsValid: true });

                        writer.Write('{');
                        writer.Write(token.Text);
                        writer.Write('|');

                        if (allTimed)
                        {
                            foreach (RubyTextSegment seg in segments)
                            {
                                WriteTag(writer, seg.Time!.Value.StartUs, ref rounded);
                                writer.Write(seg.Text);
                                writtenRubySegments++;
                            }
                        }
                        else
                        {
                            WriteTag(writer, tokenTime.StartUs, ref rounded);
                            foreach (RubyTextSegment seg in segments)
                            {
                                writer.Write(seg.Text);
                                writtenRubySegments++;
                                if (seg.Time is { IsValid: true }) droppedRubySegmentTimes++;
                            }
                        }

                        writer.Write('}');
                    }

                    openEnd = tokenTime.EndUs;
                }
                else
                {
                    if (openEnd is { } prevEnd)
                    {
                        WriteTag(writer, prevEnd, ref rounded);
                        openEnd = null;
                    }

                    if (ruby is null)
                    {
                        writer.Write(token.Text);
                    }
                    else
                    {
                        writer.Write('{');
                        writer.Write(token.Text);
                        writer.Write('|');
                        foreach (RubyTextSegment seg in ruby.EffectiveSegments)
                        {
                            writer.Write(seg.Text);
                            writtenRubySegments++;
                            if (seg.Time is { IsValid: true }) droppedRubySegmentTimes++;
                        }
                        writer.Write('}');
                    }
                }
            }

            if (openEnd is { } finalEnd)
                WriteTag(writer, finalEnd, ref rounded);

            writer.WriteLine();
            exported++;
        }

        writer.Flush();
        return new LyricsExportReport
        {
            ExporterId = Id,
            ExporterName = DisplayName,
            SourceLineCount = document.Lines.Length,
            ExportedLineCount = exported,
            SkippedLineCount = skipped,
            DroppedTokenTimeCount = 0,
            RoundedTimeCount = rounded,
            WrittenByteCount = output.CanSeek ? output.Position : 0L,
            MetadataCount = 0,
            WrittenRubySegmentCount = writtenRubySegments,
            SkippedRubySegmentCount = 0,
            DroppedRubySegmentTimeCount = droppedRubySegmentTimes,
            Plan = plan,
        };
    }

    private static void WriteTag(StreamWriter writer, long timeUs, ref int rounded)
    {
        if (timeUs % 10_000 != 0) rounded++;
        writer.Write('[');
        writer.Write(Format(timeUs));
        writer.Write(']');
    }

    private static void CountTime(long timeUs, ref int rounded, ref int outOfRange)
    {
        if (timeUs % 10_000 != 0) rounded++;
        if (timeUs < 0 || timeUs > MaximumKasugaTimeUs) outOfRange++;
    }

    private static bool TokensCoverLineText(LyricLine line) =>
        string.Equals(string.Concat(line.Tokens.Select(token => token.Text)), line.Text, StringComparison.Ordinal);

    private static string Format(long timeUs)
    {
        long centiseconds = (Math.Clamp(timeUs, 0L, MaximumKasugaTimeUs) + 5_000L) / 10_000L;
        long minutes = centiseconds / 6000;
        long seconds = centiseconds / 100 % 60;
        long fraction = centiseconds % 100;
        return string.Create(CultureInfo.InvariantCulture, $"{minutes:00}:{seconds:00}:{fraction:00}");
    }
}
