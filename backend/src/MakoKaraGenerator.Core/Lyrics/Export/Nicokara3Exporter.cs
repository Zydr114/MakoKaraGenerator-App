using System.Globalization;
using System.Text;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Core.Lyrics.Export;

/// <summary>
/// 导出 NicoKaraMaker 3 / RhythmicaLyrics「タイムタグ規格ルビ拡張規格」（.lrc）。
/// </summary>
/// <remarks>
/// <para>
/// 正文写出 <c>[mm:ss:cc]</c> 逐字时间边界、停顿收尾与行尾收尾标签（不重复写双行首标签），
/// 并在文件末尾集中写出连续编号的 <c>@Ruby1=亲文字,读音,[开始],[结束]</c> 定义；
/// 读音首段从亲文字起点开始时不写冗余 <c>[00:00:00]</c>，后续片段按相对偏移写入。
/// </para>
/// </remarks>
public sealed class Nicokara3Exporter : ILyricsExporter
{
    private const long MaximumN3TimeUs = 5_999_990_000L;

    /// <summary>导出器标识。</summary>
    public const string IdValue = "nicokara3";

    /// <inheritdoc/>
    public string Id => IdValue;

    /// <inheritdoc/>
    public string DisplayName => "NicoKaraMaker 3（逐字时间与 @Ruby）";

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
        int unsupportedRubyTimes = 0;

        foreach (LyricLine line in document.Lines)
        {
            if (line.Time is not { IsValid: true } lineTime)
                continue;

            bool useTokens = !line.Tokens.IsEmpty && TokensCoverLineText(line) && line.Tokens.Any(t => t.Time is { IsValid: true });
            if (!useTokens)
            {
                CountTime(lineTime.StartUs, ref rounded, ref outOfRange);
                CountTime(lineTime.EndUs, ref rounded, ref outOfRange);
            }
            else
            {
                long? openEnd = null;
                foreach (LyricToken token in line.Tokens)
                {
                    if (token.Time is { IsValid: true } tokenTime)
                    {
                        if (openEnd is { } prevEnd && prevEnd < tokenTime.StartUs)
                            CountTime(prevEnd, ref rounded, ref outOfRange);
                        CountTime(tokenTime.StartUs, ref rounded, ref outOfRange);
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

            foreach (RubyAnnotation ruby in line.RubyAnnotations)
            {
                RubyTextSegment[] segments = [.. ruby.EffectiveSegments];
                LyricToken? token = line.Tokens.FirstOrDefault(item => item.Id == ruby.BaseTokenId);
                int timedCount = segments.Count(seg => seg.Time is { IsValid: true });
                bool allTimed = segments.Length > 0 && timedCount == segments.Length;
                bool withinParent = token?.Time is { IsValid: true } parent
                    && segments.All(seg => seg.Time is { IsValid: true } child
                        && child.StartUs >= parent.StartUs && child.EndUs <= parent.EndUs);

                if (timedCount > 0 && (!allTimed || !withinParent))
                {
                    unsupportedRubyTimes += timedCount;
                }
                else if (allTimed && token?.Time is { IsValid: true } p)
                {
                    foreach (RubyTextSegment seg in segments)
                    {
                        long rel = seg.Time!.Value.StartUs - p.StartUs;
                        if (rel > 0) CountTime(rel, ref rounded, ref outOfRange);
                    }
                }
            }
        }

        if (rounded > 0)
            losses.Add(new("百分秒时间精度", rounded, "N3 时间标签精确到百分秒 [mm:ss:cc]，非 10 毫秒整数倍时间会四舍五入。"));
        if (outOfRange > 0)
            losses.Add(new("N3时间范围", outOfRange, "N3 时间标签最大为 [99:59:99]，越界时间会限制到该范围。"));
        if (unsupportedRubyTimes > 0)
            losses.Add(new("rubySegmentTimes", unsupportedRubyTimes, "N3 读音内部相对时间仅能表达完整且位于正文元素时间范围内的计时片段。"));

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

        int metadataCount = WriteAtMetadata(writer, options);
        int exported = 0;
        int skipped = 0;
        int rounded = 0;
        int rubyNumber = 0;
        int writtenRubySegments = 0;
        int droppedRubySegmentTimes = 0;
        List<string> rubyRows = [];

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
                writer.Write(line.Text);
                WriteTag(writer, lineTime.EndUs, ref rounded);
                writer.WriteLine();
                CollectLineRubies(line, lineTime, rubyRows, ref rubyNumber, ref writtenRubySegments, ref droppedRubySegmentTimes, ref rounded);
                exported++;
                continue;
            }

            long? openEnd = null;
            foreach (LyricToken token in line.Tokens)
            {
                if (token.Time is { IsValid: true } tokenTime)
                {
                    if (openEnd is { } prevEnd && prevEnd < tokenTime.StartUs)
                        WriteTag(writer, prevEnd, ref rounded);
                    WriteTag(writer, tokenTime.StartUs, ref rounded);
                    writer.Write(token.Text);
                    openEnd = tokenTime.EndUs;
                }
                else
                {
                    if (openEnd is { } prevEnd)
                    {
                        WriteTag(writer, prevEnd, ref rounded);
                        openEnd = null;
                    }
                    writer.Write(token.Text);
                }

                RubyAnnotation? ruby = line.RubyAnnotations.FirstOrDefault(item => item.BaseTokenId == token.Id);
                if (ruby is not null)
                    AppendRubyRow(ruby, token, lineTime, rubyRows, ref rubyNumber, ref writtenRubySegments, ref droppedRubySegmentTimes, ref rounded);
            }

            if (openEnd is { } finalEnd)
                WriteTag(writer, finalEnd, ref rounded);

            writer.WriteLine();
            exported++;
        }

        if (rubyRows.Count > 0)
        {
            writer.WriteLine();
            foreach (string rubyRow in rubyRows)
                writer.WriteLine(rubyRow);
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
            MetadataCount = metadataCount,
            WrittenRubySegmentCount = writtenRubySegments,
            SkippedRubySegmentCount = 0,
            DroppedRubySegmentTimeCount = droppedRubySegmentTimes,
            Plan = plan,
        };
    }

    private static void CollectLineRubies(
        LyricLine line,
        TimeRange lineTime,
        List<string> rubyRows,
        ref int rubyNumber,
        ref int writtenRubySegments,
        ref int droppedRubySegmentTimes,
        ref int rounded)
    {
        foreach (LyricToken token in line.Tokens)
        {
            RubyAnnotation? ruby = line.RubyAnnotations.FirstOrDefault(item => item.BaseTokenId == token.Id);
            if (ruby is not null)
                AppendRubyRow(ruby, token, lineTime, rubyRows, ref rubyNumber, ref writtenRubySegments, ref droppedRubySegmentTimes, ref rounded);
        }
    }

    private static void AppendRubyRow(
        RubyAnnotation ruby,
        LyricToken token,
        TimeRange lineTime,
        List<string> rubyRows,
        ref int rubyNumber,
        ref int writtenRubySegments,
        ref int droppedRubySegmentTimes,
        ref int rounded)
    {
        long start = token.Time is { IsValid: true } tokenTime ? tokenTime.StartUs : lineTime.StartUs;
        long end = token.Time is { IsValid: true } tokenEnd ? tokenEnd.EndUs : lineTime.EndUs;
        RubyTextSegment[] segments = [.. ruby.EffectiveSegments];

        bool canWriteRelativeTimes = token.Time is { IsValid: true } parent
            && segments.Length > 0
            && segments.All(seg => seg.Time is { IsValid: true } child
                && child.StartUs >= parent.StartUs
                && child.EndUs <= parent.EndUs);

        StringBuilder readingBuilder = new();
        for (int i = 0; i < segments.Length; i++)
        {
            RubyTextSegment segment = segments[i];
            writtenRubySegments++;

            if (canWriteRelativeTimes)
            {
                long relative = Math.Max(0L, segment.Time!.Value.StartUs - start);
                // 按 SHINTA 规格：首段恰好从亲文字起点开始时不写冗余的 [00:00:00]
                if (i > 0 || relative > 0)
                {
                    if (relative % 10_000 != 0) rounded++;
                    readingBuilder.Append('[').Append(Format(relative)).Append(']');
                }
            }
            else if (segment.Time is { IsValid: true })
            {
                droppedRubySegmentTimes++;
            }

            readingBuilder.Append(EscapeComma(segment.Text));
        }

        if (canWriteRelativeTimes && segments.Length > 0)
        {
            long lastEndUs = segments[^1].Time!.Value.EndUs;
            if (lastEndUs < end)
            {
                long relEnd = Math.Max(0L, lastEndUs - start);
                if (relEnd % 10_000 != 0) rounded++;
                readingBuilder.Append('[').Append(Format(relEnd)).Append(']');
            }
        }

        rubyRows.Add($"@Ruby{++rubyNumber}={EscapeComma(token.Text)},{readingBuilder},[{Format(start)}],[{Format(end)}]");
    }

    private static int WriteAtMetadata(StreamWriter writer, LyricsExportOptions options)
    {
        int count = 0;
        count += WriteAt(writer, "Title", options.Title);
        count += WriteAt(writer, "Artist", options.Artist);
        count += WriteAt(writer, "Album", options.Album);
        return count;

        static int WriteAt(StreamWriter w, string key, string? value)
        {
            if (string.IsNullOrWhiteSpace(value)) return 0;
            w.Write('@');
            w.Write(key);
            w.Write('=');
            w.WriteLine(value);
            return 1;
        }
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
        if (timeUs < 0 || timeUs > MaximumN3TimeUs) outOfRange++;
    }

    private static string EscapeComma(string value) =>
        value.Replace(",", "&#44;", StringComparison.Ordinal);

    private static bool TokensCoverLineText(LyricLine line) =>
        string.Equals(string.Concat(line.Tokens.Select(token => token.Text)), line.Text, StringComparison.Ordinal);

    private static string Format(long timeUs)
    {
        long centiseconds = (Math.Clamp(timeUs, 0L, MaximumN3TimeUs) + 5_000L) / 10_000L;
        long minutes = centiseconds / 6000;
        long seconds = centiseconds / 100 % 60;
        long fraction = centiseconds % 100;
        return string.Create(CultureInfo.InvariantCulture, $"{minutes:00}:{seconds:00}:{fraction:00}");
    }
}
