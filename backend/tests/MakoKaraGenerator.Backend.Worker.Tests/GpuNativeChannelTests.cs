using System.Collections.Concurrent;
using MakoKaraGenerator.Backend.Worker;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class GpuNativeChannelTests
{
    private sealed class FakeNativeOps : GpuNativeChannel.INativeOps
    {
        private readonly ConcurrentDictionary<IntPtr, HandleState> _handles = new();
        private int _nextHandle = 100;
        private int _concurrentWaits;
        private int _peakConcurrentWaits;
        private int _useAfterCloseCount;

        public int PeakConcurrentWaits => Volatile.Read(ref _peakConcurrentWaits);
        public int UseAfterCloseCount => Volatile.Read(ref _useAfterCloseCount);
        public int TotalWaits => Volatile.Read(ref _totalWaits);
        private int _totalWaits;
        public int ExitDelayMs { get; set; }

        private sealed class HandleState
        {
            private readonly object _waitLock = new();
            private bool _woken;
            public int Closed;

            public void SetWake()
            {
                lock (_waitLock)
                {
                    _woken = true;
                    Monitor.PulseAll(_waitLock);
                }
            }

            public void WaitWake(int timeoutMs)
            {
                lock (_waitLock)
                {
                    if (!_woken) Monitor.Wait(_waitLock, timeoutMs);
                    _woken = false;
                }
            }
        }

        public int Listen(byte[] path, out IntPtr listener, ref GpuNativeChannel.Error error)
        {
            listener = new IntPtr(Interlocked.Increment(ref _nextHandle));
            _handles[listener] = new HandleState();
            return 0;
        }

        public int Accept(IntPtr listener, out IntPtr peer, out uint pid, ref GpuNativeChannel.Error error)
        {
            CheckAlive(listener);
            peer = new IntPtr(Interlocked.Increment(ref _nextHandle));
            _handles[peer] = new HandleState();
            pid = 4242;
            return 0;
        }

        public int Send(IntPtr peer, byte[] bytes, uint count, int[]? fds, uint fdCount, ref GpuNativeChannel.Error error)
        {
            CheckAlive(peer);
            return 0;
        }

        public int Receive(IntPtr peer, byte[] bytes, uint capacity, out uint count, ref GpuNativeChannel.Error error)
        {
            CheckAlive(peer);
            count = 0;
            return 1; // would block
        }

        public int WaitReadable(IntPtr channel, int timeoutMs, out uint readable, ref GpuNativeChannel.Error error)
        {
            readable = 0;
            Interlocked.Increment(ref _totalWaits);
            int current = Interlocked.Increment(ref _concurrentWaits);
            UpdatePeak(current);
            try
            {
                HandleState? state = CheckAlive(channel);
                if (state is null) return -1;
                state.WaitWake(timeoutMs);
                if (ExitDelayMs > 0) Thread.Sleep(ExitDelayMs);
                CheckAlive(channel);
                return 0;
            }
            finally
            {
                Interlocked.Decrement(ref _concurrentWaits);
            }
        }

        public int Wake(IntPtr channel, ref GpuNativeChannel.Error error)
        {
            HandleState? state = CheckAlive(channel);
            state?.SetWake();
            return 0;
        }

        public int Close(IntPtr channel, ref GpuNativeChannel.Error error)
        {
            if (_handles.TryGetValue(channel, out HandleState? state))
            {
                Interlocked.Exchange(ref state.Closed, 1);
                state.SetWake();
            }
            return 0;
        }

        private HandleState? CheckAlive(IntPtr channel)
        {
            if (!_handles.TryGetValue(channel, out HandleState? state) || Volatile.Read(ref state.Closed) != 0)
            {
                Interlocked.Increment(ref _useAfterCloseCount);
                return null;
            }
            return state;
        }

        private void UpdatePeak(int value)
        {
            int observed;
            while ((observed = Volatile.Read(ref _peakConcurrentWaits)) < value)
            {
                if (Interlocked.CompareExchange(ref _peakConcurrentWaits, value, observed) == observed)
                    break;
            }
        }
    }

    [Fact]
    public async Task RapidCancelAndRewaitNeverOverlapsNativeWaitOrAccessesClosedHandleOnDispose()
    {
        var ops = new FakeNativeOps { ExitDelayMs = 15 };
        using var channel = new GpuNativeChannel("/tmp/fake-gpu-channel.sock", ops);
        Assert.True(channel.TryAccept(4242));

        // 连续快速取消并重新发起等待（模拟 WaitForNextEventAsync 频繁被渲染/定时唤醒后立刻重入）。
        for (int i = 0; i < 20; i++)
        {
            using var cts = new CancellationTokenSource();
            Task waitTask = channel.WaitForActivityAsync(cts.Token);
            await Task.Delay(2);
            cts.Cancel();
            await waitTask;
        }

        // 在仍有延迟退出的原生 poll 期间发起 Dispose，验证 Dispose 阻塞直到原生 poll 彻底退出后才 Close。
        using var finalCts = new CancellationTokenSource();
        Task lingering = channel.WaitForActivityAsync(finalCts.Token);
        await Task.Delay(2);
        finalCts.Cancel();
        await lingering;
        channel.Dispose();

        Assert.True(ops.TotalWaits >= 1);
        Assert.Equal(1, ops.PeakConcurrentWaits);
        Assert.Equal(0, ops.UseAfterCloseCount);
    }

    [Fact]
    public async Task ConcurrentWaitersAndDisposeWaitForAllNativeOperationsToExit()
    {
        var ops = new FakeNativeOps { ExitDelayMs = 25 };
        var channel = new GpuNativeChannel("/tmp/fake-gpu-channel-concurrent.sock", ops);
        Assert.True(channel.TryAccept(4242));

        using var cts1 = new CancellationTokenSource();
        using var cts2 = new CancellationTokenSource();
        Task w1 = channel.WaitForActivityAsync(cts1.Token);
        Task w2 = channel.WaitForActivityAsync(cts2.Token);

        await Task.Delay(5);
        Task disposeTask = Task.Run(() => channel.Dispose());
        await Task.WhenAll(w1, w2, disposeTask);

        Assert.Equal(1, ops.PeakConcurrentWaits);
        Assert.Equal(0, ops.UseAfterCloseCount);
    }
}
