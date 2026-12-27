using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Worker;

// This wrapper knows packet/handle ownership only; it never authorizes a slot release.
internal interface IGpuStreamChannel : IDisposable
{
    bool TryAccept(int expectedPid);
    byte[]? TryReceive();
    bool TrySend(byte[] packet, SafeHandle? descriptor = null);
    Task WaitForActivityAsync(CancellationToken cancellationToken);
}

internal sealed class GpuNativeChannel : IGpuStreamChannel
{
    internal interface INativeOps
    {
        int Listen(byte[] path, out IntPtr listener, ref Error error);
        int Accept(IntPtr listener, out IntPtr peer, out uint pid, ref Error error);
        int Send(IntPtr peer, byte[] bytes, uint count, int[]? fds, uint fdCount, ref Error error);
        int Receive(IntPtr peer, byte[] bytes, uint capacity, out uint count, ref Error error);
        int WaitReadable(IntPtr channel, int timeoutMs, out uint readable, ref Error error);
        int Wake(IntPtr channel, ref Error error);
        int Close(IntPtr channel, ref Error error);
    }

    private sealed class PInvokeNativeOps : INativeOps
    {
        internal static readonly PInvokeNativeOps Instance = new();
        public int Listen(byte[] path, out IntPtr listener, ref Error error) => GpuNativeChannel.Listen(path, out listener, ref error);
        public int Accept(IntPtr listener, out IntPtr peer, out uint pid, ref Error error) => GpuNativeChannel.Accept(listener, out peer, out pid, ref error);
        public int Send(IntPtr peer, byte[] bytes, uint count, int[]? fds, uint fdCount, ref Error error) => GpuNativeChannel.Send(peer, bytes, count, fds, fdCount, ref error);
        public int Receive(IntPtr peer, byte[] bytes, uint capacity, out uint count, ref Error error) => GpuNativeChannel.Receive(peer, bytes, capacity, out count, ref error);
        public int WaitReadable(IntPtr channel, int timeoutMs, out uint readable, ref Error error) => GpuNativeChannel.WaitReadable(channel, timeoutMs, out readable, ref error);
        public int Wake(IntPtr channel, ref Error error) => GpuNativeChannel.Wake(channel, ref error);
        public int Close(IntPtr channel, ref Error error) => GpuNativeChannel.Close(channel, ref error);
    }

    private readonly INativeOps _ops;
    private IntPtr _listener;
    private IntPtr _peer;
    private readonly byte[] _receive = new byte[GpuStreamWorkerContract.MaximumBytes];
    private readonly object _gate = new();
    private Task? _activeWait;
    private IntPtr _activeWaitTarget;
    private int _inFlightNativeOps;
    private bool _disposed;
    private bool _nativeWaitSupported = true;

    internal GpuNativeChannel(string path)
        : this(path, PInvokeNativeOps.Instance)
    {
    }

    internal GpuNativeChannel(string path, INativeOps ops)
    {
        _ops = ops ?? throw new ArgumentNullException(nameof(ops));
        Error error = Error.Create();
        if (string.IsNullOrEmpty(path) || path.Contains('\0')) throw GpuStreamProtocol.Invalid();
        Check(_ops.Listen(Encoding.UTF8.GetBytes(path + "\0"), out _listener, ref error));
    }

    public bool TryAccept(int expectedPid)
    {
        IntPtr listener;
        lock (_gate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_peer != IntPtr.Zero) return true;
            listener = _listener;
            if (listener == IntPtr.Zero) return false;
            _inFlightNativeOps++;
        }

        IntPtr peer = IntPtr.Zero;
        uint pid = 0;
        int status;
        Error error = Error.Create();
        try
        {
            status = _ops.Accept(listener, out peer, out pid, ref error);
        }
        finally
        {
            ExitNativeOp();
        }

        if (status == 1) return false;
        Check(status);
        if (pid != expectedPid)
        {
            _ = _ops.Close(peer, ref error);
            throw new WorkerProtocolException("GPU consumer 进程身份不匹配。", "WorkerGpuConsumerMismatch");
        }

        bool closeAccepted = false;
        lock (_gate)
        {
            if (_disposed || _peer != IntPtr.Zero)
            {
                closeAccepted = true;
            }
            else
            {
                _peer = peer;
                // 若此时仍有在途 listener poll，唤醒之以尽快切换到 peer。
                if (_activeWait is { IsCompleted: false } && _activeWaitTarget == _listener)
                    TryWakeLocked(_listener);
            }
        }
        if (closeAccepted)
        {
            _ = _ops.Close(peer, ref error);
            ObjectDisposedException.ThrowIf(true, this);
        }
        return true;
    }

    public byte[]? TryReceive()
    {
        ObjectDisposedException.ThrowIf(!TryEnterPeerOp(out IntPtr peer), this);
        try
        {
            Error error = Error.Create();
            int status = _ops.Receive(peer, _receive, (uint)_receive.Length, out uint count, ref error);
            if (status == 1) return null;
            Check(status);
            return _receive.AsSpan(0, checked((int)count)).ToArray();
        }
        finally
        {
            ExitNativeOp();
        }
    }

    public bool TrySend(byte[] packet, SafeHandle? descriptor = null)
    {
        ArgumentNullException.ThrowIfNull(packet);
        if (packet.Length is 0 or > GpuStreamWorkerContract.MaximumBytes)
            throw new WorkerProtocolException("GPU 消息超出字节预算。", "WorkerGpuStreamProtocolInvalid");
        ObjectDisposedException.ThrowIf(!TryEnterPeerOp(out IntPtr peer), this);
        bool retained = false;
        try
        {
            descriptor?.DangerousAddRef(ref retained);
            int[]? fds = descriptor is null ? null : [checked((int)descriptor.DangerousGetHandle())];
            Error error = Error.Create();
            int status = _ops.Send(peer, packet, (uint)packet.Length, fds, (uint)(fds?.Length ?? 0), ref error);
            if (status == 1) return false;
            Check(status);
            return true;
        }
        finally
        {
            if (retained) descriptor!.DangerousRelease();
            ExitNativeOp();
        }
    }

    public Task WaitForActivityAsync(CancellationToken cancellationToken)
    {
        if (!Volatile.Read(ref _nativeWaitSupported))
            return Task.Delay(2, cancellationToken);
        return WaitNativeCoreAsync(cancellationToken);
    }

    private async Task WaitNativeCoreAsync(CancellationToken cancellationToken)
    {
        while (true)
        {
            if (cancellationToken.IsCancellationRequested) return;

            Task? existingWait = null;
            IntPtr existingTarget = IntPtr.Zero;
            Task? myWait = null;
            IntPtr target;

            lock (_gate)
            {
                if (_disposed || !Volatile.Read(ref _nativeWaitSupported)) return;
                target = _peer != IntPtr.Zero ? _peer : _listener;
                if (target == IntPtr.Zero) return;

                if (_activeWait is { IsCompleted: false } current)
                {
                    // 单通道严格保证最多只有一个在途原生 poll；不覆盖 _activeWait，先等待既有 poll 退出。
                    existingWait = current;
                    existingTarget = _activeWaitTarget;
                    if (existingTarget != target)
                        TryWakeLocked(existingTarget);
                }
                else
                {
                    _inFlightNativeOps++;
                    IntPtr capturedTarget = target;
                    myWait = Task.Run(() =>
                    {
                        try
                        {
                            Error error = Error.Create();
                            try
                            {
                                _ = _ops.WaitReadable(capturedTarget, 50, out _, ref error);
                            }
                            catch (EntryPointNotFoundException)
                            {
                                Volatile.Write(ref _nativeWaitSupported, false);
                            }
                        }
                        finally
                        {
                            lock (_gate)
                            {
                                if (ReferenceEquals(_activeWait, myWait))
                                {
                                    _activeWait = null;
                                    _activeWaitTarget = IntPtr.Zero;
                                }
                                _inFlightNativeOps--;
                                if (_disposed && _inFlightNativeOps == 0)
                                    Monitor.PulseAll(_gate);
                            }
                        }
                    }, CancellationToken.None);
                    _activeWait = myWait;
                    _activeWaitTarget = capturedTarget;
                }
            }

            if (existingWait is not null)
            {
                using var existingReg = cancellationToken.Register(() => WakeSafe(existingTarget));
                try
                {
                    await existingWait.WaitAsync(cancellationToken).ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    return;
                }
                // 若既有等待属于旧目标（如已从 listener 切换到 peer），循环一次为新目标建立等待；
                // 若目标未变，说明既有等待已经收到活动或唤醒，直接交回调用方检查非阻塞收包。
                lock (_gate)
                {
                    IntPtr currentTarget = _peer != IntPtr.Zero ? _peer : _listener;
                    if (_disposed || currentTarget == existingTarget) return;
                }
                continue;
            }

            using var registration = cancellationToken.Register(() => WakeSafe(target));
            try
            {
                await myWait!.WaitAsync(cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                // WakeSafe 已发信号唤醒原生 poll；后台任务退出时会自行清理 _activeWait 与 _inFlightNativeOps。
                return;
            }

            if (!Volatile.Read(ref _nativeWaitSupported) && !cancellationToken.IsCancellationRequested)
                await Task.Delay(2, cancellationToken).ConfigureAwait(false);
            return;
        }
    }

    public void Dispose()
    {
        IntPtr peer;
        IntPtr listener;
        lock (_gate)
        {
            if (_disposed) return;
            _disposed = true;
            peer = _peer;
            listener = _listener;
            if (peer != IntPtr.Zero) TryWakeLocked(peer);
            if (listener != IntPtr.Zero) TryWakeLocked(listener);
            // 销毁原生句柄前必须等待所有在途原生调用（含被取消的 poll）彻底退出，杜绝 UAF。
            while (_inFlightNativeOps > 0)
            {
                Monitor.Wait(_gate);
            }
            _peer = IntPtr.Zero;
            _listener = IntPtr.Zero;
        }
        Error error = Error.Create();
        if (peer != IntPtr.Zero) _ = _ops.Close(peer, ref error);
        if (listener != IntPtr.Zero) _ = _ops.Close(listener, ref error);
    }

    private bool TryEnterPeerOp(out IntPtr peer)
    {
        lock (_gate)
        {
            if (_disposed || _peer == IntPtr.Zero)
            {
                peer = IntPtr.Zero;
                return false;
            }
            peer = _peer;
            _inFlightNativeOps++;
            return true;
        }
    }

    private void ExitNativeOp()
    {
        lock (_gate)
        {
            _inFlightNativeOps--;
            if (_disposed && _inFlightNativeOps == 0)
                Monitor.PulseAll(_gate);
        }
    }

    private void WakeSafe(IntPtr target)
    {
        lock (_gate)
        {
            if (_disposed) return;
            if (target != _peer && target != _listener) return;
            TryWakeLocked(target);
        }
    }

    private void TryWakeLocked(IntPtr target)
    {
        if (target == IntPtr.Zero) return;
        Error wakeError = Error.Create();
        try { _ = _ops.Wake(target, ref wakeError); }
        catch (EntryPointNotFoundException) { Volatile.Write(ref _nativeWaitSupported, false); }
    }

    private static void Check(int status)
    {
        if (status != 0) throw new WorkerProtocolException("GPU 本机句柄通道失败；不推定消费者已排空。", "WorkerGpuTransportFailed");
    }
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    internal struct Error
    {
        public uint Size, Version;
        public int Status, VkResult;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Message;
        internal static Error Create() => new() { Size = (uint)Marshal.SizeOf<Error>(), Version = 1, Message = string.Empty };
    }
    [DllImport("mako_gpu_preview", EntryPoint = "mkg_gpu_channel_listen", CallingConvention = CallingConvention.Cdecl)]
    private static extern int Listen(byte[] path, out IntPtr listener, ref Error error);
    [DllImport("mako_gpu_preview", EntryPoint = "mkg_gpu_channel_accept", CallingConvention = CallingConvention.Cdecl)]
    private static extern int Accept(IntPtr listener, out IntPtr peer, out uint pid, ref Error error);
    [DllImport("mako_gpu_preview", EntryPoint = "mkg_gpu_channel_send", CallingConvention = CallingConvention.Cdecl)]
    private static extern int Send(IntPtr peer, byte[] bytes, uint count, int[]? fds, uint fdCount, ref Error error);
    [DllImport("mako_gpu_preview", EntryPoint = "mkg_gpu_channel_receive_control", CallingConvention = CallingConvention.Cdecl)]
    private static extern int Receive(IntPtr peer, [Out] byte[] bytes, uint capacity, out uint count, ref Error error);
    [DllImport("mako_gpu_preview", EntryPoint = "mkg_gpu_channel_wait_readable", CallingConvention = CallingConvention.Cdecl)]
    private static extern int WaitReadable(IntPtr channel, int timeoutMs, out uint readable, ref Error error);
    [DllImport("mako_gpu_preview", EntryPoint = "mkg_gpu_channel_wake", CallingConvention = CallingConvention.Cdecl)]
    private static extern int Wake(IntPtr channel, ref Error error);
    [DllImport("mako_gpu_preview", EntryPoint = "mkg_gpu_channel_close", CallingConvention = CallingConvention.Cdecl)]
    private static extern int Close(IntPtr channel, ref Error error);
}
