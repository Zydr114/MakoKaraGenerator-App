using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Projection;

/// <summary>One immutable projection per serial preview worker. Never retains a script, geometry provider or query lease.</summary>
public sealed class PreviewProjectionCache
{
    private static readonly AsyncLocal<Binding?> Active = new();
    private string? _key;
    private TimelineProjection? _timeline;
    private ImmutableArray<string> _measuredUnits = [];
    private readonly Dictionary<(EffectBinding, SourceSubscription), TimelineIndex> _indexes = [];
    private readonly Dictionary<(EffectInstanceId, EventId, BurstAnchor), ImmutableArray<ParticleSource>> _burstSources = [];
    private int _sourceCount;

    private sealed class Binding(ProjectSnapshot snapshot, PreviewProjectionCache cache) : IDisposable
    {
        private readonly Binding? _previous = Active.Value;
        internal ProjectSnapshot Snapshot { get; } = snapshot;
        internal ProjectSnapshot Session { get; set; } = snapshot;
        internal PreviewProjectionCache Cache => cache;
        internal SessionStyles? Styles { get; set; }
        internal TypographyView? Typography { get; set; }
        internal Dictionary<(EffectBinding, SourceSubscription), ResolvedSourceSubscription> Subscriptions { get; } = [];
        public void Dispose() => Active.Value = _previous;
    }

    /// <summary>Bind only for the duration of factory creation after full input validation.</summary>
    public IDisposable Bind(ProjectSnapshot snapshot, string key, bool colorContinuation = false)
    {
        ArgumentException.ThrowIfNullOrEmpty(key);
        if (_key != key)
        {
            _key = key;
            ResetProjection();
        }
        else if (!colorContinuation)
        {
            _burstSources.Clear();
            _sourceCount = 0;
        }
        return Active.Value = new(snapshot, this);
    }

    private void ResetProjection()
    {
        _timeline = null;
        _indexes.Clear();
        _burstSources.Clear();
        _sourceCount = 0;
        _measuredUnits = [];
    }

    // 字体整形可能把多个字素合成同一目标。工程键相同仍需核对行身份和单元起点。
    // 只在同一轮 Bind 内复用完整快照，跨轮续接必须保留新快照的颜色等输入。
    internal static ProjectSnapshot BindPresentation(ProjectSnapshot snapshot, ProjectSnapshot measured)
    {
        if (Active.Value is not { } current || !ReferenceEquals(current.Snapshot, snapshot)) return measured;
        var cache = current.Cache;
        ImmutableArray<string> units = ReferenceEquals(snapshot, measured) ? [] :
            [.. TextPresentationCatalog.For(measured).Rows.SelectMany(row => row.Line.Tokens.Select(unit => unit.Id))];
        if (!cache._measuredUnits.AsSpan().SequenceEqual(units.AsSpan()))
        {
            cache.ResetProjection();
            cache._measuredUnits = units;
        }
        else if (!ReferenceEquals(current.Session, snapshot)) return current.Session;
        return current.Session = measured;
    }

    private sealed record TypographyView(ProjectSnapshot Presentation, ImmutableArray<TokenTypographyRule> Rules, ProjectSnapshot Configured);

    // 每次均先独立创建排版实例并执行全部声明与授权校验。只在本批中沿用结果完全相同的歌词视图。
    // 每个几何后端已在 BindPresentation 前独立测量。含字幕时还须确认本提供方已测量出同一视图，
    // 无预测量能力的后端继续独立持有尚待整形的目录。
    internal static ProjectSnapshot WithTypography(ProjectSnapshot presentation, ILineGeometryProvider geometry,
        ImmutableArray<TokenTypographyRule> rules, CancellationToken token)
    {
        if (rules.IsDefaultOrEmpty) return presentation;
        var current = Active.Value;
        if (current is null || !ReferenceEquals(current.Session, presentation)
            || !TextPresentationCatalog.For(presentation, token).Rows.IsEmpty && (geometry is not ITextClusterProvider
                || !ReferenceEquals(TextPresentationCatalog.Measure(presentation, geometry, token), presentation)))
            return TextPresentationCatalog.WithLyricTypography(presentation, geometry, new(rules));
        if (current.Typography is { } previous && ReferenceEquals(previous.Presentation, presentation)
            && previous.Rules.AsSpan().SequenceEqual(rules.AsSpan())) return previous.Configured;
        var configured = TextPresentationCatalog.WithLyricTypography(presentation, geometry, new(rules));
        current.Typography = new(presentation, rules, configured);
        return configured;
    }

    internal sealed record SessionStyles(ProjectSnapshot Snapshot, PreparedSourceMaterials? Materials,
        ImmutableDictionary<TokenId, LyricStyle> Tokens, ImmutableDictionary<NodeId, LyricStyle> Marks, BaselineStyles Baseline);

    // 同一轮 Bind 内的并行导出槽位共享不可变源外观。续接颜色、另一次脚本排版或不同材质均重新投影。
    internal static SessionStyles Styles(ProjectSnapshot snapshot, PreparedSourceMaterials? materials)
    {
        var current = Active.Value;
        if (current?.Styles is { } cached && ReferenceEquals(cached.Snapshot, snapshot)
            && ReferenceEquals(cached.Materials, materials)) return cached;
        var tokens = StaticStyleProjection.SourceStyles(snapshot);
        var marks = StaticStyleProjection.MarkStyles(snapshot);
        var baseline = StaticStyleProjection.CreateBaselineFromSources(snapshot, materials, null, tokens, marks);
        var result = new SessionStyles(snapshot, materials, tokens, marks, baseline);
        if (current is not null && (ReferenceEquals(current.Session, snapshot) || ReferenceEquals(current.Typography?.Configured, snapshot)))
            current.Styles = result;
        return result;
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
        var cache = Active.Value is { } current && ReferenceEquals(current.Session, snapshot) ? current.Cache : null;
        if (cache?._timeline is { } timeline) return timeline;
        var created = TimelineProjection.Create(snapshot, ReplayReason.Initial, audio, token);
        if (cache != null) cache._timeline = created;
        return created;
    }

    // 只共享同一轮绑定、同一时间线及同一读写范围的不可变身份集合。查询租约和取消令牌由各实例单独持有。
    internal static ResolvedSourceSubscription Subscription(TimelineProjection timeline, EffectBinding binding, SourceSubscription subscription)
    {
        var current = Active.Value;
        var cache = ReferenceEquals(current?.Cache._timeline, timeline) ? current?.Subscriptions : null;
        var key = (binding, subscription);
        if (cache is not null && cache.TryGetValue(key, out var resolved) && ReferenceEquals(resolved.Timeline, timeline))
            return resolved;
        var created = ResolvedSourceSubscription.Create(timeline, binding, subscription);
        if (cache is { Count: < 16 }) cache[key] = created;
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
