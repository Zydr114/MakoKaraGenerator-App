using System.Collections.Immutable;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics.Lrc;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Core.Lyrics.Import;

/// <summary>
/// 导入 NicoKaraMaker 3 / RhythmicaLyrics「タイムタグ規格ルビ拡張規格」歌词文件。
/// </summary>
/// <remarks>
/// <para>
/// 遵循 SHINTA 公布的「タイムタグ規格ルビ拡張規格」：
/// 支持 <c>[mm:ss:cc]</c>、<c>[mm:ss.cc]</c> 与 <c>[mm:ss]</c> 时间标签，
/// 支持文件末尾或任意位置的 <c>@RubyX=亲文字,读音[,开始时刻[,结束时刻]]</c>、
/// 读音内相对时间标签（如 <c>か[00:00:50]わ[00:01:00]せ</c>）、
/// 空读音取消规则（如 <c>@Ruby3=為替,,[02:00:00]</c>）、
/// 同词后定义覆盖先定义、<c>&amp;#44;</c> 逗号转义以及 <c>@Offset</c> 毫秒偏移。
/// </para>
/// </remarks>
public sealed partial class Nicokara3Importer : ILyricsImporter
{
    private const long MaximumN3TimeUs = 5_999_990_000L;

    /// <summary>导入器标识。</summary>
    public const string IdValue = "nicokara3";

    /// <inheritdoc/>
    public string Id => IdValue;

    /// <inheritdoc/>
    public string DisplayName => "NicoKaraMaker 3（逐字时间与 @Ruby）";

    /// <inheritdoc/>
    public string SourceFormat => "タイムタグ規格ルビ拡張規格（[mm:ss:cc] 与 @RubyX）";

    /// <inheritdoc/>
    public bool CanImport(string fileName, ReadOnlySpan<byte> header)
    {
        ArgumentNullException.ThrowIfNull(fileName);
        if (Path.GetExtension(fileName).Equals(".kra", StringComparison.OrdinalIgnoreCase))
            return true;

        if (header.IsEmpty)
            return false;

        string sample = Encoding.UTF8.GetString(header);
        if (RubyTagLineRegex().IsMatch(sample))
            return true;

        return N3AtTagLineRegex().IsMatch(sample) && BracketTimeRegex().IsMatch(sample);
    }

    /// <inheritdoc/>
    public string MatchReason(string fileName, ReadOnlySpan<byte> header)
    {
        if (Path.GetExtension(fileName).Equals(".kra", StringComparison.OrdinalIgnoreCase))
            return "扩展名为 .kra，按 NicoKaraMaker 3 格式导入";

        string sample = header.IsEmpty ? string.Empty : Encoding.UTF8.GetString(header);
        return RubyTagLineRegex().IsMatch(sample)
            ? "文件含 @Ruby 定义，按 NicoKaraMaker 3 ルビ拡張規格导入"
            : "文件含 @Offset/@Title 等 N3 标签与方括号时间标签，按 NicoKaraMaker 3 格式导入";
    }

    /// <inheritdoc/>
    public LyricsImportResult Import(Stream input, LyricsImportContext context)
    {
        ArgumentNullException.ThrowIfNull(input);
        ArgumentNullException.ThrowIfNull(context);

        using MemoryStream buffer = new();
        input.CopyTo(buffer);
        LyricsTextInfo decoded = LyricsTextDecoder.Decode(buffer.ToArray(), context.EncodingOverride);
        context.PreparationGuard?.Lines(decoded.Text);

        BudgetedImportList<LyricsImportIssue> issues = new(context.PreparationGuard);
        if (decoded.IsFallbackDecoding)
        {
            issues.Add(new LyricsImportIssue(
                LyricsImportIssueKind.EncodingAssumed,
                IssueSeverity.Warning,
                0,
                decoded.EncodingName,
                $"文件不是 UTF-8，且运行时无法确定原始编码，已按 {decoded.EncodingName} 近似解码；文本可能不正确。"));
        }

        string[] sourceRows = decoded.Text.ReplaceLineEndings("\n").Split('\n');
        List<(int SourceLine, int Number, string Value)> rubyRows = [];
        List<(int SourceLine, string Raw)> lyricRows = [];
        List<string> discarded = [];
        long offsetUs = 0;

        for (int i = 0; i < sourceRows.Length; i++)
        {
            string trimmed = sourceRows[i].Trim();
            if (trimmed.Length == 0)
                continue;

            Match rubyMatch = RubyTagSingleLineRegex().Match(trimmed);
            if (rubyMatch.Success)
            {
                int number = int.Parse(rubyMatch.Groups[1].Value, CultureInfo.InvariantCulture);
                rubyRows.Add((i + 1, number, rubyMatch.Groups[2].Value));
                continue;
            }

            if (trimmed.StartsWith("@Offset=", StringComparison.OrdinalIgnoreCase))
            {
                if (long.TryParse(trimmed.AsSpan(8).Trim(), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long offsetMs))
                    offsetUs = (long)Int128.Clamp((Int128)offsetMs * 1000L, -MaximumN3TimeUs, MaximumN3TimeUs);
                else
                    issues.Add(Warning(LyricsImportIssueKind.MalformedTag, i + 1, trimmed, "@Offset 必须是毫秒整数。"));
                continue;
            }

            if (trimmed.StartsWith('@') && trimmed.Contains('=', StringComparison.Ordinal))
            {
                discarded.Add(trimmed.Split('=', 2)[0]);
                continue;
            }

            if (TryHandleLrcHeader(trimmed, i + 1, ref offsetUs, issues))
                continue;

            lyricRows.Add((i + 1, sourceRows[i]));
        }

        List<RubyDefinition> definitions = [];
        for (int order = 0; order < rubyRows.Count; order++)
        {
            (int sourceLine, int number, string value) = rubyRows[order];
            string[] fields = value.Split(',', 4);
            if (fields.Length < 2)
            {
                issues.Add(Warning(LyricsImportIssueKind.MalformedTag, sourceLine, value, "@Ruby 至少需要亲文字和读音两个字段。"));
                continue;
            }

            string baseText = DecodeCommaEntity(fields[0]);
            string reading = DecodeCommaEntity(fields[1]);
            if (baseText.Length == 0)
            {
                issues.Add(Warning(LyricsImportIssueKind.MalformedTag, sourceLine, value, "@Ruby 的亲文字不能为空。"));
                continue;
            }

            long appliesFrom = 0L;
            long appliesThrough = long.MaxValue;
            if ((fields.Length > 2 && fields[2].Trim().Length > 0 && !TryAbsoluteTime(fields[2], offsetUs, out appliesFrom))
                || (fields.Length > 3 && fields[3].Trim().Length > 0 && !TryAbsoluteTime(fields[3], offsetUs, out appliesThrough)))
            {
                issues.Add(Warning(LyricsImportIssueKind.MalformedTag, sourceLine, value, "@Ruby 的适用时间必须是有效时间标签（如 [mm:ss:cc]）。"));
                continue;
            }

            definitions.Add(new RubyDefinition(number, order, baseText, reading, appliesFrom, appliesThrough, sourceLine));
        }

        RubyDefinition[] ordered = [.. definitions.OrderBy(item => item.Number).ThenBy(item => item.DeclarationOrder)];
        for (int i = 0; i < ordered.Length; i++)
        {
            if (ordered[i].Number != i + 1)
            {
                issues.Add(Warning(LyricsImportIssueKind.MalformedTag, ordered[i].SourceLine, "@Ruby" + ordered[i].Number,
                    "@Ruby 编号必须从 1 开始连续递增。"));
                break;
            }
        }

        List<RawN3Line> rawLines = [];
        int skippedLines = 0;
        foreach ((int sourceLine, string row) in lyricRows)
        {
            RawN3Line? parsed = ParseLyricLine(row, sourceLine, offsetUs, issues);
            if (parsed is null)
            {
                skippedLines++;
                continue;
            }
            rawLines.Add(parsed);
        }

        LyricsIdAllocator ids = new();
        context.PreparationGuard?.Reserve(64L + 16L * rawLines.Count);
        ImmutableArray<LyricLine>.Builder builtLines = ImmutableArray.CreateBuilder<LyricLine>(rawLines.Count);
        int derivedLineEnds = 0;
        int fallbackLineEnds = 0;

        for (int i = 0; i < rawLines.Count; i++)
        {
            RawN3Line row = rawLines[i];
            long lineStart = Math.Max(0L, row.StartUs);
            long lineEnd = ResolveLineEnd(rawLines, i, lineStart, context, issues, ref derivedLineEnds, ref fallbackLineEnds);
            builtLines.Add(BuildLine(row, TimeRange.Create(lineStart, lineEnd), ordered, ids, issues, context.PreparationGuard));
        }

        ImmutableArray<string> discardedList = [.. discarded.Distinct(StringComparer.OrdinalIgnoreCase)];
        foreach (string feature in discardedList)
        {
            issues.Add(new LyricsImportIssue(
                LyricsImportIssueKind.DiscardedFeature,
                IssueSeverity.Info,
                0,
                feature,
                $"来源格式里的「{feature}」在本项目里没有对应表达，已丢弃。"));
        }

        LyricsDocument document = LyricsDocument.Create(builtLines.MoveToImmutable(), context.Language);
        int tokenCount = 0;
        int timedCount = 0;
        int estimatedCount = 0;
        foreach (LyricLine line in document.Lines)
        {
            foreach (LyricToken token in line.Tokens)
            {
                tokenCount++;
                if (token.Time is null) continue;
                timedCount++;
                if (token.TimingStatus == TimingStatus.Estimated) estimatedCount++;
            }
        }

        LyricsImportReport report = new()
        {
            ImporterId = Id,
            ImporterName = DisplayName,
            SourceFormat = SourceFormat,
            SourceLineCount = sourceRows.Length,
            LineCount = document.Lines.Length,
            TokenCount = tokenCount,
            TimedTokenCount = timedCount,
            MissingTokenCount = tokenCount - timedCount,
            EstimatedTokenCount = estimatedCount,
            SkippedLineCount = skippedLines,
            MergedContinuationCount = 0,
            DerivedLineEndCount = derivedLineEnds,
            FallbackLineEndCount = fallbackLineEnds,
            OffsetUs = offsetUs,
            EncodingName = decoded.EncodingName,
            HadByteOrderMark = decoded.HadByteOrderMark,
            NewLineKind = decoded.NewLineKind,
            Issues = issues,
            DiscardedFeatures = discardedList,
        };

        return new LyricsImportResult(document, report);
    }

    private static bool TryHandleLrcHeader(string trimmed, int sourceLine, ref long offsetUs, BudgetedImportList<LyricsImportIssue> issues)
    {
        if (!trimmed.StartsWith('[') || !trimmed.EndsWith(']') || trimmed.IndexOf(']') != trimmed.Length - 1)
            return false;

        ReadOnlySpan<char> inner = trimmed.AsSpan(1, trimmed.Length - 2);
        int colon = inner.IndexOf(':');
        if (colon <= 0 || LrcTimeTagParser.TryParse(inner, out _))
            return false;

        ReadOnlySpan<char> key = inner[..colon].Trim();
        ReadOnlySpan<char> value = inner[(colon + 1)..].Trim();
        if (key.Equals("offset", StringComparison.OrdinalIgnoreCase))
        {
            if (long.TryParse(value, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long offsetMs))
                offsetUs = (long)Int128.Clamp((Int128)offsetMs * 1000L, -MaximumN3TimeUs, MaximumN3TimeUs);
            else
                issues.Add(Warning(LyricsImportIssueKind.MalformedTag, sourceLine, trimmed, "[offset:...] 必须是毫秒整数。"));
            return true;
        }

        return key.Equals("ti", StringComparison.OrdinalIgnoreCase)
            || key.Equals("ar", StringComparison.OrdinalIgnoreCase)
            || key.Equals("al", StringComparison.OrdinalIgnoreCase)
            || key.Equals("by", StringComparison.OrdinalIgnoreCase)
            || key.Equals("au", StringComparison.OrdinalIgnoreCase)
            || key.Equals("length", StringComparison.OrdinalIgnoreCase)
            || key.Equals("re", StringComparison.OrdinalIgnoreCase)
            || key.Equals("ve", StringComparison.OrdinalIgnoreCase);
    }

    private static RawN3Line? ParseLyricLine(string source, int sourceLine, long offsetUs, BudgetedImportList<LyricsImportIssue> issues)
    {
        List<RawPart> parts = [];
        StringBuilder plain = new();

        void FlushPlain()
        {
            if (plain.Length == 0) return;
            parts.Add(new PlainPart(plain.ToString()));
            plain.Clear();
        }

        for (int i = 0; i < source.Length;)
        {
            if (source[i] == '[' && TryReadTime(source, i, offsetUs, out long timestamp, out int consumed))
            {
                FlushPlain();
                parts.Add(new TimePart(timestamp));
                i += consumed;
                continue;
            }
            plain.Append(source[i++]);
        }
        FlushPlain();

        List<TextSpan> spans = [];
        StringBuilder lineTextBuilder = new();
        long? pendingTime = null;
        long? firstTime = null;
        long? explicitLineEnd = null;

        void CloseOpenSpan(long endUs)
        {
            if (spans.Count > 0 && spans[^1].StartUs is not null && spans[^1].EndUs is null)
                spans[^1].EndUs = endUs;
        }

        for (int i = 0; i < parts.Count; i++)
        {
            switch (parts[i])
            {
                case TimePart timePart:
                    CloseOpenSpan(timePart.TimeUs);
                    pendingTime = timePart.TimeUs;
                    firstTime ??= timePart.TimeUs;
                    if (i == parts.Count - 1)
                        explicitLineEnd = timePart.TimeUs;
                    break;

                case PlainPart plainPart:
                    if (plainPart.Text.Length == 0)
                        break;

                    int startOffset = lineTextBuilder.Length;
                    lineTextBuilder.Append(plainPart.Text);
                    int endOffset = lineTextBuilder.Length;

                    bool isWhitespaceOnly = string.IsNullOrWhiteSpace(plainPart.Text);
                    bool followedByBoundary = i + 1 >= parts.Count || parts[i + 1] is TimePart;
                    if (isWhitespaceOnly && pendingTime is not null && spans.Count > 0 && followedByBoundary)
                    {
                        spans.Add(new TextSpan(startOffset, endOffset, null, null));
                        pendingTime = null;
                    }
                    else if (pendingTime is { } startUs)
                    {
                        spans.Add(new TextSpan(startOffset, endOffset, startUs, null));
                        pendingTime = null;
                    }
                    else
                    {
                        spans.Add(new TextSpan(startOffset, endOffset, null, null));
                    }
                    break;
            }
        }

        string lineText = lineTextBuilder.ToString();
        if (lineText.Length == 0)
            return null;

        if (firstTime is null)
        {
            issues.Add(Warning(LyricsImportIssueKind.TextWithoutTimestamp, sourceLine, source,
                "N3 歌词行缺少起始时间标签，按未计时文本跳过。"));
            return null;
        }

        return new RawN3Line(sourceLine, lineText, firstTime.Value, explicitLineEnd, spans);
    }

    private static long ResolveLineEnd(
        List<RawN3Line> lines,
        int index,
        long lineStart,
        LyricsImportContext context,
        BudgetedImportList<LyricsImportIssue> issues,
        ref int derivedLineEnds,
        ref int fallbackLineEnds)
    {
        RawN3Line current = lines[index];
        if (current.ExplicitLineEndUs is { } explicitEnd && explicitEnd > lineStart)
            return explicitEnd;

        long? maxKnown = null;
        foreach (TextSpan span in current.Spans)
        {
            if (span.EndUs is { } sEnd && (maxKnown is null || sEnd > maxKnown.Value)) maxKnown = sEnd;
            if (span.StartUs is { } sStart && (maxKnown is null || sStart > maxKnown.Value)) maxKnown = sStart;
        }

        if (index + 1 < lines.Count && lines[index + 1].StartUs > lineStart)
        {
            derivedLineEnds++;
            long nextStart = lines[index + 1].StartUs;
            return maxKnown is { } known && known > nextStart ? known : nextStart;
        }

        if (context.MediaDurationUs is { } mediaEnd && mediaEnd > lineStart)
        {
            derivedLineEnds++;
            return maxKnown is { } known && known > mediaEnd ? known : mediaEnd;
        }

        fallbackLineEnds++;
        long fallback = Math.Max(lineStart + context.FallbackLineDurationUs, (maxKnown ?? lineStart) + 10_000L);
        issues.Add(new LyricsImportIssue(
            LyricsImportIssueKind.LineEndFallback,
            IssueSeverity.Warning,
            current.SourceLine,
            current.Text,
            $"行终点无法由行尾标签或下一行推导，已按兜底时长 {TimeUs.ToSeconds(fallback - lineStart):0.###} 秒结束。"));
        return fallback;
    }

    private static LyricLine BuildLine(
        RawN3Line row,
        TimeRange lineRange,
        RubyDefinition[] definitions,
        LyricsIdAllocator ids,
        BudgetedImportList<LyricsImportIssue> issues,
        LyricsImportPreparationGuard? guard)
    {
        // 先为每段正文补齐缺省终点（下一个计时段起点或行终点）
        for (int i = 0; i < row.Spans.Count; i++)
        {
            if (row.Spans[i].StartUs is not null && row.Spans[i].EndUs is null)
            {
                long nextEnd = lineRange.EndUs;
                for (int next = i + 1; next < row.Spans.Count; next++)
                {
                    if (row.Spans[next].StartUs is { } nextStart)
                    {
                        nextEnd = nextStart;
                        break;
                    }
                }
                row.Spans[i].EndUs = nextEnd;
            }
        }

        List<RubyOccurrence> occurrences = ResolveRubyOccurrences(row, lineRange, definitions, issues);

        string lineId = ids.NextLineId();
        ImmutableArray<LyricToken>.Builder tokens = ImmutableArray.CreateBuilder<LyricToken>();
        ImmutableArray<RubyAnnotation>.Builder rubies = ImmutableArray.CreateBuilder<RubyAnnotation>();
        long previousEnd = lineRange.StartUs;
        int cursor = 0;

        void EmitPlainSlice(int from, int to)
        {
            if (to <= from) return;
            foreach (TextSpan span in row.Spans)
            {
                int start = Math.Max(from, span.StartOffset);
                int end = Math.Min(to, span.EndOffset);
                if (end <= start) continue;

                // 仅当该片段起点就是原时间标签边界、且未被注音在内部切碎时才赋予导入时间，避免制造重叠区间。
                bool alignedWithSpan = start == span.StartOffset && end == span.EndOffset;
                TimeRange? tokenTime = null;
                TimingStatus status = TimingStatus.Missing;
                if (alignedWithSpan && span.StartUs is { } rawStart && span.EndUs is { } rawEnd)
                    (tokenTime, status, previousEnd) = ClampTokenTime(rawStart, rawEnd, lineRange, previousEnd, row.SourceLine, row.Text[start..end], issues);

                tokens.Add(LyricsImportPreparationGuard.Token(guard, ids.NextTokenId(), row.Text[start..end], tokenTime, status));
            }
        }

        foreach (RubyOccurrence occ in occurrences)
        {
            EmitPlainSlice(cursor, occ.Start);

            string baseText = row.Text[occ.Start..occ.End];
            (long? rawBaseStart, long? rawBaseEnd) = ResolveOccurrenceTiming(row, occ.Start, occ.End, lineRange);

            TimeRange? tokenTime = null;
            TimingStatus tokenStatus = TimingStatus.Missing;
            if (rawBaseStart is { } bStart && rawBaseEnd is { } bEnd)
                (tokenTime, tokenStatus, previousEnd) = ClampTokenTime(bStart, bEnd, lineRange, previousEnd, row.SourceLine, baseText, issues);

            ImmutableArray<RubyTextSegment> segments = ParseRubyReading(
                occ.Definition.Reading, tokenTime, lineRange, row.SourceLine, ids, issues);
            if (TryComputeRubyEnvelope(segments, out TimeRange rubyEnvelope))
            {
                // 绝对时间真理基于读音：当 Ruby 分段自带时间时，父级 Token 时间严格取 Ruby 分段包络。
                tokenTime = rubyEnvelope;
                tokenStatus = TimingStatus.Imported;
                previousEnd = rubyEnvelope.EndUs;
            }

            LyricToken baseToken = LyricsImportPreparationGuard.Token(guard, ids.NextTokenId(), baseText, tokenTime, tokenStatus);
            tokens.Add(baseToken);

            if (!segments.IsEmpty)
            {
                rubies.Add(new RubyAnnotation
                {
                    Id = ids.NextRubyId(),
                    BaseTokenId = baseToken.Id,
                    Text = string.Concat(segments.Select(seg => seg.Text)),
                    Segments = segments,
                });
            }

            cursor = occ.End;
        }

        EmitPlainSlice(cursor, row.Text.Length);

        return LyricLine.Create(lineId, row.Text, lineRange, TimingStatus.Imported, tokens.ToImmutable())
            with { RubyAnnotations = rubies.ToImmutable() };
    }

    private static bool TryComputeRubyEnvelope(ImmutableArray<RubyTextSegment> segments, out TimeRange envelope)
    {
        long minStart = long.MaxValue;
        long maxEnd = long.MinValue;
        foreach (RubyTextSegment seg in segments)
        {
            if (seg.Time is not { IsValid: true } time) continue;
            if (time.StartUs < minStart) minStart = time.StartUs;
            if (time.EndUs > maxEnd) maxEnd = time.EndUs;
        }

        if (minStart < maxEnd && minStart != long.MaxValue)
        {
            envelope = TimeRange.Create(minStart, maxEnd);
            return true;
        }

        envelope = default;
        return false;
    }

    private static List<RubyOccurrence> ResolveRubyOccurrences(
        RawN3Line row,
        TimeRange lineRange,
        RubyDefinition[] definitions,
        BudgetedImportList<LyricsImportIssue> issues)
    {
        // 按规范：同一亲文字位置命中多条 @Ruby 时，编号靠后的覆盖靠前的（含空读音取消规则）。
        Dictionary<(int Start, int End), RubyDefinition> winnerBySpan = [];
        string lineText = row.Text;

        foreach (RubyDefinition def in definitions)
        {
            int searchFrom = 0;
            while ((searchFrom = lineText.IndexOf(def.BaseText, searchFrom, StringComparison.Ordinal)) >= 0)
            {
                int end = searchFrom + def.BaseText.Length;
                long occurrenceStart = EffectiveStartAt(row, searchFrom, lineRange.StartUs);
                if (occurrenceStart >= def.AppliesFrom && occurrenceStart <= def.AppliesThrough)
                    winnerBySpan[(searchFrom, end)] = def;

                searchFrom = end;
            }
        }

        // 过滤掉被空读音取消的条目，然后按最长优先、位置优先解决不同亲文字间的部分重叠。
        List<RubyOccurrence> candidates = [.. winnerBySpan
            .Where(pair => pair.Value.Reading.Length > 0)
            .Select(pair => new RubyOccurrence(pair.Key.Start, pair.Key.End, pair.Value))
            .OrderByDescending(occ => occ.End - occ.Start)
            .ThenByDescending(occ => occ.Definition.Number)
            .ThenBy(occ => occ.Start)];

        List<RubyOccurrence> accepted = [];
        foreach (RubyOccurrence candidate in candidates)
        {
            if (accepted.Any(existing => candidate.Start < existing.End && existing.Start < candidate.End))
            {
                issues.Add(Warning(LyricsImportIssueKind.DiscardedFeature, row.SourceLine, candidate.Definition.BaseText,
                    "重叠的 @Ruby 亲文字无法唯一绑定，已忽略较短或较早的注音定义。"));
                continue;
            }
            accepted.Add(candidate);
        }

        accepted.Sort((left, right) => left.Start.CompareTo(right.Start));
        return accepted;
    }

    private static (long? StartUs, long? EndUs) ResolveOccurrenceTiming(RawN3Line row, int startOffset, int endOffset, TimeRange lineRange)
    {
        // 如果亲文字正好对齐原时间标签边界（含跨多个相邻逐字标签合并为一个词，如 [11:00]名[11:50]前[12:00]，
        // 或仅被标点/空白包裹如 [10:00]「君」[11:00]、[11:00]名前！[12:00]），提取对应起止时间。
        TextSpan? firstSpan = row.Spans.FirstOrDefault(span =>
            span.StartUs is not null
            && span.StartOffset <= startOffset
            && span.EndOffset > startOffset
            && IsOnlyNonContent(row.Text.AsSpan(span.StartOffset, startOffset - span.StartOffset)));
        if (firstSpan is null)
            return (null, null);

        long startUs = firstSpan.StartUs!.Value;
        TextSpan? lastSpan = row.Spans.LastOrDefault(span =>
            span.StartOffset < endOffset
            && span.EndOffset >= endOffset
            && IsOnlyNonContent(row.Text.AsSpan(endOffset, span.EndOffset - endOffset)));
        if (lastSpan is null)
            return (null, null);

        long? endUs = lastSpan.EndUs;
        if (endUs is null)
        {
            foreach (TextSpan span in row.Spans)
            {
                if (span.StartOffset >= lastSpan.EndOffset && span.StartUs is { } nextStart)
                {
                    endUs = nextStart;
                    break;
                }
            }
            endUs ??= lineRange.EndUs;
        }

        return (startUs, endUs);
    }

    private static bool IsOnlyNonContent(ReadOnlySpan<char> text)
    {
        foreach (char ch in text)
        {
            if (char.IsLetterOrDigit(ch))
                return false;
        }
        return true;
    }

    private static long EffectiveStartAt(RawN3Line row, int offset, long fallback)
    {
        long result = fallback;
        foreach (TextSpan span in row.Spans)
        {
            if (span.StartOffset > offset) break;
            if (span.StartUs is { } start) result = start;
        }
        return result;
    }

    private static (TimeRange? Time, TimingStatus Status, long PreviousEnd) ClampTokenTime(
        long rawStart,
        long rawEnd,
        TimeRange lineRange,
        long previousEnd,
        int sourceLine,
        string text,
        BudgetedImportList<LyricsImportIssue> issues)
    {
        long start = Math.Clamp(rawStart, Math.Max(lineRange.StartUs, previousEnd), Math.Max(lineRange.StartUs, lineRange.EndUs - 1));
        long end = Math.Clamp(rawEnd, start, lineRange.EndUs);
        if (end <= start)
        {
            issues.Add(Warning(LyricsImportIssueKind.WordTimesNotIncreasing, sourceLine, text,
                $"元素「{text}」的时间区间无效，已按未定时保留。"));
            return (null, TimingStatus.Missing, previousEnd);
        }

        if (start != rawStart || end != rawEnd)
        {
            issues.Add(new LyricsImportIssue(
                LyricsImportIssueKind.WordTimeOutsideLine,
                IssueSeverity.Info,
                sourceLine,
                text,
                $"元素「{text}」的时间已调整至合法行区间（原文 {TimeUs.ToSeconds(rawStart):0.###}~{TimeUs.ToSeconds(rawEnd):0.###} 秒）。"));
        }

        return (TimeRange.Create(start, end), TimingStatus.Imported, end);
    }

    private static ImmutableArray<RubyTextSegment> ParseRubyReading(
        string source,
        TimeRange? baseTime,
        TimeRange lineRange,
        int sourceLine,
        LyricsIdAllocator ids,
        BudgetedImportList<LyricsImportIssue> issues)
    {
        List<(int Offset, long RelativeUs)> boundaries = [];
        StringBuilder readingBuilder = new(source.Length);
        for (int i = 0; i < source.Length;)
        {
            if (source[i] == '[' && TryReadRelativeTime(source, i, out long relative, out int consumed))
            {
                boundaries.Add((readingBuilder.Length, relative));
                i += consumed;
                continue;
            }
            readingBuilder.Append(source[i++]);
        }

        string reading = readingBuilder.ToString();
        if (reading.Length == 0)
            return [];

        if (boundaries.Count == 0 || baseTime is not { IsValid: true } parent)
            return [RubyTextSegment.Create(ids.NextRubySegmentId(), reading, null, TimingStatus.Missing)];

        ImmutableArray<RubyTextSegment>.Builder result = ImmutableArray.CreateBuilder<RubyTextSegment>();
        int cursor = 0;
        long currentRelative = 0L;
        int boundaryIndex = 0;

        if (boundaries[0].Offset == 0)
        {
            currentRelative = boundaries[0].RelativeUs;
            boundaryIndex++;
        }

        long prevSegEnd = parent.StartUs;
        while (cursor < reading.Length)
        {
            int nextOffset = boundaryIndex < boundaries.Count ? boundaries[boundaryIndex].Offset : reading.Length;
            if (nextOffset > cursor)
            {
                long nextRelative = boundaryIndex < boundaries.Count
                    ? boundaries[boundaryIndex].RelativeUs
                    : parent.EndUs - parent.StartUs;

                long rawStart = checked(parent.StartUs + currentRelative);
                long rawEnd = checked(parent.StartUs + nextRelative);
                long start = Math.Clamp(rawStart, Math.Max(parent.StartUs, prevSegEnd), Math.Max(parent.StartUs, parent.EndUs - 1));
                long end = Math.Clamp(rawEnd, start, parent.EndUs);
                string piece = reading[cursor..nextOffset];

                if (end > start)
                {
                    result.Add(RubyTextSegment.Create(ids.NextRubySegmentId(), piece, TimeRange.Create(start, end), TimingStatus.Imported));
                    prevSegEnd = end;
                }
                else
                {
                    issues.Add(Warning(LyricsImportIssueKind.WordTimeOutsideLine, sourceLine, piece,
                        $"@Ruby 读音片段「{piece}」的相对时间无效或逆转，已按未定时片段保留文本。"));
                    result.Add(RubyTextSegment.Create(ids.NextRubySegmentId(), piece, null, TimingStatus.Missing));
                }

                cursor = nextOffset;
            }

            if (boundaryIndex < boundaries.Count && boundaries[boundaryIndex].Offset <= cursor)
            {
                currentRelative = boundaries[boundaryIndex].RelativeUs;
                boundaryIndex++;
            }
            else if (nextOffset == reading.Length)
            {
                break;
            }
        }

        return result.ToImmutable();
    }

    private static bool TryAbsoluteTime(string value, long offsetUs, out long timeUs)
    {
        timeUs = 0;
        string trimmed = value.Trim();
        if (trimmed.Length >= 2 && trimmed[0] == '[' && trimmed[^1] == ']')
            trimmed = trimmed[1..^1];
        if (!LrcTimeTagParser.TryParse(trimmed, out long parsed))
            return false;
        timeUs = Math.Clamp(parsed + offsetUs, 0L, MaximumN3TimeUs);
        return true;
    }

    private static bool TryReadTime(string source, int start, long offsetUs, out long timeUs, out int consumed)
    {
        timeUs = 0;
        consumed = 0;
        int close = source.IndexOf(']', start + 1);
        if (close <= start + 1 || !LrcTimeTagParser.TryParse(source.AsSpan(start + 1, close - start - 1), out long parsed))
            return false;
        timeUs = Math.Clamp(parsed + offsetUs, 0L, MaximumN3TimeUs);
        consumed = close - start + 1;
        return true;
    }

    private static bool TryReadRelativeTime(string source, int start, out long timeUs, out int consumed)
    {
        timeUs = 0;
        consumed = 0;
        int close = source.IndexOf(']', start + 1);
        if (close <= start + 1 || !LrcTimeTagParser.TryParse(source.AsSpan(start + 1, close - start - 1), out timeUs))
            return false;
        consumed = close - start + 1;
        return true;
    }

    private static string DecodeCommaEntity(string value) =>
        value.Replace("&#44;", ",", StringComparison.OrdinalIgnoreCase);

    private static LyricsImportIssue Warning(LyricsImportIssueKind kind, int line, string raw, string message) =>
        new(kind, IssueSeverity.Warning, line, raw, message);

    [GeneratedRegex(@"^\s*@Ruby([1-9][0-9]*)=(.*)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex RubyTagSingleLineRegex();

    [GeneratedRegex(@"^\s*@Ruby[1-9][0-9]*=", RegexOptions.IgnoreCase | RegexOptions.Multiline | RegexOptions.CultureInvariant)]
    private static partial Regex RubyTagLineRegex();

    [GeneratedRegex(@"^\s*@(?:Offset|HeadOffset|Title|Artist|Album|TaggingBy|SilencemSec|TimeRatio)=", RegexOptions.IgnoreCase | RegexOptions.Multiline | RegexOptions.CultureInvariant)]
    private static partial Regex N3AtTagLineRegex();

    [GeneratedRegex(@"\[\d{1,3}:\d{2}(?:[:.]\d{1,3})?\]", RegexOptions.CultureInvariant)]
    private static partial Regex BracketTimeRegex();

    private abstract record RawPart;
    private sealed record TimePart(long TimeUs) : RawPart;
    private sealed record PlainPart(string Text) : RawPart;

    private sealed class TextSpan(int startOffset, int endOffset, long? startUs, long? endUs)
    {
        public int StartOffset { get; } = startOffset;
        public int EndOffset { get; } = endOffset;
        public long? StartUs { get; } = startUs;
        public long? EndUs { get; set; } = endUs;
    }

    private sealed record RubyDefinition(int Number, int DeclarationOrder, string BaseText, string Reading, long AppliesFrom, long AppliesThrough, int SourceLine);
    private sealed record RubyOccurrence(int Start, int End, RubyDefinition Definition);
    private sealed record RawN3Line(int SourceLine, string Text, long StartUs, long? ExplicitLineEndUs, List<TextSpan> Spans);
}
