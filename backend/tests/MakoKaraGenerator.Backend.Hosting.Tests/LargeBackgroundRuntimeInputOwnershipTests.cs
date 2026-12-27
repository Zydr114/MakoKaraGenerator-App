using System.Security.Cryptography;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class LargeBackgroundRuntimeInputOwnershipTests
{
    private const int OverThresholdBytes = 4 * 1024 * 1024 + 64 * 1024;

    [Theory]
    [InlineData(BackgroundKind.Video, "bg.mp4", "video/mp4")]
    [InlineData(BackgroundKind.Image, "bg.png", "image/png")]
    public async Task ManagedLargeBackgroundMedia_RetainsAssetOwnershipUntilLastPreparedReferenceDisposed(
        BackgroundKind kind,
        string fileName,
        string contentType)
    {
        using TemporaryDirectory root = new();
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 12, 25, 12, 0, 0, TimeSpan.Zero));
        var store = new ResourceStore(new BackendHostOptions
        {
            ResourceRoot = root.Path,
            UnreferencedAssetLifetimeSeconds = 10,
        }, clock);

        byte[] payload = new byte[OverThresholdBytes];
        RandomNumberGenerator.Fill(payload);
        using var uploadStream = new MemoryStream(payload);
        StoredAsset asset = await store.UploadAsync("client-1", fileName, contentType, uploadStream);

        var media = new MediaFileRevision(asset.Sha256, asset.Size, fileName);
        var project = ProjectWorkspace.CreateNew("large-managed-bg").Project with
        {
            Composition = Composition.Create(320, 180, FrameRate.Fps30, outputDurationUs: 1_000_000),
            Background = new() { Kind = kind, Path = asset.StoragePath, Media = media },
        };
        var snapshot = ProjectSnapshot.FromProject(project);

        var session = new ProjectSession("proj-1", "host-1", "client-1", ProjectWorkspace.Adopt(project), "", 0,
            clock, new(), new("host-1", 100));
        IDisposable sessionBgRef = store.AcquireReference("client-1", asset.AssetId);
        session.BindBackground(asset, asset.StoragePath, sessionBgRef, () => store.AcquireReference("client-1", asset.AssetId));

        BackendPreparedProjectRuntimeInput prepared;
        using (var lease = session.AcquireProjectRuntimeInput(snapshot))
        {
            var result = await lease.PrepareAsync();
            Assert.True(result.Accepted);
            prepared = result.Response!;
        }

        // 1. 大于 4 MiB 的受管不可变资产直接复用原始路径（免拷贝），且不阻塞工程关闭读取排空。
        Assert.NotNull(prepared.Grant);
        Assert.Equal(asset.StoragePath, prepared.Grant!.FilePath);
        await session.DrainPinnedInputReadsAsync().WaitAsync(TimeSpan.FromSeconds(2));

        // 2. 模拟背景更换/工程关闭：释放 session 侧背景引用并推进时间触发过期清理。
        IDisposable extraConsumerRef = prepared.AcquireReference();
        session.DisposeResources();
        clock.Advance(TimeSpan.FromSeconds(60));
        Assert.Equal(0, store.CollectExpired());
        Assert.True(File.Exists(asset.StoragePath), "固定输入仍活跃时，受管大背景文件绝不可被过期回收。");
        Assert.True(store.HasClientReferences("client-1"));

        // 3. 释放主引用，但额外消费者引用仍持有：文件继续保活。
        prepared.Dispose();
        clock.Advance(TimeSpan.FromSeconds(60));
        Assert.Equal(0, store.CollectExpired());
        Assert.True(File.Exists(asset.StoragePath));

        // 4. 释放最后一个引用后，推进 TTL 再清理即可回收。
        extraConsumerRef.Dispose();
        Assert.False(store.HasClientReferences("client-1"));
        clock.Advance(TimeSpan.FromSeconds(20));
        Assert.Equal(1, store.CollectExpired());
        Assert.False(File.Exists(asset.StoragePath));
    }

    [Theory]
    [InlineData(BackgroundKind.Video, "external-bg.mp4")]
    [InlineData(BackgroundKind.Image, "external-bg.png")]
    public async Task UnmanagedProjectDirectoryLargeBackgroundMedia_CopiesToPrivateDirectoryToIsolateExternalMutation(
        BackgroundKind kind,
        string fileName)
    {
        using TemporaryDirectory projectDir = new();
        byte[] originalPayload = new byte[OverThresholdBytes];
        RandomNumberGenerator.Fill(originalPayload);
        string expectedHash = WorkerProtocol.ComputeSha256(originalPayload);

        var media = new MediaFileRevision(expectedHash, originalPayload.Length, fileName);
        string sourcePath = Path.Combine(projectDir.Path, media.RelativePath);
        Directory.CreateDirectory(Path.GetDirectoryName(sourcePath)!);
        await File.WriteAllBytesAsync(sourcePath, originalPayload);

        var project = ProjectWorkspace.CreateNew("large-unmanaged-bg").Project with
        {
            Composition = Composition.Create(320, 180, FrameRate.Fps30, outputDurationUs: 1_000_000),
            Background = new() { Kind = kind, Path = sourcePath, Media = media },
        };
        var snapshot = ProjectSnapshot.FromProject(project);

        var session = new ProjectSession("proj-2", "host-1", "client-1", ProjectWorkspace.Adopt(project), "", 0,
            TimeProvider.System, new(), new("host-1", 100)) { PinnedInputDirectory = projectDir.Path };

        BackendPreparedProjectRuntimeInput prepared;
        using (var lease = session.AcquireProjectRuntimeInput(snapshot))
        {
            var result = await lease.PrepareAsync();
            Assert.True(result.Accepted);
            prepared = result.Response!;
        }

        string privatePath = prepared.Grant!.FilePath;
        Assert.NotEqual(sourcePath, privatePath);
        Assert.True(File.Exists(privatePath));

        // 外部用同长度内容覆盖并随后删除原始工程文件：私有固定输入内容必须完全不变。
        byte[] mutated = new byte[OverThresholdBytes];
        Array.Fill(mutated, (byte)0x5A);
        await File.WriteAllBytesAsync(sourcePath, mutated);
        File.Delete(sourcePath);

        byte[] frozenBytes = await File.ReadAllBytesAsync(privatePath);
        Assert.Equal(expectedHash, WorkerProtocol.ComputeSha256(frozenBytes));

        prepared.Dispose();
        Assert.False(File.Exists(privatePath));
        Assert.False(Directory.Exists(Path.GetDirectoryName(privatePath)!));
    }

    private sealed class ManualTimeProvider(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset _now = start;
        public override DateTimeOffset GetUtcNow() => _now;
        public void Advance(TimeSpan delta) => _now = _now.Add(delta);
    }
}
