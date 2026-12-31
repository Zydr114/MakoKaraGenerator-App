using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Backend.Worker;

// Exactly one render task, one latest control and at most three exported leases.
// The reader keeps running during render/capture work and normal stop/drain.
internal sealed class GpuStreamSession : IAsyncDisposable
{
    private GpuStreamWorkerOpen _open;
    private readonly PreviewPoolInfo _pool;
    private readonly IGpuStreamChannel _channel;
    private Func<long, ulong, CancellationToken, ValueTask<PreviewRenderFrame>> _render;
    private readonly bool _synthetic;
    private readonly CancellationTokenSource _lifetime = new();
    private readonly GpuPlaybackControl _controls = new();
    private readonly GpuClockCalibration _clock = new();
    private readonly Dictionary<ulong, Published> _published = [];
    private readonly Task<bool> _completion;
    private readonly TaskCompletionSource _stopSignal = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly object _swapGate = new();
    private PendingInputSwap? _pendingSwap;
    private TaskCompletionSource _swapSignal = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private string? _previousInputGeneration;
    private int _stop;
    private long _loopIterations;
    private GpuStreamWorkerState _state = new("opening", null, "0", "initial", "paused", null, null, false);
    private readonly long _leaseTimeoutNs;
    private int _disposed;
    private string _consumerEpoch = "1";
    private string? _failureCode;
    private GpuStreamFailure? _renderFailure;
    private bool _runtimeFailed;
    private long _barrierControlSeq;
    private GpuStreamDiagnosticSummary? _diagnostics;
    private long _timelineEpoch, _lastControlSeq, _framesSent, _framesReleased, _staleFrames;
    private GpuPlaybackState? _applied;
    private int _peakExecutingRender, _peakPendingRenderTargets, _peakOutstanding;
    private string ProducerEpoch => GpuStreamProtocol.Decimal(_pool.ProducerEpoch);
    private string Provider => _synthetic
        ? (_pool.BackendApi == PreviewWireConventions.ApiCpu ? "synthetic-cpu" : "synthetic-gpu")
        : "runtime";

    internal GpuStreamSession(GpuStreamWorkerOpen open, PreviewPoolInfo pool, IGpuStreamChannel channel,
        Func<long, ulong, CancellationToken, ValueTask<PreviewRenderFrame>> render, bool synthetic,
        TimeSpan? leaseTimeout = null)
    {
        ValidateOpen(open, pool);
        _open = open; _pool = pool; _channel = channel; _render = render; _synthetic = synthetic;
        _leaseTimeoutNs = checked((leaseTimeout ?? TimeSpan.FromSeconds(30)).Ticks * 100);
        _completion = Task.Run(RunAsync);
    }

    internal GpuStreamSession(GpuStreamWorkerOpen open, GpuFramePoolInfo pool, IGpuStreamChannel channel,
        Func<long, ulong, CancellationToken, ValueTask<GpuRenderFrame>> render, bool synthetic,
        TimeSpan? leaseTimeout = null)
        : this(
            open,
            GpuStreamProtocol.ToPreviewPoolInfo(pool),
            channel,
            async (timeUs, attempt, token) =>
            {
                long startNs = GpuStreamProtocol.MonotonicNs();
                GpuRenderFrame gpuFrame = await render(timeUs, attempt, token).ConfigureAwait(false);
                long endNs = GpuStreamProtocol.MonotonicNs();
                var timings = new PreviewFrameTimings(Math.Max(0, (endNs - startNs) / 1_000), 0);
                return new PreviewRenderFrame(gpuFrame.Target, gpuFrame.TimeUs, DmaBufPreviewPort.AdaptGpuLease(gpuFrame.Lease), timings)
                {
                    ImageEffectDiagnostics = gpuFrame.ImageEffectDiagnostics,
                    MaterialDiagnostics = gpuFrame.MaterialDiagnostics,
                    DiagnosticSnapshot = gpuFrame.DiagnosticSnapshot,
                };
            },
            synthetic,
            leaseTimeout)
    {
    }

    internal static void ValidateOpen(GpuStreamWorkerOpen open, GpuFramePoolInfo pool) =>
        ValidateOpen(open, GpuStreamProtocol.ToPreviewPoolInfo(pool));

    internal static void ValidateOpen(GpuStreamWorkerOpen open, PreviewPoolInfo pool)
    {
        if (string.IsNullOrEmpty(open.StreamId) || open.StreamId.Length > 128 ||
            string.IsNullOrEmpty(open.HostInstanceId) || open.HostInstanceId.Length > 128 ||
            GpuStreamProtocol.CanonicalUInt64(open.InputGeneration) == 0 || open.ExpectedMainPid <= 0 ||
            string.IsNullOrEmpty(open.Handshake) || open.Handshake.Length != 64 ||
            open.Width != pool.Width || open.Height != pool.Height || pool.SlotCount != 3 ||
            pool.AllocationBytes > open.MaximumAllocationBytes || open.MaximumAllocationBytes > 64UL * 1024 * 1024)
            throw GpuStreamProtocol.Invalid();
    }

    internal GpuStreamWorkerOpened Opened => new(
        _open.StreamId,
        ProducerEpoch,
        GpuStreamProtocol.Decimal(_pool.PoolGeneration),
        _pool.Width,
        _pool.Height,
        (int)_pool.SlotCount,
        _pool.AllocationBytes,
        Environment.ProcessId,
        _pool.Device.VendorId ?? 0,
        _pool.Device.DeviceId ?? 0,
        _pool.Device.DrmRenderMajor ?? 0,
        _pool.Device.DrmRenderMinor ?? 0,
        _pool.Device.DeviceUuid ?? string.Empty,
        WarmupBinding: null,
        Transport: _pool.TransportKind.ToWireName(),
        BackendApi: _pool.BackendApi,
        PixelFormat: _pool.PixelFormat.ToWireName(),
        StrideBytes: _pool.StrideBytes,
        ShmResourceName: _pool.ShmResourceName);

    internal GpuStreamWorkerState ReadState() => Volatile.Read(ref _state);
    internal long LoopIterations => Volatile.Read(ref _loopIterations);

    private void RequestStop()
    {
        Interlocked.Exchange(ref _stop, 1);
        _stopSignal.TrySetResult();
    }

    internal async Task<bool> StopAsync(CancellationToken token)
    {
        RequestStop();
        return await _completion.WaitAsync(token).ConfigureAwait(false);
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        RequestStop();
        try { await _completion.WaitAsync(TimeSpan.FromSeconds(5)).ConfigureAwait(false); }
        catch (TimeoutException)
        {
            _lifetime.Cancel();
            await _completion.ConfigureAwait(false);
        }
        _lifetime.Dispose();
    }

    internal delegate Task<Func<long, ulong, CancellationToken, ValueTask<PreviewRenderFrame>>> ApplyInput(
        CancellationToken token, Action invalidatePrevious);

    private sealed record PendingInputSwap(
        string NextInputGeneration,
        ApplyInput ApplyAndBuildRender,
        TaskCompletionSource Completion,
        CancellationToken CallerToken);

    internal async Task SwapInputAsync(
        string nextInputGeneration,
        ApplyInput applyAndBuildRender,
        CancellationToken token)
    {
        if (GpuStreamProtocol.CanonicalUInt64(nextInputGeneration) == 0)
            throw GpuStreamProtocol.Invalid();
        token.ThrowIfCancellationRequested();
        var completion = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var request = new PendingInputSwap(nextInputGeneration, applyAndBuildRender, completion, token);
        lock (_swapGate)
        {
            if (Volatile.Read(ref _stop) != 0 || Volatile.Read(ref _disposed) != 0)
                throw new WorkerProtocolException("预览流已停止，无法热替换输入。", "WorkerGpuStreamUnavailable");
            if (_pendingSwap is not null)
                throw new WorkerProtocolException("预览流正在执行另一次输入热替换。", "WorkerBusy");
            _pendingSwap = request;
            _swapSignal.TrySetResult();
        }
        // 还未取走的请求可以直接取消。一旦切换开始，必须等提交或回滚完成，
        // 防止调用端先释放下一代脚本和素材，使渲染循环继续访问已回收的输入。
        using var registration = token.Register(() =>
        {
            lock (_swapGate)
            {
                if (!ReferenceEquals(_pendingSwap, request)) return;
                _pendingSwap = null;
                _swapSignal = new(TaskCreationOptions.RunContinuationsAsynchronously);
                completion.TrySetCanceled(token);
            }
        });
        await completion.Task.ConfigureAwait(false);
    }

    private PendingInputSwap? TakePendingSwap()
    {
        lock (_swapGate)
        {
            PendingInputSwap? swap = _pendingSwap;
            if (swap is not null)
            {
                _pendingSwap = null;
                _swapSignal = new(TaskCreationOptions.RunContinuationsAsynchronously);
            }
            return swap;
        }
    }

    private Task CurrentSwapSignalTask()
    {
        lock (_swapGate)
        {
            return _swapSignal.Task;
        }
    }

    private void FailPendingSwap(Exception error)
    {
        PendingInputSwap? swap = TakePendingSwap();
        swap?.Completion.TrySetException(error);
    }

    private sealed record Rendered(PreviewRenderFrame Frame, long StartedNs, long ReadyNs,
        long ControlSeq, long TimelineEpoch, string TimelineResetId, string InputGeneration);

    private sealed class Published(Rendered rendered, PreviewFrameDelivery exported, byte[] packet)
    {
        internal Rendered Rendered { get; } = rendered;
        internal PreviewFrameDelivery? Exported { get; set; } = exported;
        internal byte[] Packet { get; } = packet;
        internal long ExportedNs { get; } = GpuStreamProtocol.MonotonicNs();
        internal long SentNs { get; set; }
    }

    private async Task<bool> RunAsync()
    {
        Task<Rendered>? rendering = null;
        // 连续帧复用同一代取消源。仅定位、暂停、换输入和停流会取消旧帧，
        // 普通播放时钟校正不打断正在解码/绘制的帧。
        var renderLifetime = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token);
        Published? delivery = null;
        bool accepted = false, pausedDirty = false;
        long schedulingAnchor = 0, nextDeadline = 0, lastRenderTime = -1, lastRenderTimeline = -1;
        ulong attempts = 0;
        try
        {
            long openingDeadline = GpuStreamProtocol.MonotonicNs() + 30_000_000_000;
            while (!(accepted = _channel.TryAccept(_open.ExpectedMainPid)))
            {
                if (Volatile.Read(ref _stop) != 0) { UpdateState("stopped", true); return true; }
                long remainingNs = openingDeadline - GpuStreamProtocol.MonotonicNs();
                if (remainingNs <= 0)
                    throw new WorkerProtocolException("GPU consumer 未在期限内连接。", "WorkerGpuConsumerTimeout");
                await WaitForNextEventAsync(
                    stopping: false,
                    rendering: null,
                    timeoutMs: (int)Math.Clamp((remainingNs + 999_999) / 1_000_000, 1, 50)).ConfigureAwait(false);
            }
            byte[]? helloBytes = null;
            while ((helloBytes = _channel.TryReceive()) is null)
            {
                if (Volatile.Read(ref _stop) != 0) { UpdateState("stopped", true); return true; }
                long remainingNs = openingDeadline - GpuStreamProtocol.MonotonicNs();
                if (remainingNs <= 0) throw GpuStreamProtocol.Invalid();
                await WaitForNextEventAsync(
                    stopping: false,
                    rendering: null,
                    timeoutMs: (int)Math.Clamp((remainingNs + 999_999) / 1_000_000, 1, int.MaxValue)).ConfigureAwait(false);
            }
            var hello = GpuStreamWorkerContract.Decode<GpuHello>(helloBytes);
            if (hello.Type != "hello" || hello.ProtocolVersion != 1 || hello.StreamId != _open.StreamId ||
                hello.HostInstanceId != _open.HostInstanceId || hello.ProducerEpoch != ProducerEpoch ||
                string.IsNullOrEmpty(hello.ConsumerId) || hello.ConsumerId.Length > 128 ||
                GpuStreamProtocol.CanonicalUInt64(hello.ConsumerEpoch) == 0 ||
                string.IsNullOrEmpty(hello.Handshake) || hello.Handshake.Length != 64 ||
                !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(hello.Handshake), Encoding.UTF8.GetBytes(_open.Handshake)))
                throw GpuStreamProtocol.Invalid();
            _ = GpuStreamProtocol.CanonicalClock(hello.SenderMonotonicNs);
            _consumerEpoch = hello.ConsumerEpoch;
            SendBytes(GpuStreamProtocol.HelloAccepted(_open, _pool, hello, GpuStreamProtocol.MonotonicNs(), Provider));
            SendClockPing();
            while (true)
            {
                _lifetime.Token.ThrowIfCancellationRequested();
                Interlocked.Increment(ref _loopIterations);
                bool didWork = false;
                for (int count = 0; count < 32; count++)
                {
                    byte[]? packet = _channel.TryReceive();
                    if (packet is null) break;
                    didWork = true;
                    Process(packet, rendering is not null, pausedDirty);
                }
                long now = GpuStreamProtocol.MonotonicNs();
                UpdateState();
                bool stopping = Volatile.Read(ref _stop) != 0;
                if (stopping && rendering is { IsCompleted: false }) renderLifetime.Cancel();
                // 已导出、遇背压的帧可能已有部分字节进入通道，必须完成交付并等待精确 release。
                // 直接 Dispose 会隔离仍要沿用的三槽池。
                if (!stopping && delivery is null && TakePendingSwap() is { } swap)
                {
                    didWork = true;
                    // 先让过时的解码/绘制退出。仍在运行的非协作渲染必须等到结束才能切换。
                    if (rendering is not null)
                    {
                        try { if (!rendering.IsCompleted) renderLifetime.Cancel(); }
                        catch (Exception error) { swap.Completion.TrySetException(error); throw; }
                        try { (await rendering.ConfigureAwait(false)).Frame.Dispose(); }
                        catch { /* Old input is about to be retired. */ }
                        _staleFrames++;
                        rendering = null;
                    }
                    bool irreversible = false;
                    try
                    {
                        using var linkedSwap = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token, swap.CallerToken);
                        linkedSwap.Token.ThrowIfCancellationRequested();
                        var nextRender = await swap.ApplyAndBuildRender(linkedSwap.Token, () => irreversible = true).ConfigureAwait(false);
                        irreversible = true;
                        // 运行态已切换，但消费者只认识最后一次成功通知的代次。先发送，再发布新身份并恢复绘制。
                        string previousGen = _open.InputGeneration;
                        var nextOpen = _open with { InputGeneration = swap.NextInputGeneration };
                        Send(new
                        {
                            type = "input-updated",
                            protocolVersion = 1,
                            _open.StreamId,
                            _open.HostInstanceId,
                            producerEpoch = ProducerEpoch,
                            previousInputGeneration = previousGen,
                            inputGeneration = nextOpen.InputGeneration,
                            poolGeneration = GpuStreamProtocol.Decimal(_pool.PoolGeneration),
                            consumerEpoch = _consumerEpoch,
                            timelineEpoch = GpuStreamProtocol.Decimal(_timelineEpoch),
                        });
                        _previousInputGeneration = previousGen;
                        _open = nextOpen;
                        _render = nextRender;
                        _diagnostics = null;
                        lastRenderTime = -1;
                        if (_applied?.Mode == "paused")
                        {
                            pausedDirty = true;
                            ObservePendingRenderTarget(pausedDirty);
                        }
                        swap.Completion.TrySetResult();
                    }
                    catch (Exception swapError)
                    {
                        if (irreversible)
                        {
                            // 旧源或硬件已移交，禁止继续渲染。仍接收在途帧的精确 release。
                            _renderFailure = GpuStreamFailure.From(swapError);
                            BeginRuntimeFailure(_renderFailure.Code);
                        }
                        swap.Completion.TrySetException(swapError);
                    }
                    continue;
                }
                if (!stopping && _controls.TryBegin(out var latest))
                {
                    if (latest!.Mode == "playing" && !_clock.Calibrated)
                        throw new WorkerProtocolException("播放时钟未建立。", "WorkerGpuClockUnavailable");
                    bool resetSchedule = _applied is null || _applied.Mode != latest.Mode ||
                        _applied.TargetFps != latest.TargetFps || _applied.Rate != latest.Rate || _applied.TimelineResetId != latest.TimelineResetId ||
                        latest.Mode == "paused" && latest.MediaTimeUs != _applied.MediaTimeUs;
                    _timelineEpoch = _controls.Complete(latest);
                    _applied = latest; _lastControlSeq = latest.ControlSeq;
                    if (resetSchedule)
                    {
                        schedulingAnchor = nextDeadline = now;
                        _barrierControlSeq = latest.ControlSeq;
                        lastRenderTime = -1;
                        if (rendering is { IsCompleted: false }) renderLifetime.Cancel();
                    }
                    pausedDirty = latest.Mode == "paused";
                    ObservePendingRenderTarget(pausedDirty);
                    SendApplied(now);
                    didWork = true;
                }
                if (rendering is { IsCompleted: true })
                {
                    didWork = true;
                    Rendered? result = null;
                    try { result = await rendering.ConfigureAwait(false); }
                    catch (OperationCanceledException) when (renderLifetime.IsCancellationRequested && !_lifetime.IsCancellationRequested)
                    {
                        _staleFrames++;
                    }
                    catch (GpuPreviewException failure) when (failure.Code == "GpuPreviewNoFreeSlot")
                    { if (_applied?.Mode == "paused") { pausedDirty = true; ObservePendingRenderTarget(pausedDirty); } }
                    catch (Exception failure) when (RuntimeDiagnosticFailure(failure) is not null)
                    {
                        _diagnostics = GpuStreamDiagnostics.Summarize(RuntimeDiagnosticFailure(failure)!);
                        BeginRuntimeFailure("WorkerRuntimeDiagnosticError");
                        stopping = true;
                    }
                    catch (Exception failure) when (KnownRenderFailure(failure))
                    {
                        // Uncommitted BeginFrame targets automatically cancel and return their slot to Free.
                        // Earlier exported leases still require exact consumer completion; no synthetic ACK.
                        _diagnostics = GpuStreamDiagnostics.SummarizeFailure(failure, DiagnosticSnapshotOf(failure)) ?? _diagnostics;
                        _renderFailure = GpuStreamFailure.From(failure);
                        BeginRuntimeFailure(_renderFailure.Code);
                        stopping = true;
                    }
                    rendering = null;
                    if (result is not null)
                    {
                        _diagnostics = GpuStreamDiagnostics.Summarize(result.Frame);
                        if (result.Frame.DiagnosticSnapshot.HasError)
                        {
                            result.Frame.Dispose();
                            BeginRuntimeFailure("WorkerRuntimeDiagnosticError");
                            stopping = true;
                        }
                        else if (stopping || result.TimelineEpoch != _timelineEpoch || result.ControlSeq < _barrierControlSeq
                            || result.InputGeneration != _open.InputGeneration)
                        { result.Frame.Dispose(); _staleFrames++; }
                        else
                        {
                            PreviewFrameDelivery? exported = null;
                            try
                            {
                                exported = result.Frame.Lease.ExportForDelivery();
                                // FrameReady.diagnostics 专用于承载作者脚本/材质告警摘要（无告警时为 null），严禁混入计时字段。
                                GpuStreamDiagnosticSummary? frameDiagnostics = _diagnostics is { Total: > 0 } ? _diagnostics : null;
                                byte[] bytes = GpuStreamProtocol.Frame(_open with { InputGeneration = result.InputGeneration }, exported.Descriptor, result.Frame.Timings,
                                    _consumerEpoch, result.TimelineEpoch, result.ControlSeq, result.TimelineResetId, result.Frame.TimeUs,
                                    Provider, result.StartedNs, result.ReadyNs, frameDiagnostics);
                                delivery = new(result, exported, bytes);
                                _published.Add(exported.Descriptor.Token.FrameSequence, delivery);
                                _peakOutstanding = Math.Max(_peakOutstanding, _published.Count);
                            }
                            catch
                            { exported?.Dispose(); result.Frame.Dispose(); throw; }
                        }
                    }
                }
                if (delivery is not null && _channel.TrySend(delivery.Packet, delivery.Exported!.AuxiliaryHandle))
                {
                    delivery.Exported.Dispose(); delivery.Exported = null;
                    delivery.SentNs = now; _framesSent++; delivery = null;
                    if (!stopping && CurrentSwapSignalTask().IsCompleted) continue;
                    didWork = true;
                }
                if (stopping && rendering is null && _published.Count == 0)
                {
                    _controls.Close();
                    if (_runtimeFailed)
                        Send(new { type = "failed", protocolVersion = 1, _open.StreamId, _open.HostInstanceId,
                            producerEpoch = ProducerEpoch, _open.InputGeneration, consumerEpoch = _consumerEpoch,
                            code = _failureCode, failureType = _renderFailure?.Type, failureSite = _renderFailure?.Site,
                            failureDetail = _renderFailure?.Detail, drained = true, diagnostics = _diagnostics });
                    else
                        Send(new { type = "stopped", protocolVersion = 1, _open.StreamId, _open.HostInstanceId,
                            producerEpoch = ProducerEpoch, _open.InputGeneration, consumerEpoch = _consumerEpoch,
                            frames = _framesSent, released = _framesReleased, drained = true });
                    UpdateState(_runtimeFailed ? "failed" : "stopped", true);
                    return true;
                }
                if (_published.Values.Any(frame => now - frame.ExportedNs > _leaseTimeoutNs))
                    throw new WorkerProtocolException("GPU consumer 未归还租约。", "WorkerGpuConsumerTimeout");
                if (!stopping && rendering is null && delivery is null && _published.Count < 3 && _applied is { } applied &&
                    ((applied.Mode == "paused" && pausedDirty) || (applied.Mode == "playing" && now >= nextDeadline)))
                {
                    long timeUs = _clock.MediaTime(applied, now);
                    long period = 1_000_000_000 / applied.TargetFps;
                    nextDeadline = schedulingAnchor + ((now - schedulingAnchor) / period + 1) * period;
                    if (applied.Mode == "paused" || lastRenderTimeline != _timelineEpoch || timeUs > lastRenderTime)
                    {
                        long capturedTimeline = _timelineEpoch, capturedControl = applied.ControlSeq;
                        string capturedReset = applied.TimelineResetId;
                        ulong attempt = checked(++attempts);
                        string capturedInputGeneration = _open.InputGeneration;
                        pausedDirty = false; lastRenderTime = timeUs; lastRenderTimeline = capturedTimeline;
                        if (renderLifetime.IsCancellationRequested)
                        {
                            renderLifetime.Dispose();
                            renderLifetime = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token);
                        }
                        rendering = RenderAttemptAsync(timeUs, attempt, capturedControl, capturedTimeline, capturedReset,
                            capturedInputGeneration, renderLifetime.Token);
                        _peakExecutingRender = Math.Max(_peakExecutingRender, rendering is null ? 0 : 1);
                        didWork = true;
                    }
                }
                if (didWork) continue;
                int? timeoutMs = null;
                if (delivery is not null)
                {
                    // Preserve bounded backpressure retry so pending frames cannot stall indefinitely.
                    timeoutMs = 2;
                }
                if (!stopping && rendering is null && delivery is null && _published.Count < 3 &&
                    _applied?.Mode == "playing" && nextDeadline > now)
                {
                    long remainingNs = nextDeadline - now;
                    if (remainingNs < 1_000_000)
                    {
                        await Task.Yield();
                        continue;
                    }
                    int playDelayMs = (int)Math.Min(remainingNs / 1_000_000, int.MaxValue);
                    timeoutMs = timeoutMs is int existing ? Math.Min(existing, playDelayMs) : playDelayMs;
                }
                if (_published.Count > 0)
                {
                    long earliestExpiryNs = long.MaxValue;
                    foreach (Published frame in _published.Values)
                    {
                        long expiryNs = frame.ExportedNs + _leaseTimeoutNs;
                        if (expiryNs < earliestExpiryNs) earliestExpiryNs = expiryNs;
                    }
                    long remainingLeaseNs = earliestExpiryNs - now;
                    int leaseDelayMs = remainingLeaseNs <= 0
                        ? 1
                        : (int)Math.Clamp((remainingLeaseNs / 1_000_000) + 1, 1, int.MaxValue);
                    timeoutMs = timeoutMs is int existing ? Math.Min(existing, leaseDelayMs) : leaseDelayMs;
                }
                await WaitForNextEventAsync(stopping, rendering, timeoutMs, allowSwap: delivery is null).ConfigureAwait(false);
            }
        }
        catch (Exception failure)
        {
            _lifetime.Cancel();
            FailPendingSwap(failure);
            _diagnostics = GpuStreamDiagnostics.SummarizeFailure(failure, DiagnosticSnapshotOf(failure)) ?? _diagnostics;
            GpuStreamFailure detail = GpuStreamFailure.From(failure);
            _failureCode = detail.Code;
            if (rendering is not null)
            {
                try { (await rendering.WaitAsync(TimeSpan.FromSeconds(1)).ConfigureAwait(false)).Frame.Dispose(); }
                catch (TimeoutException)
                {
                    // A non-cooperative author is terminated by the host process budget. Any late Ready lease is cancelled.
                    _ = rendering.ContinueWith(task =>
                    {
                        if (task.Status == TaskStatus.RanToCompletion) task.Result.Frame.Dispose();
                        else _ = task.Exception;
                    }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
                    _failureCode = "WorkerGpuRenderCancellationTimeout";
                }
                catch { }
            }
            foreach (Published frame in _published.Values)
            {
                try { frame.Rendered.Frame.Lease.Quarantine(); } catch { }
                frame.Exported?.Dispose();
                try { frame.Rendered.Frame.Dispose(); } catch { }
            }
            UpdateState("failed");
            if (accepted)
            {
                try { Send(new { type = "failed", protocolVersion = 1, _open.StreamId, _open.HostInstanceId,
                    producerEpoch = ProducerEpoch, _open.InputGeneration, consumerEpoch = _consumerEpoch,
                    code = _failureCode, failureType = detail.Type, failureSite = detail.Site, failureDetail = detail.Detail,
                    drained = false, diagnostics = _diagnostics }); } catch { }
            }
            return false;
        }
        finally
        {
            RequestStop();
            renderLifetime.Dispose();
            FailPendingSwap(new WorkerProtocolException("预览流已结束。", "WorkerGpuStreamUnavailable"));
            _controls.Close();
            _channel.Dispose();
        }
    }

    private static RuntimeDiagnosticSnapshot? DiagnosticSnapshotOf(Exception failure) => failure switch
    {
        EffectFailureException { DiagnosticSnapshot: { } actual } => actual,
        RenderSessionFailureException { DiagnosticSnapshot: { } actual } => actual,
        _ => null,
    };

    private static RuntimeDiagnosticSnapshot? RuntimeDiagnosticFailure(Exception failure) =>
        DiagnosticSnapshotOf(failure) is { HasError: true } actual ? actual : null;

    // 帧提交前的确定性效果/图/材质/预算失败不会污染已导出的帧租约，应等待在途租约自然归还后优雅终止，
    // 而不是发 drained=false 误触发宿主不可逆故障隔离。
    private static bool KnownRenderFailure(Exception failure) => failure is
        EffectFailureException or
        SourceMaterialFailureException or
        RenderSessionFailureException or
        PreparedFrameException or
        ImageGraphException or
        ImageSurfaceBudgetException or
        ShaderProgramException or
        EffectPackageException or
        EffectOutputException;

    private readonly List<Task> _waiters = new(5);

    private async Task<Rendered> RenderAttemptAsync(long timeUs, ulong attempt, long capturedControl, long capturedTimeline, string capturedReset, string capturedInputGeneration, CancellationToken renderToken)
    {
        long started = GpuStreamProtocol.MonotonicNs();
        PreviewRenderFrame frame = await _render(timeUs, attempt, renderToken).ConfigureAwait(false);
        return new Rendered(frame, started, GpuStreamProtocol.MonotonicNs(), capturedControl, capturedTimeline, capturedReset, capturedInputGeneration);
    }

    private async Task WaitForNextEventAsync(bool stopping, Task? rendering, int? timeoutMs, bool allowSwap = false)
    {
        using var waitCts = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token);
        Task channelWait = _channel.WaitForActivityAsync(waitCts.Token);
        Task? delayTask = timeoutMs is int ms ? Task.Delay(ms, waitCts.Token) : null;
        Task? stopTask = stopping ? null : _stopSignal.Task;
        Task? swapTask = stopping || !allowSwap ? null : CurrentSwapSignalTask();

        _waiters.Clear();
        _waiters.Add(channelWait);
        if (rendering is not null) _waiters.Add(rendering);
        if (stopTask is not null) _waiters.Add(stopTask);
        if (swapTask is not null) _waiters.Add(swapTask);
        if (delayTask is not null) _waiters.Add(delayTask);

        try
        {
            _ = await Task.WhenAny(_waiters).ConfigureAwait(false);
        }
        finally
        {
            _waiters.Clear();
            waitCts.Cancel();
            if (channelWait.IsFaulted) _ = channelWait.Exception;
        }
    }

    private void BeginRuntimeFailure(string code)
    {
        _failureCode = code; _runtimeFailed = true;
        RequestStop();
    }

    private void SendClockPing()
    {
        long ping = GpuStreamProtocol.MonotonicNs(); _clock.Begin(ping);
        Send(new { type = "clock-ping", workerMonotonicNs = GpuStreamProtocol.Decimal(ping) });
    }

    private void Process(byte[] packet, bool executingRender, bool pendingRenderTarget)
    {
        switch (GpuStreamProtocol.Type(packet))
        {
            case "clock-pong":
                _clock.Complete(GpuStreamWorkerContract.Decode<GpuClockPong>(packet), GpuStreamProtocol.MonotonicNs());
                if (_clock.ShouldRetry) { SendClockPing(); break; }
                Send(new { type = "clock-calibrated", workerMinusSenderNs = GpuStreamProtocol.Decimal(_clock.WorkerMinusSenderNs),
                    uncertaintyNs = GpuStreamProtocol.Decimal(_clock.UncertaintyNs), calibrated = _clock.Calibrated });
                break;
            case "set-playback-state":
                var control = GpuStreamWorkerContract.Decode<GpuControlPacket>(packet);
                Identity(control.ProtocolVersion, control.StreamId, control.HostInstanceId, control.ProducerEpoch, control.InputGeneration, control.ConsumerEpoch, allowPreviousGeneration: true);
                if (control.ClockSample is null || control.MediaTimeUs > GpuStreamProtocol.MaximumSafeInteger ||
                    control.ClockSample.MediaTimeUs > GpuStreamProtocol.MaximumSafeInteger) throw GpuStreamProtocol.Invalid();
                if (Volatile.Read(ref _stop) != 0) break;
                bool changed = _controls.Offer(new(control.ControlSeq, control.Mode, control.MediaTimeUs, control.Rate,
                    control.TargetFps, control.TimelineResetId, control.ClockSample.MediaTimeUs, control.ClockSample.SenderMonotonicNs));
                if (!changed && _lastControlSeq == control.ControlSeq) SendApplied(GpuStreamProtocol.MonotonicNs());
                break;
            case "release":
                var release = GpuStreamWorkerContract.Decode<GpuReleasePacket>(packet);
                if (release.FrameSeq < 1 || release.FrameSeq > GpuStreamProtocol.MaximumSafeInteger ||
                    !_published.TryGetValue((ulong)release.FrameSeq, out Published? frame)) throw GpuStreamProtocol.Invalid();
                Identity(release.ProtocolVersion, release.StreamId, release.HostInstanceId, release.ProducerEpoch, release.InputGeneration, release.ConsumerEpoch,
                    expectedInputGeneration: frame.Rendered.InputGeneration);
                PreviewFrameToken token = frame.Rendered.Frame.Lease.Token;
                if (release.PoolGeneration != GpuStreamProtocol.Decimal(token.PoolGeneration) ||
                    release.SlotEpoch != GpuStreamProtocol.Decimal(token.SlotEpoch) || release.SlotId != token.SlotId ||
                    release.TimelineEpoch != GpuStreamProtocol.Decimal(frame.Rendered.TimelineEpoch) || frame.SentNs == 0)
                    throw GpuStreamProtocol.Invalid();
                frame.Rendered.Frame.Lease.ReleaseAfterConsumerCompletion(token);
                frame.Rendered.Frame.Dispose(); _published.Remove((ulong)release.FrameSeq); _framesReleased++;
                break;
            case "read-state":
            case "stop":
                var identity = GpuStreamWorkerContract.Decode<GpuIdentityPacket>(packet);
                Identity(identity.ProtocolVersion, identity.StreamId, identity.HostInstanceId, identity.ProducerEpoch, identity.InputGeneration, identity.ConsumerEpoch, allowPreviousGeneration: true);
                if (identity.Type == "stop") RequestStop();
                else SendState(executingRender, pendingRenderTarget);
                break;
            default: throw GpuStreamProtocol.Invalid();
        }
    }

    private void Identity(int version, string stream, string host, string producer, string input, string consumer,
        bool allowPreviousGeneration = false, string? expectedInputGeneration = null)
    {
        bool inputMatches = expectedInputGeneration is not null
            ? input == expectedInputGeneration
            : input == _open.InputGeneration || (allowPreviousGeneration && _previousInputGeneration is not null && input == _previousInputGeneration);
        if (version != 1 || stream != _open.StreamId || host != _open.HostInstanceId || producer != ProducerEpoch ||
            !inputMatches || consumer != _consumerEpoch) throw GpuStreamProtocol.Invalid();
    }

    private void SendApplied(long now) => Send(new { type = "control-applied", protocolVersion = 1,
        _open.StreamId, _open.HostInstanceId, producerEpoch = ProducerEpoch, _open.InputGeneration, consumerEpoch = _consumerEpoch,
        poolGeneration = GpuStreamProtocol.Decimal(_pool.PoolGeneration), controlSeq = _lastControlSeq,
        timelineEpoch = GpuStreamProtocol.Decimal(_timelineEpoch), timelineResetId = _applied!.TimelineResetId,
        mode = _applied.Mode, effectiveMediaTimeUs = _clock.MediaTime(_applied, now) });

    private void UpdateState(string? state = null, bool drained = false)
    {
        long? time = null;
        if (_applied is not null)
        {
            try { time = _clock.MediaTime(_applied, GpuStreamProtocol.MonotonicNs()); }
            catch (WorkerProtocolException) { /* A failed clock cannot prevent failure state publication. */ }
            catch (OverflowException) { }
        }
        Volatile.Write(ref _state, new(state ?? (Volatile.Read(ref _stop) != 0 ? "draining" : _applied?.Mode ?? "ready"),
            _lastControlSeq == 0 ? null : _lastControlSeq, GpuStreamProtocol.Decimal(_timelineEpoch),
            _applied?.TimelineResetId ?? "initial", _applied?.Mode ?? "paused", time, _failureCode, drained, _diagnostics));
    }

    private void ObservePendingRenderTarget(bool pending) =>
        _peakPendingRenderTargets = Math.Max(_peakPendingRenderTargets, pending ? 1 : 0);

    private void SendState(bool executingRender, bool pendingRenderTarget)
    {
        var controls = _controls.ReadQueueState();
        Send(new { type = "state", protocolVersion = 1, _open.StreamId, _open.HostInstanceId,
            producerEpoch = ProducerEpoch, _open.InputGeneration, consumerEpoch = _consumerEpoch,
            poolGeneration = GpuStreamProtocol.Decimal(_pool.PoolGeneration), timelineEpoch = GpuStreamProtocol.Decimal(_timelineEpoch),
            lastAppliedControlSeq = _lastControlSeq, mode = _applied?.Mode ?? "paused",
            state = Volatile.Read(ref _stop) != 0 ? "draining" : _applied?.Mode ?? "opening",
            outstanding = _published.Count, poolSize = _pool.SlotCount, slotCount = _pool.SlotCount,
            actualAllocationBytes = _pool.AllocationBytes, retainedAllocationBytes = _pool.RetainedAllocationBytes,
            executingRender = executingRender ? 1 : 0, pendingControls = controls.Pending,
            pendingRenderTargets = pendingRenderTarget && Volatile.Read(ref _stop) == 0 ? 1 : 0,
            peaks = new { executingRender = _peakExecutingRender, pendingControls = controls.PeakPending,
                pendingRenderTargets = _peakPendingRenderTargets, outstanding = _peakOutstanding },
            framesSent = _framesSent, framesReleased = _framesReleased,
            staleFrames = _staleFrames, clockCalibrated = _clock.Calibrated,
            clockUncertaintyNs = GpuStreamProtocol.Decimal(_clock.UncertaintyNs), provider = Provider,
            transport = _pool.TransportKind.ToWireName(), api = _pool.BackendApi,
            pixelFormat = _pool.PixelFormat.ToWireName(), strideBytes = _pool.StrideBytes,
            diagnostics = _diagnostics });
    }

    private void Send<T>(T packet) => SendBytes(GpuStreamWorkerContract.Encode(packet));
    private void SendBytes(byte[] packet)
    {
        if (!_channel.TrySend(packet))
            throw new WorkerProtocolException("GPU 控制回包背压超过有界窗口。", "WorkerGpuControlBackpressure");
    }
}
