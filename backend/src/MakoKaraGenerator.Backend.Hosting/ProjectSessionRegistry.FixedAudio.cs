using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    // 受管资源采用首次流式导入建档 + 后续低成本元数据戳记变化检测；
    // 文件大小或修改时间未变时不重复全片扫描 SHA-256，变化时自动失效并重算哈希。
    private void VerifyFixedAudioSource(string clientId, StoredAsset asset, CancellationToken cancellationToken = default)
    {
        try
        {
            ResourceReadLease? read = null; Exception? primary = null;
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                StringComparison paths = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
                if (!Path.IsPathFullyQualified(asset.StoragePath) || !string.Equals(Path.GetFullPath(asset.StoragePath), asset.StoragePath, paths))
                    throw new IOException("固定音频路径不是规范绝对位置。");
                ProjectDirectoryHandles.EnsurePathHasNoLinks(asset.StoragePath);
                read = _resources.AcquireRead(clientId, asset.AssetId);
                if (read.Asset.StoragePath != asset.StoragePath || read.Asset.Size != asset.Size || read.Asset.Sha256 != asset.Sha256)
                    throw new IOException("固定音频资源声明已经改变。");
                if (!MediaIdentityVerificationCache.VerifyOrReuse(asset.StoragePath, asset.Size, asset.Sha256, read.Stream, cancellationToken))
                    throw new IOException("当前授权音频大小或完整字节不匹配。");
                ProjectDirectoryHandles.EnsurePathHasNoLinks(asset.StoragePath);
            }
            catch (Exception error) { primary = error; throw; }
            finally
            {
                try { read?.Dispose(); }
                catch (Exception cleanup) when (primary is not null) { primary.Data["FixedAudioReadCleanupFailure"] = cleanup; }
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException)
        {
            var failure = new ResourceStoreException(BackendErrorCode.TaskExecutionFailed,
                "固定音频资源不可用、损坏或无法完成读取释放。", "audio");
            failure.Data["FixedAudioVerificationFailure"] = error;
            throw failure;
        }
    }
}
