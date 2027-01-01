using System.Globalization;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    private const string McpRecoveryPrefix = "recovery-mcp-";
    private const string McpStagingPrefix = ".pending-";
    private readonly SemaphoreSlim _checkpointGate = new(1, 1);
    private string CheckpointRoot => Path.Combine(_persistence!.StateRoot, "collaboration", "checkpoints");
    internal Func<CancellationToken, Task>? McpCheckpointPreparedForTests { get; set; }

    /// <summary>固定本轮开始前的工程闭包。返回可反复打开为独立工程的恢复候选标识。</summary>
    public async Task<BackendOperationResult<string>> CreateMcpCheckpointAsync(
        string clientId, string sessionId, string expectedRevision, CancellationToken cancellationToken = default)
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
            string name;
            await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                if (CheckSession() is { } error) return BackendOperationResult<string>.Rejected(error);
                snapshot = session.Workspace.CaptureSave(_timeProvider.GetUtcNow());
                name = Guid.NewGuid().ToString("N") + "-" + Revision(session.ProjectRevision);
                // 只持有读取租约，不启动渲染准备。关闭会话会等待复制完成才释放固定输入。
                inputs = session.AcquireProjectRuntimeInput(ProjectSnapshot.FromProject(snapshot.Project));
                if (!string.IsNullOrEmpty(session.AudioAssetId)) audio = _resources.AcquireReference(clientId, session.AudioAssetId);
            }
            finally { session.Writer.Release(); }

            string pending = Path.Combine(CheckpointRoot, McpStagingPrefix + name[..32]);
            staging = pending;
            await Task.Run(() => PrepareMcpCheckpoint(snapshot, pending, cancellationToken), cancellationToken).ConfigureAwait(false);
            if (McpCheckpointPreparedForTests is { } prepared) await prepared(cancellationToken).ConfigureAwait(false);

            await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                if (CheckSession() is { } error) return BackendOperationResult<string>.Rejected(error);
                if (session.Workspace.Generation != snapshot.Generation || !ReferenceEquals(snapshot.Project, session.Workspace.Project))
                    return Reject<string>(BackendErrorCode.RevisionConflict, "工程内容已改变，请重新开始本轮。");
            }
            finally { session.Writer.Release(); }

            // 只公开完整目录。后续命令仍须在自身 Writer 中检查起点修订。
            cancellationToken.ThrowIfCancellationRequested();
            Directory.Move(pending, Path.Combine(CheckpointRoot, name));
            staging = null;
            return BackendOperationResult<string>.Success(McpRecoveryPrefix + name);
        }
        catch (OperationCanceledException) { throw; }
        catch (ResourceStoreException error) { return PersistenceFailure<string>(error); }
        catch (FileNotFoundException) { return Reject<string>(BackendErrorCode.ProjectLoadFailed, "恢复点引用的工程资源已丢失。"); }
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

    private void PrepareMcpCheckpoint(ProjectSaveSnapshot snapshot, string staging, CancellationToken cancellationToken)
    {
        ProjectDirectoryHandles.EnsurePathHasNoLinks(staging);
        long budget = _persistence!.MaxPinnedClosureBytes;
        // PinInputAsync 在重开时还会预留 64 KiB。先检查最大资源，再核实实际写入总量。
        long available = budget - 64 * 1024;
        foreach (string path in new[] { snapshot.Project.AudioPath, snapshot.Project.Background.Path }.OfType<string>())
        {
            ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
            available -= new FileInfo(path).Length;
            if (available < 0) throw QuotaExceeded();
        }
        cancellationToken.ThrowIfCancellationRequested();
        ProjectStore.Save(snapshot.Project, staging, limits: new()
        {
            MaximumMediaBytes = budget,
            MaximumAnalysisBytes = (int)Math.Min(budget, 256 * 1024 * 1024L),
        });
        cancellationToken.ThrowIfCancellationRequested();
        if (DirectoryBytes(staging) > budget - 64 * 1024) throw QuotaExceeded();
        if (ProjectStore.Load(staging).Project is null) throw new IOException("恢复点未能重新打开。");

        static ResourceStoreException QuotaExceeded() => new(BackendErrorCode.ResourceQuotaExceeded, "恢复点超过可打开的工程闭包容量。");
    }

    private IEnumerable<RecoveryEntry> McpRecoveryEntries()
    {
        foreach (string path in CheckpointDirectories())
        {
            string name = Path.GetFileName(path);
            if (name.Length < 34 || name[32] != '-' || !Guid.TryParseExact(name.AsSpan(0, 32), "N", out _)
                || !long.TryParse(name.AsSpan(33), NumberStyles.None, CultureInfo.InvariantCulture, out long revision)) continue;
            if (new DirectoryInfo(path).LinkTarget is not null || new FileInfo(Path.Combine(path, ProjectManifest.ManifestFileName)).LinkTarget is not null
                || new FileInfo(Path.Combine(path, ProjectJson.ProjectFileName)).LinkTarget is not null) continue;
            if (ProjectStore.Peek(path) is not { Name: { } title, SavedAtUtc: { } saved }) continue;
            // 不提供原路径，不使用一次性的自动保存标记。打开恢复点永不覆盖原工程。
            yield return new(McpRecoveryPrefix + name, null, new(path, null, $"[MCP R{Revision(revision)}] {title}", saved));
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
