using System.Buffers;
using MakoKaraGenerator.Rendering.Abstractions;

namespace MakoKaraGenerator.Media;

/// <summary>Shares one decoder and up to 16 recent frames per video path across export render lanes.</summary>
/// <remarks>The cache holds up to 128 MiB or one oversized frame. Each lane can separately pin its
/// last borrowed frame until that lane's next read or disposal.</remarks>
public sealed class SharedVideoFrameProvider : IVideoFrameProvider
{
    private readonly IVideoFrameProvider _inner;
    private readonly bool _ownsInner;
    private readonly int _cacheByteBudget;
    private readonly Dictionary<string, SharedSource> _sources = new(
        OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
    private readonly Lock _gate = new();
    private bool _disposed;

    /// <summary>Creates a shared cache around <paramref name="inner"/>.</summary>
    public SharedVideoFrameProvider(IVideoFrameProvider inner, bool ownsInner = true)
        : this(inner, ownsInner, 128 * 1024 * 1024) { }

    internal SharedVideoFrameProvider(IVideoFrameProvider inner, bool ownsInner, int cacheByteBudget)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(cacheByteBudget);
        _inner = inner ?? throw new ArgumentNullException(nameof(inner));
        _ownsInner = ownsInner;
        _cacheByteBudget = cacheByteBudget;
    }

    /// <inheritdoc/>
    public IVideoFrameSource? Open(string path, out string? failureReason)
        => Open(path, out failureReason, CancellationToken.None);

    /// <inheritdoc/>
    public IVideoFrameSource? Open(string path, out string? failureReason, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        string fullPath = Path.GetFullPath(path);
        lock (_gate)
        {
            cancellationToken.ThrowIfCancellationRequested();
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (!_sources.TryGetValue(fullPath, out var shared))
            {
                var source = _inner.Open(fullPath, out failureReason, cancellationToken);
                if (source is null) return null;
                shared = new SharedSource(source, _cacheByteBudget);
                _sources.Add(fullPath, shared);
            }
            failureReason = null;
            return new Lane(shared);
        }
    }

    /// <inheritdoc/>
    public void Dispose()
    {
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            List<Exception> failures = [];
            foreach (var source in _sources.Values)
            {
                try { source.Dispose(); }
                catch (Exception error) { failures.Add(error); }
            }
            _sources.Clear();
            if (_ownsInner) _inner.Dispose();
            if (failures.Count != 0) throw new AggregateException(failures);
        }
    }

    private readonly record struct FrameKey(int Width, int Height, long Index);

    // One reference belongs to the ring. Each lane pins its last returned frame independently.
    private sealed class CachedFrame(FrameKey key, VideoFrame frame)
    {
        internal FrameKey Key { get; } = key;
        internal VideoFrame Frame { get; } = frame;
        internal int References { get; set; } = 1;

        internal void Release()
        {
            if (--References == 0) ArrayPool<byte>.Shared.Return(Frame.Pixels);
        }
    }

    private sealed class SharedSource(IVideoFrameSource decoder, int cacheByteBudget) : IDisposable
    {
        internal IVideoFrameSource Decoder { get; } = decoder;
        internal Lock Gate { get; } = new();
        internal bool Disposed { get; private set; }
        private const int MaxFrames = 16;
        private readonly Queue<CachedFrame> _ring = new(MaxFrames);
        private long _retainedBytes;
        private int _lookback;
        private FrameKey? _lastDecoded;

        internal CachedFrame? Get(long timeUs, int width, int height, CancellationToken token)
        {
            double rate = Decoder.FrameRate;
            long index = rate > 0 ? FrameIndex(timeUs, rate) : timeUs;
            FrameKey key = new(width, height, index);
            if (Find(key) is { } cached) return cached;

            // Keep intervening frames for lanes that reach the decoder slightly out of order.
            if (rate > 0 && _lastDecoded is { } last && last.Width == width && last.Height == height
                && index > last.Index && index - last.Index < _lookback)
            {
                for (long i = last.Index + 1; i < index; i++)
                {
                    FrameKey intermediate = new(width, height, i);
                    if (Find(intermediate) is not null) continue;
                    long intermediateUs = (long)Math.Ceiling(i * 1_000_000d / rate);
                    if (FrameIndex(intermediateUs, rate) < i) intermediateUs++;
                    if (FrameIndex(intermediateUs, rate) == i && Decode(intermediate, intermediateUs, token) is null)
                        return null;
                }
            }
            return Decode(key, timeUs, token);
        }

        private static long FrameIndex(long timeUs, double rate)
            => (long)Math.Floor(Math.Max(0, timeUs) / 1_000_000d * rate);

        private CachedFrame? Find(FrameKey key)
        {
            foreach (var cached in _ring)
                if (cached.Key == key) return cached;
            return null;
        }

        private CachedFrame? Decode(FrameKey key, long timeUs, CancellationToken token)
        {
            if (!Decoder.TryGetFrame(timeUs, key.Width, key.Height, out var decoded, token) || decoded is null)
                return null;
            int length = checked(decoded.Stride * decoded.Height);
            // Release before renting on the steady path so the pool can immediately reuse the oldest buffer.
            MakeRoom(length);
            byte[] pixels = ArrayPool<byte>.Shared.Rent(length);
            // Charge the actual bucket size, including padding and any larger buffer supplied by the pool.
            if (pixels.Length > length) MakeRoom(pixels.Length);
            decoded.Pixels.AsSpan(0, length).CopyTo(pixels);
            var cached = new CachedFrame(key, new VideoFrame(decoded.Width, decoded.Height, decoded.Stride, pixels));
            _ring.Enqueue(cached);
            _retainedBytes += pixels.Length;
            _lookback = Math.Min(MaxFrames, cacheByteBudget / pixels.Length);
            _lastDecoded = key;
            return cached;
        }

        private void MakeRoom(int bytes)
        {
            while (_ring.Count > 0 && (_ring.Count == MaxFrames || _retainedBytes + bytes > cacheByteBudget))
            {
                var evicted = _ring.Dequeue();
                _retainedBytes -= evicted.Frame.Pixels.Length;
                evicted.Release();
            }
        }

        public void Dispose()
        {
            lock (Gate)
            {
                Disposed = true;
                while (_ring.TryDequeue(out var cached)) cached.Release();
                _retainedBytes = 0;
                Decoder.Dispose();
            }
        }
    }

    private sealed class Lane(SharedSource source) : IVideoFrameSource
    {
        private CachedFrame? _borrowed;
        private bool _disposed;
        public bool HasStableFrameIdentity => true;
        public long DurationUs => source.Decoder.DurationUs;
        public double FrameRate => source.Decoder.FrameRate;
        public int Width => source.Decoder.Width;
        public int Height => source.Decoder.Height;
        public string? LastError { get; private set; }

        public bool TryGetFrame(long sourceTimeUs, out VideoFrame? frame)
            => TryGetFrame(sourceTimeUs, out frame, CancellationToken.None);

        public bool TryGetFrame(long sourceTimeUs, out VideoFrame? frame, CancellationToken cancellationToken)
            => TryGetFrame(sourceTimeUs, Width, Height, out frame, cancellationToken);

        public bool TryGetFrame(long sourceTimeUs, int width, int height, out VideoFrame? frame, CancellationToken cancellationToken)
        {
            while (!source.Gate.TryEnter(cancellationToken.CanBeCanceled ? 25 : Timeout.Infinite))
                cancellationToken.ThrowIfCancellationRequested();
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                _borrowed?.Release();
                _borrowed = null;
                frame = null;
                if (_disposed || source.Disposed)
                {
                    LastError = "视频来源已经释放。";
                    return false;
                }
                var cached = source.Get(sourceTimeUs, width, height, cancellationToken);
                cancellationToken.ThrowIfCancellationRequested();
                if (cached is null)
                {
                    LastError = source.Decoder.LastError;
                    return false;
                }
                cached.References++;
                _borrowed = cached;
                frame = cached.Frame;
                LastError = null;
                return true;
            }
            finally { source.Gate.Exit(); }
        }

        public void Dispose()
        {
            lock (source.Gate)
            {
                _disposed = true;
                _borrowed?.Release();
                _borrowed = null;
            }
        }
    }
}
