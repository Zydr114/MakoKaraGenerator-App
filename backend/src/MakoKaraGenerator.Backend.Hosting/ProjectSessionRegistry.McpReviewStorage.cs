using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>调用方负责在完成输入准备或失败时释放 Lease。</summary>
public sealed record McpReviewInput(ProjectSnapshot Snapshot, BackendProjectRuntimeInputLease Lease, string RenderBackend);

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

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record PreviewManifest(int Version, ReviewPreviewDto Preview, long AudioDurationUs, string RenderBackend);

    private ReviewPreviewDto StageReview(string id, string staging, Project project, ProjectSnapshot snapshot,
        long audioDuration, string renderBackend, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        ProjectDirectoryHandles.EnsurePathHasNoLinks(ReviewRoot);
        Directory.CreateDirectory(ReviewRoot);
        foreach (string path in Directory.EnumerateDirectories(ReviewRoot, ReviewPending + "*"))
        {
            string name = Path.GetFileName(path)[ReviewPending.Length..];
            if (ValidFilmId(name) || ValidPreviewId(name)) ClearReviewStaging(path);
        }
        ProjectDirectoryHandles.EnsureNoLinks(ReviewRoot);
        long limit = _persistence!.MaxPinnedClosureBytes;
        long available = Math.Min(limit - DirectoryBytes(ReviewRoot), new DriveInfo(ReviewRoot).AvailableFreeSpace);
        if (available <= 0) throw ReviewQuotaExceeded();
        long remaining = available;
        foreach (string path in new[] { project.AudioPath, project.Background.Path }.OfType<string>().Distinct(StringComparer.Ordinal))
        {
            ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
            if ((remaining -= new FileInfo(path).Length) < 0) throw ReviewQuotaExceeded();
        }

        var preview = DescribeReview(id, snapshot, audioDuration);
        Directory.CreateDirectory(staging);
        string source = Path.Combine(staging, "source");
        ProjectStore.Save(project, source, limits: new()
        {
            MaximumMediaBytes = limit,
            MaximumAnalysisBytes = (int)Math.Min(limit, 256 * 1024 * 1024L),
        });
        cancellationToken.ThrowIfCancellationRequested();
        if (ProjectStore.Load(source).Project is not { } reopened ||
            ReviewFingerprint(ProjectSnapshot.FromProject(reopened)) != preview.SourceSha256)
            throw new IOException("独立工程副本与审片输入不一致。");
        var manifest = new PreviewManifest(2, preview, audioDuration, renderBackend);
        File.WriteAllBytes(Path.Combine(staging, ReviewManifest), JsonSerializer.SerializeToUtf8Bytes(manifest));
        if (DirectoryBytes(staging) > available) throw ReviewQuotaExceeded();
        return preview;
    }

    private static ReviewPreviewDto DescribeReview(string id, ProjectSnapshot snapshot, long audioDuration)
    {
        var composition = snapshot.Composition;
        long duration = composition.OutputDurationUs ?? (audioDuration > 0 ? audioDuration :
            snapshot.Lyrics.Branches.SelectMany(b => b.Lines).Max(l => l.Time?.EndUs) ?? 0);
        if (duration <= 0) throw new ResourceStoreException(BackendErrorCode.InvalidRequest, "请设置输出时长、添加音轨或为歌词打轴。");
        var rate = composition.FrameRate;
        var plan = CompositionFramePlan.Create(duration, rate);
        return new(id, composition.CanvasWidth, composition.CanvasHeight, rate.Numerator, rate.Denominator, plan.TotalFrames,
            plan.VideoDurationUs.ToString(CultureInfo.InvariantCulture), ReviewFingerprint(snapshot), snapshot.AudioMedia is not null);
    }

    private static bool ValidPreviewId(string? id) => id is { Length: 40 } && id.StartsWith("preview-", StringComparison.Ordinal)
        && Guid.TryParseExact(id.AsSpan(8), "N", out _);

    private (string Directory, PreviewManifest Manifest)? FindPreview(ReviewPreviewDto preview)
    {
        if (_persistence is null || !ValidPreviewId(preview.ArtifactId)) return null;
        string directory = Path.Combine(ReviewRoot, preview.ArtifactId);
        string manifest = Path.Combine(directory, ReviewManifest);
        ProjectDirectoryHandles.EnsurePathHasNoLinks(manifest);
        using FileStream file = File.OpenRead(manifest);
        return file.Length <= 64 * 1024 && JsonSerializer.Deserialize<PreviewManifest>(file) is
            { Version: 2, RenderBackend: "cpu" or "gpu", AudioDurationUs: >= 0 } stored && stored.Preview == preview
            ? (directory, stored) : null;
    }

    /// <summary>仅用于撤回尚未登记到审片日志的独立副本。</summary>
    public void DiscardUnpublishedMcpReview(ReviewPreviewDto preview)
    {
        try
        {
            if (FindPreview(preview) is { } stored) ClearReviewStaging(stored.Directory);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        { System.Diagnostics.Trace.TraceWarning("无法清理未发布的审片副本。"); }
    }

    /// <summary>重新核验本轮自含工程并准备独立输入，不注册工程会话或借用当前工程音轨。</summary>
    public Task<BackendOperationResult<McpReviewInput>> OpenMcpReviewInputAsync(ReviewPreviewDto preview,
        CancellationToken cancellationToken = default) => Task.Run(() =>
    {
        try
        {
            if (FindPreview(preview) is not { } stored) return Missing();
            string source = Path.Combine(stored.Directory, "source");
            ProjectDirectoryHandles.EnsurePathHasNoLinks(source);
            ProjectDirectoryHandles.EnsureNoLinks(source);
            if (ProjectStore.Load(source).Project is not { } project) return Missing();
            cancellationToken.ThrowIfCancellationRequested();
            ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
            long audioDuration = stored.Manifest.AudioDurationUs;
            if (DescribeReview(preview.ArtifactId, snapshot, audioDuration) != preview) return Missing();
            if (snapshot.Composition.OutputDurationUs is null && audioDuration > 0 &&
                snapshot.LyricPresentation.Nodes.Any(node => node.TextBlock is not null))
                snapshot = snapshot with { TextBlockPreviewAudioDurationUs = audioDuration };
            BackendProjectRuntimeInputLease lease = new(snapshot, source, false, static () => { })
            {
                MediaFeatures = MediaFeatures, WaitForMediaFeatures = true,
                AudioSpectra = _audioSpectra, SpectrumSourcePath = snapshot.AudioPath,
            };
            return BackendOperationResult<McpReviewInput>.Success(new(snapshot, lease, stored.Manifest.RenderBackend));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or SnapshotContractException
            or InvalidDataException or EffectPackageException or ArgumentException or OverflowException or ResourceStoreException)
        { return Missing(); }

        static BackendOperationResult<McpReviewInput> Missing() =>
            Reject<McpReviewInput>(BackendErrorCode.ResourceNotFound, "审片副本不可用或校验失败。");
    }, cancellationToken);

    private static ResourceStoreException ReviewQuotaExceeded() =>
        new(BackendErrorCode.ResourceQuotaExceeded, "审片存储容量不足。请先清理不再需要的审片副本或释放磁盘空间。");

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
