using System.Collections.Concurrent;
using System.Security.Cryptography;
using MakoKaraGenerator.Media;

namespace MakoKaraGenerator.Backend.Worker;

/// <summary>在 Worker 首次打开固定媒体时核对完整内容，热更新复用同一文件修订。</summary>
internal static class WorkerMediaIdentity
{
    private readonly record struct Revision(long Size, long Created, long Modified, string Sha256);
    private static readonly ConcurrentDictionary<(string Path, bool Video), Revision> Verified = new();

    internal static async ValueTask<bool> VerifyAsync(string path, long size, string sha256, bool video, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var key = (path, video);
        FileInfo file = new(path);
        if (!file.Exists || file.Length != size)
        {
            Verified.TryRemove(key, out _);
            return false;
        }
        var revision = new Revision(size, file.CreationTimeUtc.Ticks, file.LastWriteTimeUtc.Ticks, sha256);
        if (Verified.TryGetValue(key, out var prior) && prior == revision) return true;
        Verified.TryRemove(key, out _);

        await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read,
            64 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan);
        if (stream.Length != size) return false;
        var actual = await SHA256.HashDataAsync(stream, token).ConfigureAwait(false);
        if (stream.Position != size || Convert.ToHexStringLower(actual) != sha256) return false;
        // 自包含容器检查不能被同文件的图片或音频授权缓存绕过。
        if (video) _ = FfmpegVideoFrameProvider.ValidateSelfContainedInput(path, token);
        token.ThrowIfCancellationRequested();
        file.Refresh();
        if (!file.Exists || file.Length != size || stream.Length != size
            || file.CreationTimeUtc.Ticks != revision.Created || file.LastWriteTimeUtc.Ticks != revision.Modified) return false;
        if (Verified.Count >= 64) Verified.Clear();
        Verified[key] = revision;
        return true;
    }
}
