namespace MakoKaraGenerator.Backend.Hosting;

internal sealed class KeyedAsyncLockTable : IDisposable
{
    private readonly object _gate = new();
    private readonly Dictionary<string, Entry> _entries = new(StringComparer.Ordinal);
    private bool _disposed;

    private sealed class Entry : IDisposable
    {
        internal readonly SemaphoreSlim Semaphore = new(1, 1);
        internal int RefCount;
        public void Dispose() => Semaphore.Dispose();
    }

    internal int ActiveKeyCount
    {
        get { lock (_gate) return _entries.Count; }
    }

    internal async Task<IDisposable> AcquireAsync(string key, CancellationToken ct)
    {
        Entry entry;
        lock (_gate)
        {
            ct.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (!_entries.TryGetValue(key, out entry!))
                _entries.Add(key, entry = new());
            entry.RefCount++;
        }

        try { await entry.Semaphore.WaitAsync(ct).ConfigureAwait(false); }
        catch
        {
            DropReference(key, entry);
            throw;
        }
        return new Lease(this, key, entry);
    }

    private void DropReference(string key, Entry entry)
    {
        lock (_gate)
        {
            if (--entry.RefCount != 0) return;
            _entries.Remove(key);
            entry.Dispose();
        }
    }

    public void Dispose()
    {
        // Existing holders and waiters retire their semaphore on the last release.
        lock (_gate) _disposed = true;
    }

    private sealed class Lease(KeyedAsyncLockTable table, string key, Entry entry) : IDisposable
    {
        private int _released;

        public void Dispose()
        {
            if (Interlocked.Exchange(ref _released, 1) != 0) return;
            entry.Semaphore.Release();
            table.DropReference(key, entry);
        }
    }
}
