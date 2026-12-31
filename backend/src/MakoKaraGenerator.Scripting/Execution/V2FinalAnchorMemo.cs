using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Execution;

// A memo stores exact points and stable target identities, never a frame, shape provider or script.
// Different particles at the same source and time can have different deterministic samples.
internal readonly record struct V2AnchorNodeKey(ParticleSource Source, CursorAnchorMode Anchor,
    long SegmentStartUs, long SegmentEndUs, long TimeUs, OutputMode Mode, RenderTarget Target, ParticleIdentity? Particle = null);

internal readonly record struct V2AnchorSample(Point2 Point, Point2 Local = default, TextClusterTarget? Cluster = null);

internal sealed class V2FinalAnchorMemo(int entryLimit = ParticleLimits.MaximumMemoEntries,
    long byteLimit = ParticleLimits.MaximumMemoBytes)
{
    private readonly int _entryLimit = entryLimit;
    private readonly long _byteLimit = byteLimit;
    private sealed record Entry(V2AnchorNodeKey Key, V2AnchorSample? Sample, long Bytes);
    private readonly Dictionary<V2AnchorNodeKey, LinkedListNode<Entry>> _entries = [];
    private readonly LinkedList<Entry> _lru = [];
    private long _bytes;
    public int Count => _entries.Count;
    public long Bytes => _bytes;
    public Transaction Begin() => new(this);
    public void Clear() { _entries.Clear(); _lru.Clear(); _bytes = 0; }

    private bool MakeRoom(int count, long bytes)
    {
        if (count > _entryLimit || bytes > _byteLimit) return false;
        while (_entries.Count > _entryLimit - count || _bytes > _byteLimit - bytes)
        {
            var first = _lru.First!; _lru.RemoveFirst();
            _entries.Remove(first.Value.Key); _bytes -= first.Value.Bytes;
        }
        return true;
    }

    internal sealed class Transaction(V2FinalAnchorMemo owner)
    {
        private readonly Dictionary<V2AnchorNodeKey, (V2AnchorSample? Sample, long Bytes)> _pending = [];
        private int _geometryCount;
        private long _geometryBytes;
        private bool _completed;
        private bool TryRead(V2AnchorNodeKey key, V2AnchorQueryBudget budget, out V2AnchorSample? sample)
        {
            if (_completed) throw new InvalidOperationException("锚点事务已完成。");
            if (_pending.TryGetValue(key, out var staged)) sample = staged.Sample;
            else if (owner._entries.TryGetValue(key, out var existing))
            {
                owner._lru.Remove(existing); owner._lru.AddLast(existing);
                sample = existing.Value.Sample;
            }
            else { sample = null; return false; }
            budget.Hit();
            return true;
        }
        public Point2 Read(V2AnchorNodeKey key, Func<Point2> evaluate, Action<long> reserveBytes, V2AnchorQueryBudget budget)
        {
            if (TryRead(key, budget, out var sample)) return sample!.Value.Point;
            // Conservative retained size: object graph and bounded identity strings.
            long bytes = 1024L + 2L * key.Source.BindingId.Value.Length;
            reserveBytes(bytes); budget.Miss();
            var point = evaluate(); budget.Check();
            _pending.Add(key, (new V2AnchorSample(point), bytes)); return point;
        }
        public V2AnchorSample? ReadGeometry(V2AnchorNodeKey key, Func<V2AnchorSample?> evaluate, V2AnchorQueryBudget budget)
        {
            ArgumentNullException.ThrowIfNull(key.Particle);
            if (TryRead(key, budget, out var sample)) return sample;
            budget.Miss();
            sample = evaluate(); budget.Check();
            // 出生锚点是可选常驻缓存。暂存项也占用同一个 LRU 配额，不挤占原来合法的帧查询额度。
            // 无墨迹或拒绝采样的空结果同样确定。发布前不保留整帧或任何几何回调。
            long bytes = 2048L + 2L * key.Source.BindingId.Value.Length;
            if (sample?.Cluster is { } cluster)
                bytes += 2L * (cluster.DrawUnitId.Value.Length + (long)cluster.TokenId.Value.Length
                    + cluster.BindingId.Value.Length + (cluster.RubyId?.Value.Length ?? 0));
            if (owner.MakeRoom(_geometryCount + 1, _geometryBytes + bytes))
            {
                _geometryCount++; _geometryBytes += bytes;
                _pending.Add(key, (sample, bytes));
            }
            return sample;
        }
        public void Commit(CancellationToken token)
        {
            if (_completed) throw new InvalidOperationException("锚点事务已完成。");
            token.ThrowIfCancellationRequested();
            foreach (var pair in _pending)
            {
                if (!owner.MakeRoom(1, pair.Value.Bytes)) continue;
                var node = owner._lru.AddLast(new Entry(pair.Key, pair.Value.Sample, pair.Value.Bytes));
                owner._entries.Add(pair.Key, node); owner._bytes += pair.Value.Bytes;
            }
            _completed = true; _pending.Clear();
        }
    }
}

internal sealed class V2AnchorQueryBudget(CancellationToken token,
    int timeLimit = ParticleLimits.MaximumAnchorTimes, int textLimit = ParticleLimits.MaximumTextCalls,
    int futureLimit = ParticleLimits.MaximumFutureEndpoints, long wallLimitMs = ParticleLimits.MaximumAnchorWallMilliseconds,
    TimeProvider? timeProvider = null)
{
    private readonly TimeProvider _time = timeProvider ?? TimeProvider.System;
    private TimeSpan _elapsed;
    private long _started;
    private int _depth;
    private readonly HashSet<long> _times = [];
    private readonly HashSet<(ParticleSource, long)> _future = [];
    private int _textCalls, _hits, _misses;
    public PreparedV2AnchorStatistics Statistics => new(_times.Count, _textCalls, _future.Count, _hits, _misses);
    public IDisposable Measure()
    {
        if (_depth++ == 0) _started = _time.GetTimestamp();
        return new TimingScope(this);
    }
    private sealed class TimingScope(V2AnchorQueryBudget owner) : IDisposable
    {
        public void Dispose()
        {
            if (--owner._depth == 0) owner._elapsed += owner._time.GetElapsedTime(owner._started, owner._time.GetTimestamp());
        }
    }
    public void Check()
    {
        token.ThrowIfCancellationRequested();
        var elapsed = _elapsed + (_depth > 0 ? _time.GetElapsedTime(_started, _time.GetTimestamp()) : TimeSpan.Zero);
        if (elapsed.Ticks / TimeSpan.TicksPerMillisecond > wallLimitMs)
            throw new EffectOutputException("FinalAnchorWallBudgetExceeded", "完整文字锚点补算超过挂死保护时长；未降低采样精度。");
    }
    public void Time(long timeUs)
    {
        Check();
        if (_times.Add(timeUs) && _times.Count > timeLimit)
            throw new EffectOutputException("FinalAnchorTimeBudgetExceeded", "锚点唯一补算时刻超过固定预算。");
    }
    public void TextCall()
    {
        Check();
        if (++_textCalls > textLimit) throw new EffectOutputException("FinalAnchorTextCallBudgetExceeded", "锚点实际文字实例调用超过固定预算。");
    }
    public void Endpoint(ParticleSource source, long timeUs, long requestUs)
    {
        Check();
        if (timeUs >= Math.Max(0, requestUs - ParticleLimits.MaximumLifetimeUs) && timeUs <= requestUs) return;
        if (_future.Add((source, timeUs)) && _future.Count > futureLimit)
            throw new EffectOutputException("FinalAnchorFutureEndpointBudgetExceeded", "寿命窗外或未来桥接端点超过固定预算。");
    }
    public void Hit() => _hits++;
    public void Miss() => _misses++;
}
