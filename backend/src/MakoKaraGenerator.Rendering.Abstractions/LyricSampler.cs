using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Text;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Rendering;

/// <summary>
/// 一个进度的来源，决定界面应当如何描述它。
/// </summary>
/// <remarks>
/// 三档刻意区分"数值"与"可信度"：缺失时间时进度是 0，但那**不等于**"还没唱"，
/// 界面必须能区分"未定时"和"确实尚未演唱"，否则用户会以为软件已经对齐好了
/// （docs/development.md §5.4、§19）。
/// </remarks>
public enum ProgressSource
{
    /// <summary>没有可用时间：进度恒为 0，含义是"不知道"，不是"未开始"。</summary>
    Unavailable,

    /// <summary>行级精度：只来自行自己的时间区间，不推算元素时间。</summary>
    FromLine,

    /// <summary>元素级精度：来自该元素自己的时间区间。</summary>
    FromToken,

    /// <summary>注音片段级精度：来自注音片段自身的时间区间。</summary>
    FromRubySegment,
}

/// <summary>某一时刻下注音文本片段的状态。</summary>
/// <param name="RubyId">所属注音组标识。</param>
/// <param name="SegmentId">片段稳定标识。</param>
/// <param name="SegmentIndex">片段在注音组中的序号。</param>
/// <param name="Utf16Start">片段在注音拼接文本中的起始下标。</param>
/// <param name="Utf16Length">片段占用的 UTF-16 代码单元数量。</param>
/// <param name="Progress">片段已演唱的比例。</param>
/// <param name="Source">进度来源。</param>
/// <param name="IsCurrent">时刻是否位于片段的半开时间区间内。</param>
public readonly record struct RubyTextSegmentSample(
    string RubyId, string SegmentId, int SegmentIndex, int Utf16Start, int Utf16Length,
    double Progress, ProgressSource Source, bool IsCurrent)
{
    /// <summary>结束下标（不含）。</summary>
    public int Utf16End => Utf16Start + Utf16Length;

    /// <summary>是否已经唱完。</summary>
    public bool IsSung => Progress >= 1d;

    /// <summary>是否完全没有可用时间。</summary>
    public bool IsUnavailable => Source == ProgressSource.Unavailable;

    /// <summary>进度所依据的时间段：分段自己的时间，或跟随元素时元素的时间；没有可用时间、或进度被置零时为空。</summary>
    /// <remarks>扫字羽化据此按帧时刻求不夹值的演唱位置（P3 设计 §10.1 第 6、8 条）。</remarks>
    public TimeRange? Time { get; init; }
}

/// <summary>多拍注音基础字的分段进度元数据：用于羽化过渡带与扫字高亮在活跃分段子区间上计算不夹值演唱位置。</summary>
/// <param name="SegmentTime">用于外推的分段时间区间（当前活跃拍，或距离采样时刻最近的边界拍）。</param>
/// <param name="WeightStart">该分段在基础字进度中的归一化起点（0..1）。</param>
/// <param name="WeightEnd">该分段在基础字进度中的归一化终点（0..1）。</param>
/// <param name="InGap">采样时刻是否落于相邻两拍之间的空隙（空隙内基础字进度保持原位等待下一拍）。</param>
public readonly record struct TokenPiecewiseProgress(
    TimeRange SegmentTime,
    double WeightStart,
    double WeightEnd,
    bool InGap = false);

/// <summary>无时间空白或标点元素的裁剪跟亮桥接上下文。</summary>
/// <param name="SourceTokenIndex">绑定到的相邻已定时实义元素在行内的序号。</param>
/// <param name="SourceUtf16Start">绑定源元素在行文本中的起始下标。</param>
/// <param name="SourceUtf16Length">绑定源元素的 UTF-16 长度。</param>
/// <param name="SourceProgress">绑定源元素在当前时刻的进度。</param>
/// <param name="SourceTime">绑定源元素的时间区间。</param>
/// <param name="SourceActiveSegment">绑定源元素的多拍分段进度（若有）。</param>
/// <param name="IsLeading"><see langword="true"/> 表示行首前导桥接（跟随源元素起点）；<see langword="false"/> 表示句中/行尾后随桥接（跟随源元素终点）。</param>
public readonly record struct TokenUntimedBridge(
    int SourceTokenIndex,
    int SourceUtf16Start,
    int SourceUtf16Length,
    double SourceProgress,
    TimeRange? SourceTime,
    TokenPiecewiseProgress? SourceActiveSegment,
    bool IsLeading)
{
    /// <summary>绑定源元素的结束下标（不含）。</summary>
    public int SourceUtf16End => SourceUtf16Start + SourceUtf16Length;

    /// <summary>硬切换模式下该桥接元素此刻是否应并入已唱区。</summary>
    public bool IsHardSung => IsLeading ? SourceProgress > 0d : SourceProgress >= 1d;
}

/// <summary>某个时刻下一个元素的状态。</summary>
/// <param name="Index">元素在行内的序号（从 0 开始）。</param>
/// <param name="Utf16Start">元素在行文本中的起始下标。</param>
/// <param name="Utf16Length">元素占用的 UTF-16 代码单元数量。</param>
/// <param name="Progress">该元素已演唱的比例，恒在 0 到 1 之间。</param>
/// <param name="Source"><paramref name="Progress"/> 的精度来源。</param>
/// <param name="IsCurrent">时刻是否位于元素的半开时间区间内。</param>
public readonly record struct TokenSample(
    int Index,
    int Utf16Start,
    int Utf16Length,
    double Progress,
    ProgressSource Source,
    bool IsCurrent)
{
    /// <summary>结束下标（不含）。</summary>
    public int Utf16End => Utf16Start + Utf16Length;

    /// <summary>是否已经唱完。</summary>
    public bool IsSung => Progress >= 1d;

    /// <summary>是否完全没有可用时间。</summary>
    public bool IsUnavailable => Source == ProgressSource.Unavailable;

    /// <summary>元素自己的时间段，只在进度来自元素时间时提供；进度被置零时为空。</summary>
    /// <remarks>扫字羽化据此按帧时刻求不夹值的演唱位置（P3 设计 §10.1 第 8 条）；脚本可见的演唱采样不变。</remarks>
    public TimeRange? Time { get; init; }

    /// <summary>多拍注音基础字的分段进度上下文；单拍或无多拍注音时为 <see langword="null"/>。</summary>
    public TokenPiecewiseProgress? ActiveSegment { get; init; }

    /// <summary>无时间空白或标点元素的桥接跟亮上下文；普通元素或无绑定源时为 <see langword="null"/>。</summary>
    public TokenUntimedBridge? Bridge { get; init; }
}

/// <summary>
/// 某一时刻的歌词采样结果：当前显示哪一行、整行与逐元素的进度。
/// </summary>
/// <remarks>
/// <para>
/// 本类型是"时间 → 画面"的唯一解释（docs/development.md §10.1 的"时间轴采样器"），
/// 预览与最终渲染都必须用它，不允许各自再算一遍进度（§3.2 硬性约束）。
/// </para>
/// <para>
/// 采样是<b>纯函数</b>：相同的文档与时刻永远得到相同结果，
/// 因此可以放心地拿去做帧缓存键与金样测试（roadmap RENDER-03 / RENDER-05）。
/// </para>
/// </remarks>
public sealed record LyricFrameSample
{
    /// <summary>没有任何可显示内容的采样（时间在首行之前，或文档为空）。</summary>
    public static LyricFrameSample Empty { get; } = new();

    /// <summary>采样时刻（微秒）。</summary>
    public long TimeUs { get; init; }

    /// <summary>当前行的下标；<see cref="Empty"/> 为 -1。</summary>
    public int LineIndex { get; init; } = -1;

    /// <summary>当前行；没有可显示行时为 <see langword="null"/>。</summary>
    public LyricLine? Line { get; init; }

    /// <summary>整行已演唱的比例，恒在 0 到 1 之间。</summary>
    public double LineProgress { get; init; }

    /// <summary><see cref="LineProgress"/> 的精度来源。</summary>
    public ProgressSource LineProgressSource { get; init; } = ProgressSource.Unavailable;

    /// <summary>逐元素状态，按行内顺序。</summary>
    public ImmutableArray<TokenSample> Tokens { get; init; } = [];

    /// <summary>注音片段状态，按行内注音及片段顺序；不改变 Tokens 语义。</summary>
    public ImmutableArray<RubyTextSegmentSample> RubySegments { get; init; } = [];

    /// <summary>此刻正在演唱的元素序号；没有则为 -1。</summary>
    public int CurrentTokenIndex { get; init; } = -1;

    /// <summary>元素的文本拼接是否与行文本完全一致；不一致时逐字高亮不可信。</summary>
    public bool TokensMatchLineText { get; init; }

    /// <summary>当前行是否已经唱完（整行进度为 1）。</summary>
    public bool IsLineComplete => LineProgress >= 1d;

    /// <summary>是否有可显示的行。</summary>
    public bool HasLine => Line is not null;

    /// <summary>当前行是否带有元素。</summary>
    public bool HasTokens => !Tokens.IsEmpty;
}

/// <summary>
/// 把"时间"解释成"画面状态"的采样器。
/// </summary>
/// <remarks>
/// <para>只显示时间区间包含当前时刻的行。元素进度只来自自身区间；未定时元素
/// 保持不可用，在行内空档里整行仍可见而没有活动元素。</para>
/// <para>
/// 采样器不修改任何数据（docs/development.md §19）。
/// </para>
/// </remarks>
public static class LyricSampler
{
    private readonly record struct PrecomputedPiecewiseSegment(TimeRange Time, double WeightStart, double WeightEnd);

    private sealed class LineSamplerMetadata
    {
        public readonly bool TokensMatchLineText;
        public readonly LyricTokenKind[] TokenKinds;
        public readonly int[] TokenOffsets;
        public readonly int FirstContentIndex;
        public readonly int[] RubyBaseTokenIndices;
        public readonly Dictionary<string, PrecomputedPiecewiseSegment[]>? PiecewiseByTokenId;

        public LineSamplerMetadata(LyricLine line)
        {
            int count = line.Tokens.Length;
            TokenKinds = count == 0 ? [] : new LyricTokenKind[count];
            TokenOffsets = count == 0 ? [] : new int[count];
            int offset = 0;
            int firstContent = -1;
            for (int i = 0; i < count; i++)
            {
                string text = line.Tokens[i].Text;
                TokenOffsets[i] = offset;
                var kind = LyricTokenSemantics.Classify(text);
                TokenKinds[i] = kind;
                if (firstContent < 0 && kind == LyricTokenKind.Content)
                {
                    firstContent = i;
                }
                offset += text.Length;
            }
            FirstContentIndex = firstContent;

            bool matches = count > 0 && offset == line.Text.Length;
            if (matches)
            {
                for (int i = 0; i < count; i++)
                {
                    string text = line.Tokens[i].Text;
                    if (!line.Text.AsSpan(TokenOffsets[i], text.Length).SequenceEqual(text))
                    {
                        matches = false;
                        break;
                    }
                }
            }
            TokensMatchLineText = matches;

            if (line.RubyAnnotations.IsEmpty)
            {
                RubyBaseTokenIndices = [];
                PiecewiseByTokenId = null;
                return;
            }

            Dictionary<string, int> tokenIndexById = new(count, StringComparer.Ordinal);
            for (int i = 0; i < count; i++)
            {
                tokenIndexById.TryAdd(line.Tokens[i].Id, i);
            }

            int rubyCount = line.RubyAnnotations.Length;
            RubyBaseTokenIndices = new int[rubyCount];
            Dictionary<string, PrecomputedPiecewiseSegment[]>? piecewise = null;
            for (int r = 0; r < rubyCount; r++)
            {
                RubyAnnotation annotation = line.RubyAnnotations[r];
                int tokenIndex = tokenIndexById.TryGetValue(annotation.BaseTokenId, out int idx) ? idx : -1;
                RubyBaseTokenIndices[r] = tokenIndex;
                if (tokenIndex >= 0 && (piecewise is null || !piecewise.ContainsKey(annotation.BaseTokenId)))
                {
                    LyricToken token = line.Tokens[tokenIndex];
                    if (TryGetUsableRange(token.Time, out long tokenStart, out long tokenEnd)
                        && TryBuildPiecewiseSegments(annotation, tokenStart, tokenEnd, out PrecomputedPiecewiseSegment[] segments))
                    {
                        piecewise ??= new Dictionary<string, PrecomputedPiecewiseSegment[]>(StringComparer.Ordinal);
                        piecewise[annotation.BaseTokenId] = segments;
                    }
                }
            }
            PiecewiseByTokenId = piecewise;
        }
    }

    private static readonly ConditionalWeakTable<LyricLine, LineSamplerMetadata> LineMetadataCache = new();
    private static LineSamplerMetadata GetLineMetadata(LyricLine line)
        => LineMetadataCache.GetValue(line, static source => new LineSamplerMetadata(source));
    /// <summary>采样某个时刻的画面状态。</summary>
    /// <param name="lyrics">歌词文档。</param>
    /// <param name="timeUs">时刻（微秒）。</param>
    /// <returns>该时刻的行与元素状态；没有可显示行时是 <see cref="LyricFrameSample.Empty"/>。</returns>
    /// <exception cref="ArgumentNullException"><paramref name="lyrics"/> 为 <see langword="null"/> 时抛出。</exception>
    public static LyricFrameSample Sample(LyricsDocument lyrics, long timeUs)
    {
        ArgumentNullException.ThrowIfNull(lyrics);

        int lineIndex = FindLineIndexAt(lyrics, timeUs);

        if (lineIndex < 0)
        {
            return LyricFrameSample.Empty with { TimeUs = timeUs };
        }

        return SampleLine(lyrics.Lines[lineIndex], timeUs, lineIndex);
    }

    /// <summary>采样明确指定的行；元素时间语义与普通采样相同。</summary>
    /// <param name="line">被场景布局选择的行。</param>
    /// <param name="timeUs">时刻。</param>
    /// <param name="lineIndex">行在所属分支中的序号。</param>
    /// <returns>不修改源数据的行进度。</returns>
    public static LyricFrameSample SampleLine(LyricLine line, long timeUs, int lineIndex = -1)
    {
        ArgumentNullException.ThrowIfNull(line);
        LineSamplerMetadata metadata = GetLineMetadata(line);
        (double lineProgress, ProgressSource lineSource) = ComputeLineProgress(line, timeUs);
        ImmutableArray<TokenSample> tokens = SampleTokens(line, metadata, timeUs);

        return new LyricFrameSample
        {
            TimeUs = timeUs,
            LineIndex = lineIndex,
            Line = line,
            LineProgress = lineProgress,
            LineProgressSource = lineSource,
            Tokens = tokens,
            RubySegments = SampleRubySegments(line, metadata, timeUs, tokens),
            CurrentTokenIndex = FindCurrentTokenIndex(tokens),
            TokensMatchLineText = metadata.TokensMatchLineText,
        };
    }

    /// <summary>
    /// 找出某个时刻应当显示的行。
    /// </summary>
    /// <param name="lyrics">歌词文档。</param>
    /// <param name="timeUs">时刻（微秒）。</param>
    /// <returns>行下标；没有可显示行时为 -1。</returns>
    /// <remarks>
    /// 取"时间区间包含当前时刻的最后一行"，因此结果与文档中行的排列顺序无关，
    /// 乱序数据也不会让画面随机跳动。
    /// </remarks>
    public static int FindLineIndexAt(LyricsDocument lyrics, long timeUs)
    {
        ArgumentNullException.ThrowIfNull(lyrics);

        int best = -1;
        long bestStart = long.MinValue;

        for (int i = 0; i < lyrics.Lines.Length; i++)
        {
            if (!TryGetUsableRange(lyrics.Lines[i].Time, out long start, out long end))
            {
                continue;
            }

            if (start > timeUs || timeUs >= end || start < bestStart)
            {
                continue;
            }

            best = i;
            bestStart = start;
        }

        return best;
    }

    /// <summary>计算整行进度。</summary>
    /// <param name="line">歌词行。</param>
    /// <param name="timeUs">时刻（微秒）。</param>
    /// <returns>进度（0 到 1）与来源。</returns>
    /// <exception cref="ArgumentNullException"><paramref name="line"/> 为 <see langword="null"/> 时抛出。</exception>
    public static (double Progress, ProgressSource Source) ComputeLineProgress(LyricLine line, long timeUs)
    {
        ArgumentNullException.ThrowIfNull(line);

        return TryGetUsableRange(line.Time, out long start, out long end)
            ? (Clamp01(Ratio(timeUs - start, end - start)), ProgressSource.FromLine)
            : (0d, ProgressSource.Unavailable);
    }

    /// <summary>
    /// 判断一个时间区间是否可以用于计算进度。
    /// </summary>
    /// <param name="time">待判断的时间区间。</param>
    /// <param name="startUs">可用的起始时刻。</param>
    /// <param name="endUs">可用的结束时刻。</param>
    /// <returns>区间存在、起点非负且终点严格晚于起点时为 <see langword="true"/>。</returns>
    /// <remarks>
    /// 零长度区间被排除：它无法换算成比例，而"点时刻"在卡拉 OK 里没有可用语义
    /// （需要时应当由数据修正，而不是由渲染层猜测，docs/development.md §19）。
    /// </remarks>
    public static bool TryGetUsableRange(TimeRange? time, out long startUs, out long endUs)
    {
        startUs = 0;
        endUs = 0;

        if (time is not { } range)
        {
            return false;
        }

        startUs = range.StartUs;
        endUs = range.EndUs;

        return range.IsValid && range.StartUs >= 0 && range.EndUs > range.StartUs;
    }

    /// <summary>
    /// 计算指定元素在给定时刻的演唱进度（含多拍注音按字素数权重分段同步），供采样器与 SDK v2 播放头共用。
    /// </summary>
    /// <param name="line">所属歌词行。</param>
    /// <param name="token">目标元素。</param>
    /// <param name="timeUs">时刻（微秒）。</param>
    /// <returns>归一化进度（0 到 1）；无可用时间时为 0。</returns>
    public static double ComputeTokenProgress(LyricLine line, LyricToken token, long timeUs)
    {
        ArgumentNullException.ThrowIfNull(line);
        ArgumentNullException.ThrowIfNull(token);

        if (!TryGetUsableRange(token.Time, out long start, out long end))
        {
            return 0d;
        }

        if (TrySamplePiecewise(GetLineMetadata(line), token, timeUs, out double piecewiseProgress, out _))
        {
            return piecewiseProgress;
        }

        return Clamp01(Ratio(timeUs - start, end - start));
    }

    /// <summary>
    /// 获取多拍注音元素用于播放头连续区间切分的分段断点（严格落在元素时间区间内部的各注音分段起止时刻）。
    /// </summary>
    public static ImmutableArray<long> GetPiecewiseBreakpoints(LyricLine line, LyricToken token)
    {
        ArgumentNullException.ThrowIfNull(line);
        ArgumentNullException.ThrowIfNull(token);

        if (!TryGetUsableRange(token.Time, out long tokenStart, out long tokenEnd)
            || line.RubyAnnotations.IsEmpty)
        {
            return [];
        }

        LineSamplerMetadata metadata = GetLineMetadata(line);
        if (metadata.PiecewiseByTokenId is null || !metadata.PiecewiseByTokenId.TryGetValue(token.Id, out PrecomputedPiecewiseSegment[]? timed))
        {
            return [];
        }

        SortedSet<long> cuts = [];
        foreach (PrecomputedPiecewiseSegment segment in timed)
        {
            TimeRange range = segment.Time;
            if (range.StartUs > tokenStart && range.StartUs < tokenEnd) cuts.Add(range.StartUs);
            if (range.EndUs > tokenStart && range.EndUs < tokenEnd) cuts.Add(range.EndUs);
        }

        return [.. cuts];
    }

    /// <summary>为一行里的每个元素计算进度（含多拍注音分段同步与无时间空白/标点桥接）。</summary>
    private static ImmutableArray<TokenSample> SampleTokens(LyricLine line, LineSamplerMetadata metadata, long timeUs)
    {
        if (line.Tokens.IsEmpty)
        {
            return [];
        }

        int count = line.Tokens.Length;
        TokenSample[] samples = new TokenSample[count];
        LyricTokenKind[] kinds = metadata.TokenKinds;
        int[] offsets = metadata.TokenOffsets;

        for (int i = 0; i < count; i++)
        {
            LyricToken token = line.Tokens[i];
            int length = token.Text.Length;
            int offset = offsets[i];

            if (TryGetUsableRange(token.Time, out long start, out long end))
            {
                double progress;
                TokenPiecewiseProgress? activeSegment = null;
                if (TrySamplePiecewise(metadata, token, timeUs, out double piecewiseProgress, out TokenPiecewiseProgress piece))
                {
                    progress = piecewiseProgress;
                    activeSegment = piece;
                }
                else
                {
                    progress = Clamp01(Ratio(timeUs - start, end - start));
                }

                samples[i] = new TokenSample(
                    i,
                    offset,
                    length,
                    progress,
                    ProgressSource.FromToken,
                    IsCurrent: timeUs >= start && timeUs < end)
                {
                    Time = new TimeRange(start, end),
                    ActiveSegment = activeSegment,
                };
            }
            else
            {
                samples[i] = new TokenSample(i, offset, length, 0d, ProgressSource.Unavailable, IsCurrent: false);
            }
        }

        // 整行级无时间空白/标点裁剪跟亮桥接：绝不作用于未定时的实义元素。
        int firstContentIndex = metadata.FirstContentIndex;
        int prevContentIndex = -1;
        for (int i = 0; i < count; i++)
        {
            if (kinds[i] == LyricTokenKind.Content)
            {
                prevContentIndex = i;
                continue;
            }

            if (!LyricTokenSemantics.IsUntimedNonContent(line.Tokens[i]))
            {
                continue;
            }

            if (prevContentIndex >= 0)
            {
                TokenSample prev = samples[prevContentIndex];
                if (prev.Source == ProgressSource.FromToken)
                {
                    samples[i] = samples[i] with
                    {
                        Bridge = new TokenUntimedBridge(
                            prev.Index,
                            prev.Utf16Start,
                            prev.Utf16Length,
                            prev.Progress,
                            prev.Time,
                            prev.ActiveSegment,
                            IsLeading: false),
                    };
                }
            }
            else if (firstContentIndex > i)
            {
                TokenSample next = samples[firstContentIndex];
                if (next.Source == ProgressSource.FromToken)
                {
                    samples[i] = samples[i] with
                    {
                        Bridge = new TokenUntimedBridge(
                            next.Index,
                            next.Utf16Start,
                            next.Utf16Length,
                            next.Progress,
                            next.Time,
                            next.ActiveSegment,
                            IsLeading: true),
                    };
                }
            }
        }

        return [.. samples];
    }

    private static bool TryBuildPiecewiseSegments(
        RubyAnnotation ruby,
        long tokenStart,
        long tokenEnd,
        out PrecomputedPiecewiseSegment[] result)
    {
        result = [];
        IReadOnlyList<RubyTextSegment> effective = ruby.EffectiveSegments;
        if (effective.Count < 2)
        {
            return false;
        }

        List<(TimeRange Time, int Weight)> timed = new(effective.Count);
        int totalWeight = 0;
        long previousEnd = tokenStart;
        foreach (RubyTextSegment segment in effective)
        {
            if (segment.TimingStatus is not (TimingStatus.Imported or TimingStatus.Estimated or TimingStatus.Edited or TimingStatus.Confirmed)
                || !TryGetUsableRange(segment.Time, out long s, out long e))
            {
                continue;
            }

            // 分段同步要求有效计时分段单调不重叠且落在基础字时间包络内，
            // 既保证播放头与二分断点单调性，也兼容早/晚于基础字或重叠的独立注音测试场景。
            if (s < previousEnd || e > tokenEnd)
            {
                return false;
            }

            int graphemeCount = 0;
            foreach (TextElementRange _ in GraphemeSplitter.Enumerate(segment.Text))
            {
                graphemeCount++;
            }

            int weight = Math.Max(1, graphemeCount);
            timed.Add((new TimeRange(s, e), weight));
            totalWeight += weight;
            previousEnd = e;
        }

        if (timed.Count < 2 || totalWeight <= 0)
        {
            return false;
        }

        result = new PrecomputedPiecewiseSegment[timed.Count];
        int cumulative = 0;
        for (int i = 0; i < timed.Count; i++)
        {
            double wStart = i == 0 ? 0d : (double)cumulative / totalWeight;
            cumulative += timed[i].Weight;
            double wEnd = i == timed.Count - 1 ? 1d : (double)cumulative / totalWeight;
            result[i] = new PrecomputedPiecewiseSegment(timed[i].Time, wStart, wEnd);
        }

        return true;
    }

    private static bool TrySamplePiecewise(
        LineSamplerMetadata metadata,
        LyricToken token,
        long timeUs,
        out double progress,
        out TokenPiecewiseProgress activeSegment)
    {
        progress = 0d;
        activeSegment = default;

        if (metadata.PiecewiseByTokenId is null
            || !metadata.PiecewiseByTokenId.TryGetValue(token.Id, out PrecomputedPiecewiseSegment[]? timed))
        {
            return false;
        }

        for (int i = 0; i < timed.Length; i++)
        {
            PrecomputedPiecewiseSegment segment = timed[i];
            TimeRange range = segment.Time;
            if (timeUs >= range.StartUs && timeUs < range.EndUs)
            {
                double localRatio = Clamp01(Ratio(timeUs - range.StartUs, range.EndUs - range.StartUs));
                progress = segment.WeightStart + (segment.WeightEnd - segment.WeightStart) * localRatio;
                activeSegment = new TokenPiecewiseProgress(range, segment.WeightStart, segment.WeightEnd, InGap: false);
                return true;
            }
        }

        if (timeUs < timed[0].Time.StartUs)
        {
            progress = 0d;
            activeSegment = new TokenPiecewiseProgress(timed[0].Time, timed[0].WeightStart, timed[0].WeightEnd, InGap: false);
            return true;
        }

        PrecomputedPiecewiseSegment last = timed[^1];
        if (timeUs >= last.Time.EndUs)
        {
            progress = 1d;
            activeSegment = new TokenPiecewiseProgress(last.Time, last.WeightStart, last.WeightEnd, InGap: false);
            return true;
        }

        int lastFinished = -1;
        for (int i = 0; i < timed.Length; i++)
        {
            if (timed[i].Time.EndUs <= timeUs)
            {
                lastFinished = i;
            }
        }

        if (lastFinished >= 0)
        {
            PrecomputedPiecewiseSegment finished = timed[lastFinished];
            progress = finished.WeightEnd;
            activeSegment = new TokenPiecewiseProgress(finished.Time, finished.WeightStart, finished.WeightEnd, InGap: true);
            return true;
        }

        progress = 0d;
        activeSegment = new TokenPiecewiseProgress(timed[0].Time, timed[0].WeightStart, timed[0].WeightEnd, InGap: false);
        return true;
    }

    private static ImmutableArray<RubyTextSegmentSample> SampleRubySegments(
        LyricLine line, LineSamplerMetadata metadata, long timeUs, ImmutableArray<TokenSample> tokens)
    {
        if (line.RubyAnnotations.IsEmpty) return [];
        List<RubyTextSegmentSample> result = new(line.RubyAnnotations.Length);
        int[] baseTokenIndices = metadata.RubyBaseTokenIndices;
        for (int r = 0; r < line.RubyAnnotations.Length; r++)
        {
            RubyAnnotation annotation = line.RubyAnnotations[r];
            int tokenIndex = baseTokenIndices[r];
            TokenSample tokenSample = tokenIndex >= 0 && tokenIndex < tokens.Length
                ? tokens[tokenIndex] : default;
            int offset = 0;
            IReadOnlyList<RubyTextSegment> segments = annotation.EffectiveSegments;
            int segmentIndex = 0;
            foreach (RubyTextSegment segment in segments)
            {
                ProgressSource source = ProgressSource.Unavailable;
                double progress = 0d;
                bool current = false;
                TimeRange? time = null;
                if (segment.TimingStatus == TimingStatus.Missing && segment.Time is null && tokenIndex >= 0)
                {
                    progress = tokenSample.Progress; source = tokenSample.Source; current = tokenSample.IsCurrent; time = tokenSample.Time;
                }
                else if (segment.TimingStatus is TimingStatus.Imported or TimingStatus.Estimated or TimingStatus.Edited or TimingStatus.Confirmed
                    && TryGetUsableRange(segment.Time, out long start, out long end))
                {
                    progress = Clamp01(Ratio(timeUs - start, end - start));
                    source = ProgressSource.FromRubySegment; current = timeUs >= start && timeUs < end; time = new TimeRange(start, end);
                }
                result.Add(new(annotation.Id, segment.Id, segmentIndex++, offset, segment.Text.Length, progress, source, current) { Time = time });
                offset += segment.Text.Length;
            }
        }
        return [.. result];
    }

    private static int FindCurrentTokenIndex(ImmutableArray<TokenSample> tokens)
    {
        foreach (TokenSample token in tokens)
        {
            if (token.IsCurrent)
            {
                return token.Index;
            }
        }

        return -1;
    }

    private static double Ratio(long elapsed, long span) =>
        span <= 0 ? 0d : (double)elapsed / span;

    private static double Clamp01(double value) => Math.Clamp(value, 0d, 1d);
}
