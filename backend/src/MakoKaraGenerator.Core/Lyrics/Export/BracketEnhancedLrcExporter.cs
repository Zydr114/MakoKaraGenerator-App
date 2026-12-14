using System.Text;

namespace MakoKaraGenerator.Core.Lyrics.Export;

/// <summary>Exports enhanced LRC with square bracket word-boundary tags.</summary>
public sealed class BracketEnhancedLrcExporter : ILyricsExporter
{
    /// <summary>导出器标识。</summary>
    public const string IdValue = "lrc.enhanced.bracket";

    /// <inheritdoc/>
    public string Id => IdValue;

    /// <inheritdoc/>
    public string DisplayName => "增强 LRC（方括号逐字时间）";

    /// <inheritdoc/>
    public LyricsExportPlan Plan(LyricsDocument document, LyricsExportOptions options)
    {
        LyricsExportPlan basic = new EnhancedLrcExporter().Plan(document, options);
        List<LyricsExportLoss> losses = [.. basic.Losses];
        int rubyCount = document.Lines.Sum(line => line.RubyAnnotations.Length);
        if (rubyCount > 0) losses.Add(new("注音", rubyCount, "方括号增强 LRC 不保存注音。"));
        return new(losses, basic.ExportableLineCount, basic.SkippedLineCount, basic.Issues);
    }

    /// <inheritdoc/>
    public LyricsExportReport Export(LyricsDocument document, Stream output, LyricsExportOptions options)
    {
        LyricsExportPlan plan = Plan(document, options);
        using StreamWriter writer = new(output, new UTF8Encoding(options.WriteByteOrderMark), leaveOpen: true)
        {
            NewLine = options.NewLine,
        };
        int metadata = LrcExportShared.WriteMetadata(writer, options);
        int exported = 0, skipped = 0, rounded = 0;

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
                WriteTag(writer, lineTime.StartUs, options, ref rounded);
                writer.Write(line.Text);
                WriteTag(writer, lineTime.EndUs, options, ref rounded);
                writer.WriteLine();
                exported++;
                continue;
            }

            long? openEnd = null;
            foreach (LyricToken token in line.Tokens)
            {
                if (token.Time is { IsValid: true } time)
                {
                    if (openEnd is { } prevEnd && prevEnd < time.StartUs)
                        WriteTag(writer, prevEnd, options, ref rounded);
                    WriteTag(writer, time.StartUs, options, ref rounded);
                    writer.Write(token.Text);
                    openEnd = time.EndUs;
                }
                else
                {
                    if (openEnd is { } prevEnd)
                    {
                        WriteTag(writer, prevEnd, options, ref rounded);
                        openEnd = null;
                    }
                    writer.Write(token.Text);
                }
            }

            if (openEnd is { } finalEnd)
                WriteTag(writer, finalEnd, options, ref rounded);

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
            MetadataCount = metadata,
            Plan = plan,
        };
    }

    private static void WriteTag(StreamWriter writer, long timeUs, LyricsExportOptions options, ref int rounded)
    {
        if (LrcExportShared.NeedsRounding(timeUs, options)) rounded++;
        writer.Write('[');
        writer.Write(LrcExportShared.FormatTimestamp(timeUs, options));
        writer.Write(']');
    }

    private static bool TokensCoverLineText(LyricLine line) =>
        string.Equals(string.Concat(line.Tokens.Select(token => token.Text)), line.Text, StringComparison.Ordinal);
}
