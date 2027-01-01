using System.Collections.Immutable;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Internal;

namespace MakoKaraGenerator.Core.Lyrics.Import;

public sealed partial class KrlImporter
{
    private sealed class RubyMap(LyricsImportPreparationGuard? guard, IList<LyricsImportIssue> issues)
    {
        private readonly record struct Reading(int Count, string Text, bool Relative = false);
        private readonly record struct Definition(string Text, long From, long Until);

        private readonly Dictionary<(int Row, int Index), Reading> _inline = [];
        private readonly Dictionary<string, List<Definition>> _definitions = new(StringComparer.Ordinal);
        private static readonly Regex Header = new(@"^@ruby[0-9]*=",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.NonBacktracking);

        internal bool HasSecondary { get; private set; }

        internal void SetInline(int row, int index, int count, string primary, bool hasSecondary)
        {
            HasSecondary |= hasSecondary;
            guard?.Item(primary);
            // 第一栏为空时也占用这段正文，阻止外置字典为纯罗马音段补上注音。
            _inline.Add((row, index), new(count, primary));
        }

        internal bool IsSingleBase(int row, int index, int count) =>
            _inline.TryGetValue((row, index), out var entry) && entry.Count == count && entry.Text.Length > 0;

        internal void Define(string row, int number)
        {
            var header = Header.Match(row);
            guard?.Fields(row, ",");
            string[] fields = row[header.Length..].Split(',', StringSplitOptions.TrimEntries);
            if (!header.Success || fields.Length < 2 || fields[0].Length == 0)
            {
                issues.Add(new(LyricsImportIssueKind.MalformedTag, IssueSeverity.Warning, number, row,
                    "KRL @Ruby 缺少正文或读音字段，已跳过。"));
                return;
            }

            guard?.Item(fields[0]);
            if (!_definitions.TryGetValue(fields[0], out var entries))
                _definitions.Add(fields[0], entries = []);
            // 一条定义可列出多对生效区间。端点可省略，按文件声明顺序取第一个匹配项。
            for (int i = 2; i < fields.Length || i == 2; i += 2)
            {
                long? from = Endpoint(fields.ElementAtOrDefault(i), 0);
                long? until = Endpoint(fields.ElementAtOrDefault(i + 1), long.MaxValue);
                if (from is null || until is null || from >= until)
                {
                    issues.Add(new(LyricsImportIssueKind.MalformedTag, IssueSeverity.Warning, number, row,
                        "KRL @Ruby 的适用时间无效，已跳过该区间。"));
                    continue;
                }
                guard?.Item();
                entries.Add(new(fields[1], from.Value, until.Value));
            }
        }

        private static long? Endpoint(string? tag, long fallback)
        {
            if (string.IsNullOrEmpty(tag)) return fallback;
            if (!tag.StartsWith('[')) tag = "[" + tag + "]";
            return TimeTag.Match(tag).Length == tag.Length ? ParseTime(tag) : null;
        }

        internal ParsedLyricsLine Bind(ParsedLyricsLine line)
        {
            if (_inline.Count == 0 && _definitions.Count == 0) return line;

            var source = line.Tokens;
            guard?.Reserve(64L + 16L * source.Length);
            var tokens = ImmutableArray.CreateBuilder<ParsedLyricsToken>(source.Length);
            BudgetedImportBuilder<ParsedLyricsRuby> annotations = new(guard);
            int offset = 0;
            for (int i = 0; i < source.Length;)
            {
                if (!_inline.TryGetValue((line.SourceLineNumber, i), out Reading reading))
                    reading = FindDefinition(line, i, offset);

                int count = Math.Max(1, reading.Count);
                int start = offset;
                for (int j = 0; j < count; j++) offset += source[i + j].Text.Length;
                var first = source[i];
                if (!string.IsNullOrEmpty(reading.Text)
                    && ParseReading(reading, tokens.Count, first.StartUs, source[i + count - 1].EndUs) is { } ruby)
                {
                    // 工程中的注音绑定一个词元。合并整组亲文字，时间取原首字到末字的区间。
                    annotations.Add(ruby);
                    tokens.Add(count == 1 ? first : first with
                    {
                        Text = line.Text[start..offset], EndUs = source[i + count - 1].EndUs,
                    });
                }
                else
                {
                    tokens.AddRange(source.AsSpan(i, count));
                }
                i += count;
            }

            return annotations.Count == 0 ? line : line with { Tokens = tokens.DrainToImmutable(), Ruby = annotations.ToImmutable() };
        }

        private Reading FindDefinition(ParsedLyricsLine line, int index, int offset)
        {
            if (_definitions.Count == 0 || line.Tokens[index].IsUntimedNonContent) return default;
            var lookup = _definitions.GetAlternateLookup<ReadOnlySpan<char>>();
            var first = line.Tokens[index];
            // Kirakara 先查 2 到 16 字组合，再查单字。不能吞并行内标注、换人或停顿。
            int length = first.Text.Length;
            for (int count = 2; count <= 16 && index + count <= line.Tokens.Length; count++)
            {
                int next = index + count - 1;
                var token = line.Tokens[next];
                if (token.IsUntimedNonContent || _inline.ContainsKey((line.SourceLineNumber, next))
                    || line.Tokens[next - 1].EndUs != token.StartUs
                    || !SequenceEquality.ContentEquals(first.PerformerIds, token.PerformerIds)) break;
                length += token.Text.Length;
                if (Find(line.Text.AsSpan(offset, length)) is { } value) return new(count, value, true);
            }
            return Find(first.Text) is { } single ? new(1, single, true) : default;

            string? Find(ReadOnlySpan<char> text)
            {
                if (!lookup.TryGetValue(text, out var entries)) return null;
                foreach (var entry in entries)
                {
                    guard?.Reserve(8);
                    if (first.StartUs >= entry.From && first.StartUs < entry.Until) return entry.Text;
                }
                return null;
            }
        }

        private ParsedLyricsRuby? ParseReading(Reading reading, int index, long start, long? end)
        {
            string text = reading.Text;
            guard?.Item(text);
            BudgetedImportBuilder<ParsedLyricsRubySegment> segments = new(guard);
            long current = start;
            int cursor = 0;
            foreach (var tag in TimeTag.EnumerateMatches(text))
            {
                // 行内读音使用绝对时间，@Ruby 字典中的打点相对正文起点。
                long next = ParseTime(text.Substring(tag.Index, tag.Length)) + (reading.Relative ? start : 0);
                if (tag.Index > cursor) segments.Add(new(text[cursor..tag.Index], current, next));
                current = next;
                cursor = tag.Index + tag.Length;
            }
            if (cursor == 0) segments.Add(new(text, null, null));
            else if (cursor < text.Length) segments.Add(new(text[cursor..], current, end));
            if (segments.Count == 0) return null;
            var parts = segments.ToImmutable();
            return new(index, string.Concat(parts.Select(s => s.Text)), parts);
        }
    }
}
