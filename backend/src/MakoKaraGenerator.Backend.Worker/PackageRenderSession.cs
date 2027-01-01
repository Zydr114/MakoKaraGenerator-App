using System.Collections.Concurrent;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Backend.Worker;

/// <summary>每个 package Worker 进程最多持有一个固定包 Runtime 会话。</summary>
internal sealed class PackageRenderSession(string? renderBackend = null, bool enableGpuPreview = false, bool enableGpuPreviewBenchmark = false, GpuWorkerPreparationState? gpuPreparation = null) : IAsyncDisposable
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly FfmpegVideoFrameProvider? _sharedPreviewVideos = enableGpuPreview ? FfmpegVideoFrameProvider.CreateSelfContained() : null;
    private readonly EffectPackageContentCache? _packageCache = enableGpuPreview ? new() : null;
    private IRenderFrameSession? _session;
    private ProjectSnapshot? _snapshot;
    private ProjectRuntimeInput? _runtimeInput;
    private ProjectRuntimeInput.PreviewBasis? _basis;
    private ProjectRuntimeInput.PreviewCompilation? _priorCompilation;
    private bool _allowContinuation;
    private bool _retireOnly;
    private PreviewTimings? _timings;
    private Scripting.Projection.PreviewProjectionCache? _projection;
    private Guid _id;
    private string? _sourceHash;
    private long _sequence;
    private double _openMs;
    private double _inputMs;
    private GpuStreamSession? _gpuStream;
    private GpuStreamWorkerOpen? _gpuOpen;
    private GpuStreamWorkerOpen? _drained;
    private (string Stream, string Host, long Generation)? _continuation;

    public async Task<WorkerMessage> ExecuteAsync(WorkerMessage request, CancellationToken token, PreviewUpdateProgress? progress = null)
    {
        await _gate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            if (request.Kind is PackageRenderWorkerContract.OpenKind or ProjectRuntimeInputWorkerContract.OpenKind)
            {
                if (_session is not null) throw new WorkerProtocolException("Worker 已持有固定会话。", "WorkerSessionAlreadyOpen");
                long started = System.Diagnostics.Stopwatch.GetTimestamp();
                var preparedGpu = _continuation is null ? gpuPreparation?.Bind() : gpuPreparation?.Prepared;
                var input = PackageRenderWorkerContract.DecodeOpen(request.Payload);
                var basis = _basis;
                _basis = null;
                bool pixelChecks = request.GraphPixelChecks == true;
                var priorCompilation = _continuation is not null && !pixelChecks ? _priorCompilation : null;
                _priorCompilation = null;
                bool delta = PreviewColorDelta.IsDelta(input.SnapshotBytes);
                if (delta && (!enableGpuPreview || pixelChecks || request.Kind != ProjectRuntimeInputWorkerContract.OpenKind ||
                    _continuation == null || basis == null || _id == input.SessionId)) throw GpuStreamProtocol.Invalid();
                var prepared = delta ? (Source: basis!.Bytes, Compiler: basis.Compiler) : WorkerScriptInputs.Read(input.SnapshotBytes, token);
                string sourceHash = delta ? request.SourceSha256 ?? throw GpuStreamProtocol.Invalid() : WorkerProtocol.ComputeSha256(prepared.Source.Span);
                ValidateMetadata(request, input.SessionId, sourceHash, 0);
                ProjectSnapshot snapshot;
                ProjectRuntimeInput? runtimeInput = null;
                if (request.Kind == ProjectRuntimeInputWorkerContract.OpenKind)
                {
                    runtimeInput = delta
                        ? await basis!.RecolorAsync(PreviewColorDelta.Decode(input.SnapshotBytes, _id, _sourceHash!, _continuation!.Value.Generation),
                            sourceHash, token, _sharedPreviewVideos).ConfigureAwait(false)
                        : await ProjectRuntimeInput.OpenAsync(prepared.Source, token, prepared.Compiler, _sharedPreviewVideos,
                            _packageCache, priorCompilation).ConfigureAwait(false);
                    snapshot = runtimeInput.Snapshot;
                }
                else
                {
                    snapshot = ProjectSnapshotSourceProfile.Decode(prepared.Source);
                    if (!ProjectSnapshotSourceProfile.IsPackage(ProjectSnapshotSourceProfile.Select(snapshot)))
                        throw new SnapshotContractException("SnapshotVersionMismatch", "包会话必须携带包来源。");
                }
                // 正式预览不为逐像素检查读回；Host 只对作者草稿请求开启。
                _allowContinuation = enableGpuPreview && !pixelChecks;
                var factory = runtimeInput?.CreateFactory(renderBackend: renderBackend,
                    enableGpuPreview: enableGpuPreview, enableGpuPreviewBenchmark: enableGpuPreviewBenchmark, gpuPreparation: preparedGpu,
                    graphPixelChecks: pixelChecks) ?? new ProjectRenderSessionFactory(prepared.Compiler,
                    new FfmpegVideoFrameProvider(), renderBackend: renderBackend,
                    enableGpuPreview: enableGpuPreview, enableGpuPreviewBenchmark: enableGpuPreviewBenchmark, gpuPreparation: preparedGpu,
                    graphPixelChecks: pixelChecks);
                IRenderFrameSession session;
                if (_continuation is null) _projection = null;
                using var projection = enableGpuPreview && runtimeInput != null && !pixelChecks && snapshot.EffectInputsFingerprint != null
                    ? (_projection ??= new()).Bind(snapshot, ProjectRuntimeInputCodec.PreviewProjectionKey(runtimeInput.Source.Span), delta) : null;
                long opened = System.Diagnostics.Stopwatch.GetTimestamp();
                _inputMs = System.Diagnostics.Stopwatch.GetElapsedTime(started, opened).TotalMilliseconds;
                using var timings = _timings = enableGpuPreview && Environment.GetEnvironmentVariable("MAKO_PREVIEW_STAGES") == "1" ? new PreviewTimings() : null;
                try { session = await factory.CreateAsync(snapshot, token).ConfigureAwait(false); }
                catch (ProjectEffectCompilationException failure)
                {
                    var source = PackageRenderDiagnosticsMapper.EncodeSource(failure.Diagnostics.Select(d => new RenderSourceDiagnostic(
                        d.PackageId, d.Revision, d.InstanceId, d.ExportId, d.Source.Code, d.Source.Message, d.Source.IsError, d.Source.Path, d.Source.Line, d.Source.Column)));
                    runtimeInput?.Dispose();
                    throw new WorkerProtocolException("包源码编译失败。", "WorkerPackageCompilationFailed", packageDiagnostics: source);
                }
                catch { runtimeInput?.Dispose(); throw; }
                try { token.ThrowIfCancellationRequested(); }
                catch { try { await session.DisposeAsync().ConfigureAwait(false); } finally { runtimeInput?.Dispose(); } throw; }
                _id = input.SessionId; _sourceHash = sourceHash; _sequence = 0; _snapshot = snapshot; _session = session; _runtimeInput = runtimeInput;
                _retireOnly = false;
                _openMs = System.Diagnostics.Stopwatch.GetElapsedTime(opened).TotalMilliseconds;
                return SessionResult(request);
            }
            if (request.Kind is GpuStreamWorkerContract.OpenKind or GpuStreamWorkerContract.UpdateInputKind or GpuStreamWorkerContract.CloseKind or GpuStreamWorkerContract.ReadKind)
            {
                if (request.SessionId != _id.ToString("N") || request.SourceSha256 != _sourceHash || request.FrameSequence is not { } sequence)
                    throw GpuStreamProtocol.Invalid();
                ValidateOwned(_id, _sourceHash!, sequence);
                _sequence = sequence;
                if (request.Kind == GpuStreamWorkerContract.UpdateInputKind)
                {
                    if (!enableGpuPreview || _retireOnly || _gpuStream is null || _gpuOpen is null || _session is null || _runtimeInput is null)
                        throw new WorkerProtocolException("当前没有可热替换输入的活跃连续预览流。", "WorkerGpuStreamUnavailable");
                    var (update, snapshotBytes) = GpuStreamWorkerContract.DecodeUpdateInput(request.Payload);
                    progress?.Mark("decoded");
                    ValidateGpuIdentity(update.StreamId, update.ProducerEpoch, update.PreviousInputGeneration);
                    if (update.HostInstanceId != _gpuOpen.HostInstanceId || update.NextSessionId == _id
                        || update.TransparentBackground != _gpuOpen.TransparentBackground
                        || update.GraphPixelChecks
                        || GpuStreamProtocol.CanonicalUInt64(update.NextInputGeneration) <= GpuStreamProtocol.CanonicalUInt64(update.PreviousInputGeneration))
                        throw GpuStreamProtocol.Invalid();

                    long updateStart = PreviewTimings.Start(_timings);
                    bool delta = PreviewColorDelta.IsDelta(snapshotBytes);
                    bool reopenOutput = _drained is not null;
                    if (reopenOutput && (!_allowContinuation || delta || update.NextSourceSha256 != _sourceHash ||
                        GpuStreamProtocol.CanonicalUInt64(update.NextInputGeneration) > long.MaxValue ||
                        GpuStreamProtocol.CanonicalUInt64(update.NextInputGeneration) != GpuStreamProtocol.CanonicalUInt64(update.PreviousInputGeneration) + 1))
                        throw GpuStreamProtocol.Invalid();
                    ProjectRuntimeInput nextRuntimeInput;
                    if (delta)
                    {
                        var basis = _runtimeInput.CapturePreviewBasis() ?? throw GpuStreamProtocol.Invalid();
                        long nextGenNumber = long.Parse(update.NextInputGeneration, System.Globalization.CultureInfo.InvariantCulture);
                        nextRuntimeInput = await basis.RecolorAsync(
                            PreviewColorDelta.Decode(snapshotBytes, _id, _sourceHash!, nextGenNumber),
                            update.NextSourceSha256, token, _sharedPreviewVideos).ConfigureAwait(false);
                    }
                    else
                    {
                        var prepared = WorkerScriptInputs.Read(snapshotBytes, token);
                        if (WorkerProtocol.ComputeSha256(prepared.Source.Span) != update.NextSourceSha256)
                            throw GpuStreamProtocol.Invalid();
                        nextRuntimeInput = await ProjectRuntimeInput.OpenAsync(prepared.Source, token, prepared.Compiler, _sharedPreviewVideos,
                            _packageCache, _allowContinuation ? _runtimeInput.CapturePreviewCompilation() : null).ConfigureAwait(false);
                    }

                    progress?.Mark("inputReady");
                    ProjectSnapshot nextSnapshot = nextRuntimeInput.Snapshot;
                    var factory = nextRuntimeInput.CreateFactory(renderBackend: renderBackend,
                        enableGpuPreview: enableGpuPreview, enableGpuPreviewBenchmark: enableGpuPreviewBenchmark,
                        gpuPreparation: gpuPreparation?.Prepared, graphPixelChecks: update.GraphPixelChecks);

                    IAsyncDisposable? oldSessionOrSourceCleanup = null;
                    ProjectRuntimeInput? oldRuntimeInput = _runtimeInput;
                    ProjectRenderSessionFactory.HotSwapPreviewResult? swapPlan = null;
                    try
                    {
                        if (reopenOutput && (!ReferenceEquals(nextRuntimeInput.Compiler, _runtimeInput.Compiler) ||
                            !nextRuntimeInput.Source.Span.SequenceEqual(_runtimeInput.Source.Span)))
                            throw GpuStreamProtocol.Invalid();
                        using var projection = nextSnapshot.EffectInputsFingerprint != null
                            ? (_projection ??= new()).Bind(nextSnapshot, ProjectRuntimeInputCodec.PreviewProjectionKey(nextRuntimeInput.Source.Span), delta)
                            : null;
                        double inputMs = _timings is null ? 0 : PreviewTimings.Elapsed(updateStart);
                        using var updateTiming = _timings is null ? null : new PreviewTimings();
                        long factoryStart = PreviewTimings.Start(updateTiming);
                        swapPlan = await factory.HotSwapPreviewAsync(_session, nextSnapshot, token).ConfigureAwait(false);
                        progress?.Mark("prepared");
                        RenderTarget target = new() { PixelWidth = _gpuOpen.Width, PixelHeight = _gpuOpen.Height };
                        PreviewPixelFormat requestedPixelFormat = _gpuOpen.PixelFormat is null
                            ? PreviewPixelFormat.Bgra8888
                            : PreviewWireConventions.ParsePixelFormat(_gpuOpen.PixelFormat);
                        // _gate 覆盖整个切换。实际运行态一旦提交即由本会话接管，协议身份等消费者通知成功再变更。
                        void AdoptRuntime(IRenderFrameSession session)
                        {
                            _session = session;
                            _snapshot = nextSnapshot;
                            _runtimeInput = nextRuntimeInput;
                            nextRuntimeInput = null!;
                        }
                        if (reopenOutput)
                        {
                            // StopAsync 已等待消费者归还全部帧。仍重建脚本求值器，重开后不沿用
                            // 任何脚本状态、帧句柄、共享内存或流身份。
                            if (swapPlan.CommitAsync is null) throw GpuStreamProtocol.Invalid();
                            _retireOnly = true;
                            _drained = null;
                            await _gpuStream.DisposeAsync().ConfigureAwait(false);
                            await ProjectRenderSessionFactory.ResetDrainedPreviewOutputAsync(_session, token).ConfigureAwait(false);
                            oldSessionOrSourceCleanup = await swapPlan.CommitAsync(token).ConfigureAwait(false);
                            AdoptRuntime(swapPlan.Session!);
                            _timings = updateTiming;
                            _inputMs = inputMs;
                            _openMs = updateTiming is null ? 0 : PreviewTimings.Elapsed(factoryStart);
                        }
                        else await _gpuStream.SwapInputAsync(update.NextInputGeneration, async (swapToken, invalidatePrevious) =>
                        {
                            // 完整重建在渲染循环的执行上下文内完成，不能沿用请求侧 AsyncLocal。
                            using var rebuildTiming = updateTiming is not null && swapPlan.CommitAsync is null ? new PreviewTimings() : null;
                            if (swapPlan.CommitAsync is not null)
                            {
                                oldSessionOrSourceCleanup = await swapPlan.CommitAsync(swapToken).ConfigureAwait(false);
                                invalidatePrevious();
                                _retireOnly = true;
                                AdoptRuntime(swapPlan.Session!);
                            }
                            else
                            {
                                // 重建先移交设备和输出池，再创建会话，创建失败时旧会话也不可恢复。
                                invalidatePrevious();
                                _retireOnly = true;
                                var (rebuilt, oldCleanup) = await swapPlan.RebuildKeepingHardwareAsync!(swapToken).ConfigureAwait(false);
                                oldSessionOrSourceCleanup = oldCleanup;
                                AdoptRuntime(rebuilt);
                            }
                            var previewSession = (IPreviewRenderSession)_session;
                            ValueTask<PreviewRenderFrame> Render(long timeUs, ulong attempt, CancellationToken lifetime) => enableGpuPreviewBenchmark
                                ? previewSession.RenderSyntheticPreviewAsync(target, timeUs, attempt, requestedPixelFormat, lifetime)
                                : previewSession.RenderPreviewAsync(RenderRequest.At(nextSnapshot, timeUs) with
                                {
                                    Target = target,
                                    TransparentBackground = update.TransparentBackground,
                                    Quality = RenderQuality.Standard,
                                    CancellationToken = lifetime,
                                }, lifetime);
                            if (updateTiming is null) return Render;
                            string epoch = _gpuStream.Opened.ProducerEpoch;
                            ReportFactory(epoch, update.NextInputGeneration, inputMs, PreviewTimings.Elapsed(factoryStart), rebuildTiming ?? updateTiming);
                            return MeasureFirstFrame(epoch, update.NextInputGeneration, Render);
                        }, token).ConfigureAwait(false);

                        _id = update.NextSessionId;
                        _sourceHash = update.NextSourceSha256;
                        _sequence = 0;
                        _gpuOpen = _gpuOpen with { InputGeneration = update.NextInputGeneration };
                        _retireOnly = false;
                        progress?.Mark("committed");
                    }
                    catch (ProjectEffectCompilationException failure)
                    {
                        var source = PackageRenderDiagnosticsMapper.EncodeSource(failure.Diagnostics.Select(d => new RenderSourceDiagnostic(
                            d.PackageId, d.Revision, d.InstanceId, d.ExportId, d.Source.Code, d.Source.Message, d.Source.IsError, d.Source.Path, d.Source.Line, d.Source.Column)));
                        throw new WorkerProtocolException("包源码编译失败。", "WorkerPackageCompilationFailed", packageDiagnostics: source);
                    }
                    finally
                    {
                        if (nextRuntimeInput is not null)
                        {
                            if (swapPlan?.DisposeUncommittedAsync is not null)
                                try { await swapPlan.DisposeUncommittedAsync().ConfigureAwait(false); } catch { }
                            nextRuntimeInput.Dispose();
                        }
                        else
                        {
                            if (oldSessionOrSourceCleanup is not null)
                                try { await oldSessionOrSourceCleanup.DisposeAsync().ConfigureAwait(false); } catch { }
                            try { oldRuntimeInput.Dispose(); } catch { }
                        }
                    }

                    var updated = new GpuStreamWorkerUpdated(
                        _gpuOpen.StreamId,
                        _gpuStream.Opened.ProducerEpoch,
                        _gpuStream.Opened.PoolGeneration,
                        _gpuOpen.InputGeneration,
                        Environment.ProcessId);
                    if (reopenOutput)
                    {
                        _continuation = (_gpuOpen.StreamId, _gpuOpen.HostInstanceId,
                            (long)GpuStreamProtocol.CanonicalUInt64(_gpuOpen.InputGeneration));
                        _gpuStream = null;
                        _gpuOpen = null;
                        _drained = null;
                    }
                    return GpuResult(request, GpuStreamWorkerContract.UpdateInputResultKind, updated);
                }
                if (request.Kind == GpuStreamWorkerContract.OpenKind)
                {
                    if (!enableGpuPreview || _gpuStream is not null || _runtimeInput is null ||
                        _session is not IPreviewRenderSession { SupportsPreviewFrames: true } previewSession)
                        throw new WorkerProtocolException("固定 Runtime 会话没有启用连续预览流。", "WorkerGpuStreamUnavailable");
                    var open = GpuStreamWorkerContract.Decode<GpuStreamWorkerOpen>(request.Payload);
                    if (_continuation is { } next && (open.StreamId != next.Stream || open.HostInstanceId != next.Host ||
                        open.InputGeneration != next.Generation.ToString(System.Globalization.CultureInfo.InvariantCulture)))
                        throw GpuStreamProtocol.Invalid();
                    _continuation = null;
                    if (open.Width is < 1 or > 4096 || open.Height is < 1 or > 4096 ||
                        open.MaximumAllocationBytes is 0 or > 64UL * 1024 * 1024 || string.IsNullOrEmpty(open.BrokerPath))
                        throw GpuStreamProtocol.Invalid();
                    PreviewTransportKind? requestedTransport;
                    PreviewPixelFormat requestedPixelFormat;
                    try
                    {
                        requestedTransport = open.Transport is null ? null : PreviewWireConventions.ParseTransport(open.Transport);
                        requestedPixelFormat = open.PixelFormat is null ? PreviewPixelFormat.Bgra8888 : PreviewWireConventions.ParsePixelFormat(open.PixelFormat);
                        if (open.BackendApi is not null &&
                            PreviewWireConventions.NormalizeBackendApi(open.BackendApi) != previewSession.BackendApi)
                        {
                            throw new WorkerProtocolException(
                                $"请求的渲染设备 '{open.BackendApi}' 与固定会话设备 '{previewSession.BackendApi}' 不一致。",
                                "WorkerGpuStreamUnavailable");
                        }
                    }
                    catch (GpuPreviewException error)
                    {
                        throw new WorkerProtocolException(error.Message, error.Code);
                    }

                    PreferredGpuDevice? preferredDevice = open.PreferredGpuDevice is { } preferred
                        ? new PreferredGpuDevice(preferred.VendorId, preferred.DeviceId, preferred.DrmRenderMajor,
                            preferred.DrmRenderMinor, preferred.DeviceLuidHex, preferred.MetalRegistryId)
                        : null;

                    RenderTarget target = new() { PixelWidth = open.Width, PixelHeight = open.Height };
                    PreviewPoolInfo pool = await previewSession.InitializePreviewOutputAsync(
                        target,
                        open.MaximumAllocationBytes,
                        new PreviewOutputOptions(requestedTransport, requestedPixelFormat, open.StrideBytes, preferredDevice, open.ShmToken),
                        token).ConfigureAwait(false);
                    GpuStreamSession.ValidateOpen(open, pool);
                    ProjectSnapshot snapshot = _snapshot!;
                    IGpuStreamChannel channel = pool.TransportKind == PreviewTransportKind.Shm
                        ? new LocalStreamPreviewChannel(open.BrokerPath)
                        : new GpuNativeChannel(open.BrokerPath);
                    try
                    {
                        ValueTask<PreviewRenderFrame> Render(long timeUs, ulong attempt, CancellationToken lifetime) => enableGpuPreviewBenchmark
                            ? previewSession.RenderSyntheticPreviewAsync(target, timeUs, attempt, requestedPixelFormat, lifetime)
                            : previewSession.RenderPreviewAsync(RenderRequest.At(snapshot, timeUs) with
                            {
                                Target = target, TransparentBackground = open.TransparentBackground,
                                Quality = RenderQuality.Standard, CancellationToken = lifetime,
                            }, lifetime);
                        _gpuStream = new(open, pool, channel, _timings is null ? Render :
                            MeasureFirstFrame(GpuStreamProtocol.Decimal(pool.ProducerEpoch), open.InputGeneration, Render), enableGpuPreviewBenchmark);
                    }
                    catch { channel.Dispose(); throw; }
                    _gpuOpen = open;
                    if (_timings is { } t)
                        ReportFactory(_gpuStream.Opened.ProducerEpoch, open.InputGeneration, _inputMs, _openMs, t);
                    return GpuResult(request, GpuStreamWorkerContract.OpenResultKind, _gpuStream.Opened with
                    { WarmupBinding = pool.BackendApi == PreviewWireConventions.ApiVulkan ? gpuPreparation?.BindingProof() : null });
                }
                if (_gpuStream is null || _gpuOpen is null) throw GpuStreamProtocol.Invalid();
                if (request.Kind == GpuStreamWorkerContract.ReadKind)
                {
                    var read = GpuStreamWorkerContract.Decode<GpuStreamWorkerRead>(request.Payload);
                    ValidateGpuIdentity(read.StreamId, read.ProducerEpoch, read.InputGeneration);
                    return GpuResult(request, GpuStreamWorkerContract.ReadResultKind, _gpuStream.ReadState());
                }
                var close = GpuStreamWorkerContract.Decode<GpuStreamWorkerClose>(request.Payload);
                ValidateGpuIdentity(close.StreamId, close.ProducerEpoch, close.InputGeneration);
                bool drained = await _gpuStream.StopAsync(token).ConfigureAwait(false);
                _drained = drained && !_retireOnly ? _gpuOpen : null;
                return GpuResult(request, GpuStreamWorkerContract.CloseResultKind,
                    new GpuStreamWorkerClosed(close.StreamId, close.ProducerEpoch, drained));
            }
            if (request.Kind == PackageRenderWorkerContract.RenderKind)
            {
                if (_gpuStream is not null) throw new WorkerProtocolException("GPU 流持有固定 Runtime 会话。", "WorkerGpuStreamAlreadyOpen");
                StaticWorkerFrameRequest input = PackageRenderWorkerContract.DecodeFrame(request.Payload);
                ValidateMetadata(request, input.SessionId, input.SourceSha256, input.Sequence);
                ValidateOwned(input.SessionId, input.SourceSha256, input.Sequence);
                if (request.FrameTransparentBackground != input.TransparentBackground || request.FrameQuality != input.Quality)
                    throw new WorkerProtocolException("包帧透明模式或质量与固定封包不匹配。", "WorkerPackageProtocolInvalid");
                _sequence = input.Sequence;
                using RenderFrame frame = await _session!.RenderAsync(RenderRequest.At(_snapshot!, input.TimeUs) with
                {
                    Target = new() { PixelWidth = input.Width, PixelHeight = input.Height },
                    TransparentBackground = input.TransparentBackground, Quality = (RenderQuality)input.Quality, CancellationToken = token,
                    Inspect = input.Inspect,
                }, token).ConfigureAwait(false);
                token.ThrowIfCancellationRequested();
                WorkerPackageDiagnosticsDto packageDiagnostics = PackageRenderDiagnosticsMapper.EncodeFrame(frame);
                WorkerDiagnosticsSnapshotDto diagnostics = StaticRenderSession.EncodeDiagnostics(frame.DiagnosticSnapshot);
                if (diagnostics.HasError) throw new WorkerProtocolException("实际 Runtime Error 诊断禁止像素发布。", "WorkerRuntimeDiagnosticError", diagnostics, packageDiagnostics);
                if (frame.Format != PixelFormat.Bgra8888Premultiplied) throw new WorkerProtocolException("包 Runtime 像素格式不符合合同。", "WorkerPackageProtocolInvalid");
                byte[] pixels = frame.PixelMemory.ToArray();
                WorkerMessage result = new(PackageRenderWorkerContract.FrameResultKind, request.RequestId, request.InputSha256, pixels,
                    outputSha256: WorkerProtocol.ComputeSha256(pixels), frameWidth: frame.Width, frameHeight: frame.Height,
                    frameStride: frame.Stride, frameTimeUs: frame.TimeUs, frameFormat: StaticRenderWorkerContract.RequiredPixelFormat,
                    sessionId: _id.ToString("N"), sourceSha256: _sourceHash, frameSequence: input.Sequence,
                    frameTransparentBackground: input.TransparentBackground, diagnostics: diagnostics, frameQuality: input.Quality, packageDiagnostics: packageDiagnostics,
                    frameInspection: StaticRenderSession.EncodeInspection(input, frame, _openMs));
                PackageRenderWorkerContract.ValidateFrameResult(input, result);
                return result;
            }
            if (request.Kind == PackageRenderWorkerContract.CloseKind)
            {
                var input = PackageRenderWorkerContract.DecodeClose(request.Payload);
                ValidateMetadata(request, input.SessionId, input.SourceSha256, input.Sequence);
                ValidateOwned(input.SessionId, input.SourceSha256, input.Sequence);
                if (_gpuStream is not null) await _gpuStream.DisposeAsync().ConfigureAwait(false);
                _gpuStream = null; _gpuOpen = null;
                IRenderFrameSession session = _session!; _session = null; _snapshot = null;
                var compilation = _allowContinuation && _drained is not null ? _runtimeInput?.CapturePreviewCompilation() : null;
                var basis = _allowContinuation && _drained is { TransparentBackground: false } ? _runtimeInput?.CapturePreviewBasis() : null;
                try { await session.DisposeAsync().ConfigureAwait(false); } finally { _runtimeInput?.Dispose(); _runtimeInput = null; }
                if (_drained is { } prior && long.TryParse(prior.InputGeneration, System.Globalization.CultureInfo.InvariantCulture, out long generation)
                    && generation is > 0 and < long.MaxValue)
                {
                    _continuation = (prior.StreamId, prior.HostInstanceId, generation + 1);
                    _basis = basis;
                    _priorCompilation = compilation;
                }
                _drained = null;
                return SessionResult(request);
            }
            throw new WorkerProtocolException("包 Worker 收到未知会话操作。", "WorkerPackageProtocolInvalid");
        }
        finally { _gate.Release(); }
    }

    private static void ReportFactory(string epoch, string generation, double inputMs, double factoryMs, PreviewTimings t)
        => Console.Error.WriteLine(FormattableString.Invariant($"PREVIEW_RUNTIME {epoch}:{generation} {inputMs:F3} {factoryMs:F3} {t.Compile:F3} {t.Resources:F3} {t.Timeline:F3} {t.Subscriptions:F3} {t.Load:F3} {t.Indexes:F3} {t.Declare:F3} {t.Particles:F3}"));

    private static Func<long, ulong, CancellationToken, ValueTask<PreviewRenderFrame>> MeasureFirstFrame(
        string epoch, string generation, Func<long, ulong, CancellationToken, ValueTask<PreviewRenderFrame>> render)
    {
        bool measured = false;
        return async (timeUs, attempt, lifetime) =>
        {
            if (measured) return await render(timeUs, attempt, lifetime).ConfigureAwait(false);
            using var first = new PreviewTimings();
            var frame = await render(timeUs, attempt, lifetime).ConfigureAwait(false);
            measured = true;
            Console.Error.WriteLine(FormattableString.Invariant($"PREVIEW_RUNTIME {epoch}:{generation} {first.Prepare:F3} {first.Layout:F3} {first.Evaluate:F3} {first.Draw:F3}"));
            return frame;
        };
    }

    public async ValueTask DisposeAsync()
    {
        await _gate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (_gpuStream is not null) await _gpuStream.DisposeAsync().ConfigureAwait(false);
            _gpuStream = null; _gpuOpen = null;
            IRenderFrameSession? session = _session; _session = null; _snapshot = null;
            try { if (session is not null) await session.DisposeAsync().ConfigureAwait(false); }
            finally
            {
                _runtimeInput?.Dispose();
                _runtimeInput = null;
                _sharedPreviewVideos?.Dispose();
                _packageCache?.Clear();
                _priorCompilation = null;
                _basis = null;
            }
        }
        finally { _gate.Release(); }
    }

    private void ValidateGpuIdentity(string stream, string producer, string input)
    {
        if (stream != _gpuOpen!.StreamId || input != _gpuOpen.InputGeneration || producer != _gpuStream!.Opened.ProducerEpoch)
            throw GpuStreamProtocol.Invalid();
    }
    private static WorkerMessage GpuResult<T>(WorkerMessage request, string kind, T value)
    {
        byte[] payload = GpuStreamWorkerContract.Encode(value);
        return new(kind, request.RequestId, request.InputSha256, payload, outputSha256: WorkerProtocol.ComputeSha256(payload),
            sessionId: request.SessionId, sourceSha256: request.SourceSha256, frameSequence: request.FrameSequence);
    }

    private void ValidateOwned(Guid id, string hash, long sequence)
    {
        if (_session is null || _id != id || _sourceHash != hash) throw new WorkerProtocolException("包请求不属于本进程固定会话。", "WorkerPackageSessionConflict");
        if (sequence <= _sequence) throw new WorkerProtocolException("包会话请求序号已过期。", "WorkerPackageRequestOutOfOrder");
    }
    private static void ValidateMetadata(WorkerMessage message, Guid id, string hash, long sequence)
    {
        if (message.SessionId != id.ToString("N") || message.SourceSha256 != hash || message.FrameSequence != sequence)
            throw new WorkerProtocolException("包会话消息字段与受哈希保护的封包不匹配。", "WorkerPackageProtocolInvalid");
    }
    private static WorkerMessage SessionResult(WorkerMessage request) => new(PackageRenderWorkerContract.SessionResultKind, request.RequestId,
        request.InputSha256, sessionId: request.SessionId, sourceSha256: request.SourceSha256, frameSequence: request.FrameSequence);
}
