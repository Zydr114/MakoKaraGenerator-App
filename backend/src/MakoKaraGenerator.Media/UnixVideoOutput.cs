using System.Net.Sockets;
using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Media;

/// <summary>单次 FFmpeg 原始帧输出。Linux 小容量匿名管道每帧会唤醒读取器上千次。</summary>
internal sealed partial class UnixVideoOutput : IDisposable
{
    private readonly DirectoryInfo _directory;
    private readonly Socket _listener;
    internal string Path { get; }

    private UnixVideoOutput(DirectoryInfo directory, Socket listener, string path)
    {
        _directory = directory;
        _listener = listener;
        Path = path;
    }

    internal static UnixVideoOutput? TryCreate()
    {
        if (!OperatingSystem.IsLinux() || !Socket.OSSupportsUnixDomainSockets) return null;
        DirectoryInfo? directory = null;
        Socket? listener = null;
        try
        {
            // CreateTempSubdirectory 以 0700 原子创建。只向 FFmpeg 传递输出端点，不扩展输入协议白名单。
            directory = Directory.CreateTempSubdirectory("mako-video-");
            string path = System.IO.Path.Combine(directory.FullName, "frames");
            listener = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
            listener.Bind(new UnixDomainSocketEndPoint(path));
            listener.Listen(1);
            return new(directory, listener, path);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or SocketException or ArgumentException or NotSupportedException)
        {
            listener?.Dispose();
            RemoveDirectory(directory);
            return null;
        }
    }

    internal async ValueTask<Stream?> AcceptAsync(int producerPid, Task errorsDrained, CancellationToken cancellationToken)
    {
        using var accepting = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        Socket? peer = null;
        try
        {
            var accept = _listener.AcceptAsync(accepting.Token).AsTask();
            // 缺少 unix 协议的发行版会在建连前退出。观察退出并收回未完成的 accept，再退回 stdout。
            if (await Task.WhenAny(accept, errorsDrained).ConfigureAwait(false) != accept)
                await accepting.CancelAsync().ConfigureAwait(false);
            peer = await accept.ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            if (!IsProducer(peer, producerPid)) return null;
            var stream = new NetworkStream(peer, ownsSocket: true);
            peer = null;
            return stream;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return null; }
        catch (Exception error) when (error is IOException or SocketException or NotSupportedException) { return null; }
        finally { peer?.Dispose(); }
    }

    private static bool IsProducer(Socket peer, int producerPid)
    {
        // Linux SOL_SOCKET / SO_PEERCRED 为本机字节序的 pid_t、uid_t、gid_t。
        Span<int> credentials = stackalloc int[3];
        Span<byte> data = MemoryMarshal.AsBytes(credentials);
        return peer.GetRawSocketOption(1, 17, data) == data.Length
            && credentials[0] == producerPid && (uint)credentials[1] == GetEffectiveUid();
    }

    [LibraryImport("libc", EntryPoint = "geteuid")]
    private static partial uint GetEffectiveUid();

    public void Dispose()
    {
        _listener.Dispose(); // UnixDomainSocketEndPoint 在监听 socket 释放时注销路径。
        RemoveDirectory(_directory);
    }

    private static void RemoveDirectory(DirectoryInfo? directory)
    {
        try { directory?.Delete(); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
