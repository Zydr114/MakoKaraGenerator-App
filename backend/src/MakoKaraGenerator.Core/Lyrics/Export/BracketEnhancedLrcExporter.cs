using System.Text;

namespace MakoKaraGenerator.Core.Lyrics.Export;

/// <summary>Exports enhanced LRC with square bracket word-boundary tags.</summary>
public sealed class BracketEnhancedLrcExporter : ILyricsExporter
{
    /// <inheritdoc/>
    public string Id => "lrc.enhanced.bracket";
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
            { NewLine = options.NewLine };
        int metadata = LrcExportShared.WriteMetadata(writer, options);
        int exported = 0, skipped = 0, rounded = 0, writtenTimes = 0;
        foreach (LyricLine line in document.Lines)
        {
            if (line.Time is not { IsValid: true } lineTime) { skipped++; continue; }
            writer.Write('['); writer.Write(LrcExportShared.FormatTimestamp(lineTime.StartUs, options)); writer.Write(']');
            if (line.Tokens.IsEmpty || !TokensCoverLineText(line)) writer.Write(line.Text);
            else foreach (LyricToken token in line.Tokens)
            {
                if (token.Time is { IsValid: true } time)
                {
                    writer.Write('['); writer.Write(LrcExportShared.FormatTimestamp(time.StartUs, options)); writer.Write(']');
                    writtenTimes++;
                    if (LrcExportShared.NeedsRounding(time.StartUs, options)) rounded++;
                }
                writer.Write(token.Text);
            }
            writer.WriteLine(); exported++;
            if (LrcExportShared.NeedsRounding(lineTime.StartUs, options)) rounded++;
        }
        writer.Flush();
        return new LyricsExportReport { ExporterId = Id, ExporterName = DisplayName, SourceLineCount = document.Lines.Length,
            ExportedLineCount = exported, SkippedLineCount = skipped, DroppedTokenTimeCount = 0, RoundedTimeCount = rounded,
            WrittenByteCount = output.CanSeek ? output.Position : 0, MetadataCount = metadata, Plan = plan };
    }

    private static bool TokensCoverLineText(LyricLine line) =>
        string.Equals(string.Concat(line.Tokens.Select(token => token.Text)), line.Text, StringComparison.Ordinal);
}
