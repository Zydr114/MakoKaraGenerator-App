using System.Collections.Immutable;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics.Lrc;

namespace MakoKaraGenerator.Core.Lyrics.Import;

/// <summary>Imports NicokaraMaker 3 time-tag lyrics and the @Ruby extension.</summary>
public sealed partial class Nicokara3Importer : ParsedLyricsImporterBase
{
    private const long MaximumN3TimeUs = 5_999_990_000L;
    /// <summary>Importer identifier.</summary>
    public const string IdValue = "nicokara3";

    /// <inheritdoc/>
    public override string Id => IdValue;
    /// <inheritdoc/>
    public override string DisplayName => "NicoKaraMaker 3（逐字时间与 Ruby）";
    /// <inheritdoc/>
    public override string SourceFormat => "N3 time tags [mm:ss:cc] and @RubyX definitions";

    /// <inheritdoc/>
    public override bool CanImport(string fileName, ReadOnlySpan<byte> header) =>
        Path.GetExtension(fileName).Equals(".kra", StringComparison.OrdinalIgnoreCase)
        || RubyTagRegex().IsMatch(Encoding.UTF8.GetString(header));

    /// <inheritdoc/>
    public override string MatchReason(string fileName, ReadOnlySpan<byte> header) =>
        Path.GetExtension(fileName).Equals(".kra", StringComparison.OrdinalIgnoreCase)
            ? "扩展名为 .kra，按 NicoKaraMaker 3 格式导入"
            : "文件含 @Ruby 定义，按 NicoKaraMaker 3 Ruby 扩展导入";

    /// <inheritdoc/>
    protected override ParsedLyrics Parse(string text, LyricsImportContext context, List<LyricsImportIssue> issues)
    {
        string[] sourceRows = text.ReplaceLineEndings("\n").Split('\n');
        List<RubyDefinition> definitions = [];
        List<(int Number, string Raw)> rubyRows = [];
        List<(int Number, string Raw)> lyricRows = [];
        List<string> discarded = [];
        long offsetUs = 0;

        for (int i = 0; i < sourceRows.Length; i++)
        {
            string row = sourceRows[i].Trim();
            if (row.Length == 0) continue;

            Match ruby = RubyTagRegex().Match(row);
            if (ruby.Success)
            {
                rubyRows.Add((i + 1, ruby.Groups[2].Value));
                continue;
            }

            if (row.StartsWith("@Offset=", StringComparison.OrdinalIgnoreCase))
            {
                if (long.TryParse(row.AsSpan(8), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long offsetMs))
                    offsetUs = (long)Int128.Clamp((Int128)offsetMs * 1000L, -MaximumN3TimeUs, MaximumN3TimeUs);
                else
                    issues.Add(Warning(LyricsImportIssueKind.MalformedTag, i + 1, row, "@Offset 必须是毫秒整数。"));
                continue;
            }

            if (row.StartsWith('@'))
            {
                discarded.Add(row.Split('=', 2)[0]);
                continue;
            }
            lyricRows.Add((i + 1, sourceRows[i]));
        }

        foreach ((int sourceLine, string value) in rubyRows)
        {
            string[] fields = value.Split(',', 4);
            if (fields.Length < 2)
            {
                issues.Add(Warning(LyricsImportIssueKind.MalformedTag, sourceLine, value, "@Ruby 至少需要亲文字和读音两个字段。"));
                continue;
            }

            string baseText = DecodeCommaEntity(fields[0]);
            string reading = fields.Length > 1 ? DecodeCommaEntity(fields[1]) : string.Empty;
            long appliesFrom = 0;
            long appliesThrough = long.MaxValue;
            if (fields.Length > 2 && fields[2].Length > 0 && !TryAbsoluteTime(fields[2], offsetUs, out appliesFrom)
                || fields.Length > 3 && fields[3].Length > 0 && !TryAbsoluteTime(fields[3], offsetUs, out appliesThrough))
            {
                issues.Add(Warning(LyricsImportIssueKind.MalformedTag, sourceLine, value, "@Ruby 的适用时间必须是 [mm:ss:cc]。"));
                continue;
            }

            Match tag = RubyTagRegex().Match(sourceRows[sourceLine - 1].Trim());
            int number = int.Parse(tag.Groups[1].Value, CultureInfo.InvariantCulture);
            if (baseText.Length > 0)
                definitions.Add(new RubyDefinition(number, baseText, reading, appliesFrom, appliesThrough, sourceLine));
        }

        RubyDefinition[] ordered = [.. definitions.OrderBy(item => item.Number)];
        for (int i = 0; i < ordered.Length; i++)
        {
            if (ordered[i].Number != i + 1)
            {
                issues.Add(Warning(LyricsImportIssueKind.MalformedTag, ordered[i].SourceLine, "@Ruby" + ordered[i].Number,
                    "@Ruby 编号必须从 1 开始连续递增。"));
                break;
            }
        }

        List<RawLine> rawLines = [];
        foreach ((int sourceLine, string row) in lyricRows)
        {
            RawLine? parsed = ParseLyricLine(row, sourceLine, offsetUs, issues);
            if (parsed is not null) rawLines.Add(parsed);
        }

        List<ParsedLyricsLine> lines = [];
        for (int i = 0; i < rawLines.Count; i++)
        {
            RawLine row = rawLines[i];
            long fallbackEnd = i + 1 < rawLines.Count && rawLines[i + 1].StartUs > row.StartUs
                ? rawLines[i + 1].StartUs
                : context.MediaDurationUs is > 0 and var mediaEnd && mediaEnd > row.StartUs
                    ? mediaEnd
                    : checked(row.StartUs + context.FallbackLineDurationUs);
            lines.Add(BuildLine(row, fallbackEnd, ordered, issues));
        }

        return new ParsedLyrics([.. lines], sourceRows.Length, [.. discarded.Distinct(StringComparer.OrdinalIgnoreCase)]);
    }

    private static ParsedLyricsLine BuildLine(RawLine row, long fallbackEnd, RubyDefinition[] definitions,
        List<LyricsImportIssue> issues)
    {
        string lineText = row.Text;
        List<RubyOccurrence> occurrences = [];
        foreach (RubyDefinition definition in definitions)
        {
            if (definition.Reading.Length == 0) continue;
            int offset = 0;
            while ((offset = lineText.IndexOf(definition.BaseText, offset, StringComparison.Ordinal)) >= 0)
            {
                int end = offset + definition.BaseText.Length;
                long occurrenceStart = BoundaryBefore(row, offset);
                if (occurrenceStart >= definition.AppliesFrom && occurrenceStart <= definition.AppliesThrough)
                {
                    if (occurrences.Any(existing => offset < existing.End && existing.Start < end))
                        issues.Add(Warning(LyricsImportIssueKind.DiscardedFeature, row.SourceLine, definition.BaseText,
                            "重叠的 @Ruby 亲文字无法唯一绑定，后一个注音定义已忽略。"));
                    else
                        occurrences.Add(new RubyOccurrence(offset, end, definition));
                }

                offset = end;
            }
        }

        occurrences.Sort((left, right) => left.Start.CompareTo(right.Start));
        List<ParsedLyricsToken> tokens = [];
        List<ParsedLyricsRuby> rubies = [];
        int cursor = 0;
        foreach (RubyOccurrence occurrence in occurrences)
        {
            AppendPlainTokens(row, cursor, occurrence.Start, tokens);
            long baseStart = BoundaryBefore(row, occurrence.Start);
            long baseEnd = BoundaryAfter(row, occurrence.End, fallbackEnd);
            if (baseEnd <= baseStart) baseEnd = fallbackEnd > baseStart ? fallbackEnd : baseStart + 10_000L;

            List<ParsedLyricsRubySegment> segments = ParseRubyReading(occurrence.Definition.Reading,
                baseStart, baseEnd, out long? rubyStart, out long? rubyEnd);
            if (segments.Any(segment => segment.StartUs is not null && segment.EndUs is not null))
            {
                baseStart = rubyStart ?? baseStart;
                baseEnd = rubyEnd ?? baseEnd;
            }

            int tokenIndex = tokens.Count;
            tokens.Add(new ParsedLyricsToken(row.Text[occurrence.Start..occurrence.End], baseStart, baseEnd,
                SourceLineNumber: row.SourceLine));
            rubies.Add(new ParsedLyricsRuby(tokenIndex, string.Concat(segments.Select(segment => segment.Text)),
                [.. segments]));
            cursor = occurrence.End;
        }

        AppendPlainTokens(row, cursor, row.Text.Length, tokens);
        long lineStart = row.StartUs;
        long lineEnd = fallbackEnd;
        return new ParsedLyricsLine(lineText, lineStart, lineEnd, [.. tokens], row.SourceLine, [.. rubies]);
    }

    private static void AppendPlainTokens(RawLine row, int from, int to, List<ParsedLyricsToken> target)
    {
        if (to <= from) return;
        foreach (TimedChunk chunk in row.Chunks)
        {
            int start = Math.Max(from, chunk.StartOffset);
            int end = Math.Min(to, chunk.EndOffset);
            if (end <= start) continue;
            long startUs = chunk.StartUs ?? row.StartUs;
            long endUs = BoundaryAfter(row, end, null);
            if (endUs <= startUs) endUs = chunk.EndUs ?? startUs + 10_000L;
            target.Add(new ParsedLyricsToken(row.Text[start..end], startUs, endUs, SourceLineNumber: row.SourceLine));
        }
    }

    private static List<ParsedLyricsRubySegment> ParseRubyReading(string source, long baseStart, long baseEnd,
        out long? absoluteStart, out long? absoluteEnd)
    {
        List<(int Offset, long RelativeUs)> boundaries = [];
        StringBuilder text = new();
        for (int i = 0; i < source.Length;)
        {
            if (source[i] == '[' && TryReadTime(source, i, out long relative, out int consumed))
            {
                boundaries.Add((text.Length, relative));
                i += consumed;
                continue;
            }
            text.Append(source[i++]);
        }

        string reading = text.ToString();
        absoluteStart = null;
        absoluteEnd = null;
        if (boundaries.Count == 0)
            return [new ParsedLyricsRubySegment(reading, null, null)];

        List<ParsedLyricsRubySegment> result = [];
        int cursor = 0;
        long currentRelative = 0;
        int boundaryIndex = 0;
        if (boundaries[0].Offset == 0)
        {
            currentRelative = boundaries[0].RelativeUs;
            boundaryIndex++;
        }

        while (cursor < reading.Length)
        {
            int nextOffset = boundaryIndex < boundaries.Count ? boundaries[boundaryIndex].Offset : reading.Length;
            if (nextOffset > cursor)
            {
                long nextRelative = boundaryIndex < boundaries.Count ? boundaries[boundaryIndex].RelativeUs : baseEnd - baseStart;
                long startUs = checked(baseStart + currentRelative);
                long endUs = Math.Min(baseEnd, checked(baseStart + nextRelative));
                if (endUs <= startUs) endUs = Math.Min(baseEnd, startUs + 10_000L);
                result.Add(new ParsedLyricsRubySegment(reading[cursor..nextOffset], startUs, endUs));
                absoluteStart = absoluteStart is null ? startUs : Math.Min(absoluteStart.Value, startUs);
                absoluteEnd = absoluteEnd is null ? endUs : Math.Max(absoluteEnd.Value, endUs);
                cursor = nextOffset;
            }

            if (boundaryIndex < boundaries.Count && boundaries[boundaryIndex].Offset <= cursor)
            {
                currentRelative = boundaries[boundaryIndex].RelativeUs;
                boundaryIndex++;
            }
            else if (nextOffset == reading.Length) break;
        }

        return result;
    }

    private static RawLine? ParseLyricLine(string source, int sourceLine, long offsetUs, List<LyricsImportIssue> issues)
    {
        List<TimedChunk> chunks = [];
        StringBuilder buffer = new();
        StringBuilder lyricText = new();
        long? currentTime = null;
        int chunkStart = 0;
        long? firstTime = null;
        for (int i = 0; i < source.Length;)
        {
            if (source[i] == '[' && TryReadTime(source, i, out long timestamp, out int consumed))
            {
                if (buffer.Length > 0)
                {
                    string chunkText = buffer.ToString();
                    chunks.Add(new TimedChunk(chunkStart, chunkStart + chunkText.Length, currentTime, null));
                    buffer.Clear();
                }

                long adjusted = Math.Clamp(timestamp + offsetUs, 0, MaximumN3TimeUs);
                currentTime = adjusted;
                firstTime ??= adjusted;
                chunkStart = lyricText.Length;
                chunks.Add(new TimedChunk(chunkStart, chunkStart, adjusted, null));
                i += consumed;
                continue;
            }

            int previousLength = buffer.Length;
            buffer.Append(source[i++]);
            lyricText.Append(source[i - 1]);
            if (previousLength == 0) chunkStart = lyricText.Length - 1;
        }

        if (buffer.Length > 0)
        {
            string chunkText = buffer.ToString();
            chunks.Add(new TimedChunk(chunkStart, chunkStart + chunkText.Length, currentTime, null));
        }

        string lineText = lyricText.ToString();
        if (lineText.Length == 0) return null;
        if (firstTime is null)
        {
            issues.Add(Warning(LyricsImportIssueKind.TextWithoutTimestamp, sourceLine, source,
                "N3 歌词行缺少 [mm:ss:cc] 起始时间，按未计时文本跳过。"));
            return null;
        }

        return new RawLine(sourceLine, lineText, firstTime.Value, [.. chunks]);
    }

    private static void AppendPlainTokens(RawLine row, int from, int to, ImmutableArray<ParsedLyricsToken>.Builder target)
    {
        List<ParsedLyricsToken> temporary = [];
        AppendPlainTokens(row, from, to, temporary);
        target.AddRange(temporary);
    }

    private static long BoundaryBefore(RawLine row, int offset)
    {
        long result = row.StartUs;
        foreach (TimedChunk chunk in row.Chunks)
        {
            if (chunk.StartOffset > offset) break;
            if (chunk.StartUs is { } time) result = time;
        }
        return result;
    }

    private static long BoundaryAfter(RawLine row, int offset, long? fallback)
    {
        foreach (TimedChunk chunk in row.Chunks)
            if (chunk.StartOffset >= offset && chunk.StartUs is { } time) return time;
        TimedChunk? last = row.Chunks.LastOrDefault();
        return fallback ?? last?.EndUs ?? row.StartUs + 4_000_000L;
    }

    private static bool TryAbsoluteTime(string value, long offsetUs, out long timeUs)
    {
        string trimmed = value.Trim();
        if (trimmed.Length >= 2 && trimmed[0] == '[' && trimmed[^1] == ']') trimmed = trimmed[1..^1];
        if (!TryParseN3Time(trimmed, out long valueUs)) { timeUs = 0; return false; }
        timeUs = Math.Clamp(valueUs + offsetUs, 0, MaximumN3TimeUs);
        return true;
    }

    private static bool TryReadTime(string source, int start, out long timeUs, out int consumed)
    {
        timeUs = 0;
        consumed = 0;
        int close = source.IndexOf(']', start + 1);
        if (close < 0 || !TryParseN3Time(source.AsSpan(start + 1, close - start - 1), out timeUs)) return false;
        consumed = close - start + 1;
        return true;
    }

    private static bool TryParseN3Time(ReadOnlySpan<char> value, out long timeUs)
    {
        timeUs = 0;
        if (value.Length != 8 || value[2] != ':' || value[5] != ':'
            || !int.TryParse(value[..2], NumberStyles.None, CultureInfo.InvariantCulture, out int minutes)
            || !int.TryParse(value.Slice(3, 2), NumberStyles.None, CultureInfo.InvariantCulture, out int seconds)
            || !int.TryParse(value.Slice(6, 2), NumberStyles.None, CultureInfo.InvariantCulture, out int centiseconds)
            || minutes > 99 || seconds >= 60)
            return false;
        timeUs = ((long)minutes * 60 + seconds) * 1_000_000L + centiseconds * 10_000L;
        return true;
    }

    private static string DecodeCommaEntity(string value) => value.Replace("&#44;", ",", StringComparison.OrdinalIgnoreCase);

    private static LyricsImportIssue Warning(LyricsImportIssueKind kind, int line, string raw, string message) =>
        new(kind, IssueSeverity.Warning, line, raw, message);

    [GeneratedRegex("^\\s*@Ruby([1-9][0-9]*)=(.*)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex RubyTagRegex();

    private sealed record RubyDefinition(int Number, string BaseText, string Reading, long AppliesFrom, long AppliesThrough, int SourceLine);
    private sealed record RubyOccurrence(int Start, int End, RubyDefinition Definition);
    private sealed record TimedChunk(int StartOffset, int EndOffset, long? StartUs, long? EndUs);
    private sealed record RawLine(int SourceLine, string Text, long StartUs, TimedChunk[] Chunks);
}
