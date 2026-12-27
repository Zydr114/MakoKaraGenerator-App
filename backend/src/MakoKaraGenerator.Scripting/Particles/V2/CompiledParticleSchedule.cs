using System.Collections.Immutable;
using System.Numerics;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Particles.V2;

/// <summary>仅保存有限轨道、源区段和精确前缀的无历史粒子计划。</summary>
public sealed partial class CompiledParticleSchedule
{
    internal const int MaxTotalSolvedCacheEntries = 65_536;

    private readonly ParticleOwner _owner;
    private readonly int _maximumBits;
    private readonly Episode[] _episodes;
    private readonly Burst[] _bursts;
    private readonly SolvedCacheBudget _solvedCacheBudget;

    private CompiledParticleSchedule(ParticleOwner owner, int maximumBits, Episode[] episodes, Burst[] bursts, SolvedCacheBudget solvedCacheBudget)
    { _owner = owner; _maximumBits = maximumBits; _episodes = episodes; _bursts = bursts; _solvedCacheBudget = solvedCacheBudget; }

    internal int TotalSolvedCacheEntries => _solvedCacheBudget.Count;

    /// <summary>固定所有者，可供宿主对本请求的存活与帧内存扣款。</summary>
    public ParticleOwner Owner => _owner;

    /// <summary>编译原始速率前缀和有限 episode；不生成任何历史粒子或查询最终几何。</summary>
    public static CompiledParticleSchedule Compile(ParticleSchedule plan, EmissionSourceCatalog sources,
        ParticleOwner owner, ParticlePrepareBudget? budget = null, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(plan); ArgumentNullException.ThrowIfNull(sources); ArgumentNullException.ThrowIfNull(owner);
        budget ??= new(); cancellationToken.ThrowIfCancellationRequested();
        if (!owner.InstanceId.IsValid || string.IsNullOrWhiteSpace(owner.RuntimeHash))
            throw new ArgumentException("粒子计划需要实际宿主所有者。", nameof(owner));
        ValidatePlan(plan, sources, owner, budget, cancellationToken);
        var context = new ExactParticleContext(owner, budget.MaximumBits, cancellationToken);
        Dictionary<EmitterId, CursorEmissionPlan> continuous = plan.Continuous.ToDictionary(static item => item.Id);
        Dictionary<EmitterId, CompiledRateTrack> rates = [];
        foreach (var item in plan.Continuous)
        { cancellationToken.ThrowIfCancellationRequested(); rates.Add(item.Id, new(item.Rate, context)); }
        List<Episode> episodes = [];
        var solvedCacheBudget = new SolvedCacheBudget(MaxTotalSolvedCacheEntries);
        foreach (var grouping in sources.Continuous.GroupBy(static item => (item.EmitterId, item.Head))
            .OrderBy(static group => group.Key.EmitterId.Value, StringComparer.Ordinal)
            .ThenBy(static group => ParticleIdentityEncoding.Head(group.Key.Head), StringComparer.Ordinal))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!continuous.TryGetValue(grouping.Key.EmitterId, out var emitter))
                throw Invalid(owner, "来源目录引用未声明的连续发射器。");
            var intervals = grouping.OrderBy(static item => item.Range.StartUs).ThenBy(static item => item.Range.EndUs).ToArray();
            for (int index = 0; index < intervals.Length; index++)
            {
                cancellationToken.ThrowIfCancellationRequested(); ValidateSource(intervals[index], emitter, owner);
                if (index > 0 && intervals[index].Range.StartUs < intervals[index - 1].Range.EndUs)
                    throw owner.Failure("PrepareParticles", 0, "EmissionHeadAmbiguous", "同一 track／Binding 在同刻含多个 Current 身份。");
            }
            var enabled = MergeEnabled(emitter.Rate.EnabledRanges);
            int first = 0, window = 0;
            while (first < intervals.Length && window < enabled.Count)
            {
                cancellationToken.ThrowIfCancellationRequested(); int last = first;
                while (last + 1 < intervals.Length && intervals[last + 1].Range.StartUs == intervals[last].Range.EndUs) last++;
                long start = intervals[first].Range.StartUs, end = intervals[last].Range.EndUs;
                while (window < enabled.Count && enabled[window].EndUs <= start) window++;
                int selected = window;
                while (selected < enabled.Count && enabled[selected].StartUs < end)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    var range = new TimeRange(Math.Max(start, enabled[selected].StartUs), Math.Min(end, enabled[selected].EndUs));
                    budget.Reserve(owner, episodes: 1); budget.ReserveBytes(owner, 2048);
                    var rate = rates[emitter.Id]; var prefix = rate.IntegralAt(range.StartUs, context);
                    var total = rate.IntegralAt(range.EndUs - 1, context).Subtract(prefix, context).Floor;
                    context.Check(total);
                    if (total.Sign < 0 || total > ulong.MaxValue)
                        throw owner.Failure("PrepareParticles", 0, "ParticleTimeOrIdentityOverflow", "连续出生序号超过 UInt64。");
                    var episode = new Episode(emitter, grouping.Key.Head, range, rate, prefix, (ulong)total, intervals, solvedCacheBudget);
                    if (episode.Total != 0)
                    {
                        long finalBirth = episode.Solve(episode.Total, context);
                        if (finalBirth > long.MaxValue - emitter.Particle.LifetimeUs)
                            throw owner.Failure("PrepareParticles", finalBirth, "ParticleTimeOrIdentityOverflow", "粒子寿命末端超过 Int64。");
                    }
                    episodes.Add(episode); selected++;
                }
                first = last + 1;
            }
        }
        var bursts = CompileBursts(plan, sources, owner, budget, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        return new(owner, budget.MaximumBits, episodes.OrderBy(static item => item.Range.StartUs)
            .ThenBy(static item => item.Plan.Id.Value, StringComparer.Ordinal)
            .ThenBy(static item => item.HeadOrder, StringComparer.Ordinal).ToArray(), bursts, solvedCacheBudget);
    }

    private sealed class SolvedCacheBudget(int maxEntries)
    {
        private int _entries;
        internal int Count => Volatile.Read(ref _entries);

        internal bool TryReserve()
        {
            while (true)
            {
                int current = Volatile.Read(ref _entries);
                if (current >= maxEntries)
                    return false;
                if (Interlocked.CompareExchange(ref _entries, current + 1, current) == current)
                    return true;
            }
        }

        internal void Release() => Interlocked.Decrement(ref _entries);
    }

    private sealed class Episode(CursorEmissionPlan plan, ParticleHead head, TimeRange range, CompiledRateTrack rate,
        ExactQuantity prefix, ulong total, EmissionSourceInterval[] sources, SolvedCacheBudget solvedCacheBudget)
    {
        private readonly Lock _solveGate = new();
        private readonly Dictionary<ulong, long> _solvedCache = [];

        internal CursorEmissionPlan Plan { get; } = plan;
        internal ParticleHead Head { get; } = head;
        internal string HeadOrder { get; } = ParticleIdentityEncoding.Head(head);
        internal TimeRange Range { get; } = range;
        internal ulong Total { get; } = total;
        internal BigInteger Count(long timeUs, ExactParticleContext context)
            => timeUs < Range.StartUs ? BigInteger.Zero
                : rate.IntegralAt(Math.Min(timeUs, Range.EndUs - 1), context).Subtract(prefix, context).Floor;
        internal long Solve(ulong sequence, ExactParticleContext context, long? lowerBoundHint = null)
        {
            long low = lowerBoundHint is { } hint && hint > Range.StartUs && hint < Range.EndUs ? hint : Range.StartUs;
            long high = Range.EndUs - 1;
            lock (_solveGate)
            {
                if (_solvedCache.TryGetValue(sequence, out long cachedBirth))
                {
                    long searchLow = cachedBirth >= low ? low : Range.StartUs;
                    context.Inversions(CountBinarySearchSteps(searchLow, high, cachedBirth));
                    return cachedBirth;
                }
            }
            while (low < high)
            {
                context.Inversion(); long middle = low + (high - low) / 2;
                if (rate.IntegralAt(middle, context).Subtract(prefix, context).AtLeast(sequence, context)) high = middle;
                else low = middle + 1;
            }
            lock (_solveGate)
            {
                if (!_solvedCache.ContainsKey(sequence) && solvedCacheBudget.TryReserve())
                {
                    if (!_solvedCache.TryAdd(sequence, low))
                        solvedCacheBudget.Release();
                }
            }
            return low;
        }

        private static int CountBinarySearchSteps(long low, long high, long target)
        {
            int steps = 0;
            while (low < high)
            {
                steps++;
                long middle = low + (high - low) / 2;
                if (middle >= target) high = middle;
                else low = middle + 1;
            }
            return steps;
        }
        internal ParticleSource SourceAt(long timeUs, ExactParticleContext context)
        {
            int low = 0, high = sources.Length;
            while (low < high)
            {
                context.Cancel(); int middle = low + (high - low) / 2;
                if (sources[middle].Range.StartUs <= timeUs) low = middle + 1; else high = middle;
            }
            if (low == 0 || !sources[low - 1].Range.Contains(timeUs)) throw Invalid(context.Owner, "出生时刻没有真实 Current 来源。");
            return sources[low - 1].Source;
        }
    }

    private sealed record Burst(EmitterId Emitter, int PlanOrdinal, EventId EventId, long TimeUs, ParticleSource Source,
        int Count, ParticleSpec Particle, CursorAnchorMode AnchorMode, TimelineEvent? Trigger = null);

    private static List<TimeRange> MergeEnabled(ImmutableArray<TimeRange> enabled)
    {
        List<TimeRange> result = [];
        foreach (var range in enabled)
        {
            if (result.Count != 0 && result[^1].EndUs == range.StartUs) result[^1] = new(result[^1].StartUs, range.EndUs);
            else result.Add(range);
        }
        return result;
    }
    private static MakoKaraGenerator.Rendering.EffectFailureException Invalid(ParticleOwner owner, string message)
        => owner.Failure("PrepareParticles", 0, "InvalidParticleSource", message);
}
