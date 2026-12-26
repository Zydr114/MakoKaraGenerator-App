using System.Security.Cryptography;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class MediaIdentityVerificationCacheTests
{
    [Fact]
    public async Task RepeatedPreviewAndExportPreparationDoesNotRescanMediaFile()
    {
        using TemporaryDirectory directory = new();
        using SKBitmap bitmap = new(16, 16);
        bitmap.Erase(new SKColor(40, 120, 200, 255));
        using SKImage image = SKImage.FromBitmap(bitmap);
        using SKData encoded = image.Encode(SKEncodedImageFormat.Png, 100);
        byte[] bytes = encoded.ToArray();
        string expectedHash = WorkerProtocol.ComputeSha256(bytes);

        MediaFileRevision media = new(expectedHash, bytes.Length, "bg.png");
        string filePath = Path.Combine(directory.Path, media.RelativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(filePath)!);
        await File.WriteAllBytesAsync(filePath, bytes);

        var project = ProjectWorkspace.CreateNew("sha-cache-test").Project with
        {
            Composition = Composition.Create(64, 36, FrameRate.Fps30, outputDurationUs: 1_000_000),
            Background = new() { Kind = BackgroundKind.Image, Path = filePath, Media = media },
        };
        var snapshot = ProjectSnapshot.FromProject(project);

        MediaIdentityVerificationCache.InvalidatePath(filePath);
        long beforeFirst = MediaIdentityVerificationCache.GetFullHashCountForPath(filePath);

        // 首次准备：计算 1 次完整 SHA-256 并写入身份缓存。
        ProjectSession session = new("project", "host", "client", ProjectWorkspace.Adopt(project), "", 0,
            TimeProvider.System, new(), new("host", 100)) { PinnedInputDirectory = directory.Path };
        using (var lease1 = session.AcquireProjectRuntimeInput(snapshot))
        {
            var prepared1 = await lease1.PrepareAsync();
            Assert.True(prepared1.Accepted);
            prepared1.Response!.Dispose();
        }
        long afterFirst = MediaIdentityVerificationCache.GetFullHashCountForPath(filePath);
        Assert.Equal(beforeFirst + 1, afterFirst);

        // 后续连续 10 次预览/热更新/导出准备：仅核对低成本文件元数据，零次完整文件 SHA-256 扫描！
        for (int i = 0; i < 10; i++)
        {
            using var lease = session.AcquireProjectRuntimeInput(snapshot);
            var prepared = await lease.PrepareAsync();
            Assert.True(prepared.Accepted);
            prepared.Response!.Dispose();
        }
        Assert.Equal(afterFirst, MediaIdentityVerificationCache.GetFullHashCountForPath(filePath));

        // 文件在外部被同长度修改（时间戳改变）：缓存自动失效、触发重算 SHA-256 并拒绝。
        byte[] tampered = (byte[])bytes.Clone();
        tampered[^1] ^= 0xff;
        await File.WriteAllBytesAsync(filePath, tampered);
        File.SetLastWriteTimeUtc(filePath, File.GetLastWriteTimeUtc(filePath).AddSeconds(2));

        using (var leaseTampered = session.AcquireProjectRuntimeInput(snapshot))
        {
            var rejected = await leaseTampered.PrepareAsync();
            Assert.False(rejected.Accepted);
            Assert.Equal("ProjectRuntimeSourceChanged", rejected.Error!.FailureCode);
        }
        Assert.Equal(afterFirst + 1, MediaIdentityVerificationCache.GetFullHashCountForPath(filePath));
    }

    [Fact]
    public async Task ResourceStoreUploadSeedsCacheSoInitialAudioVerificationDoesNotRescan()
    {
        using TemporaryDirectory directory = new();
        var store = new ResourceStore(new BackendHostOptions { ResourceRoot = directory.Path });
        byte[] payload = new byte[128 * 1024];
        RandomNumberGenerator.Fill(payload);

        using var ms = new MemoryStream(payload);
        StoredAsset asset = await store.UploadAsync("client-a", "track.mp3", "audio/mpeg", ms);

        long before = MediaIdentityVerificationCache.GetFullHashCountForPath(asset.StoragePath);
        for (int i = 0; i < 5; i++)
        {
            Assert.True(MediaIdentityVerificationCache.VerifyOrReuse(asset.StoragePath, asset.Size, asset.Sha256));
        }
        // 上传时已流式计算并登记身份，后续 5 次核验均 0 次整文件哈希。
        Assert.Equal(before, MediaIdentityVerificationCache.GetFullHashCountForPath(asset.StoragePath));

        // 文件被修改（大小或时间戳变化）时自动失效并检出不一致。
        byte[] changed = (byte[])payload.Clone();
        changed[0] ^= 0x55;
        await File.WriteAllBytesAsync(asset.StoragePath, changed);
        File.SetLastWriteTimeUtc(asset.StoragePath, File.GetLastWriteTimeUtc(asset.StoragePath).AddSeconds(2));
        Assert.False(MediaIdentityVerificationCache.VerifyOrReuse(asset.StoragePath, asset.Size, asset.Sha256));
        Assert.Equal(before + 1, MediaIdentityVerificationCache.GetFullHashCountForPath(asset.StoragePath));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SameLengthReplacementDuringHashVerificationIsRejectedAndNotCached(bool asyncPath)
    {
        using TemporaryDirectory directory = new();
        string filePath = Path.Combine(directory.Path, "media-race.bin");
        byte[] original = new byte[32 * 1024];
        byte[] replacement = new byte[32 * 1024];
        RandomNumberGenerator.Fill(original);
        RandomNumberGenerator.Fill(replacement);
        string expectedHash = WorkerProtocol.ComputeSha256(original);
        await File.WriteAllBytesAsync(filePath, original);
        DateTime initialWrite = File.GetLastWriteTimeUtc(filePath);
        MediaIdentityVerificationCache.InvalidatePath(filePath);

        string normalizedTarget = Path.GetFullPath(filePath);
        bool replaced = false;
        Action<string>? previousHook = MediaIdentityVerificationCache.AfterHashComputedForTests;
        MediaIdentityVerificationCache.AfterHashComputedForTests = path =>
        {
            if (!replaced && string.Equals(path, normalizedTarget, StringComparison.OrdinalIgnoreCase))
            {
                replaced = true;
                string temp = Path.Combine(directory.Path, "replacement.bin");
                File.WriteAllBytes(temp, replacement);
                File.SetLastWriteTimeUtc(temp, initialWrite.AddSeconds(5));
                File.Move(temp, filePath, overwrite: true);
            }
        };
        try
        {
            bool accepted = asyncPath
                ? await MediaIdentityVerificationCache.VerifyOrReuseAsync(filePath, original.Length, expectedHash)
                : MediaIdentityVerificationCache.VerifyOrReuse(filePath, original.Length, expectedHash);
            Assert.True(replaced);
            Assert.False(accepted, "哈希计算期间路径被同长度替换时，必须拒绝并禁止将旧哈希与新元数据写入缓存。");
        }
        finally
        {
            MediaIdentityVerificationCache.AfterHashComputedForTests = previousHook;
        }

        // 后续校验必须继续拒绝被替换后的文件 B（不能因为缓存污染而误放行）。
        Assert.False(await MediaIdentityVerificationCache.VerifyOrReuseAsync(filePath, original.Length, expectedHash));
        Assert.False(MediaIdentityVerificationCache.VerifyOrReuse(filePath, original.Length, expectedHash));
    }
}
