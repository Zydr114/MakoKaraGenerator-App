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

    private sealed class Binding(ProjectSnapshot snapshot, PreviewProjectionCache cache) : IDisposable
    {
        private readonly Binding? _previous = Active.Value;
        internal ProjectSnapshot Snapshot => snapshot;
        internal PreviewProjectionCache Cache => cache;
        public void Dispose() => Active.Value = _previous;
    }

    /// <summary>Bind only for the duration of factory creation after full input validation.</summary>
    public IDisposable Bind(ProjectSnapshot snapshot, string key)
    {
        ArgumentException.ThrowIfNullOrEmpty(key);
        if (_key != key)
        {
            _key = key;
            _timeline = null;
            _indexes.Clear();
        }
        return Active.Value = new(snapshot, this);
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
        var created = new TimelineIndex(timeline.Events.Where(scope.Matches), cancellationToken: token);
        // Array-backed bindings compare by reference and would grow across generations.
        if (cache != null && cache._indexes.Count < 16 && binding is EffectBinding.Project or EffectBinding.Branch or EffectBinding.Node)
            cache._indexes.Add((binding, subscription), created);
        return created;
    }
}
