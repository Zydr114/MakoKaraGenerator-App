using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

// 只消费已按订阅裁剪的时间线与注音，不修改粒子及旧包使用的固定事件表。
internal sealed class FrameEventIndex
{
    private readonly record struct Key(FrameEventKind? Kind, PerformerId? Performer, string? Text);
    private readonly Dictionary<Key, ImmutableArray<FrameEvent>> _buckets = [];
    private readonly Dictionary<EventId, FrameEvent> _events = [];

    internal FrameEventIndex(TimelineIndex timeline, ContentCatalog content, IEnumerable<SourceRuby> annotations,
        CancellationToken token, TimelineIndexBudget? budget = null)
    {
        budget ??= new(); budget.Validate(); token.ThrowIfCancellationRequested();
        foreach (var item in timeline.Events)
        {
            token.ThrowIfCancellationRequested();
            switch (item)
            {
                case BindingTimelineEvent load:
                    Add(new(item is BindingEntered ? FrameEventKind.LineRevealed : FrameEventKind.LineHidden,
                        item.EventId, item.TimeUs, item.SourceOrder, content.GetLine(load.Binding.LineId),
                        null, item, load.Binding.BindingId));
                    break;
                case TokenPerformanceEvent performance:
                    Add(new(item is TokenStarted ? FrameEventKind.TokenStarted : FrameEventKind.TokenCompleted,
                        item.EventId, item.TimeUs, item.SourceOrder, content.GetLine(performance.LineId), performance.Source, item));
                    break;
                case CursorTransitionEvent cursor:
                    Add(new(FrameEventKind.PlaybackHeadChanged, item.EventId, item.TimeUs, item.SourceOrder,
                        content.GetLine(cursor.To.LineId), cursor.To.TokenId is { } id ? content.GetToken(id) : null,
                        item, cursor.To.BindingId));
                    break;
            }
        }
        foreach (var ruby in annotations)
        {
            token.ThrowIfCancellationRequested();
            var line = content.GetLine(ruby.LineId);
            var source = content.GetToken(ruby.BaseTokenId);
            var order = new EventSourceOrder(content.GetBranch(line.BranchId).SourceOrder, line.SourceOrder, source.SourceOrder);
            foreach (var segment in ruby.Segments)
            {
                token.ThrowIfCancellationRequested();
                if (segment.TimeRange is not { } range) continue;
                Boundary(FrameEventKind.RubyStarted, range.StartUs);
                Boundary(FrameEventKind.RubyCompleted, range.EndUs);

                // ContentCatalog 保证 segment.Id 在工程内唯一，装载身份不进入源事件。
                void Boundary(FrameEventKind kind, long timeUs)
                    => Add(new(kind, StableIdentities.Event(kind.ToString(), timeUs, segment.Id), timeUs,
                        order, line, source, null, ruby: ruby.Id, segment: segment));
            }
        }

        int references = 0;
        Dictionary<Key, List<FrameEvent>> buckets = [];
        foreach (var item in _events.Values.Order(Order))
        {
            token.ThrowIfCancellationRequested();
            Index(null);
            foreach (var performer in item.PerformerIds) Index(performer);
            void Index(PerformerId? performer)
            {
                Append(new(null, performer, null));
                Append(new(item.Kind, performer, null));
                Append(new(null, performer, item.SourceText));
                Append(new(item.Kind, performer, item.SourceText));
            }
            void Append(Key key)
            {
                if (references++ >= budget.MaximumReferences) throw Budget();
                if (!buckets.TryGetValue(key, out var entries))
                {
                    if (buckets.Count >= budget.MaximumKeys) throw Budget();
                    buckets.Add(key, entries = []);
                }
                entries.Add(item);
            }
        }
        foreach (var pair in buckets)
        {
            token.ThrowIfCancellationRequested();
            _buckets.Add(pair.Key, [.. pair.Value]);
        }

        void Add(FrameEvent item)
        {
            if (_events.Count >= budget.MaximumEvents) throw Budget();
            if (!_events.TryAdd(item.EventId, item))
                throw new EffectOutputException("DuplicateTimelineEvent", "时间线事件身份重复。");
        }
        static EffectOutputException Budget() => new("TimelineIndexBudgetExceeded", "帧事件、查询键或引用超过建立预算。");
    }

    internal ImmutableArray<FrameEvent> Select(FrameEventFilter? filter)
    {
        if (!_buckets.TryGetValue(new(filter?.Kind, filter?.PerformerId, filter?.SourceText), out var items)) return [];
        if (filter?.Repeat is { } ordinal)
        {
            if (ordinal > items.Length) return [];
            var item = items[ordinal - 1];
            return filter.SourceEventId is { } id && item.EventId != id ? [] : [item];
        }
        if (filter?.SourceEventId is { } eventId)
            return Ordinal(items, eventId) is { } position ? [items[position - 1]] : [];
        return items;
    }

    internal int? Ordinal(ImmutableArray<FrameEvent> items, EventId id)
        => _events.TryGetValue(id, out var item) && items.BinarySearch(item, Order) is >= 0 and var index ? index + 1 : null;

    private static readonly IComparer<FrameEvent> Order = Comparer<FrameEvent>.Create(static (left, right) =>
    {
        return TimelineEvent.CompareOrder(left.TimeUs, Priority(left), left.Order, left.EventId,
            right.TimeUs, Priority(right), right.Order, right.EventId);
        static int Priority(FrameEvent item) => item.SourceEvent?.BoundaryPriority
            ?? (item.Kind == FrameEventKind.RubyCompleted ? 0 : 2);
    });
}
