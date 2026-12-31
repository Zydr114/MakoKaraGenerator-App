using System.Runtime.ExceptionServices;
using System.Security.Cryptography;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Runtime.Hosting;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>持有同一固定输入 Worker 和真实已分配的连续预览池（DMA-BUF 或 SHM）。</summary>
public sealed class GpuStreamWorkerSession : IAsyncDisposable
{
    private readonly WorkerProcessProxy _proxy;
    private readonly IStreamWorkerLease _workerLease;
    private StaticWorkerSessionHandle _session;
    private string _directory;
    private string _inputGeneration;
    private string? _shmToken;
    private GpuStreamWorkerOpen? _outputRequest;
    private bool _transitioning;
    private readonly object _disposeGate = new();
    private readonly SemaphoreSlim _operationGate = new(1, 1);
    private long _sequence = 1;
    private Task? _disposeTask;
    private bool _terminationConfirmed;

    private GpuStreamWorkerSession(WorkerProcessProxy proxy, IStreamWorkerLease workerLease, StaticWorkerSessionHandle session,
        string directory, string inputGeneration, string brokerPath, string handshake, string? shmToken, GpuStreamWorkerOpened opened)
    {
        _proxy = proxy;
        _workerLease = workerLease;
        _session = session;
        _directory = directory;
        _inputGeneration = inputGeneration;
        _shmToken = shmToken;
        BrokerPath = brokerPath;
        Handshake = handshake;
        Opened = opened;
    }

    // 保留 8 参私有构造函数，兼容既有反射隔离测试。
    private GpuStreamWorkerSession(WorkerProcessProxy proxy, GpuWorkerSparePool<WorkerProcessProxy>.Lease workerLease,
        StaticWorkerSessionHandle session, string directory, string inputGeneration, string brokerPath, string handshake,
        GpuStreamWorkerOpened opened)
        : this(proxy, new GpuWorkerPool.SparePoolLeaseAdapter(workerLease), session, directory, inputGeneration,
            brokerPath, handshake, shmToken: null, opened)
    {
    }

    /// <summary>实际池参数与 Worker 身份。</summary>
    public GpuStreamWorkerOpened Opened { get; private set; }
    internal string WorkerAdmission => _workerLease.Admission;
    internal WorkerProcessProxy ProxyForTests => _proxy;
    internal StaticWorkerSessionHandle SessionForTests => _session;
    /// <summary>所属进程及其子进程已由代理回收，不表示消费者已完成。</summary>
    public bool TerminationConfirmed => Volatile.Read(ref _terminationConfirmed);
    /// <summary>仅表示所属 Worker 进程仍存在，不代表播放或帧状态。</summary>
    public bool IsWorkerAlive
    {
        get
        {
            try { return _proxy.ProcessId == Opened.WorkerPid; }
            catch (InvalidOperationException) { return false; }
        }
    }
    /// <summary>仅供可信桌面 consumer 领取的私有通道端点标识。</summary>
    public string BrokerPath { get; private set; }
    /// <summary>仅供可信桌面 consumer 领取的一次性通道凭证。</summary>
    public string Handshake { get; private set; }

    /// <summary>按显式传输、环境变量与后端 API 解析真实传输模式，严守零静默降级。</summary>
    public static PreviewTransportKind ResolveEffectiveTransport(string? backendApi, PreviewTransportKind? transport = null,
        string? envOverride = null)
    {
        string normalizedApi = PreviewWireConventions.NormalizeBackendApi(backendApi ?? PreviewWireConventions.ApiVulkan);
        PreviewTransportKind? requested = transport ?? PreviewTransportPolicy.ReadEnvironmentOverride(envOverride);

        if (requested is { } chosen)
        {
            if (chosen == PreviewTransportKind.DmaBuf)
            {
                if (normalizedApi != PreviewWireConventions.ApiVulkan)
                {
                    throw new GpuPreviewException(
                        "PreviewTransportUnsupported",
                        $"显式指定了 DMA-BUF 传输模式，仅支持 vulkan 渲染设备，不支持 '{normalizedApi}'；已拒绝静默降级。");
                }
                if (!OperatingSystem.IsLinux())
                {
                    throw new PlatformNotSupportedException("DMA-BUF preview requires Linux.");
                }
            }
            return chosen;
        }

        return PreviewTransportPolicy.ResolveDefault(normalizedApi);
    }

    /// <summary>若 Worker 进程已死亡，幂等清理可能尚未被消费者映射解链的 SHM 具名文件。</summary>
    internal void CleanupUnopenedShmIfDead()
    {
        if (!IsWorkerAlive)
        {
            ProjectRenderSessionFactory.TryCleanupUnopenedShm(_shmToken);
        }
    }

    /// <summary>使用现有固定输入创建独立 Worker，成功前不会返回未初始化池。</summary>
    public static Task<GpuStreamWorkerSession> OpenAsync(GpuWorkerPool pool,
        BackendPreparedProjectRuntimeInput input, string streamId, string hostInstanceId, string inputGeneration,
        int width, int height, bool transparent, int mainPid, CancellationToken token = default) =>
        OpenAsync(pool, input, streamId, hostInstanceId, inputGeneration, width, height, transparent, mainPid,
            transport: null, pixelFormat: PreviewPixelFormat.Bgra8888, strideBytes: 0, backendApi: null, token: token);

    /// <summary>按显式传输与像素格式创建独立连续预览流 Worker。</summary>
    public static Task<GpuStreamWorkerSession> OpenAsync(GpuWorkerPool pool,
        BackendPreparedProjectRuntimeInput input, string streamId, string hostInstanceId, string inputGeneration,
        int width, int height, bool transparent, int mainPid,
        PreviewTransportKind? transport, PreviewPixelFormat pixelFormat = PreviewPixelFormat.Bgra8888,
        uint strideBytes = 0, string? backendApi = null, PreviewStageTrace? trace = null, CancellationToken token = default)
        => OpenAsync(pool, input, streamId, hostInstanceId, inputGeneration, width, height, transparent, mainPid,
            transport, null, pixelFormat, strideBytes, backendApi, trace, token);

    /// <summary>以当前捕获期间启动的编译任务创建新流。未匹配时按标准路径独立准备脚本。</summary>
    public static async Task<GpuStreamWorkerSession> OpenAsync(GpuWorkerPool pool,
        BackendPreparedProjectRuntimeInput input, string streamId, string hostInstanceId, string inputGeneration,
        int width, int height, bool transparent, int mainPid,
        PreviewTransportKind? transport, PreviewScriptPreparation? scripts, PreviewPixelFormat pixelFormat = PreviewPixelFormat.Bgra8888,
        uint strideBytes = 0, string? backendApi = null, PreviewStageTrace? trace = null, CancellationToken token = default)
    {
        ArgumentNullException.ThrowIfNull(pool);
        ArgumentNullException.ThrowIfNull(input);

        string effectiveApi = PreviewWireConventions.NormalizeBackendApi(backendApi ?? PreviewWireConventions.ApiVulkan);
        PreviewTransportKind effectiveTransport = ResolveEffectiveTransport(effectiveApi, transport);

        const ulong maximumAllocationBytes = 64UL * 1024 * 1024;
        string directory = Path.Combine(Path.GetTempPath(), "mkg-gpu-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(12)));
        string endpointPath = AllocateEndpointIdentifier(directory, effectiveTransport);
        string handshake = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
        string? shmToken = effectiveTransport == PreviewTransportKind.Shm
            ? Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16))
            : null;

        var workerLease = await pool.AcquireStreamWorkerAsync(effectiveApi, token).ConfigureAwait(false);
        WorkerProcessProxy proxy = workerLease.Worker;
        try
        {
            trace?.Mark("acquire", proxy.ProcessId, workerLease.Admission.Replace('-', '_'));
            CreatePrivateDirectory(directory);
            var session = await proxy.OpenPinnedPreviewSessionAsync(input, TimeSpan.FromSeconds(45), trace, scripts, token).ConfigureAwait(false);
            trace?.Mark("runtime");
            var request = new GpuStreamWorkerOpen(
                streamId,
                hostInstanceId,
                inputGeneration,
                width,
                height,
                transparent,
                maximumAllocationBytes,
                mainPid,
                endpointPath,
                handshake,
                Transport: effectiveTransport.ToWireName(),
                BackendApi: effectiveApi,
                PixelFormat: pixelFormat.ToWireName(),
                StrideBytes: strideBytes,
                PreferredGpuDevice: null,
                ShmToken: shmToken);
            var opened = await proxy.OpenGpuStreamAsync(session, request, TimeSpan.FromSeconds(30), token).ConfigureAwait(false);
            trace?.Mark("output");
            return new(proxy, workerLease, session, directory, inputGeneration, endpointPath, handshake, shmToken, opened)
                { _outputRequest = request };
        }
        catch (Exception openFailure)
        {
            try { await workerLease.DisposeAsync().ConfigureAwait(false); }
            catch (Exception cleanupFailure)
            { throw new GpuStreamOpenCleanupException(workerLease, directory, openFailure, cleanupFailure, shmToken); }
            ProjectRenderSessionFactory.TryCleanupUnopenedShm(shmToken);
            DeleteDirectory();
            throw;
        }

        void DeleteDirectory()
        {
            try { Directory.Delete(directory, true); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    /// <summary>在保留 3 槽池、原生通道与桌面附着态的前提下热替换输入快照（0 拆池、0 重握手）。</summary>
    public async Task HotUpdateInputAsync(GpuWorkerPool pool, BackendPreparedProjectRuntimeInput input,
        string hostInstanceId, string generation, bool transparent, PreviewStageTrace? trace, CancellationToken token)
    {
        await _operationGate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            lock (_disposeGate) ObjectDisposedException.ThrowIf(_disposeTask is not null || _transitioning, this);
            pool.CheckDeployment(_workerLease);
            if (!IsWorkerAlive) throw new InvalidOperationException("Preview worker exited during hot input update.");
            trace?.Mark("admissionCheck");
            var (nextSession, updated) = await _proxy.UpdateGpuStreamInputAsync(
                _session,
                input,
                Opened.StreamId,
                hostInstanceId,
                Opened.ProducerEpoch,
                _inputGeneration,
                generation,
                transparent,
                checked(++_sequence),
                TimeSpan.FromSeconds(45),
                trace, token).ConfigureAwait(false);
            trace?.Mark("hotUpdate", updated.WorkerPid);
            if (updated.WorkerPid != Opened.WorkerPid || updated.ProducerEpoch != Opened.ProducerEpoch
                || updated.PoolGeneration != Opened.PoolGeneration)
                throw new InvalidOperationException("Unexpected preview hot-update identity.");
            _session = nextSession;
            _inputGeneration = generation;
            _sequence = 0;
        }
        finally { _operationGate.Release(); }
    }

    /// <summary>Only called under the registry's exclusive change reservation. Any failure requires disposal.</summary>
    public async Task ReplaceAsync(GpuWorkerPool pool, BackendPreparedProjectRuntimeInput input,
        string hostInstanceId, string generation, int width, int height, bool transparent, int mainPid,
        PreviewTransportKind transport, string api, PreviewStageTrace? trace, CancellationToken token)
    {
        await _operationGate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            lock (_disposeGate) ObjectDisposedException.ThrowIf(_disposeTask is not null || _transitioning, this);
            bool delta = !transparent && !input.GraphPixelChecks && input.PreviewBaseHash == _session.SourceSha256;
            StaticWorkerSessionHandle previousSession = _session;
            var retained = delta ? null : _proxy.MatchPreviewScripts(previousSession, input);
            // 已持有同一完整脚本输入时只退役输出池。仍然发送完整的 UpdateInput，
            // 由 Worker 重新核验输入和媒体、建立新脚本实例，再创建新的池和握手。
            bool reopenOutput = retained is not null && _outputRequest is { } previous &&
                previous.HostInstanceId == hostInstanceId && previous.ExpectedMainPid == mainPid &&
                previous.TransparentBackground == transparent && previous.Transport == transport.ToWireName() &&
                previous.BackendApi == api;
            _transitioning = true;
            await StopOutputAsync().ConfigureAwait(false);
            if (!reopenOutput)
                await _proxy.ClosePackageSessionForReopenAsync(_session, checked(++_sequence), TimeSpan.FromSeconds(20), CancellationToken.None).ConfigureAwait(false);
            ProjectRenderSessionFactory.TryCleanupUnopenedShm(_shmToken);
            await TryDeleteDirectoryWithRetryAsync(_directory, true).ConfigureAwait(false);
            trace?.Mark("retire");
            pool.CheckDeployment(_workerLease);
            if (!IsWorkerAlive) throw new InvalidOperationException("Preview worker exited during change.");
            trace?.Mark("admissionCheck");
            _directory = Path.Combine(Path.GetTempPath(), "mkg-gpu-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(12)));
            CreatePrivateDirectory(_directory);
            BrokerPath = AllocateEndpointIdentifier(_directory, transport);
            Handshake = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(32));
            _shmToken = transport == PreviewTransportKind.Shm ? Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16)) : null;
            var timeout = TimeSpan.FromSeconds(45);
            if (reopenOutput)
            {
                var (next, updated) = await _proxy.UpdateGpuStreamInputAsync(_session, input, Opened.StreamId, hostInstanceId,
                    Opened.ProducerEpoch, _inputGeneration, generation, transparent, checked(++_sequence), timeout,
                    trace, token).ConfigureAwait(false);
                if (updated.WorkerPid != Opened.WorkerPid || updated.ProducerEpoch != Opened.ProducerEpoch
                    || updated.PoolGeneration != Opened.PoolGeneration)
                    throw new InvalidOperationException("Unexpected preview output replacement identity.");
                _session = next;
            }
            else if (delta)
                _session = await _proxy.OpenPreviewDeltaAsync(previousSession, input,
                    long.Parse(generation, System.Globalization.CultureInfo.InvariantCulture), timeout, token).ConfigureAwait(false);
            else if (retained is not null)
                _session = await _proxy.OpenPreparedSessionAsync(retained, timeout, token).ConfigureAwait(false);
            else
                _session = await _proxy.OpenPinnedPreviewSessionAsync(input, timeout, trace, null, token).ConfigureAwait(false);
            if (!delta && previousSession.PreparedInput?.Input is { } oldLease
                && !ReferenceEquals(oldLease, _session.PreparedInput?.Input))
            {
                _proxy.RetirePreparedScriptInput(oldLease);
            }
            trace?.Mark(delta ? "deltaRuntime" : retained is not null ? "retainedRuntime" : "runtime", _proxy.ProcessId,
                reopenOutput ? "retained_renderer" : null);
            var request = new GpuStreamWorkerOpen(Opened.StreamId, hostInstanceId, generation, width, height,
                transparent, 64UL * 1024 * 1024, mainPid, BrokerPath, Handshake, Transport: transport.ToWireName(),
                BackendApi: api, PixelFormat: PreviewPixelFormat.Bgra8888.ToWireName(), ShmToken: _shmToken);
            var opened = await _proxy.OpenGpuStreamAsync(_session, request, TimeSpan.FromSeconds(30), token).ConfigureAwait(false);
            trace?.Mark("output");
            pool.CheckDeployment(_workerLease);
            trace?.Mark("deploymentCheck");
            if (opened.WorkerPid != Opened.WorkerPid || opened.ProducerEpoch == Opened.ProducerEpoch)
                throw new InvalidOperationException("Unexpected preview generation identity.");
            _inputGeneration = generation;
            _sequence = 1;
            _outputRequest = request;
            Opened = opened;
            _transitioning = false;
        }
        finally { _operationGate.Release(); }
    }

    private Task StopOutputAsync() => _proxy.CloseGpuStreamAsync(_session,
        new(Opened.StreamId, Opened.ProducerEpoch, _inputGeneration), checked(++_sequence), TimeSpan.FromSeconds(20));

    private async Task DrainAsync()
    {
        await StopOutputAsync().ConfigureAwait(false);
        await _proxy.ClosePackageSessionAsync(_session, checked(++_sequence), TimeSpan.FromSeconds(20)).ConfigureAwait(false);
    }

    private static string AllocateEndpointIdentifier(string directory, PreviewTransportKind transport)
    {
        if (transport == PreviewTransportKind.Shm && OperatingSystem.IsWindows())
        {
            return @"\\.\pipe\mkg-shm-" + Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        }

        return Path.Combine(directory, "broker.sock");
    }

    private static void CreatePrivateDirectory(string directory)
    {
        if (OperatingSystem.IsWindows())
        {
            Directory.CreateDirectory(directory);
            return;
        }

        Directory.CreateDirectory(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    /// <summary>停止并要求真实排空；若进程已确认终止，协议或临时目录清理失败只记录诊断，不再永久阻塞后续释放。</summary>
    public ValueTask DisposeAsync()
    {
        lock (_disposeGate)
        {
            if (_disposeTask is null)
                return new(_disposeTask = DisposeCoreAsync());
            if (_disposeTask.IsFaulted && !TerminationConfirmed)
                return new(_disposeTask = RetryTerminationAsync());
            return new(_disposeTask);
        }
    }

    /// <summary>读取生产者权威状态，和关闭消息按同一序列串行。</summary>
    public async Task<GpuStreamWorkerState> ReadAsync(CancellationToken token = default)
    {
        await _operationGate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            lock (_disposeGate) ObjectDisposedException.ThrowIf(_disposeTask is not null, this);
            return await _proxy.ReadGpuStreamAsync(_session, new(Opened.StreamId, Opened.ProducerEpoch, _inputGeneration),
                checked(++_sequence), TimeSpan.FromSeconds(5), token).ConfigureAwait(false);
        }
        finally { _operationGate.Release(); }
    }

    /// <summary>重试所属进程回收，不改变排空结果。</summary>
    public async Task RetryTerminationAsync()
    {
        await _workerLease.RetryTerminationAsync().ConfigureAwait(false);
        ProjectRenderSessionFactory.TryCleanupUnopenedShm(_shmToken);
        if (!string.IsNullOrWhiteSpace(_directory) && Path.IsPathRooted(_directory))
        {
            try { Directory.Delete(_directory, true); }
            catch (DirectoryNotFoundException) { }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        Volatile.Write(ref _terminationConfirmed, true);
    }

    private async Task DisposeCoreAsync()
    {
        await _operationGate.WaitAsync().ConfigureAwait(false);
        Exception? protocolFailure = null;
        Exception? terminationFailure = null;
        try
        {
            try
            {
                if (!_transitioning) await DrainAsync().ConfigureAwait(false);
            }
            catch (Exception error) { protocolFailure = error; }
            try
            {
                await _workerLease.DisposeAsync().ConfigureAwait(false);
                Volatile.Write(ref _terminationConfirmed, true);
            }
            catch (Exception error) { terminationFailure = error; }
            ProjectRenderSessionFactory.TryCleanupUnopenedShm(_shmToken);
            if (terminationFailure is not null)
            {
                await TryDeleteDirectoryWithRetryAsync(_directory, logFailure: false).ConfigureAwait(false);
                ExceptionDispatchInfo.Capture(terminationFailure).Throw();
            }
            if (protocolFailure is not null)
            {
                Console.Error.WriteLine(
                    $"BACKEND_GPU_WORKER_CLOSE_PROTOCOL_FAILED type={protocolFailure.GetType().Name} inner={protocolFailure.InnerException?.GetType().Name ?? "none"}");
            }
            await TryDeleteDirectoryWithRetryAsync(_directory, logFailure: true).ConfigureAwait(false);
        }
        finally
        {
            _operationGate.Release();
        }
    }

    private static async Task TryDeleteDirectoryWithRetryAsync(string directory, bool logFailure)
    {
        if (string.IsNullOrWhiteSpace(directory)) return;
        const int maxAttempts = 4;
        for (int attempt = 1; ; attempt++)
        {
            try
            {
                Directory.Delete(directory, true);
                return;
            }
            catch (DirectoryNotFoundException) { return; }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                if (attempt < maxAttempts)
                {
                    await Task.Delay(attempt * 25).ConfigureAwait(false);
                    continue;
                }
                if (logFailure)
                {
                    Console.Error.WriteLine(
                        $"BACKEND_GPU_WORKER_DIR_CLEANUP_FAILED type={error.GetType().Name} inner={error.InnerException?.GetType().Name ?? "none"}");
                }
                return;
            }
        }
    }
}

/// <summary>启动失败且无法确认子进程终止时，保留代理所有权供宿主隔离。</summary>
public sealed class GpuStreamOpenCleanupException : Exception
{
    private readonly IStreamWorkerLease _workerLease;
    private readonly string _directory;
    private readonly string? _shmToken;

    internal GpuStreamOpenCleanupException(IStreamWorkerLease workerLease, string directory,
        Exception openFailure, Exception cleanupFailure, string? shmToken = null)
        : base("GPU Worker 启动失败且清理状态未知。", new AggregateException(openFailure, cleanupFailure))
    {
        _workerLease = workerLease;
        _directory = directory;
        _shmToken = shmToken;
    }

    internal GpuStreamOpenCleanupException(GpuWorkerSparePool<WorkerProcessProxy>.Lease workerLease, string directory,
        Exception openFailure, Exception cleanupFailure, string? shmToken = null)
        : this(new GpuWorkerPool.SparePoolLeaseAdapter(workerLease), directory, openFailure, cleanupFailure, shmToken)
    {
    }

    /// <summary>再次等待所属进程清理；失败不代表进程已经终止。</summary>
    public async Task RetryCleanupAsync()
    {
        await _workerLease.RetryTerminationAsync().ConfigureAwait(false);
        ProjectRenderSessionFactory.TryCleanupUnopenedShm(_shmToken);
        try { Directory.Delete(_directory, true); }
        catch (DirectoryNotFoundException) { }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
