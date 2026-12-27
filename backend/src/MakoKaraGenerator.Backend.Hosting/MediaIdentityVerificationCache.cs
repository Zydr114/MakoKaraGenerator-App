using System.Collections.Concurrent;
using System.Security.Cryptography;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>
/// 受管/固定媒体文件的低成本内容身份校验缓存：
/// 首次导入或首次校验完成 SHA-256 后记录 (路径, 预期哈希) -> (大小, 修改时间, 创建时间)；
/// 后续预览、热更新、导出仅通过低成本元数据核对变化，文件元数据未变时不再重复扫描整片字节；
/// 一旦大小或时间戳变化立即失效并重新计算 SHA-256。
/// </summary>
internal static class MediaIdentityVerificationCache
{
    private const int MaxEntries = 512;

    internal readonly record struct FileStamp(long Length, long LastWriteTimeUtcTicks, long CreationTimeUtcTicks);

    private static readonly ConcurrentDictionary<(string Path, string ExpectedSha256), FileStamp> Verified = new();
    private static readonly ConcurrentDictionary<string, long> FullHashCountsByPath = new(
        OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
    private static long _fullHashComputations;

    /// <summary>测试专用钩子：在完成完整 SHA-256 计算后、落盘缓存前执行，用于确定性复现文件替换竞态。</summary>
    internal static Action<string>? AfterHashComputedForTests { get; set; }

    /// <summary>累计执行的完整文件 SHA-256 计算次数（供性能回归测试断言无重复扫描）。</summary>
    internal static long FullHashComputations => Volatile.Read(ref _fullHashComputations);

    /// <summary>查询指定文件路径累计执行的完整文件 SHA-256 次数（并行测试隔离计数）。</summary>
    internal static long GetFullHashCountForPath(string fullPath)
        => FullHashCountsByPath.TryGetValue(NormalizePath(fullPath), out long count) ? count : 0;

    internal static void ClearForTests() => Verified.Clear();

    /// <summary>导入或首次流式写入时已计算完 SHA-256，登记当前文件元数据戳以供后续复用。</summary>
    internal static void RecordVerified(string fullPath, string sha256, long expectedLength)
    {
        if (string.IsNullOrWhiteSpace(fullPath) || string.IsNullOrWhiteSpace(sha256)) return;
        FileInfo info = new(fullPath);
        if (!info.Exists || info.Length != expectedLength) return;
        Store(NormalizePath(fullPath), sha256, CaptureStamp(info));
    }

    internal static void InvalidatePath(string fullPath)
    {
        if (string.IsNullOrWhiteSpace(fullPath)) return;
        string normalized = NormalizePath(fullPath);
        foreach (var key in Verified.Keys)
        {
            if (string.Equals(key.Path, normalized, PathComparison))
                Verified.TryRemove(key, out _);
        }
    }

    /// <summary>
    /// 同步校验文件身份：优先比对大小与时间戳戳记；仅首次访问或元数据变化时流式计算 SHA-256。
    /// 返回 false 表示文件不存在、大小不符或重算后的哈希不匹配。
    /// </summary>
    internal static bool VerifyOrReuse(
        string fullPath,
        long expectedLength,
        string expectedSha256,
        Stream? alreadyOpenedStream = null,
        CancellationToken cancellationToken = default)
    {
        string normalized = NormalizePath(fullPath);
        FileInfo before = new(normalized);
        if (!before.Exists || before.Length != expectedLength)
        {
            Verified.TryRemove((normalized, expectedSha256), out _);
            return false;
        }

        FileStamp stamp = CaptureStamp(before);
        var key = (normalized, expectedSha256);
        if (Verified.TryGetValue(key, out FileStamp cached) && cached == stamp)
            return true;

        // 首次校验或文件元数据已变化：清除旧缓存并执行完整流式 SHA-256。
        Verified.TryRemove(key, out _);
        string actualHash = alreadyOpenedStream is not null
            ? ComputeStreamHash(normalized, alreadyOpenedStream, expectedLength, cancellationToken)
            : ComputeFileHash(normalized, expectedLength, cancellationToken);
        if (!string.Equals(actualHash, expectedSha256, StringComparison.Ordinal))
            return false;

        AfterHashComputedForTests?.Invoke(normalized);

        FileInfo after = new(normalized);
        if (!after.Exists || CaptureStamp(after) != stamp)
        {
            Verified.TryRemove(key, out _);
            return false;
        }
        Store(normalized, expectedSha256, stamp);
        return true;
    }

    /// <summary>
    /// 异步校验文件身份：优先比对大小与时间戳戳记；仅首次访问或元数据变化时异步流式计算 SHA-256。
    /// </summary>
    internal static async Task<bool> VerifyOrReuseAsync(
        string fullPath,
        long expectedLength,
        string expectedSha256,
        CancellationToken cancellationToken = default)
    {
        string normalized = NormalizePath(fullPath);
        FileInfo before = new(normalized);
        if (!before.Exists || before.Length != expectedLength)
        {
            Verified.TryRemove((normalized, expectedSha256), out _);
            return false;
        }

        FileStamp stamp = CaptureStamp(before);
        var key = (normalized, expectedSha256);
        if (Verified.TryGetValue(key, out FileStamp cached) && cached == stamp)
            return true;

        Verified.TryRemove(key, out _);
        string actualHash = await ComputeFileHashAsync(normalized, expectedLength, cancellationToken).ConfigureAwait(false);
        if (!string.Equals(actualHash, expectedSha256, StringComparison.Ordinal))
            return false;

        AfterHashComputedForTests?.Invoke(normalized);

        FileInfo after = new(normalized);
        if (!after.Exists || CaptureStamp(after) != stamp)
        {
            Verified.TryRemove(key, out _);
            return false;
        }
        Store(normalized, expectedSha256, stamp);
        return true;
    }

    private static string ComputeFileHash(string path, long expectedLength, CancellationToken cancellationToken)
    {
        using FileStream stream = new(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024, FileOptions.SequentialScan);
        return ComputeStreamHash(path, stream, expectedLength, cancellationToken);
    }

    private static string ComputeStreamHash(string normalizedPath, Stream stream, long expectedLength, CancellationToken cancellationToken)
    {
        if (expectedLength < 0 || stream.Length != expectedLength) return string.Empty;
        RecordFullHash(normalizedPath);
        using IncrementalHash hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        byte[] buffer = new byte[64 * 1024];
        long remaining = expectedLength;
        while (remaining > 0)
        {
            cancellationToken.ThrowIfCancellationRequested();
            int count = stream.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
            if (count == 0) return string.Empty;
            hash.AppendData(buffer, 0, count);
            remaining -= count;
        }
        cancellationToken.ThrowIfCancellationRequested();
        if (stream.ReadByte() != -1 || stream.Length != expectedLength) return string.Empty;
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    private static async Task<string> ComputeFileHashAsync(string path, long expectedLength, CancellationToken cancellationToken)
    {
        await using FileStream stream = new(path, FileMode.Open, FileAccess.Read, FileShare.Read, 64 * 1024,
            FileOptions.Asynchronous | FileOptions.SequentialScan);
        if (expectedLength < 0 || stream.Length != expectedLength) return string.Empty;
        RecordFullHash(path);
        using IncrementalHash hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        byte[] buffer = new byte[64 * 1024];
        long remaining = expectedLength;
        while (remaining > 0)
        {
            cancellationToken.ThrowIfCancellationRequested();
            int count = await stream.ReadAsync(buffer.AsMemory(0, (int)Math.Min(buffer.Length, remaining)), cancellationToken).ConfigureAwait(false);
            if (count == 0) return string.Empty;
            hash.AppendData(buffer, 0, count);
            remaining -= count;
        }
        cancellationToken.ThrowIfCancellationRequested();
        byte[] eofProbe = new byte[1];
        if (await stream.ReadAsync(eofProbe, cancellationToken).ConfigureAwait(false) != 0 || stream.Length != expectedLength)
            return string.Empty;
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    private static void RecordFullHash(string normalizedPath)
    {
        Interlocked.Increment(ref _fullHashComputations);
        if (FullHashCountsByPath.Count >= MaxEntries && !FullHashCountsByPath.ContainsKey(normalizedPath))
            FullHashCountsByPath.Clear();
        FullHashCountsByPath.AddOrUpdate(normalizedPath, 1, static (_, existing) => existing + 1);
    }

    private static void Store(string normalizedPath, string sha256, FileStamp stamp)
    {
        if (Verified.Count >= MaxEntries) Verified.Clear();
        Verified[(normalizedPath, sha256)] = stamp;
    }

    private static FileStamp CaptureStamp(FileInfo info)
        => new(info.Length, info.LastWriteTimeUtc.Ticks, info.CreationTimeUtc.Ticks);

    private static StringComparison PathComparison =>
        OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    private static string NormalizePath(string path)
    {
        string full = Path.GetFullPath(path);
        return OperatingSystem.IsWindows() ? full.ToUpperInvariant() : full;
    }
}
