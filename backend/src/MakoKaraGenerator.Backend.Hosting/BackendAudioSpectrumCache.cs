using System.Buffers;
using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>
/// 单个 Host 私有的版本化主音轨缓存。调用方在整个准备期间持有音源授权引用，
/// 渲染输入保留返回的租约，直到最后一个 Worker 归还文件。
/// </summary>
internal sealed class BackendAudioSpectrumCache : IDisposable
{
    private static readonly SearchValues<char> Hex = SearchValues.Create("0123456789abcdef");
    private const int MaximumEntries = 256;
    private const long MaximumDiskBytes = 512L * 1024 * 1024;
    private readonly SemaphoreSlim _producer = new(1, 1);
    private readonly Dictionary<string, int> _pins = new(StringComparer.Ordinal);
    private readonly string _root;
    private readonly WorkerBackendAnalysisExecutor _executor;
    private readonly long _diskBytes;

    internal BackendAudioSpectrumCache(string stateRoot, WorkerBackendAnalysisExecutor executor,
        long diskBytes = MaximumDiskBytes)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(stateRoot);
        ArgumentNullException.ThrowIfNull(executor);
        if (diskBytes is < 1 or > MaximumDiskBytes) throw new ArgumentOutOfRangeException(nameof(diskBytes));
        _executor = executor;
        _diskBytes = diskBytes;
        _root = Path.Combine(Path.GetFullPath(stateRoot), "audio-spectrum-v2");
        ProjectDirectoryHandles.EnsurePathHasNoLinks(_root);
        Directory.CreateDirectory(_root);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(_root, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    internal async Task<Lease> AcquireAsync(BackendAudioAnalysisGrant grant,
        IProgress<BackendAnalysisProgressDto>? progress = null, CancellationToken cancellationToken = default)
    {
        _executor.ValidateInput(grant);
        await _producer.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            ProjectDirectoryHandles.EnsurePathHasNoLinks(_root);
            ProjectDirectoryHandles.EnsurePathHasNoLinks(grant.Path);
            if (!await MediaIdentityVerificationCache.VerifyOrReuseAsync(
                grant.Path, grant.Size, grant.Sha256, cancellationToken).ConfigureAwait(false))
                throw new InvalidDataException("主音轨与固定授权不匹配。");

            string identity = $"{AudioSpectrumTrack.Profile}|{grant.AudioProfile}|{grant.Sha256}";
            string key = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(identity)));
            string path = Path.Combine(_root, key + ".mks");
            ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
            if (File.Exists(path))
            {
                try
                {
                    using var hit = AudioSpectrumTrack.Open(File.OpenRead(path), grant.Sha256, cancellationToken: cancellationToken);
                    return Retain(path, hit);
                }
                catch (InvalidDataException) when (!Pinned(path))
                {
                    // 在原子替换之前不向读者暴露任何临时文件。
                    File.Delete(path);
                }
            }
            return await BuildAsync(grant, path, progress, cancellationToken).ConfigureAwait(false);
        }
        finally { _producer.Release(); }
    }

    private async Task<Lease> BuildAsync(BackendAudioAnalysisGrant grant, string path,
        IProgress<BackendAnalysisProgressDto>? progress, CancellationToken token)
    {
        var files = new DirectoryInfo(_root).EnumerateFiles("*.mks")
            .Where(file => file.Name.Length == 68 && file.Name.AsSpan(0, 64).IndexOfAnyExcept(Hex) < 0)
            .Take(MaximumEntries + 1).ToArray();
        if (files.Length > MaximumEntries) throw new IOException("频谱缓存条目超出限制。");
        foreach (var file in files) ProjectDirectoryHandles.EnsurePathHasNoLinks(file.FullName);
        long available = _diskBytes - files.Sum(file => file.Length);
        int entries = files.Length;
        var unused = new Queue<FileInfo>(files.Where(file => !Pinned(file.FullName)).OrderBy(file => file.LastWriteTimeUtc));
        void Reserve(long bytes)
        {
            token.ThrowIfCancellationRequested();
            while (available < bytes || entries >= MaximumEntries)
            {
                if (!unused.TryDequeue(out var file)) throw new RenderSessionFailureException("AudioSpectrumCacheFull", "频谱缓存空间不足，正在使用的轨道无法回收。");
                long released = file.Length;
                file.Delete();
                available += released;
                entries--;
            }
        }

        // 同目录暂存。候选轨的每一步写入都必须留足文件头和完整尾部的空间。
        const int rowBytes = AudioSpectrumTrack.RowValues * sizeof(float);
        const int fixedBytes = AudioSpectrumTrack.MaximumBytes - AudioSpectrumTrack.MaximumHops * rowBytes;
        Reserve(fixedBytes + rowBytes);
        string candidate = Path.Combine(_root, Guid.NewGuid().ToString("N") + ".tmp");
        bool created = false;
        try
        {
            string digest;
            using (var stream = new FileStream(candidate, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536))
            {
                created = true;
                using var writer = new AudioSpectrumTrackWriter(stream, grant.Sha256);
                long required = fixedBytes;
                byte[] bytes = await _executor.ExecuteWithSpectrumAsync(grant, bins =>
                {
                    required += rowBytes;
                    Reserve(required);
                    writer.Append(bins);
                }, progress, token).ConfigureAwait(false);
                var legacy = AnalysisResultCodec.Decode(bytes, grant.Sha256);
                digest = writer.Complete(legacy.PcmHash, legacy.SampleCount, token);
            }
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(candidate, UnixFileMode.UserRead);
            using var verified = AudioSpectrumTrack.Open(new FileStream(candidate, FileMode.Open, FileAccess.Read,
                FileShare.Read | FileShare.Delete), grant.Sha256, digest, token);
            token.ThrowIfCancellationRequested();
            File.Move(candidate, path);
            created = false;
            return Retain(path, verified);
        }
        finally { if (created) File.Delete(candidate); }
    }

    private bool Pinned(string path) { lock (_pins) return _pins.ContainsKey(path); }

    private Lease Retain(string path, AudioSpectrumTrack track)
    {
        lock (_pins) _pins[path] = _pins.GetValueOrDefault(path) + 1;
        return new(this, path, track.SourceHash, track.Digest, track.PcmHash, track.SampleCount);
    }

    private void Release(string path)
    {
        lock (_pins)
            if (_pins[path] == 1) _pins.Remove(path);
            else _pins[path]--;
    }

    internal sealed class Lease(BackendAudioSpectrumCache owner, string path, string sourceHash, string digest,
        string pcmHash, long sampleCount) : IDisposable
    {
        private BackendAudioSpectrumCache? _owner = owner;
        internal string Path { get; } = path;
        internal string SourceHash { get; } = sourceHash;
        internal string Digest { get; } = digest;
        internal string PcmHash { get; } = pcmHash;
        internal long SampleCount { get; } = sampleCount;
        public void Dispose() => Interlocked.Exchange(ref _owner, null)?.Release(Path);
    }

    public void Dispose() => _producer.Dispose();
}
