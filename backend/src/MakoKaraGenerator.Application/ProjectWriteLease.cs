using System.Security.Cryptography;
using System.Text;

namespace MakoKaraGenerator.Application;

/// <summary>参与本合同的桌面与后端对同一物理工程路径只能持有一个写租约。</summary>
public sealed class ProjectWriteLease : IDisposable
{
    private static readonly object Gate = new();
    private static readonly HashSet<string> Held = new(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
    private IDisposable? _lock;
    private int _references = 1;
    private bool _ownerReleased;
    private ProjectWriteLease(string directory, IDisposable handle) => (DirectoryPath, _lock) = (directory, handle);
    /// <summary>规范化后的物理工程文件或目录路径。</summary>
    public string DirectoryPath { get; }

    /// <summary>取得进程内和跨进程的唯一写锁，进程结束后操作系统释放锁。</summary>
    public static ProjectWriteLease Acquire(string directoryPath)
    {
        string physical = ResolvePhysicalPath(directoryPath);
        string key = OperatingSystem.IsWindows() ? physical.ToUpperInvariant() : physical;
        lock (Gate)
        {
            if (!Held.Add(physical)) throw new ProjectWriteLeaseConflictException(physical);
        }

        // Held reserves just this path while the OS lock is acquired. Other projects
        // must still be able to acquire or release their leases during contention.
        IDisposable? handle = null;
        try
        {
            string digest = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)));
            if (OperatingSystem.IsWindows())
            {
                handle = AcquireNamedMutex(physical, digest, Thread.Sleep);
            }
            else
            {
                // TMPDIR can differ between installations. Never unlink a live flock inode.
                string root = Path.Combine("/tmp", "MakoKaraGenerator-write-leases-" + Environment.UserName);
                Directory.CreateDirectory(root, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
                handle = new FileStream(Path.Combine(root, digest + ".lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            }
            return new(physical, handle);
        }
        catch (Exception error)
        {
            handle?.Dispose();
            lock (Gate) Held.Remove(physical);
            if (error is IOException and not ProjectWriteLeaseConflictException)
                throw new ProjectWriteLeaseConflictException(physical, error);
            throw;
        }
    }

    // The name itself is the lease. An asynchronous save can release its last
    // reference on another thread, so acquiring thread ownership is unsafe.
    internal static Mutex AcquireNamedMutex(string physical, string digest, Action<int> delay)
    {
        string name = "MakoKaraGenerator-project-" + digest;
        var options = new NamedWaitHandleOptions { CurrentUserOnly = true, CurrentSessionOnly = false };
        ReadOnlySpan<int> retryDelaysMs = [10, 20, 40, 80];
        for (int attempt = 0; ; attempt++)
        {
            var mutex = new Mutex(false, name, options, out bool created);
            if (created) return mutex;

            // A handle can outlive the writer. Close our probe before backing off
            // so it cannot keep the old name alive across attempts.
            mutex.Dispose();
            if (attempt == retryDelaysMs.Length) throw new ProjectWriteLeaseConflictException(physical);
            delay(retryDelaysMs[attempt]);
        }
    }

    /// <summary>解析工程文件、目录及其祖先的链接。新路径使用其物理父目录。</summary>
    public static string ResolvePhysicalPath(string directoryPath)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(directoryPath);
        string full = Path.GetFullPath(directoryPath);
        string root = Path.GetPathRoot(full)!;
        string current = root;
        foreach (string part in full[root.Length..].Split([Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar], StringSplitOptions.RemoveEmptyEntries))
        {
            current = Path.Combine(current, part);
            FileSystemInfo info = File.Exists(current) ? new FileInfo(current) : new DirectoryInfo(current);
            if (info is DirectoryInfo && info.LinkTarget is null && !Directory.Exists(current))
                info = new FileInfo(current);
            if (info.LinkTarget is not null)
                current = info.ResolveLinkTarget(returnFinalTarget: true)?.FullName ?? throw new IOException("工程路径链接无法解析。");
        }
        return Path.TrimEndingDirectorySeparator(Path.GetFullPath(current));
    }

    /// <summary>安全点之后释放租约，待所有并发备份完成后关闭最后一个句柄。</summary>
    public void Dispose()
    {
        lock (Gate)
        {
            if (_ownerReleased) return;
            _ownerReleased = true;
            ReleaseCore();
        }
    }

    internal IDisposable Retain()
    {
        lock (Gate)
        {
            ObjectDisposedException.ThrowIf(_lock is null, this);
            _references++;
            return new Reference(this);
        }
    }

    private void ReleaseCore()
    {
        if (--_references != 0 || _lock is not { } handle) return;
        _lock = null;
        handle.Dispose();
        Held.Remove(DirectoryPath);
    }

    private sealed class Reference(ProjectWriteLease owner) : IDisposable
    {
        private ProjectWriteLease? _owner = owner;
        public void Dispose()
        { lock (Gate) { ProjectWriteLease? current = _owner; _owner = null; current?.ReleaseCore(); } }
    }
}

/// <summary>另一参与租约合同的会话已经拥有该工程路径。</summary>
public sealed class ProjectWriteLeaseConflictException : IOException
{
    /// <summary>建立明确的工程写冲突诊断。</summary>
    public ProjectWriteLeaseConflictException(string directoryPath, Exception? inner = null)
        : base($"工程路径已由另一个会话持有写租约：{directoryPath}", inner) { }
}

/// <summary>保存期间持有候选目标，实际发布成功后才能转交工作区。</summary>
public sealed class ProjectWriteLeaseReservation : IDisposable
{
    internal ProjectWriteLeaseReservation(ProjectWorkspace workspace, long generation, string path, ProjectWriteLease? lease,
        IDisposable? reference = null, ProjectWriteLease? existingLease = null)
        => (Workspace, Generation, DirectoryPath, Lease, _reference, _effectiveLease) = (workspace, generation, path, lease, reference, lease ?? existingLease);
    private IDisposable? _reference;
    private readonly ProjectWriteLease? _effectiveLease;
    internal ProjectWorkspace Workspace { get; }
    internal long Generation { get; }
    internal ProjectWriteLease? Lease { get; private set; }
    /// <summary>本次保存的规范目标。</summary>
    public string DirectoryPath { get; }
    /// <summary>为被另存为重定位的已接受备份保留同一实际写目标。</summary>
    public IDisposable? RetainReference() => _effectiveLease?.Retain();
    internal ProjectWriteLease? Take() { ProjectWriteLease? value = Lease; Lease = null; return value; }
    /// <summary>失败或取消时释放未转交的候选，旧工程租约不变。</summary>
    public void Dispose() { Lease?.Dispose(); Lease = null; _reference?.Dispose(); _reference = null; }
}
