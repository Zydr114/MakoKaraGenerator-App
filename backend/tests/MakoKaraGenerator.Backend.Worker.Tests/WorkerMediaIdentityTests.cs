using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class WorkerMediaIdentityTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 相同媒体修订复用核验但同长替换后须重验(bool video)
    {
        using TemporaryDirectory temp = new();
        string path = temp.FilePath("media");
        byte[] bytes = [0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0];
        string digest = WorkerProtocol.ComputeSha256(bytes);
        await File.WriteAllBytesAsync(path, bytes);
        DateTime initial = File.GetLastWriteTimeUtc(path);
        ValueTask<bool> Verify(string sha, CancellationToken token = default)
            => WorkerMediaIdentity.VerifyAsync(path, bytes.Length, sha, video, token);
        Assert.True(await Verify(digest));
        // 独占句柄期间只能读元数据，重复打开文件或扫描视频均会失败。
        using (new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.None))
        {
            Assert.True(await Verify(digest));
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Verify(digest, new(true)).AsTask());
        }
        bytes[^1] ^= 1;
        await File.WriteAllBytesAsync(path, bytes);
        File.SetLastWriteTimeUtc(path, initial.AddSeconds(10));
        Assert.False(await Verify(digest));
        Assert.True(await Verify(WorkerProtocol.ComputeSha256(bytes)));
        Assert.False(await Verify(digest));
    }

    [Fact]
    public async Task 发现截断后即使恢复长度和写入时间也不能复用旧授权()
    {
        using TemporaryDirectory temp = new();
        string path = temp.FilePath("media");
        byte[] bytes = [1, 2, 3];
        string digest = WorkerProtocol.ComputeSha256(bytes);
        ValueTask<bool> Verify() => WorkerMediaIdentity.VerifyAsync(path, bytes.Length, digest, false, CancellationToken.None);
        await File.WriteAllBytesAsync(path, bytes);
        DateTime initial = File.GetLastWriteTimeUtc(path);
        Assert.True(await Verify());
        await File.WriteAllBytesAsync(path, [1]);
        Assert.False(await Verify());
        await File.WriteAllBytesAsync(path, [3, 2, 1]);
        File.SetLastWriteTimeUtc(path, initial);
        Assert.False(await Verify());
    }
}
