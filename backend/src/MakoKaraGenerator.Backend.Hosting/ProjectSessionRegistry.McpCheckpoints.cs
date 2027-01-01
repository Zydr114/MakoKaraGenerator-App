using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    private const string McpRecoveryPrefix = "recovery-mcp-";
    private const string McpCheckpointFile = "checkpoint.json";
    private const string McpStagingPrefix = ".pending-";
    private readonly SemaphoreSlim _checkpointGate = new(1, 1);
    private string CheckpointRoot => Path.Combine(_persistence!.StateRoot, "collaboration", "checkpoints");
    internal Func<CancellationToken, Task>? McpCheckpointPreparedForTests { get; set; }

    [JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
    private sealed record McpCheckpointMetadata(int Version, long Revision, long? SavedRevision, bool IsDirty,
        DateTimeOffset CapturedAtUtc, string ProjectFileSha256);

    /// <summary>固定本轮开始前的工程闭包。返回可反复打开为独立工程的恢复候选标识。</summary>
    public async Task<BackendOperationResult<string>> CreateMcpCheckpointAsync(
        string clientId, string sessionId, string expectedRevision,
        Func<bool>? canPublish = null, CancellationToken cancellationToken = default)
    {
        if (_persistence is null) return Reject<string>(BackendErrorCode.InvalidRequest, "宿主未配置工程持久化。");
        if (!TryGet(clientId, sessionId, out ProjectSession session))
            return BackendOperationResult<string>.Rejected(MissingSessionError(sessionId));

        // 同一 profile 的暂存写入串行，避免并发预检争用磁盘预算。等待时不占用工程 Writer。
        await _checkpointGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        string? staging = null;
        BackendProjectRuntimeInputLease? inputs = null;
        IDisposable? audio = null;
        try
        {
            using IDisposable? client = PinProjectFileClient(clientId);
            ProjectSaveSnapshot snapshot;
            long revision;
            long? savedRevision;
            await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                if (CheckSession() is { } error) return BackendOperationResult<string>.Rejected(error);
                snapshot = session.Workspace.CaptureSave(_timeProvider.GetUtcNow());
                revision = session.ProjectRevision;
                savedRevision = session.SavedRevision;
                // 只持有读取租约，不启动渲染准备。关闭会话会等待复制完成才释放固定输入。
                inputs = session.AcquireProjectRuntimeInput(ProjectSnapshot.FromProject(snapshot.Project));
                if (!string.IsNullOrEmpty(session.AudioAssetId)) audio = _resources.AcquireReference(clientId, session.AudioAssetId);
            }
            finally { session.Writer.Release(); }

            string id = Guid.NewGuid().ToString("N");
            string name = id + "-" + Revision(revision);
            string pending = Path.Combine(CheckpointRoot, McpStagingPrefix + id);
            staging = pending;
            await Task.Run(() => PrepareMcpCheckpoint(snapshot, revision, savedRevision, pending, cancellationToken), cancellationToken).ConfigureAwait(false);
            if (McpCheckpointPreparedForTests is { } prepared) await prepared(cancellationToken).ConfigureAwait(false);

            await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                if (CheckSession() is { } error) return BackendOperationResult<string>.Rejected(error);
                if (session.Workspace.Generation != snapshot.Generation || !ReferenceEquals(snapshot.Project, session.Workspace.Project))
                    return Reject<string>(BackendErrorCode.RevisionConflict, "工程内容已改变，请重新开始本轮。");
                cancellationToken.ThrowIfCancellationRequested();
                if (canPublish is not null && !canPublish())
                    return Reject<string>(BackendErrorCode.UnauthorizedClient, "协作授权已失效，未发布本轮恢复点。");

                // 仅同卷原子重命名与修订复核串行，复制、校验和失败清理均在 Writer 外。
                Directory.Move(pending, Path.Combine(CheckpointRoot, name));
                staging = null;
                return BackendOperationResult<string>.Success(McpRecoveryPrefix + name);
            }
            finally { session.Writer.Release(); }
        }
        catch (OperationCanceledException) { throw; }
        catch (ResourceStoreException error) { return PersistenceFailure<string>(error); }
        catch (FileNotFoundException) { return Reject<string>(BackendErrorCode.ProjectLoadFailed, "恢复点引用的工程资源已丢失。"); }
        catch (EffectPackageException) { return Reject<string>(BackendErrorCode.ProjectLoadFailed, "恢复点引用的效果包无法持久化。"); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException)
        { return Reject<string>(BackendErrorCode.ProjectLoadFailed, "恢复点无法写入或校验，请检查磁盘空间、权限及工程资源。"); }
        finally
        {
            if (staging is not null) RemoveCheckpointStaging(staging);
            audio?.Dispose();
            inputs?.Dispose();
            _checkpointGate.Release();
        }

        BackendErrorResponse? CheckSession()
        {
            if (Volatile.Read(ref _stopping) != 0) return new(BackendErrorCode.SessionClosing, "宿主正在停止。");
            if (!TryGet(clientId, sessionId, out ProjectSession current) || !ReferenceEquals(current, session))
                return MissingSessionError(sessionId);
            return CheckPersistenceMutation(session, expectedRevision);
        }
    }

    private void PrepareMcpCheckpoint(ProjectSaveSnapshot snapshot, long revision, long? savedRevision,
        string staging, CancellationToken cancellationToken)
    {
        ProjectDirectoryHandles.EnsureNoLinks(CheckpointRoot);
        long used = Directory.Exists(CheckpointRoot) ? DirectoryBytes(CheckpointRoot) : 0;
        long budget = _persistence!.MaxPinnedClosureBytes;
        // PinInputAsync 在重开时还会预留 64 KiB。先预估媒体下限，再核实包含分析与包的实际总量。
        long available = Math.Min(budget - 64 * 1024, _persistence.MaxMcpCheckpointStorageBytes - used);
        if (available <= 0) throw QuotaExceeded();
        long estimate = Math.Min(available, new DriveInfo(_persistence.StateRoot).AvailableFreeSpace);
        foreach (string path in new[] { snapshot.Project.AudioPath, snapshot.Project.Background.Path }.OfType<string>().Distinct(StringComparer.Ordinal))
        {
            ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
            long bytes = new FileInfo(path).Length;
            if (bytes > estimate) throw QuotaExceeded();
            estimate -= bytes;
        }
        cancellationToken.ThrowIfCancellationRequested();
        ProjectStore.Save(snapshot.Project, staging, limits: new()
        {
            MaximumMediaBytes = budget,
            MaximumAnalysisBytes = (int)Math.Min(budget, 256 * 1024 * 1024L),
        });
        cancellationToken.ThrowIfCancellationRequested();
        var metadata = new McpCheckpointMetadata(1, revision, savedRevision, snapshot.IsDirty, snapshot.CapturedAtUtc, ProjectFileHash(staging));
        File.WriteAllBytes(Path.Combine(staging, McpCheckpointFile), JsonSerializer.SerializeToUtf8Bytes(metadata));
        if (DirectoryBytes(staging) > available) throw QuotaExceeded();
        if (ProjectStore.Load(staging).Project is null) throw new IOException("恢复点未能重新打开。");

        static ResourceStoreException QuotaExceeded() => new(BackendErrorCode.ResourceQuotaExceeded, "恢复点超出可用空间或存储配额，请检查磁盘空间与已有恢复点。");
    }

    private static string ProjectFileHash(string path)
    {
        using FileStream file = File.OpenRead(Path.Combine(path, ProjectJson.ProjectFileName));
        return Convert.ToHexStringLower(SHA256.HashData(file));
    }

    private static McpCheckpointMetadata? ReadMcpMetadata(string directory)
    {
        try
        {
            string path = Path.Combine(directory, McpCheckpointFile);
            ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
            using FileStream file = File.OpenRead(path);
            return file.Length <= 4096 ? JsonSerializer.Deserialize<McpCheckpointMetadata>(file) : null;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException) { return null; }
    }

    private IEnumerable<RecoveryEntry> McpRecoveryEntries()
    {
        foreach (string path in CheckpointDirectories())
        {
            string name = Path.GetFileName(path);
            if (name.Length < 34 || name[32] != '-' || !Guid.TryParseExact(name.AsSpan(0, 32), "N", out _)
                || !long.TryParse(name.AsSpan(33), NumberStyles.None, CultureInfo.InvariantCulture, out long revision)) continue;
            if (ReadMcpMetadata(path) is not { Version: 1, ProjectFileSha256.Length: 64 } metadata || metadata.Revision != revision) continue;
            if (new FileInfo(Path.Combine(path, ProjectManifest.ManifestFileName)).LinkTarget is not null
                || new FileInfo(Path.Combine(path, ProjectJson.ProjectFileName)).LinkTarget is not null) continue;
            if (ProjectStore.Peek(path) is not { Name: { } title }) continue;
            // 不提供原路径，不使用一次性的自动保存标记。打开恢复点永不覆盖原工程。
            yield return new(McpRecoveryPrefix + name, null,
                new(path, null, $"[MCP R{Revision(revision)}] {title}", metadata.CapturedAtUtc), metadata.ProjectFileSha256);
        }
    }

    private string[] CheckpointDirectories()
    {
        try
        {
            ProjectDirectoryHandles.EnsurePathHasNoLinks(CheckpointRoot);
            return Directory.Exists(CheckpointRoot) ? Directory.GetDirectories(CheckpointRoot) : [];
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return []; }
    }

    private void RemoveStaleMcpCheckpointStaging()
    {
        foreach (string path in CheckpointDirectories())
        {
            string name = Path.GetFileName(path);
            if (name.StartsWith(McpStagingPrefix, StringComparison.Ordinal)
                && Guid.TryParseExact(name.AsSpan(McpStagingPrefix.Length), "N", out _)) RemoveCheckpointStaging(path);
        }
    }

    private static void RemoveCheckpointStaging(string path)
    {
        try
        {
            if (!Directory.Exists(path)) return;
            ProjectDirectoryHandles.EnsureNoLinks(path);
            Directory.Delete(path, recursive: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { System.Diagnostics.Trace.TraceWarning("未能清理恢复点暂存，下次启动重试。"); }
    }
}
