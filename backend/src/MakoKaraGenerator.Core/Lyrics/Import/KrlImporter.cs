using System.Collections.Immutable;
using System.Globalization;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Internal;
using MakoKaraGenerator.Core.Text;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Core.Lyrics.Import;

/// <summary>
/// Kirakara Player 的 KRL 工程或纯歌词。角色名是文件内的演唱者标识，提交工程时再绑定名册。
/// </summary>
public sealed partial class KrlImporter : ParsedLyricsImporterBase
{
    /// <summary>导入器标识。</summary>
    public const string IdValue = "krl";

    private const string Timestamp = @"\[[0-9]+:[0-9]+(?:[:.][0-9]+)?\]";
    private static readonly Regex TimeTag = new(Timestamp, RegexOptions.NonBacktracking);
    private static readonly Regex Markup = new(
        @"\\\\|\\【|【[@>][^】]*】|" + Timestamp + @"|\{[^|{}]+\|[^{}]+\}", RegexOptions.NonBacktracking);

    /// <inheritdoc/>
    public override string Id => IdValue;
    /// <inheritdoc/>
    public override string DisplayName => "Kirakara KRL（逐字时间、注音与演唱者）";
    /// <inheritdoc/>
    public override string SourceFormat => "KRL 方括号时间标签、行内注音、@Ruby 与【@角色】、【@角色A+角色B】";

    /// <inheritdoc/>
    public override bool CanImport(string fileName, ReadOnlySpan<byte> header) =>
        fileName.EndsWith(".krl", StringComparison.OrdinalIgnoreCase);

    /// <inheritdoc/>
    public override string MatchReason(string fileName, ReadOnlySpan<byte> header) =>
        "扩展名为 .krl，按 Kirakara 歌词解析";

    /// <inheritdoc/>
    protected override ParsedLyrics Parse(string text, LyricsImportContext context, List<LyricsImportIssue> issues) =>
        ParseForPreparation(text, context, issues);

    /// <inheritdoc/>
    protected override ParsedLyrics ParseForPreparation(string text, LyricsImportContext context, IList<LyricsImportIssue> issues)
    {
        var guard = context.PreparationGuard;
        guard?.Lines(text);
        string[] rows = text.ReplaceLineEndings("\n").Split('\n');
        int? configEnd = SkipConfig(rows);
        BudgetedImportList<ParsedLyricsLine> lines = new(guard);
        ImmutableArray<string>? roles = null;
        var ruby = new RubyMap(guard, issues);
        bool pages = false;
        for (int i = configEnd ?? 0; i < rows.Length; i++)
        {
            string row = rows[i].Trim();
            if (row.Length == 0) continue;
            if (row.StartsWith("@ruby", StringComparison.OrdinalIgnoreCase))
            {
                ruby.Define(row, i + 1);
                continue;
            }
            if (!row.Contains('[') && !row.Contains("【@", StringComparison.Ordinal) && !row.StartsWith("【>", StringComparison.Ordinal))
                continue;

            var builder = new LineBuilder(i + 1, ruby, guard, issues);
            int cursor = 0;
            foreach (var match in Markup.EnumerateMatches(row))
            {
                if (match.Index != cursor) builder.Add(row[cursor..match.Index], roles);
                cursor = match.Index + match.Length;
                string tag = row[match.Index..cursor];
                switch (tag[0])
                {
                    case '\\':
                        builder.Add(tag[1..], roles);
                        break;
                    case '【' when tag[1] == '>' && !builder.HasText:
                        pages = true;
                        if (match.Index == 0)
                            while (cursor < row.Length && char.IsWhiteSpace(row[cursor])) cursor++;
                        break;
                    case '【' when tag[1] == '@':
                        guard?.Fields(tag, "+");
                        var names = tag[2..^1].Split('+', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                            .Distinct(StringComparer.Ordinal).ToImmutableArray();
                        if (names.IsEmpty) builder.Add(tag, roles);
                        else roles = names;
                        break;
                    case '[':
                        builder.Boundary(ParseTime(tag));
                        break;
                    case '{':
                        builder.AddInline(tag, roles);
                        break;
                    default:
                        builder.Add(tag, roles);
                        break;
                }
            }
            if (cursor < row.Length) builder.Add(row[cursor..], roles);
            if (builder.Finish(row) is not { } line) continue;

            // Kirakara 仅延长未封口行的最后一个字，保留段内其它字的起止与行间大停顿。
            if (lines.Count > 0 && lines[^1] is { InferredEnd: LineEndSource.FallbackDuration, EndUs: { } end } previous
                && line.StartUs - end is > 0 and < 5 * TimeUs.PerSecond)
            {
                var last = previous.Tokens[^1] with { EndUs = line.StartUs };
                lines[^1] = previous with { EndUs = line.StartUs, InferredEnd = LineEndSource.NextLineStart,
                    Tokens = previous.Tokens.SetItem(previous.Tokens.Length - 1, last) };
            }
            lines.Add(line);
        }

        List<string> discarded = [];
        if (configEnd.HasValue) discarded.Add("KRL 工程配置");
        if (ruby.HasSecondary) discarded.Add("KRL 第二栏注音文本（罗马音）");
        if (pages) discarded.Add("KRL 分页布局");
        // 先读完文件末尾的 @Ruby 定义并补齐行尾，再确定每组最后一段注音的终点。
        return new([.. lines.Select(ruby.Bind)], rows.Length, [.. discarded]);
    }

    // 重切时完整保留注音的基础词元，也不能跨演唱者或停顿合并。
    internal static ImmutableArray<string> SplitLine(LyricLine line, TokenSplitRule rule, Action? onSegment)
    {
        var segments = ImmutableArray.CreateBuilder<string>();
        var bases = line.RubyAnnotations.Select(r => r.BaseTokenId).ToHashSet(StringComparer.Ordinal);
        int start = 0, offset = 0;
        for (int i = 0; i < line.Tokens.Length; i++)
        {
            LyricToken token = line.Tokens[i];
            offset += token.Text.Length;
            if (bases.Contains(token.Id))
            {
                onSegment?.Invoke();
                segments.Add(token.Text);
                start = offset;
                continue;
            }
            if (i + 1 < line.Tokens.Length)
            {
                LyricToken next = line.Tokens[i + 1];
                if (!bases.Contains(next.Id) && token.Time?.EndUs == next.Time?.StartUs
                    && SequenceEquality.ContentEquals(token.PerformerIds, next.PerformerIds)) continue;
            }
            segments.AddRange(LyricTokenSplitter.Split(line.Text[start..offset], rule, onSegment));
            start = offset;
        }
        return segments.DrainToImmutable();
    }

    // 只跳过工程头，不反序列化内嵌图片或样式。字符串中的引号转义和花括号不影响嵌套层级。
    private static int? SkipConfig(string[] rows)
    {
        int first = Array.FindIndex(rows, row => !string.IsNullOrWhiteSpace(row));
        if (first < 0) return null;
        string head = rows[first].TrimStart();
        if (!head.StartsWith("config", StringComparison.Ordinal)) return null;
        string rest = head["config".Length..].TrimStart();
        int i = first;
        while (rest.Length == 0 && ++i < rows.Length) rest = rows[i].TrimStart();
        if (!rest.StartsWith('{')) return null;
        int depth = 0;
        bool quoted = false;
        rows[i] = rest;
        for (; i < rows.Length; i++)
        {
            rest = rows[i];
            for (int j = 0; j < rest.Length; j++)
            {
                char ch = rest[j];
                if (quoted && ch == '\\') { j++; continue; }
                if (ch == '"') quoted = !quoted;
                if (quoted) continue;
                if (ch == '{') depth++;
                if (ch == '}' && --depth == 0)
                {
                    rows[i] = rest[(j + 1)..];
                    return i;
                }
            }
        }
        throw new ArgumentException("KRL 的 config 配置块未闭合。");
    }

    private static long ParseTime(string tag)
    {
        ReadOnlySpan<char> inner = tag.AsSpan(1, tag.Length - 2);
        int colon = inner.IndexOf(':');
        ReadOnlySpan<char> rest = inner[(colon + 1)..];
        int separator = rest.IndexOfAny('.', ':');
        var seconds = separator < 0 ? rest : rest[..separator];
        if (!int.TryParse(inner[..colon], NumberStyles.None, CultureInfo.InvariantCulture, out int minutes)
            || !int.TryParse(seconds, NumberStyles.None, CultureInfo.InvariantCulture, out int whole))
            throw new ArgumentException("KRL 时间超出可用范围。");
        long us = (minutes * 60L + whole) * TimeUs.PerSecond;
        if (separator >= 0)
        {
            long unit = TimeUs.PerSecond;
            foreach (char digit in rest[(separator + 1)..])
            {
                unit /= 10;
                if (unit == 0) break;
                us += (digit - '0') * unit;
            }
        }
        return us;
    }

    private sealed class LineBuilder(int row, RubyMap ruby, LyricsImportPreparationGuard? guard, IList<LyricsImportIssue> issues)
    {
        private readonly List<(string Text, ImmutableArray<string>? Roles)> _pending = [];
        private readonly BudgetedImportBuilder<ParsedLyricsToken> _tokens = new(guard);
        private long? _start;

        internal bool HasText => _pending.Count > 0 || _tokens.Count > 0;

        internal void AddInline(string tag, ImmutableArray<string>? roles)
        {
            int separator = tag.IndexOf('|');
            int second = tag.IndexOf('>', separator + 1);
            string primary = tag[(separator + 1)..(second < 0 ? tag.Length - 1 : second)];
            // 优先采用第一栏的时间轴。读音中途的打点只切分注音，不切分正文。
            Match onset = TimeTag.Match(primary);
            if (!onset.Success && second >= 0) onset = TimeTag.Match(tag[(second + 1)..^1]);
            if (onset.Success && onset.Index == 0) Boundary(ParseTime(onset.Value));

            int start = _tokens.Count + _pending.Count;
            Add(TimeTag.Replace(tag[1..separator], ""), roles);
            int count = _tokens.Count + _pending.Count - start;
            if (count > 0) ruby.SetInline(row, start, count, primary, second >= 0);
        }

        internal void Add(string text, ImmutableArray<string>? roles)
        {
            foreach (var element in GraphemeSplitter.Enumerate(text))
            {
                guard?.Item(element.Text);
                _pending.Add((element.Text, roles));
            }
        }

        internal void Boundary(long end, bool tail = false)
        {
            if (_start is { } current && end < current)
            {
                issues.Add(new(LyricsImportIssueKind.WordTimesNotIncreasing, IssueSeverity.Warning, row, "",
                    "该 KRL 时标早于前一个时标，已忽略。"));
                return;
            }
            if (_pending.Count > 0)
            {
                long start = _start ?? Math.Max(0, end - 150_000);
                // 引号等标点可能和紧随的注音共用一个起点。保留无时间标点，避免推迟正文。
                bool untimed = end == start && _pending.All(p => LyricTokenSemantics.Classify(p.Text) != LyricTokenKind.Content);
                bool estimated = tail || _start is null
                    || (_pending.Count > 1 && !ruby.IsSingleBase(row, _tokens.Count, _pending.Count));
                if (!untimed && end - start < _pending.Count)
                {
                    issues.Add(new(LyricsImportIssueKind.WordTimesNotIncreasing, IssueSeverity.Warning, row, "",
                        "KRL 字间时间不足，已为每个字保留至少 1 微秒。"));
                    end = start + _pending.Count;
                    estimated = true;
                }
                long BoundaryAt(int index) => start + (long)(((Int128)(end - start) * index + _pending.Count / 2) / _pending.Count);
                for (int i = 0; i < _pending.Count; i++)
                {
                    var (text, roles) = _pending[i];
                    _tokens.Add(new(text, BoundaryAt(i), BoundaryAt(i + 1), estimated, row)
                        { PerformerIds = roles, IsUntimedNonContent = untimed });
                }
                _pending.Clear();
            }
            _start = end;
        }

        internal ParsedLyricsLine? Finish(string raw)
        {
            if (!HasText) return null;
            if (_start is null)
            {
                issues.Add(new(LyricsImportIssueKind.TextWithoutTimestamp, IssueSeverity.Warning, row, raw,
                    "该行缺少 KRL 时间标签，已跳过。"));
                return null;
            }
            bool tail = _pending.Count > 0;
            if (tail) Boundary(_start.Value + 500_000, tail: true);
            var tokens = _tokens.ToImmutable();
            // 同一组角色整行演唱时保留行级标注。行内换人时把各段的完整名单写入对应字词。
            var common = tokens[0].PerformerIds;
            if (common is { } ids && tokens.All(t => t.PerformerIds is { } roles && (ids == roles || ids.AsSpan().SequenceEqual(roles.AsSpan()))))
            {
                guard?.Reserve(128L * tokens.Length);
                tokens = [.. tokens.Select(t => t with { PerformerIds = null })];
            }
            else common = null;
            return new ParsedLyricsLine(string.Concat(tokens.Select(t => t.Text)), tokens[0].StartUs, tokens[^1].EndUs, tokens, row)
                { PerformerIds = common, InferredEnd = tail ? LineEndSource.FallbackDuration : null };
        }
    }
}
