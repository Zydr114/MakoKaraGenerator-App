using System.Globalization;
using System.Text;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics.Lrc;

namespace MakoKaraGenerator.Core.Lyrics.Import;

/// <summary>Imports brace-based {base|reading} ruby lyrics.</summary>
public sealed class HarutaRubyImporter : ParsedLyricsImporterBase
{
    /// <summary>Importer identifier.</summary>
    public const string IdValue = "ruby.braces";

    /// <inheritdoc/>
    public override string Id => IdValue;
    /// <inheritdoc/>
    public override string DisplayName => "方括号时间 + 花括号注音";
    /// <inheritdoc/>
    public override string SourceFormat => "[time]{base|reading}";

    /// <inheritdoc/>
    public override bool CanImport(string fileName, ReadOnlySpan<byte> header)
    {
        string sample = Encoding.UTF8.GetString(header);
        return sample.Contains('{') && sample.Contains('|') && sample.Contains('}')
            || Path.GetExtension(fileName).Equals(".haruta", StringComparison.OrdinalIgnoreCase);
    }

    /// <inheritdoc/>
    public override string MatchReason(string fileName, ReadOnlySpan<byte> header) =>
        "文件含 {正文|读音} 注音字段，按花括号注音格式导入";

    /// <inheritdoc/>
    protected override ParsedLyrics Parse(string text, LyricsImportContext context, List<LyricsImportIssue> issues)
    {
        string[] rows = text.ReplaceLineEndings("\n").Split('\n');
        List<(int SourceLine, string Text, long StartUs, List<ParsedLyricsToken> Tokens, List<ParsedLyricsRuby> Rubies)> parsed = [];
        for (int rowIndex = 0; rowIndex < rows.Length; rowIndex++)
        {
            string source = rows[rowIndex];
            if (string.IsNullOrWhiteSpace(source)) continue;
            string trimmedSource = source.TrimStart();
            if (trimmedSource.StartsWith("[ti:", StringComparison.OrdinalIgnoreCase)
                || trimmedSource.StartsWith("[ar:", StringComparison.OrdinalIgnoreCase)
                || trimmedSource.StartsWith("[al:", StringComparison.OrdinalIgnoreCase)
                || trimmedSource.StartsWith("[by:", StringComparison.OrdinalIgnoreCase))
                continue;
            StringBuilder plain = new();
            List<ParsedLyricsToken> tokens = [];
            List<ParsedLyricsRuby> rubies = [];
            long? currentTime = null;
            long firstTime = 0;
            int i = 0;

            void Flush()
            {
                if (plain.Length == 0) return;
                string value = plain.ToString();
                long? end = null;
                if (currentTime is { } start)
                {
                    int next = source.IndexOf('[', i);
                    while (next >= 0)
                    {
                        int close = source.IndexOf(']', next + 1);
                        if (close > next && LrcTimeTagParser.TryParse(source.AsSpan(next + 1, close - next - 1), out long boundary)
                            && boundary > start) { end = boundary; break; }
                        next = source.IndexOf('[', next + 1);
                    }
                    end ??= start + context.FallbackLineDurationUs;
                }

                tokens.Add(new ParsedLyricsToken(value, currentTime ?? 0, end, SourceLineNumber: rowIndex + 1));
                plain.Clear();
            }

            while (i < source.Length)
            {
                if (source[i] == '[')
                {
                    int close = source.IndexOf(']', i + 1);
                    if (close > i && LrcTimeTagParser.TryParse(source.AsSpan(i + 1, close - i - 1), out long boundary))
                    {
                        Flush();
                        currentTime = boundary;
                        if (tokens.Count == 0) firstTime = boundary;
                        i = close + 1;
                        continue;
                    }
                }

                if (source[i] == '{')
                {
                    int close = source.IndexOf('}', i + 1);
                    int divider = close > i ? source.IndexOf('|', i + 1, close - i - 1) : -1;
                    if (close > i && divider > i)
                    {
                        Flush();
                        string baseText = source[(i + 1)..divider];
                        string reading = source[(divider + 1)..close];
                        if (baseText.Length > 0 && reading.Length > 0)
                        {
                            int tokenIndex = tokens.Count;
                            long? endUs = currentTime is { } rubyStart
                                ? FindNextTime(source, close + 1) ?? rubyStart + context.FallbackLineDurationUs
                                : null;
                            tokens.Add(new ParsedLyricsToken(baseText, currentTime ?? 0, endUs, SourceLineNumber: rowIndex + 1));
                            rubies.Add(new ParsedLyricsRuby(tokenIndex, reading,
                                [new ParsedLyricsRubySegment(reading, null, null)]));
                        }
                        else
                        {
                            issues.Add(new LyricsImportIssue(LyricsImportIssueKind.MalformedTag, IssueSeverity.Warning,
                                rowIndex + 1, source[i..(close + 1)], "注音字段的正文和读音都不能为空。"));
                            plain.Append(source, i, close - i + 1);
                        }
                        i = close + 1;
                        continue;
                    }

                    int end = close > i ? close : source.Length - 1;
                    issues.Add(new LyricsImportIssue(LyricsImportIssueKind.MalformedTag, IssueSeverity.Warning,
                        rowIndex + 1, source[i..(end + 1)], "注音字段应使用 {正文|读音}。"));
                }

                plain.Append(source[i++]);
            }

            Flush();
            string lineText = string.Concat(tokens.Select(token => token.Text));
            if (lineText.Length == 0) continue;
            parsed.Add((rowIndex + 1, lineText, firstTime, tokens, rubies));
        }

        List<ParsedLyricsLine> lines = [];
        for (int i = 0; i < parsed.Count; i++)
        {
            var line = parsed[i];
            long lineEnd = i + 1 < parsed.Count && parsed[i + 1].StartUs > line.StartUs
                ? parsed[i + 1].StartUs
                : context.MediaDurationUs is > 0 and var duration && duration > line.StartUs
                    ? duration : line.StartUs + context.FallbackLineDurationUs;
            lines.Add(new ParsedLyricsLine(line.Text, line.StartUs, lineEnd, [.. line.Tokens], line.SourceLine, [.. line.Rubies]));
        }

        return new ParsedLyrics([.. lines], rows.Length);
    }

    private static long? FindNextTime(string source, int start)
    {
        int index = source.IndexOf('[', start);
        while (index >= 0)
        {
            int close = source.IndexOf(']', index + 1);
            if (close > index && LrcTimeTagParser.TryParse(source.AsSpan(index + 1, close - index - 1), out long value)) return value;
            index = source.IndexOf('[', index + 1);
        }
        return null;
    }
}
