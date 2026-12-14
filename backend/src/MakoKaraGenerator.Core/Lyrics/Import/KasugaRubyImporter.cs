using System.Collections.Immutable;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics.Lrc;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Core.Lyrics.Import;

/// <summary>
/// 导入 RhythmicaLyrics「春日向けテキスト」（春日向注音，单注音）歌词文件。
/// </summary>
/// <remarks>
/// <para>
/// 支持带逐字/逐拍时间轴的春日向格式：
/// <c>[00:09:00]あ{君|[00:10:00]き[00:10:30]み}[00:10:60]</c>，
/// 以及正文侧内嵌时间标签的格式（<c>{for[00:00:20]ever|[00:00:10]フォー[00:00:20]エ[00:00:30]ヴァー}</c>），
/// 也支持不含时间标签的纯注音文本（<c>ずっと{知|し}り{得|え}ない</c>，按未打轴保留注音）。
/// </para>
/// <para>
/// 按 RhythmicaLyrics 官方「春日向けテキスト」规范：花括号 <c>{正文|读音}</c> 左侧不要求重复时间标签，
/// 读音侧首个时间标签同时作为该正文元素的起始时间；行尾或后续时间标签作为前一个元素及其末段注音的终点。
/// </para>
/// </remarks>
public sealed partial class KasugaRubyImporter : ILyricsImporter
{
    private const long MaximumTimeUs = 5_999_990_000L;

    /// <summary>导入器标识。</summary>
    public const string IdValue = "kasuga";

    /// <inheritdoc/>
    public string Id => IdValue;

    /// <inheritdoc/>
    public string DisplayName => "春日向注音（Kasuga）";

    /// <inheritdoc/>
    public string SourceFormat => "春日向けテキスト（[mm:ss:cc]正文 与 {汉字|[mm:ss:cc]假名}）";

    /// <inheritdoc/>
    public bool CanImport(string fileName, ReadOnlySpan<byte> header)
    {
        ArgumentNullException.ThrowIfNull(fileName);
        if (header.IsEmpty)
            return false;

        string sample = Encoding.UTF8.GetString(header);
        if (LooksLikeOtherStructuredFormat(sample))
            return false;

        return KasugaRubyBlockRegex().IsMatch(sample);
    }

    /// <inheritdoc/>
    public string MatchReason(string fileName, ReadOnlySpan<byte> header) =>
        "文件含春日向 {正文|读音} 注音块，按春日向注音格式导入";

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
        long offsetUs = 0;
        List<string> discarded = [];
        List<RawKasugaLine> rawLines = [];
        int skippedLines = 0;

        for (int rowIndex = 0; rowIndex < sourceRows.Length; rowIndex++)
        {
            string source = sourceRows[rowIndex];
            if (string.IsNullOrWhiteSpace(source))
                continue;

            string trimmed = source.Trim();
            if (TryHandleHeaderTag(trimmed, rowIndex + 1, ref offsetUs, discarded, issues))
                continue;

            RawKasugaLine? parsed = ParseLine(source, rowIndex + 1, offsetUs, issues);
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
            RawKasugaLine raw = rawLines[i];
            if (!raw.HasTiming)
            {
                builtLines.Add(BuildUntimedLine(raw, ids, context.PreparationGuard));
                continue;
            }

            long lineStart = Math.Max(0L, raw.LineStartUs!.Value);
            long lineEnd = ResolveLineEnd(rawLines, i, lineStart, context, issues, ref derivedLineEnds, ref fallbackLineEnds);
            builtLines.Add(BuildTimedLine(raw, TimeRange.Create(lineStart, lineEnd), ids, issues, context.PreparationGuard));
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

    private static bool TryHandleHeaderTag(
        string trimmed,
        int sourceLine,
        ref long offsetUs,
        List<string> discarded,
        BudgetedImportList<LyricsImportIssue> issues)
    {
        if (trimmed.StartsWith("@Offset=", StringComparison.OrdinalIgnoreCase))
        {
            if (long.TryParse(trimmed.AsSpan(8).Trim(), NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long offsetMs))
                offsetUs = (long)Int128.Clamp((Int128)offsetMs * 1000L, -MaximumTimeUs, MaximumTimeUs);
            else
                issues.Add(new LyricsImportIssue(LyricsImportIssueKind.MalformedTag, IssueSeverity.Warning, sourceLine, trimmed, "@Offset 必须是毫秒整数。"));
            return true;
        }

        if (trimmed.StartsWith('@') && trimmed.Contains('=', StringComparison.Ordinal))
        {
            discarded.Add(trimmed.Split('=', 2)[0]);
            return true;
        }

        if (trimmed.StartsWith('[') && trimmed.EndsWith(']') && trimmed.IndexOf(']') == trimmed.Length - 1)
        {
            ReadOnlySpan<char> inner = trimmed.AsSpan(1, trimmed.Length - 2);
            int colon = inner.IndexOf(':');
            if (colon > 0 && !LrcTimeTagParser.TryParse(inner, out _))
            {
                ReadOnlySpan<char> key = inner[..colon].Trim();
                ReadOnlySpan<char> value = inner[(colon + 1)..].Trim();
                if (key.Equals("offset", StringComparison.OrdinalIgnoreCase))
                {
                    if (long.TryParse(value, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out long offsetMs))
                        offsetUs = (long)Int128.Clamp((Int128)offsetMs * 1000L, -MaximumTimeUs, MaximumTimeUs);
                    else
                        issues.Add(new LyricsImportIssue(LyricsImportIssueKind.MalformedTag, IssueSeverity.Warning, sourceLine, trimmed, "[offset:...] 必须是毫秒整数。"));
                    return true;
                }

                if (key.Equals("ti", StringComparison.OrdinalIgnoreCase)
                    || key.Equals("ar", StringComparison.OrdinalIgnoreCase)
                    || key.Equals("al", StringComparison.OrdinalIgnoreCase)
                    || key.Equals("by", StringComparison.OrdinalIgnoreCase)
                    || key.Equals("au", StringComparison.OrdinalIgnoreCase)
                    || key.Equals("length", StringComparison.OrdinalIgnoreCase)
                    || key.Equals("re", StringComparison.OrdinalIgnoreCase)
                    || key.Equals("ve", StringComparison.OrdinalIgnoreCase))
                {
                    return true;
                }
            }
        }

        return false;
    }

    private static RawKasugaLine? ParseLine(string source, int sourceLine, long offsetUs, BudgetedImportList<LyricsImportIssue> issues)
    {
        List<RawPart> parts = TokenizeLine(source, sourceLine, offsetUs, issues);
        if (parts.Count == 0)
            return null;

        List<RawToken> tokens = [];
        long? pendingTime = null;
        long? lastTopTime = null;
        long? explicitLineEnd = null;
        bool hasAnyTiming = false;

        void CloseOpenToken(long endUs)
        {
            for (int t = tokens.Count - 1; t >= 0; t--)
            {
                RawToken candidate = tokens[t];
                if (candidate.StartUs is null)
                    continue;
                if (candidate.EndUs is null)
                {
                    candidate.EndUs = endUs;
                    if (candidate.RubySegments is { Count: > 0 } segs)
                    {
                        RawRubySegment lastSeg = segs[^1];
                        if (lastSeg.StartUs is not null && lastSeg.EndUs is null)
                            lastSeg.EndUs = endUs;
                    }
                }
                break;
            }
        }

        for (int index = 0; index < parts.Count; index++)
        {
            RawPart part = parts[index];
            switch (part)
            {
                case TimePart timePart:
                    hasAnyTiming = true;
                    CloseOpenToken(timePart.TimeUs);
                    pendingTime = timePart.TimeUs;
                    lastTopTime = timePart.TimeUs;
                    if (index == parts.Count - 1)
                        explicitLineEnd = timePart.TimeUs;
                    break;

                case PlainPart plainPart:
                    if (plainPart.Text.Length == 0)
                        break;

                    bool isWhitespaceOnly = string.IsNullOrWhiteSpace(plainPart.Text);
                    bool followedByBoundary = index + 1 >= parts.Count || parts[index + 1] is TimePart or RubyPart;
                    if (isWhitespaceOnly && pendingTime is not null && tokens.Count > 0 && followedByBoundary)
                    {
                        // 前一个 [ts] 已作为前一字收尾，紧随的空白属于词间停顿而非待唱音节。
                        tokens.Add(new RawToken(plainPart.Text, null, null, null));
                        pendingTime = null;
                        break;
                    }

                    if (pendingTime is { } startUs)
                    {
                        tokens.Add(new RawToken(plainPart.Text, startUs, null, null));
                        pendingTime = null;
                    }
                    else
                    {
                        tokens.Add(new RawToken(plainPart.Text, null, null, null));
                    }
                    break;

                case RubyPart rubyPart:
                    if (rubyPart.HasAnyTiming)
                        hasAnyTiming = true;

                    long? blockStart = rubyPart.FirstTimingUs ?? pendingTime;
                    if (blockStart is { } bStart)
                    {
                        hasAnyTiming = true;
                        CloseOpenToken(bStart);
                    }

                    // 消费前导 [ts]（若块内已有独立起点，前导 [ts] 已用于关闭前一个元素，不再沿用）。
                    pendingTime = null;

                    List<RawRubySegment> segments = [];
                    foreach (RawRubySegment seg in rubyPart.Segments)
                        segments.Add(new RawRubySegment(seg.Text, seg.StartUs, seg.EndUs));

                    // 若注音侧存在带时间片段，但首段前未写时间戳（如 [00:10:00]{為替|か[00:10:50]わ}），
                    // 首段承接块起点。
                    if (segments.Count > 0
                        && segments[0].StartUs is null
                        && segments.Any(s => s.StartUs is not null)
                        && blockStart is { } inheritedStart)
                    {
                        segments[0].StartUs = inheritedStart;
                    }

                    // 补齐同一注音块内部相邻片段的终点。
                    for (int s = 0; s < segments.Count; s++)
                    {
                        if (segments[s].StartUs is not null && segments[s].EndUs is null)
                        {
                            for (int next = s + 1; next < segments.Count; next++)
                            {
                                if (segments[next].StartUs is { } nextStart)
                                {
                                    segments[s].EndUs = nextStart;
                                    break;
                                }
                            }
                        }
                    }

                    long? blockEnd = rubyPart.TrailingEndUs;
                    if (blockEnd is { } explicitBlockEnd && segments.Count > 0)
                    {
                        RawRubySegment lastSeg = segments[^1];
                        if (lastSeg.StartUs is not null && lastSeg.EndUs is null)
                            lastSeg.EndUs = explicitBlockEnd;
                        if (index == parts.Count - 1)
                            explicitLineEnd = explicitBlockEnd;
                    }

                    tokens.Add(new RawToken(rubyPart.BaseText, blockStart, blockEnd, segments));
                    break;
            }
        }

        string lineText = string.Concat(tokens.Select(token => token.Text));
        if (lineText.Length == 0)
            return null;

        long? lineStart = null;
        foreach (RawToken token in tokens)
        {
            if (token.StartUs is { } start && (lineStart is null || start < lineStart.Value))
                lineStart = start;
        }
        lineStart ??= lastTopTime;

        return new RawKasugaLine(sourceLine, lineText, hasAnyTiming && lineStart is not null, lineStart, explicitLineEnd, tokens);
    }

    private static List<RawPart> TokenizeLine(string source, int sourceLine, long offsetUs, BudgetedImportList<LyricsImportIssue> issues)
    {
        List<RawPart> parts = [];
        StringBuilder plain = new();

        void FlushPlain()
        {
            if (plain.Length == 0)
                return;
            parts.Add(new PlainPart(plain.ToString()));
            plain.Clear();
        }

        for (int i = 0; i < source.Length;)
        {
            if (source[i] == '[' && TryReadTime(source, i, offsetUs, out long ts, out int consumed))
            {
                FlushPlain();
                parts.Add(new TimePart(ts));
                i += consumed;
                continue;
            }

            if (source[i] == '{')
            {
                int close = source.IndexOf('}', i + 1);
                int divider = close > i ? source.IndexOf('|', i + 1, close - i - 1) : -1;
                if (close > i && divider > i)
                {
                    string baseRaw = source[(i + 1)..divider];
                    string readingRaw = source[(divider + 1)..close];
                    RubyPart? parsedRuby = ParseRubyBlock(baseRaw, readingRaw, sourceLine, offsetUs, issues);
                    if (parsedRuby is not null)
                    {
                        FlushPlain();
                        parts.Add(parsedRuby);
                        i = close + 1;
                        continue;
                    }

                    plain.Append(source, i, close - i + 1);
                    i = close + 1;
                    continue;
                }

                int end = close > i ? close : source.Length - 1;
                issues.Add(new LyricsImportIssue(
                    LyricsImportIssueKind.MalformedTag,
                    IssueSeverity.Warning,
                    sourceLine,
                    source[i..(end + 1)],
                    "春日向注音块格式应为 {正文|读音}，已按普通文本保留。"));
            }

            plain.Append(source[i++]);
        }

        FlushPlain();
        return parts;
    }

    private static RubyPart? ParseRubyBlock(
        string baseRaw,
        string readingRaw,
        int sourceLine,
        long offsetUs,
        BudgetedImportList<LyricsImportIssue> issues)
    {
        // 剥离正文侧内嵌时间标签（如 {for[00:00:20]ever|[00:00:10]フォー[00:00:20]エ[00:00:30]ヴァー}）
        StringBuilder baseTextBuilder = new(baseRaw.Length);
        long? firstBaseTime = null;
        int baseExtraTimestamps = 0;
        for (int i = 0; i < baseRaw.Length;)
        {
            if (baseRaw[i] == '[' && TryReadTime(baseRaw, i, offsetUs, out long baseTs, out int consumed))
            {
                if (firstBaseTime is null && baseTextBuilder.Length == 0)
                    firstBaseTime = baseTs;
                else
                    baseExtraTimestamps++;
                i += consumed;
                continue;
            }
            baseTextBuilder.Append(baseRaw[i++]);
        }

        string baseText = baseTextBuilder.ToString();

        // 解析读音侧片段与时间标签（如 [00:10:00]き[00:10:30]み）
        List<RawRubySegment> segments = [];
        StringBuilder segText = new();
        long? currentSegStart = null;
        long? firstReadingTime = null;
        long? trailingEndUs = null;
        bool readingHasTiming = false;

        void FlushSegment()
        {
            if (segText.Length == 0)
                return;
            segments.Add(new RawRubySegment(segText.ToString(), currentSegStart, null));
            segText.Clear();
            currentSegStart = null;
        }

        for (int i = 0; i < readingRaw.Length;)
        {
            if (readingRaw[i] == '[' && TryReadTime(readingRaw, i, offsetUs, out long readTs, out int consumed))
            {
                readingHasTiming = true;
                firstReadingTime ??= readTs;
                FlushSegment();
                currentSegStart = readTs;
                i += consumed;
                continue;
            }
            segText.Append(readingRaw[i++]);
        }

        if (segText.Length > 0)
        {
            FlushSegment();
        }
        else if (currentSegStart is { } endTs && segments.Count > 0)
        {
            // 读音侧末尾带有收尾时间戳，例如 {君|[00:10:00]き[00:10:30]み[00:10:60]}
            trailingEndUs = endTs;
        }

        if (baseText.Length == 0 || segments.Count == 0)
        {
            issues.Add(new LyricsImportIssue(
                LyricsImportIssueKind.MalformedTag,
                IssueSeverity.Warning,
                sourceLine,
                "{" + baseRaw + "|" + readingRaw + "}",
                "春日向注音块的正文和读音都不能为空。"));
            return null;
        }

        if (baseExtraTimestamps > 0)
        {
            issues.Add(new LyricsImportIssue(
                LyricsImportIssueKind.DiscardedFeature,
                IssueSeverity.Info,
                sourceLine,
                baseRaw,
                "注音块正文侧的字内细分时间在单元素注音模型中按整体正文时间合并，读音侧时间已完整保留。"));
        }

        long? firstTiming = firstReadingTime ?? firstBaseTime;
        bool hasAnyTiming = readingHasTiming || firstBaseTime is not null;
        return new RubyPart(baseText, segments, firstTiming, trailingEndUs, hasAnyTiming);
    }

    private static long ResolveLineEnd(
        List<RawKasugaLine> lines,
        int index,
        long lineStart,
        LyricsImportContext context,
        BudgetedImportList<LyricsImportIssue> issues,
        ref int derivedLineEnds,
        ref int fallbackLineEnds)
    {
        RawKasugaLine current = lines[index];
        if (current.ExplicitLineEndUs is { } explicitEnd && explicitEnd > lineStart)
            return explicitEnd;

        long? maxKnownTime = null;
        foreach (RawToken token in current.Tokens)
        {
            if (token.EndUs is { } tEnd && (maxKnownTime is null || tEnd > maxKnownTime.Value))
                maxKnownTime = tEnd;
            if (token.StartUs is { } tStart && (maxKnownTime is null || tStart > maxKnownTime.Value))
                maxKnownTime = tStart;
        }

        for (int next = index + 1; next < lines.Count; next++)
        {
            if (lines[next].HasTiming && lines[next].LineStartUs is { } nextStart && nextStart > lineStart)
            {
                derivedLineEnds++;
                return maxKnownTime is { } known && known > nextStart ? known : nextStart;
            }
        }

        if (context.MediaDurationUs is { } mediaEnd && mediaEnd > lineStart)
        {
            derivedLineEnds++;
            return maxKnownTime is { } known && known > mediaEnd ? known : mediaEnd;
        }

        fallbackLineEnds++;
        long fallback = Math.Max(lineStart + context.FallbackLineDurationUs, (maxKnownTime ?? lineStart) + 10_000L);
        issues.Add(new LyricsImportIssue(
            LyricsImportIssueKind.LineEndFallback,
            IssueSeverity.Warning,
            current.SourceLine,
            current.Text,
            $"行终点无法由行尾标签或下一行推导，已按兜底时长 {TimeUs.ToSeconds(fallback - lineStart):0.###} 秒结束。"));
        return fallback;
    }

    private static LyricLine BuildUntimedLine(RawKasugaLine raw, LyricsIdAllocator ids, LyricsImportPreparationGuard? guard)
    {
        string lineId = ids.NextLineId();
        ImmutableArray<LyricToken>.Builder tokens = ImmutableArray.CreateBuilder<LyricToken>(raw.Tokens.Count);
        ImmutableArray<RubyAnnotation>.Builder rubies = ImmutableArray.CreateBuilder<RubyAnnotation>();

        foreach (RawToken item in raw.Tokens)
        {
            LyricToken token = LyricsImportPreparationGuard.Token(guard, ids.NextTokenId(), item.Text);
            tokens.Add(token);
            if (item.RubySegments is { Count: > 0 })
            {
                ImmutableArray<RubyTextSegment> segments =
                [
                    .. item.RubySegments.Select(seg => RubyTextSegment.Create(ids.NextRubySegmentId(), seg.Text, null, TimingStatus.Missing))
                ];
                rubies.Add(new RubyAnnotation
                {
                    Id = ids.NextRubyId(),
                    BaseTokenId = token.Id,
                    Text = string.Concat(segments.Select(s => s.Text)),
                    Segments = segments,
                });
            }
        }

        return LyricLine.Create(lineId, raw.Text, time: null, timingStatus: TimingStatus.Missing, tokens: tokens.MoveToImmutable())
            with { RubyAnnotations = rubies.ToImmutable() };
    }

    private static LyricLine BuildTimedLine(
        RawKasugaLine raw,
        TimeRange lineRange,
        LyricsIdAllocator ids,
        BudgetedImportList<LyricsImportIssue> issues,
        LyricsImportPreparationGuard? guard)
    {
        string lineId = ids.NextLineId();
        ImmutableArray<LyricToken>.Builder tokens = ImmutableArray.CreateBuilder<LyricToken>(raw.Tokens.Count);
        ImmutableArray<RubyAnnotation>.Builder rubies = ImmutableArray.CreateBuilder<RubyAnnotation>();
        long previousEnd = lineRange.StartUs;

        for (int i = 0; i < raw.Tokens.Count; i++)
        {
            RawToken item = raw.Tokens[i];
            TimeRange? tokenTime = null;
            TimingStatus tokenStatus = TimingStatus.Missing;

            if (item.StartUs is { } rawStart)
            {
                long rawEnd = item.EndUs ?? FindNextStart(raw.Tokens, i + 1) ?? lineRange.EndUs;
                long start = Math.Clamp(rawStart, Math.Max(lineRange.StartUs, previousEnd), Math.Max(lineRange.StartUs, lineRange.EndUs - 1));
                long end = Math.Clamp(rawEnd, start, lineRange.EndUs);

                if (end > start)
                {
                    if (start != rawStart || end != rawEnd)
                    {
                        issues.Add(new LyricsImportIssue(
                            LyricsImportIssueKind.WordTimeOutsideLine,
                            IssueSeverity.Info,
                            raw.SourceLine,
                            item.Text,
                            $"元素「{item.Text}」的时间已调整至合法行区间（原文 {TimeUs.ToSeconds(rawStart):0.###}~{TimeUs.ToSeconds(rawEnd):0.###} 秒）。"));
                    }

                    tokenTime = TimeRange.Create(start, end);
                    tokenStatus = TimingStatus.Imported;
                    previousEnd = end;
                }
                else
                {
                    issues.Add(new LyricsImportIssue(
                        LyricsImportIssueKind.WordTimesNotIncreasing,
                        IssueSeverity.Warning,
                        raw.SourceLine,
                        item.Text,
                        $"元素「{item.Text}」的时间区间无效，已按未定时保留。"));
                }
            }

            ImmutableArray<RubyTextSegment> segments = [];
            if (item.RubySegments is { Count: > 0 })
            {
                segments = BuildRubySegments(item.RubySegments, tokenTime, lineRange, raw.SourceLine, ids, issues);
                if (TryComputeRubyEnvelope(segments, out TimeRange rubyEnvelope))
                {
                    // 绝对时间真理基于读音：父级正文 Token 时间严格取其 Ruby 分段的包络。
                    tokenTime = rubyEnvelope;
                    tokenStatus = TimingStatus.Imported;
                    previousEnd = rubyEnvelope.EndUs;
                }
            }

            LyricToken token = LyricsImportPreparationGuard.Token(guard, ids.NextTokenId(), item.Text, tokenTime, tokenStatus);
            tokens.Add(token);

            if (!segments.IsEmpty)
            {
                rubies.Add(new RubyAnnotation
                {
                    Id = ids.NextRubyId(),
                    BaseTokenId = token.Id,
                    Text = string.Concat(segments.Select(s => s.Text)),
                    Segments = segments,
                });
            }
        }

        return LyricLine.Create(lineId, raw.Text, lineRange, TimingStatus.Imported, tokens.MoveToImmutable())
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

    private static ImmutableArray<RubyTextSegment> BuildRubySegments(
        List<RawRubySegment> rawSegments,
        TimeRange? parentTime,
        TimeRange lineRange,
        int sourceLine,
        LyricsIdAllocator ids,
        BudgetedImportList<LyricsImportIssue> issues)
    {
        TimeRange bounds = parentTime ?? lineRange;
        ImmutableArray<RubyTextSegment>.Builder result = ImmutableArray.CreateBuilder<RubyTextSegment>(rawSegments.Count);
        long prevEnd = bounds.StartUs;

        for (int i = 0; i < rawSegments.Count; i++)
        {
            RawRubySegment seg = rawSegments[i];
            if (seg.StartUs is not { } rawStart)
            {
                result.Add(RubyTextSegment.Create(ids.NextRubySegmentId(), seg.Text, null, TimingStatus.Missing));
                continue;
            }

            long rawEnd = seg.EndUs ?? FindNextSegmentStart(rawSegments, i + 1) ?? bounds.EndUs;
            long start = Math.Clamp(rawStart, Math.Max(bounds.StartUs, prevEnd), Math.Max(bounds.StartUs, bounds.EndUs - 1));
            long end = Math.Clamp(rawEnd, start, bounds.EndUs);

            if (end > start)
            {
                result.Add(RubyTextSegment.Create(ids.NextRubySegmentId(), seg.Text, TimeRange.Create(start, end), TimingStatus.Imported));
                prevEnd = end;
            }
            else
            {
                issues.Add(new LyricsImportIssue(
                    LyricsImportIssueKind.WordTimeOutsideLine,
                    IssueSeverity.Warning,
                    sourceLine,
                    seg.Text,
                    $"注音片段「{seg.Text}」的时间无效，已按未定时片段保留文本。"));
                result.Add(RubyTextSegment.Create(ids.NextRubySegmentId(), seg.Text, null, TimingStatus.Missing));
            }
        }

        return result.ToImmutable();
    }

    private static long? FindNextStart(List<RawToken> tokens, int fromIndex)
    {
        for (int i = fromIndex; i < tokens.Count; i++)
            if (tokens[i].StartUs is { } start) return start;
        return null;
    }

    private static long? FindNextSegmentStart(List<RawRubySegment> segments, int fromIndex)
    {
        for (int i = fromIndex; i < segments.Count; i++)
            if (segments[i].StartUs is { } start) return start;
        return null;
    }

    private static bool TryReadTime(string source, int start, long offsetUs, out long timeUs, out int consumed)
    {
        timeUs = 0;
        consumed = 0;
        int close = source.IndexOf(']', start + 1);
        if (close <= start + 1)
            return false;

        if (!LrcTimeTagParser.TryParse(source.AsSpan(start + 1, close - start - 1), out long parsed))
            return false;

        timeUs = Math.Clamp(parsed + offsetUs, 0L, MaximumTimeUs);
        consumed = close - start + 1;
        return true;
    }

    private static bool LooksLikeOtherStructuredFormat(string sample)
    {
        string trimmed = sample.TrimStart();
        if (trimmed.StartsWith("{\"", StringComparison.Ordinal) || trimmed.StartsWith("<tt", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("<?xml", StringComparison.OrdinalIgnoreCase)
            || trimmed.StartsWith("[Script Info]", StringComparison.OrdinalIgnoreCase))
            return true;

        return NicokaraRubyHeaderRegex().IsMatch(sample);
    }

    [GeneratedRegex(@"\{[^\{\}\|\r\n]+\|[^\{\}\|\r\n]+\}", RegexOptions.CultureInvariant)]
    private static partial Regex KasugaRubyBlockRegex();

    [GeneratedRegex(@"^\s*@Ruby[1-9][0-9]*=", RegexOptions.IgnoreCase | RegexOptions.Multiline | RegexOptions.CultureInvariant)]
    private static partial Regex NicokaraRubyHeaderRegex();

    private abstract record RawPart;
    private sealed record TimePart(long TimeUs) : RawPart;
    private sealed record PlainPart(string Text) : RawPart;
    private sealed record RubyPart(string BaseText, List<RawRubySegment> Segments, long? FirstTimingUs, long? TrailingEndUs, bool HasAnyTiming) : RawPart;

    private sealed class RawRubySegment(string text, long? startUs, long? endUs)
    {
        public string Text { get; } = text;
        public long? StartUs { get; set; } = startUs;
        public long? EndUs { get; set; } = endUs;
    }

    private sealed class RawToken(string text, long? startUs, long? endUs, List<RawRubySegment>? rubySegments)
    {
        public string Text { get; } = text;
        public long? StartUs { get; } = startUs;
        public long? EndUs { get; set; } = endUs;
        public List<RawRubySegment>? RubySegments { get; } = rubySegments;
    }

    private sealed record RawKasugaLine(
        int SourceLine,
        string Text,
        bool HasTiming,
        long? LineStartUs,
        long? ExplicitLineEndUs,
        List<RawToken> Tokens);
}
