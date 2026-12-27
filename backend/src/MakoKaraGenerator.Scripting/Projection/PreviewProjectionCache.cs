using System.Collections.Immutable;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Projection;

/// <summary>One immutable projection per serial preview worker. Never retains a script, geometry provider or query lease.</summary>
public sealed class PreviewProjectionCache
{
    private static readonly AsyncLocal<Binding?> Active = new();
    private string? _key;
    private TimelineProjection? _timeline;
    private readonly Dictionary<(EffectBinding, SourceSubscription), TimelineIndex> _indexes = [];
    private readonly Dictionary<(EffectInstanceId, EventId, BurstAnchor), ImmutableArray<ParticleSource>> _burstSources = [];
    private int _sourceCount;

    private sealed class Binding(ProjectSnapshot snapshot, PreviewProjectionCache cache) : IDisposable
    {
        private readonly Binding? _previous = Active.Value;
        internal ProjectSnapshot Snapshot => snapshot;
        internal PreviewProjectionCache Cache => cache;
        public void Dispose() => Active.Value = _previous;
    }

    /// <summary>Bind only for the duration of factory creation after full input validation.</summary>
    public IDisposable Bind(ProjectSnapshot snapshot, string key, bool colorContinuation = false)
    {
        ArgumentException.ThrowIfNullOrEmpty(key);
        if (!colorContinuation || _key != key)
        {
            _burstSources.Clear();
            _sourceCount = 0;
        }
        if (_key != key)
        {
            _key = key;
            _timeline = null;
            _indexes.Clear();
        }
        return Active.Value = new(snapshot, this);
    }

    // Base layout only determines which source identities exist. Final anchors, author state,
    // particle specs, counts and the schedule budget are evaluated anew by the current generation.
    internal static ImmutableArray<ParticleSource> BurstSources(TimelineProjection timeline, EffectInstanceId instance,
        TimelineEvent evt, BurstAnchor anchor, Func<BurstAnchor, long, ImmutableArray<ParticleSource>> resolve)
    {
        var cache = Active.Value?.Cache;
        if (cache == null || !ReferenceEquals(cache._timeline, timeline)) return resolve(anchor, evt.TimeUs);
        var key = (instance, evt.EventId, anchor);
        if (cache._burstSources.TryGetValue(key, out var found)) return found;
        var sources = resolve(anchor, evt.TimeUs);
        if (!sources.IsDefaultOrEmpty && sources.Length <= 8192 - cache._sourceCount)
        {
            cache._burstSources.Add(key, sources);
            cache._sourceCount += sources.Length;
        }
        return sources;
    }

    internal static TimelineProjection Timeline(ProjectSnapshot snapshot, AudioFeatures audio, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var cache = Active.Value is { } current && ReferenceEquals(current.Snapshot, snapshot) ? current.Cache : null;
        if (cache?._timeline is { } timeline) return timeline;
        var created = TimelineProjection.Create(snapshot, ReplayReason.Initial, audio, token);
        if (cache != null) cache._timeline = created;
        return created;
    }

    internal static TimelineIndex Index(TimelineProjection timeline, EffectBinding binding, SourceSubscription subscription,
        ResolvedSourceSubscription scope, CancellationToken token)
    {
        var cache = Active.Value?.Cache;
        if (!ReferenceEquals(cache?._timeline, timeline)) cache = null;
        if (cache != null && cache._indexes.TryGetValue((binding, subscription), out var index)) return index;
        IEnumerable<TimelineEvent> matched;
        if (subscription is SourceSubscription.BoundSources && binding is EffectBinding.Lines or EffectBinding.Tokens)
        {
            var eventIndexes = timeline.Indexes;
            List<TimelineEvent> filtered = new(eventIndexes.AudioEvents.Length + 32);
            foreach (var tick in eventIndexes.AudioEvents) filtered.Add(tick);
            foreach (var lineId in scope.LineIds)
            {
                token.ThrowIfCancellationRequested();
                if (!eventIndexes.EventsByLineId.TryGetValue(lineId, out var lineEvents)) continue;
                foreach (var evt in lineEvents)
                    if (scope.Matches(evt)) filtered.Add(evt);
            }
            matched = filtered;
        }
        else
        {
            matched = timeline.Events.Where(scope.Matches);
        }
        var created = new TimelineIndex(matched, cancellationToken: token);
        // Array-backed bindings compare by reference and would grow across generations.
        if (cache != null && cache._indexes.Count < 16 && binding is EffectBinding.Project or EffectBinding.Branch or EffectBinding.Node)
            cache._indexes.Add((binding, subscription), created);
        return created;
    }
}
