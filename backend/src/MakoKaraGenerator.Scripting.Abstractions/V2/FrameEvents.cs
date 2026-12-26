using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>SDK 2.2 的展示、真实演唱与语义播放头事件。</summary>
public enum FrameEventKind
{
    /// <summary>一次装载进入可见范围。</summary>
    LineRevealed,
    /// <summary>一次装载离开可见范围；退场副本不产生第二次隐藏。</summary>
    LineHidden,
    /// <summary>真实定时元素开始演唱。</summary>
    TokenStarted,
    /// <summary>真实定时元素结束演唱。</summary>
    TokenCompleted,
    /// <summary>真实定时注音片段开始演唱。</summary>
    RubyStarted,
    /// <summary>真实定时注音片段结束演唱。</summary>
    RubyCompleted,
    /// <summary>已有语义光标后继边；跳转和重绘不产生事件。</summary>
    PlaybackHeadChanged,
}

/// <summary>按事件类型、演唱者和精确原文选取，随后限定重复序号及固定事件身份。</summary>
public sealed record FrameEventFilter
{
    /// <summary>所有条件取交集；省略的条件不限。合唱的每位成员都可匹配同一事件。</summary>
    public FrameEventFilter(FrameEventKind? kind = null, PerformerId? performerId = null, string? sourceText = null,
        int? repeat = null, EventId? sourceEventId = null)
    {
        if (kind is { } value && !Enum.IsDefined(value)) throw new ArgumentOutOfRangeException(nameof(kind));
        if (performerId is { IsValid: false }) throw new ArgumentException("演唱者身份无效。", nameof(performerId));
        if (repeat is <= 0) throw new ArgumentOutOfRangeException(nameof(repeat));
        if (sourceEventId is { IsValid: false }) throw new ArgumentException("事件身份无效。", nameof(sourceEventId));
        Kind = kind; PerformerId = performerId; SourceText = sourceText; Repeat = repeat; SourceEventId = sourceEventId;
    }
    /// <summary>指定事件种类。</summary>
    public FrameEventKind? Kind { get; }
    /// <summary>真实演唱者，按已解析的继承与覆盖结果匹配。</summary>
    public PerformerId? PerformerId { get; }
    /// <summary>逐字、注音片段或装载的源文本；光标变化使用后继的源文本。</summary>
    public string? SourceText { get; }
    /// <summary>在种类、演唱者与原文匹配结果中的一基序号，先于时间窗应用。</summary>
    public int? Repeat { get; }
    /// <summary>精确匹配事件身份。</summary>
    public EventId? SourceEventId { get; }
}

/// <summary>固定订阅内的真实事件。展示按装载区分，演唱按源身份区分。</summary>
public sealed record FrameEvent
{
    internal FrameEvent(FrameEventKind kind, EventId eventId, long timeUs, EventSourceOrder order,
        SourceLine line, SourceToken? token, TimelineEvent? source, BindingId? binding = null,
        RubyId? ruby = null, SourceRubySegment? segment = null)
    {
        Kind = kind; EventId = eventId; TimeUs = timeUs; Order = order; SourceEvent = source;
        BranchId = line.BranchId; LineId = line.Id; TokenId = token?.Id; BindingId = binding;
        RubyId = ruby; SegmentId = segment?.Id; SourceText = segment?.Text ?? token?.Text ?? line.Text;
        PerformerIds = token?.PerformerIds ?? line.PerformerIds;
    }
    internal EventSourceOrder Order { get; }
    /// <summary>展示、演唱或播放头事件种类。</summary>
    public FrameEventKind Kind { get; }
    /// <summary>跳转和重放不变的事件身份。</summary>
    public EventId EventId { get; }
    /// <summary>歌曲时间，整数微秒。</summary>
    public long TimeUs { get; }
    /// <summary>对应的旧时间线事件；独立定时注音片段在旧时间线无对应事件。</summary>
    public TimelineEvent? SourceEvent { get; }
    /// <summary>源分支。</summary>
    public BranchId BranchId { get; }
    /// <summary>源行。</summary>
    public LineId LineId { get; }
    /// <summary>展示装载或播放头后继的装载，演唱事件为空。</summary>
    public BindingId? BindingId { get; }
    /// <summary>源元素；注音使用底字，播放头使用后继。</summary>
    public TokenId? TokenId { get; }
    /// <summary>定时片段所属注音。</summary>
    public RubyId? RubyId { get; }
    /// <summary>定时注音片段的源身份。</summary>
    public string? SegmentId { get; }
    /// <summary>供精确筛选的源文本。</summary>
    public string SourceText { get; }
    /// <summary>按源顺序解析的演唱者；注音使用底字，播放头使用后继。</summary>
    public ImmutableArray<PerformerId> PerformerIds { get; }
}

/// <summary>仅在本次求值内使用的只读事件查询；默认以当前帧为时间原点。</summary>
public readonly ref struct FrameEvents
{
    private readonly FrameEventIndex _index;
    private readonly long _timeUs;
    internal FrameEvents(FrameEventIndex index, long timeUs) { _index = index; _timeUs = timeUs; }

    /// <summary>最后一个不晚于指定时刻的匹配事件，默认包含当前帧边界。</summary>
    public FrameEvent? Previous(FrameEventFilter? filter = null, long? timeUs = null)
    {
        var items = Select(filter);
        int end = Bound(items, timeUs ?? _timeUs, true);
        return end == 0 ? null : items[end - 1];
    }
    /// <summary>严格晚于指定时刻的首个匹配事件，默认使用当前帧边界。</summary>
    public FrameEvent? Next(FrameEventFilter? filter = null, long? timeUs = null)
    {
        var items = Select(filter);
        int start = Bound(items, timeUs ?? _timeUs, true);
        return start == items.Length ? null : items[start];
    }
    /// <summary>按稳定边界顺序取得 [startUs, endUs) 内的匹配事件。</summary>
    public ImmutableArray<FrameEvent> Query(long startUs, long endUs, FrameEventFilter? filter = null)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(endUs, startUs);
        var items = Select(filter);
        return items[Bound(items, startUs, false)..Bound(items, endUs, false)];
    }
    /// <summary>全部匹配事件数量，包括未来事件。</summary>
    public int Count(FrameEventFilter? filter = null) => Select(filter).Length;
    /// <summary>半开时间范围内的匹配事件数量。</summary>
    public int Count(FrameEventFilter? filter, TimeRange range)
    {
        if (!range.IsValid) throw new ArgumentException("需要有效时间范围。", nameof(range));
        var items = Select(filter);
        return Bound(items, range.EndUs, false) - Bound(items, range.StartUs, false);
    }
    /// <summary>从零开始的匹配事件下标，越过末尾返回 null。</summary>
    public FrameEvent? Nth(FrameEventFilter? filter, int zeroBasedIndex)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(zeroBasedIndex);
        var items = Select(filter);
        return zeroBasedIndex < items.Length ? items[zeroBasedIndex] : null;
    }
    /// <summary>事件在匹配结果中的一基序号；未匹配时返回 null。</summary>
    public int? Ordinal(FrameEventFilter? filter, EventId eventId)
    {
        if (!eventId.IsValid) throw new ArgumentException("事件身份无效。", nameof(eventId));
        return _index.Ordinal(Select(filter), eventId);
    }

    private ImmutableArray<FrameEvent> Select(FrameEventFilter? filter)
        => (_index ?? throw new EffectOutputException("InvalidOutputStage", "事件查询需要有效帧。")).Select(filter);

    private static int Bound(ImmutableArray<FrameEvent> items, long timeUs, bool inclusive)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(timeUs);
        int low = 0, high = items.Length;
        while (low < high)
        {
            int middle = low + (high - low) / 2;
            if (items[middle].TimeUs < timeUs || inclusive && items[middle].TimeUs == timeUs) low = middle + 1;
            else high = middle;
        }
        return low;
    }
}
