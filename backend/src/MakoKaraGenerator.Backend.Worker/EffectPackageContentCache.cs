using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Worker;

/// <summary>
/// 带总字节预算与 LRU 淘汰的效果包内容常驻缓存，防止长时间预览或频繁切换大型效果包导致 Worker 内存无限增长。
/// </summary>
internal sealed class EffectPackageContentCache
{
    internal const long DefaultMaximumBytes = 64L * 1024 * 1024;

    private readonly long _maximumBytes;
    private readonly object _gate = new();
    private readonly Dictionary<(string PackageId, string Revision), LinkedListNode<CacheEntry>> _index = [];
    private readonly LinkedList<CacheEntry> _lru = new();
    private long _currentBytes;

    internal EffectPackageContentCache(long maximumBytes = DefaultMaximumBytes)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(maximumBytes);
        _maximumBytes = maximumBytes;
    }

    internal long CurrentBytes { get { lock (_gate) return _currentBytes; } }
    internal int Count { get { lock (_gate) return _index.Count; } }

    internal static long MeasureBytes(EffectPackageContents contents)
    {
        long total = contents.Manifest.Length;
        foreach (var file in contents.Files)
            total = checked(total + file.Content.Length);
        return total;
    }

    internal bool TryGet((string PackageId, string Revision) key, out EffectPackageContents? contents)
    {
        lock (_gate)
        {
            if (_index.TryGetValue(key, out LinkedListNode<CacheEntry>? node))
            {
                if (!ReferenceEquals(_lru.First, node))
                {
                    _lru.Remove(node);
                    _lru.AddFirst(node);
                }
                contents = node.Value.Contents;
                return true;
            }
            contents = null;
            return false;
        }
    }

    internal void Set((string PackageId, string Revision) key, EffectPackageContents contents)
    {
        long bytes = MeasureBytes(contents);
        if (bytes > _maximumBytes)
            return;

        lock (_gate)
        {
            if (_index.TryGetValue(key, out LinkedListNode<CacheEntry>? existing))
            {
                _currentBytes -= existing.Value.Bytes;
                _lru.Remove(existing);
                _index.Remove(key);
            }

            while (_currentBytes + bytes > _maximumBytes && _lru.Last is { } victim)
            {
                _currentBytes -= victim.Value.Bytes;
                _index.Remove(victim.Value.Key);
                _lru.RemoveLast();
            }

            var node = new LinkedListNode<CacheEntry>(new(key, contents, bytes));
            _lru.AddFirst(node);
            _index.Add(key, node);
            _currentBytes += bytes;
        }
    }

    internal void Clear()
    {
        lock (_gate)
        {
            _index.Clear();
            _lru.Clear();
            _currentBytes = 0;
        }
    }

    private sealed record CacheEntry((string PackageId, string Revision) Key, EffectPackageContents Contents, long Bytes);
}
