using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    private readonly SemaphoreSlim _reviewWrites = new(1, 1);
    private readonly object _reviewReads = new();
    private readonly Dictionary<string, int> _activeReviewReads = new(StringComparer.Ordinal);
    private readonly Dictionary<string, (DateTime Stamp, string Hash)> _verifiedReviews = new(StringComparer.Ordinal);
    private string ReviewRoot => Path.Combine(McpCollaborationRoot, "artifacts");
    private const string ReviewManifest = "review.json";
    private const string ReviewContent = "video";
    private const string ReviewPending = ".pending-";

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record ReviewManifestData(int Version, McpReviewArtifact Artifact, BackendJobInputDto Input, BackendExportInputDto Options);

    private async Task StoreReviewAsync(McpReviewArtifact artifact, Project project, Stream media, BackendJobInputDto input,
        BackendExportInputDto options, byte[] validationReport, byte[] exportReport, Func<bool>? canPublish, CancellationToken cancellationToken)
    {
        await _reviewWrites.WaitAsync(cancellationToken).ConfigureAwait(false);
        string staging = Path.Combine(ReviewRoot, ReviewPending + artifact.ArtifactId);
        try
        {
            CheckReviewGrant(canPublish, cancellationToken);
            long available;
            lock (_reviewReads)
            {
                ProjectDirectoryHandles.EnsurePathHasNoLinks(ReviewRoot);
                Directory.CreateDirectory(ReviewRoot);
                // 各主机独占 profile。写入串行，只有符合本服务命名的未发布目录可以回收。
                foreach (string path in Directory.EnumerateDirectories(ReviewRoot, ReviewPending + "*"))
                    if (ValidFilmId(Path.GetFileName(path)[ReviewPending.Length..])) ClearReviewStaging(path);
                ProjectDirectoryHandles.EnsureNoLinks(ReviewRoot);
                long limit = _exportOptions!.MaxArtifactStorageBytes ?? _persistence!.MaxPinnedClosureBytes;
                available = Math.Min(limit - DirectoryBytes(ReviewRoot), new DriveInfo(ReviewRoot).AvailableFreeSpace);
            }
            long estimate = checked(artifact.SizeBytes + validationReport.Length + exportReport.Length
                + (project.AudioMedia?.ByteLength ?? 0) + (project.Background.Media?.ByteLength ?? 0));
            if (estimate > available) throw ReviewQuotaExceeded();

            Directory.CreateDirectory(staging);
            string source = Path.Combine(staging, "source");
            await Task.Run(() =>
            {
                foreach (string path in new[] { project.AudioPath, project.Background.Path }.OfType<string>())
                    ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
                ProjectStore.Save(project, source);
                cancellationToken.ThrowIfCancellationRequested();
                if (ProjectStore.Load(source).Project is not { } reopened ||
                    ReviewFingerprint(ProjectSnapshot.FromProject(reopened)) != artifact.SourceSha256)
                    throw new IOException("独立工程副本与审片输入不一致。");
            }, cancellationToken).ConfigureAwait(false);

            await using (FileStream video = new(Path.Combine(staging, ReviewContent), FileMode.CreateNew, FileAccess.ReadWrite,
                FileShare.None, 128 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan))
            {
                await media.CopyToAsync(video, cancellationToken).ConfigureAwait(false);
                video.Position = 0;
                if (video.Length != artifact.SizeBytes || await HashReviewAsync(video, cancellationToken).ConfigureAwait(false) != artifact.Sha256)
                    throw new IOException("审片成片与导出摘要不一致。");
            }
            await File.WriteAllBytesAsync(Path.Combine(staging, "validation.json"), validationReport, cancellationToken).ConfigureAwait(false);
            await File.WriteAllBytesAsync(Path.Combine(staging, "export.json"), exportReport, cancellationToken).ConfigureAwait(false);
            var manifest = new ReviewManifestData(1, artifact, input, options);
            await File.WriteAllBytesAsync(Path.Combine(staging, ReviewManifest), JsonSerializer.SerializeToUtf8Bytes(manifest),
                cancellationToken).ConfigureAwait(false);
            if (DirectoryBytes(staging) > available) throw ReviewQuotaExceeded();
            CheckReviewGrant(canPublish, cancellationToken);
            Directory.Move(staging, Path.Combine(ReviewRoot, artifact.ArtifactId));
        }
        finally
        {
            ClearReviewStaging(staging);
            _reviewWrites.Release();
        }
    }

    private static ResourceStoreException ReviewQuotaExceeded() =>
        new(BackendErrorCode.ResourceQuotaExceeded, "审片存储容量不足。请先清理不再需要的成片或释放磁盘空间。");

    private static void ClearReviewStaging(string directory)
    {
        try
        {
            if (!Directory.Exists(directory)) return;
            ProjectDirectoryHandles.EnsureNoLinks(directory);
            Directory.Delete(directory, recursive: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { System.Diagnostics.Trace.TraceWarning("审片暂存未能清理，将在下次写入前重试。"); }
    }

    private static bool ValidFilmId(string? id) => id is { Length: 37 } && id.StartsWith("film-", StringComparison.Ordinal)
        && Guid.TryParseExact(id.AsSpan(5), "N", out _);

    private static async Task<string> HashReviewAsync(Stream video, CancellationToken cancellationToken) =>
        Convert.ToHexStringLower(await SHA256.HashDataAsync(video, cancellationToken).ConfigureAwait(false));

    private string? FindReview(McpReviewArtifact artifact)
    {
        if (_persistence is null || !ValidFilmId(artifact.ArtifactId)) return null;
        string directory = Path.Combine(ReviewRoot, artifact.ArtifactId);
        string manifest = Path.Combine(directory, ReviewManifest);
        ProjectDirectoryHandles.EnsurePathHasNoLinks(manifest);
        using FileStream file = File.OpenRead(manifest);
        return file.Length <= 64 * 1024 && JsonSerializer.Deserialize<ReviewManifestData>(file) is { Version: 1 } stored
            && stored.Artifact == artifact ? directory : null;
    }

    /// <summary>只接受授权轮次中已登记的完整成片身份。首读及文件时间变化时复核摘要。</summary>
    public async Task<BackendOperationResult<BackendExportReadLease>> AcquireMcpReviewReadAsync(McpReviewArtifact artifact,
        CancellationToken cancellationToken = default)
    {
        BackendExportReadLease? lease = null;
        FileStream? stream = null;
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            DateTime stamp;
            bool verify;
            lock (_reviewReads)
            {
                if (FindReview(artifact) is not { } directory) return Missing();
                string path = Path.Combine(directory, ReviewContent);
                ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
                stream = new(path, FileMode.Open, FileAccess.Read, FileShare.Read, 128 * 1024, FileOptions.Asynchronous);
                if (stream.Length != artifact.SizeBytes || stream.Length <= 0) return Missing();
                stamp = File.GetLastWriteTimeUtc(stream.SafeFileHandle);
                string id = artifact.ArtifactId;
                verify = !_verifiedReviews.TryGetValue(id, out var verified) || verified != (stamp, artifact.Sha256);
                _activeReviewReads[id] = _activeReviewReads.GetValueOrDefault(id) + 1;
                lease = new(stream, new(id, artifact.ContentType, artifact.SizeBytes, artifact.Sha256), () =>
                {
                    lock (_reviewReads)
                        if (--_activeReviewReads[id] == 0) _activeReviewReads.Remove(id);
                });
                stream = null;
            }
            if (verify)
            {
                if (!await lease.VerifyHashAsync(cancellationToken).ConfigureAwait(false)) return Missing();
                lock (_reviewReads) _verifiedReviews[artifact.ArtifactId] = (stamp, artifact.Sha256);
            }
            var result = BackendOperationResult<BackendExportReadLease>.Success(lease);
            lease = null;
            return result;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return Missing(); }
        finally
        {
            lease?.Dispose();
            stream?.Dispose();
        }

        static BackendOperationResult<BackendExportReadLease> Missing() =>
            Reject<BackendExportReadLease>(BackendErrorCode.ExportArtifactExpired, "审片成片不可用或校验失败。");
    }

    /// <summary>供上层在登记失败或确认清理时调用。播放中的成片不能删除。</summary>
    public bool DeleteMcpReviewArtifact(McpReviewArtifact artifact)
    {
        lock (_reviewReads)
        {
            try
            {
                if (FindReview(artifact) is not { } directory || _activeReviewReads.ContainsKey(artifact.ArtifactId)) return false;
                ProjectDirectoryHandles.EnsureNoLinks(directory);
                Directory.Delete(directory, recursive: true);
                _verifiedReviews.Remove(artifact.ArtifactId);
                return true;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return false; }
        }
    }
}
