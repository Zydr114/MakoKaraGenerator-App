using System.Text;

namespace MakoKaraGenerator.Core.Lyrics.Export;

/// <summary>Exports static ruby using {base|reading} syntax and enhanced LRC boundaries.</summary>
public sealed class HarutaRubyExporter : ILyricsExporter
{
    /// <inheritdoc/>
    public string Id => "ruby.braces";
    /// <inheritdoc/>
    public string DisplayName => "花括号注音（含方括号时间）";

    /// <inheritdoc/>
    public LyricsExportPlan Plan(LyricsDocument document, LyricsExportOptions options)
    {
        LyricsExportPlan basePlan = new BracketEnhancedLrcExporter().Plan(document, options);
        List<LyricsExportLoss> losses = [.. basePlan.Losses.Where(loss => loss.Feature != "注音")];
        int timed = document.Lines.Sum(line => line.RubyAnnotations.Sum(ruby => ruby.EffectiveSegments.Count(segment => segment.Time is not null)));
        if (timed > 0) losses.Add(new("注音时间", timed, "花括号注音语法不保存 Ruby 片段时间，仅输出注音文本。"));
        return new(losses, basePlan.ExportableLineCount, basePlan.SkippedLineCount, basePlan.Issues);
    }

    /// <inheritdoc/>
    public LyricsExportReport Export(LyricsDocument document, Stream output, LyricsExportOptions options)
    {
        LyricsExportPlan plan = Plan(document, options);
        using StreamWriter writer = new(output, new UTF8Encoding(options.WriteByteOrderMark), leaveOpen: true)
            { NewLine = options.NewLine };
        int metadata = LrcExportShared.WriteMetadata(writer, options), exported = 0, skipped = 0, rounded = 0;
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
                    if (LrcExportShared.NeedsRounding(time.StartUs, options)) rounded++;
                }
                RubyAnnotation? ruby = line.RubyAnnotations.FirstOrDefault(item => item.BaseTokenId == token.Id);
                if (ruby is null) writer.Write(token.Text);
                else
                {
                    writer.Write('{'); writer.Write(token.Text); writer.Write('|');
                    foreach (RubyTextSegment segment in ruby.EffectiveSegments) writer.Write(segment.Text);
                    writer.Write('}');
                }
            }
            if (!line.Tokens.IsEmpty && line.Tokens[^1].Time is { IsValid: true } finalTokenTime)
            {
                writer.Write('['); writer.Write(LrcExportShared.FormatTimestamp(finalTokenTime.EndUs, options)); writer.Write(']');
                if (LrcExportShared.NeedsRounding(finalTokenTime.EndUs, options)) rounded++;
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
