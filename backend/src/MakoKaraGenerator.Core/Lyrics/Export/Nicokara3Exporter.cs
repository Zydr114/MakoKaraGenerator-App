using System.Globalization;
using System.Text;

namespace MakoKaraGenerator.Core.Lyrics.Export;

/// <summary>Exports timed lyrics and ruby definitions in NicoKaraMaker 3 syntax.</summary>
public sealed class Nicokara3Exporter : ILyricsExporter
{
    private const long MaximumN3TimeUs = 5_999_990_000L;
    /// <inheritdoc/>
    public string Id => "nicokara3";
    /// <inheritdoc/>
    public string DisplayName => "NicoKaraMaker 3（逐字时间与 Ruby）";

    /// <inheritdoc/>
    public LyricsExportPlan Plan(LyricsDocument document, LyricsExportOptions options)
    {
        LyricsExportPlan basePlan = new BracketEnhancedLrcExporter().Plan(document, options);
        List<LyricsExportLoss> losses = [.. basePlan.Losses.Where(loss => loss.Feature != "注音")];
        int rounded = document.Lines.Sum(line => line.Tokens.Count(token => token.Time is { IsValid: true } time && time.StartUs % 10_000 != 0)
            + line.RubyAnnotations.Sum(ruby => ruby.EffectiveSegments.Count(segment => segment.Time is { IsValid: true } time
                && (time.StartUs % 10_000 != 0 || time.EndUs % 10_000 != 0))))
            + document.Lines.Count(line => line.Time is { IsValid: true } time && time.StartUs % 10_000 != 0);
        if (rounded > 0) losses.Add(new("百分秒时间精度", rounded, "N3 时间标签精确到百分秒。"));
        int outOfRange = document.Lines.Sum(line =>
            (line.Time is { IsValid: true } lineTime && lineTime.EndUs > MaximumN3TimeUs ? 1 : 0)
            + line.Tokens.Count(token => token.Time is { IsValid: true } tokenTime
                && (tokenTime.StartUs > MaximumN3TimeUs || tokenTime.EndUs > MaximumN3TimeUs))
            + line.RubyAnnotations.Sum(ruby => ruby.EffectiveSegments.Count(segment => segment.Time is { IsValid: true } segmentTime
                && (segmentTime.StartUs > MaximumN3TimeUs || segmentTime.EndUs > MaximumN3TimeUs))));
        if (outOfRange > 0) losses.Add(new("N3时间范围", outOfRange, "N3 时间标签最大为 [99:59:99]，越界时间会限制到该范围。"));
        int unsupportedRubyTimes = document.Lines.Sum(line => line.RubyAnnotations.Sum(ruby =>
        {
            RubyTextSegment[] segments = [.. ruby.EffectiveSegments];
            LyricToken? token = line.Tokens.FirstOrDefault(item => item.Id == ruby.BaseTokenId);
            bool allTimed = segments.All(segment => segment.Time is { IsValid: true });
            int timedCount = segments.Count(segment => segment.Time is { IsValid: true });
            bool outOfBase = token?.Time is { IsValid: true } parent
                && segments.Any(segment => segment.Time is { IsValid: true } child
                    && (child.StartUs < parent.StartUs || child.EndUs > parent.EndUs));
            return timedCount > 0 && (!allTimed || outOfBase) ? timedCount : 0;
        }));
        if (unsupportedRubyTimes > 0)
            losses.Add(new("rubySegmentTimes", unsupportedRubyTimes, "N3 读音内部时间仅能表达完整且位于正文 Token 时间范围内的计时片段。"));
        int tokenEndLosses = document.Lines.Sum(line => line.Tokens.Select((token, index) => (token, index))
            .Count(item => item.token.Time is { IsValid: true } time
                && (item.index + 1 < line.Tokens.Length
                    ? line.Tokens[item.index + 1].Time is not { IsValid: true } next || time.EndUs != next.StartUs
                    : false)));
        if (tokenEndLosses > 0)
            losses.Add(new("tokenEndTimes", tokenEndLosses, "N3 只能用下一个边界表示相邻正文时间；不连续区间的独立终点无法保留。"));
        return new(losses, basePlan.ExportableLineCount, basePlan.SkippedLineCount, basePlan.Issues);
    }

    /// <inheritdoc/>
    public LyricsExportReport Export(LyricsDocument document, Stream output, LyricsExportOptions options)
    {
        LyricsExportPlan plan = Plan(document, options);
        using StreamWriter writer = new(output, new UTF8Encoding(options.WriteByteOrderMark), leaveOpen: true)
            { NewLine = options.NewLine };
        int exported = 0, skipped = 0, rounded = 0, rubyNumber = 0;
        List<string> rubyRows = [];
        foreach (LyricLine line in document.Lines)
        {
            if (line.Time is not { IsValid: true }) { skipped++; continue; }
            writer.Write('['); writer.Write(Format(line.Time.Value.StartUs)); writer.Write(']');
            if (line.Tokens.IsEmpty || !TokensCoverLineText(line)) writer.Write(line.Text);
            else foreach (LyricToken token in line.Tokens)
            {
                if (token.Time is { IsValid: true } time)
                {
                    writer.Write('['); writer.Write(Format(time.StartUs)); writer.Write(']');
                    if (time.StartUs % 10_000 != 0) rounded++;
                }
                RubyAnnotation? ruby = line.RubyAnnotations.FirstOrDefault(item => item.BaseTokenId == token.Id);
                if (ruby is null) writer.Write(token.Text);
                else
                {
                    writer.Write(token.Text);
                    long start = token.Time?.StartUs ?? line.Time.Value.StartUs;
                    long end = token.Time?.EndUs ?? line.Time.Value.EndUs;
                    bool timedSegments = ruby.EffectiveSegments.All(segment => segment.Time is { IsValid: true });
                    StringBuilder readingBuilder = new();
                    foreach (RubyTextSegment segment in ruby.EffectiveSegments)
                    {
                        if (timedSegments)
                        {
                            long relative = Math.Max(0, segment.Time!.Value.StartUs - start);
                            readingBuilder.Append('[').Append(Format(relative)).Append(']');
                        }
                        readingBuilder.Append(segment.Text);
                    }
                    string reading = readingBuilder.ToString();
                    rubyRows.Add($"@Ruby{++rubyNumber}={EscapeComma(token.Text)},{EscapeComma(reading)},[{Format(start)}],[{Format(end)}]");
                    if (token.Time is { IsValid: true } tokenTime && tokenTime.StartUs % 10_000 != 0) rounded++;
                }
            }
            if (!line.Tokens.IsEmpty && line.Tokens[^1].Time is { IsValid: true } finalTokenTime)
            {
                writer.Write('['); writer.Write(Format(finalTokenTime.EndUs)); writer.Write(']');
                if (finalTokenTime.EndUs % 10_000 != 0) rounded++;
            }
            writer.WriteLine(); exported++;
            if (line.Time.Value.StartUs % 10_000 != 0) rounded++;
        }
        foreach (string rubyRow in rubyRows) writer.WriteLine(rubyRow);
        writer.Flush();
        return new LyricsExportReport { ExporterId = Id, ExporterName = DisplayName, SourceLineCount = document.Lines.Length,
            ExportedLineCount = exported, SkippedLineCount = skipped, DroppedTokenTimeCount = 0, RoundedTimeCount = rounded,
            WrittenByteCount = output.CanSeek ? output.Position : 0, MetadataCount = 0, Plan = plan };
    }

    private static string EscapeComma(string value) => value.Replace(",", "&#44;", StringComparison.Ordinal);

    private static bool TokensCoverLineText(LyricLine line) =>
        string.Equals(string.Concat(line.Tokens.Select(token => token.Text)), line.Text, StringComparison.Ordinal);

    private static string Format(long timeUs)
    {
        long centiseconds = (Math.Clamp(timeUs, 0, MaximumN3TimeUs) + 5_000) / 10_000;
        long minutes = centiseconds / 6000;
        long seconds = centiseconds / 100 % 60;
        long fraction = centiseconds % 100;
        return string.Create(CultureInfo.InvariantCulture, $"{minutes:00}:{seconds:00}:{fraction:00}");
    }
}
