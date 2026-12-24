using System.Collections.Immutable;
using System.Diagnostics;
using System.Threading.Channels;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Runtime.Hosting;

internal sealed record RenderLane(SkiaRenderPipeline Renderer, SceneImageEffectResources? Resources,
    IReadOnlyList<CompiledPackageGraphExports> Natives, IReadOnlyList<SkiaGraphSurface> Inputs,
    ImageSurfaceBudgetSession? Budget, IDisposable? FixedImages, ISkiaRenderDevice? Device,
    SceneSvgEffectResources? SvgResources = null, IReadOnlyList<PackageSvgResources>? SvgOwners = null,
    RuntimeGpuPreparation? DeviceOwner = null, IEvaluatedFrameSource? Source = null);

internal sealed class ProjectRenderSession(ProjectSnapshot snapshot, IReadOnlyList<RenderLane> lanes, IEvaluatedFrameSource? source,
    IDisposable? sharedVideo, bool enableGpuPreviewBenchmark, bool enablePreviewStream)
    : IPreviewRenderSession, ISceneMeasurementSession, IConcurrentRenderFrameSession, IRenderSessionDiagnostics
{
    internal ProjectRenderSession(ProjectSnapshot snapshot, SkiaRenderPipeline renderer, IEvaluatedFrameSource? source,
        SceneImageEffectResources? resources, IReadOnlyList<CompiledPackageGraphExports> natives, IReadOnlyList<SkiaGraphSurface> inputs,
        ImageSurfaceBudgetSession? budget, IDisposable? fixedImages)
        : this(snapshot, [new(renderer, resources, natives, inputs, budget, fixedImages, null)], source, null, false, false) { }

    private readonly Channel<RenderLane> _lanes = CreateLanePool(lanes);
    private readonly SemaphoreSlim _prepareGate = new(1, 1);
    private readonly string _telemetrySession = Guid.NewGuid().ToString("N");
    private readonly PreviewPortSessionManager? _previewPorts =
        enablePreviewStream && lanes[0].Device is { } previewDevice ? new PreviewPortSessionManager(previewDevice) : null;

    private static Channel<RenderLane> CreateLanePool(IReadOnlyList<RenderLane> lanes)
    {
        var pool = Channel.CreateBounded<RenderLane>(lanes.Count);
        foreach (var lane in lanes) pool.Writer.TryWrite(lane);
        return pool;
    }

    /// <inheritdoc/>
    public string? RenderDeviceName => lanes[0].Device?.Info.Device;

    /// <inheritdoc/>
    public int RenderLaneCount => lanes.Count;

    public int MaxConcurrency => lanes.Count;
    private long _telemetrySequence;
    private bool _disposed;

    public bool SupportsPreviewFrames => !_disposed && _previewPorts is { IsHealthy: true };
    public string BackendApi => lanes[0].Device?.Info.Backend ?? PreviewWireConventions.ApiCpu;

    public async ValueTask<PreviewPoolInfo> InitializePreviewOutputAsync(
        RenderTarget target,
        ulong maximumAllocationBytes,
        PreviewOutputOptions? options = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(target);
        await _prepareGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_previewPorts is null || !_previewPorts.IsHealthy)
                throw new GpuPreviewException("GpuPreviewUnavailable", "This session did not enable continuous preview output.");
            return _previewPorts.InitializeOutput(target, maximumAllocationBytes, options);
        }
        finally { _prepareGate.Release(); }
    }

    public ValueTask<RenderFrame> RenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
        => new(Task.Run(async () =>
        {
            var draw = await BeginRenderAsync(request, cancellationToken).ConfigureAwait(false);
            return await draw.ConfigureAwait(false);
        }, cancellationToken));

    public async ValueTask<Task<RenderFrame>> BeginRenderAsync(RenderRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (MaxConcurrency > 1)
            return await BeginParallelRenderAsync(request, cancellationToken).ConfigureAwait(false);

        var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, request.CancellationToken);
        RenderLane? acquired = null;
        PerformanceTelemetry.FrameScope scope = default;
        bool gateHeld = false;
        try
        {
            await _prepareGate.WaitAsync(linked.Token).ConfigureAwait(false);
            gateHeld = true;
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (!ReferenceEquals(request.Project, snapshot))
                throw new PreparedFrameException("RenderSessionInputsMismatch", "像素会话不属于当前快照。");
            var lane = acquired = await _lanes.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
            var target = request.ResolveTarget();
            scope = PerformanceTelemetry.BeginFrame(_telemetrySession, lane.Device?.Info.Backend == "vulkan" ? "gpu" : "cpu",
                Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight, capture: request.Inspect);
            var activeSource = lane.Source ?? source;
            PreparedRenderFrame? prepared;
            using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                prepared = activeSource is null ? null : await activeSource.PrepareAsync(request.TimeUs,
                    request.TransparentBackground ? OutputMode.Transparent : OutputMode.Opaque, target, linked.Token).ConfigureAwait(false);

            ImmutableArray<RenderEffectInstanceInfo> effects = [];
            if (request.Inspect && activeSource is IEvaluatedFrameInspectionSource inspection)
            {
                try { effects = inspection.DescribeEffects(); }
                catch (Exception error) when (error is not OperationCanceledException) { }
            }
            // The draw owns the lane and linked token even if cancellation arrives before it starts.
            var draw = Task.Run(() =>
            {
                try
                {
                    linked.Token.ThrowIfCancellationRequested();
                    var frame = lane.Renderer.Render(request with { PreparedFrame = prepared, CancellationToken = linked.Token });
                    scope.SetOutcome("ok");
                    if (request.Inspect)
                    {
                        try { frame.AttachInspection(RenderFrameInspection.Build(snapshot, prepared, effects, scope.Capture(), sessionOpenMs: null)); }
                        catch (Exception error) when (error is not OperationCanceledException) { }
                        catch { frame.Dispose(); throw; }
                    }
                    return frame;
                }
                catch (OperationCanceledException) { scope.SetOutcome("cancelled"); throw; }
                finally
                {
                    scope.Dispose();
                    linked.Dispose();
                    _lanes.Writer.TryWrite(lane);
                    _prepareGate.Release();
                }
            });
            return draw;
        }
        catch (Exception error)
        {
            if (error is OperationCanceledException) scope.SetOutcome("cancelled");
            scope.Dispose();
            linked.Dispose();
            if (acquired is not null) _lanes.Writer.TryWrite(acquired);
            if (gateHeld) _prepareGate.Release();
            throw;
        }
    }

    private async ValueTask<Task<RenderFrame>> BeginParallelRenderAsync(RenderRequest request, CancellationToken cancellationToken)
    {
        var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, request.CancellationToken);
        RenderLane? acquired = null;
        try
        {
            ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
            if (!ReferenceEquals(request.Project, snapshot))
                throw new PreparedFrameException("RenderSessionInputsMismatch", "像素会话不属于当前快照。");
            try
            {
                acquired = await _lanes.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
            }
            catch (ChannelClosedException)
            {
                throw new ObjectDisposedException(nameof(ProjectRenderSession));
            }
            if (Volatile.Read(ref _disposed))
            {
                _lanes.Writer.TryWrite(acquired);
                acquired = null;
                throw new ObjectDisposedException(nameof(ProjectRenderSession));
            }

            var lane = acquired;
            var target = request.ResolveTarget();
            var activeSource = lane.Source ?? source;
            // 多 lane 导出中每个 lane 拥有独立 FrameEffectHost，PrepareAsync 与 Render 在各自工作线程并行执行。
            return Task.Run(async () =>
            {
                var scope = PerformanceTelemetry.BeginFrame(_telemetrySession, lane.Device?.Info.Backend == "vulkan" ? "gpu" : "cpu",
                    Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight, capture: request.Inspect);
                try
                {
                    linked.Token.ThrowIfCancellationRequested();
                    PreparedRenderFrame? prepared;
                    using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                        prepared = activeSource is null ? null : await activeSource.PrepareAsync(request.TimeUs,
                            request.TransparentBackground ? OutputMode.Transparent : OutputMode.Opaque, target, linked.Token).ConfigureAwait(false);

                    ImmutableArray<RenderEffectInstanceInfo> effects = [];
                    if (request.Inspect && activeSource is IEvaluatedFrameInspectionSource inspection)
                    {
                        try { effects = inspection.DescribeEffects(); }
                        catch (Exception error) when (error is not OperationCanceledException) { }
                    }

                    linked.Token.ThrowIfCancellationRequested();
                    var frame = lane.Renderer.Render(request with { PreparedFrame = prepared, CancellationToken = linked.Token });
                    scope.SetOutcome("ok");
                    if (request.Inspect)
                    {
                        try { frame.AttachInspection(RenderFrameInspection.Build(snapshot, prepared, effects, scope.Capture(), sessionOpenMs: null)); }
                        catch (Exception error) when (error is not OperationCanceledException) { }
                        catch { frame.Dispose(); throw; }
                    }
                    return frame;
                }
                catch (OperationCanceledException) { scope.SetOutcome("cancelled"); throw; }
                finally
                {
                    scope.Dispose();
                    linked.Dispose();
                    _lanes.Writer.TryWrite(lane);
                }
            });
        }
        catch
        {
            linked.Dispose();
            if (acquired is not null) _lanes.Writer.TryWrite(acquired);
            throw;
        }
    }

    public ValueTask<PreviewRenderFrame> RenderPreviewAsync(RenderRequest request, CancellationToken cancellationToken = default)
        => new(Task.Run(() => RenderPreviewCoreAsync(request, cancellationToken), cancellationToken));

    private async Task<PreviewRenderFrame> RenderPreviewCoreAsync(RenderRequest request, CancellationToken token)
    {
        ArgumentNullException.ThrowIfNull(request);
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(token, request.CancellationToken);
        await _prepareGate.WaitAsync(linked.Token).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_previewPorts is null || !_previewPorts.IsHealthy)
                throw new GpuPreviewException("GpuPreviewUnavailable", "This render session did not enable continuous preview output.");
            if (!ReferenceEquals(request.Project, snapshot))
                throw new PreparedFrameException("RenderSessionInputsMismatch", "预览会话不属于当前快照。");
            var target = request.ResolveTarget();
            IPreviewPort port = _previewPorts.RequireCurrentPort(target);
            using var frameScope = PerformanceTelemetry.BeginFrame(_telemetrySession,
                lanes[0].Device?.Info.Backend == "vulkan" ? "gpu" : "cpu", Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight);
            try
            {
                long prepareStart = Stopwatch.GetTimestamp();
                PreparedRenderFrame? prepared;
                using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                    prepared = source is null ? null : await source.PrepareAsync(request.TimeUs,
                        request.TransparentBackground ? OutputMode.Transparent : OutputMode.Opaque, target, linked.Token).ConfigureAwait(false);
                var timing = PreviewTimings.Current;
                if (timing != null) timing.Prepare = PreviewTimings.Elapsed(prepareStart);
                long drawStart = PreviewTimings.Start(timing);
                PreviewRenderFrame frame = lanes[0].Renderer.RenderToPreview(
                    request with { PreparedFrame = prepared, CancellationToken = linked.Token },
                    port,
                    prepareStart);
                if (timing != null) timing.Draw = PreviewTimings.Elapsed(drawStart);
                frameScope.SetOutcome("ok");
                return frame;
            }
            catch (OperationCanceledException) { frameScope.SetOutcome("cancelled"); throw; }
        }
        finally { _prepareGate.Release(); }
    }

    public ValueTask<PreviewRenderFrame> RenderSyntheticPreviewAsync(
        RenderTarget target,
        long timeUs,
        ulong sequence,
        PreviewPixelFormat? pixelFormat = null,
        CancellationToken cancellationToken = default)
        => new(Task.Run(async () =>
        {
            ArgumentNullException.ThrowIfNull(target);
            await _prepareGate.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                ObjectDisposedException.ThrowIf(_disposed, this);
                if (!enableGpuPreviewBenchmark)
                    throw new GpuPreviewException("GpuPreviewSyntheticDisabled", "Synthetic preview output requires the explicit benchmark launch flag.");
                if (_previewPorts is null || !_previewPorts.IsHealthy)
                    throw new GpuPreviewException("GpuPreviewUnavailable", "This render session did not enable continuous preview output.");
                cancellationToken.ThrowIfCancellationRequested();
                IPreviewPort port = _previewPorts.RequireCurrentPort(target);
                _ = sequence;
                return lanes[0].Renderer.RenderSyntheticToPreview(target, timeUs, port, pixelFormat);
            }
            finally { _prepareGate.Release(); }
        }, cancellationToken));

    public async ValueTask<MeasuredRenderFrame> MeasureAsync(RenderRequest request, bool layoutReference,
        string? editingLineId = null, string? editingCueId = null, CancellationToken cancellationToken = default)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, request.CancellationToken);
        await _prepareGate.WaitAsync(linked.Token).ConfigureAwait(false);
        RenderLane? acquired = null;
        try
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (!ReferenceEquals(request.Project, snapshot))
                throw new PreparedFrameException("SceneMeasurementUnsupported", "测量需要同一固定源会话。");
            var lane = acquired = await _lanes.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
            var target = request.ResolveTarget();
            using var frameScope = PerformanceTelemetry.BeginFrame(_telemetrySession,
                lanes[0].Device?.Info.Backend == "vulkan" ? "gpu" : "cpu", Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight);
            try
            {
                PreparedRenderFrame? prepared;
                using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                    prepared = source is null ? null : await source.PrepareAsync(request.TimeUs,
                        request.TransparentBackground ? OutputMode.Transparent : OutputMode.Opaque, target, linked.Token).ConfigureAwait(false);
                MeasuredRenderFrame measured = await Task.Run(() => lane.Renderer.MeasureAndRender(request with { PreparedFrame = prepared, CancellationToken = linked.Token },
                    layoutReference, editingLineId, editingCueId), linked.Token).ConfigureAwait(false);
                frameScope.SetOutcome("ok");
                return measured;
            }
            catch (OperationCanceledException) { frameScope.SetOutcome("cancelled"); throw; }
        }
        finally
        {
            if (acquired is not null) _lanes.Writer.TryWrite(acquired);
            _prepareGate.Release();
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _prepareGate.WaitAsync().ConfigureAwait(false);
        try
        {
            if (_disposed) return;
            Volatile.Write(ref _disposed, true);
            for (int i = 0; i < MaxConcurrency; i++)
                await _lanes.Reader.ReadAsync().ConfigureAwait(false);
            _lanes.Writer.Complete();
            await ReleaseLanesAsync(source, lanes, sharedVideo, _previewPorts).ConfigureAwait(false);
        }
        finally { _prepareGate.Release(); }
    }

    internal static async ValueTask ReleaseLanesAsync(IEvaluatedFrameSource? source, IReadOnlyList<RenderLane> lanes,
        IDisposable? sharedVideo, IDisposable? previewPorts = null)
    {
        List<Exception> failures = [];
        try { if (source is not null) await source.DisposeAsync().ConfigureAwait(false); }
        catch (Exception error) { failures.Add(error); }
        foreach (var lane in lanes)
        {
            try { if (lane.Source is not null) await lane.Source.DisposeAsync().ConfigureAwait(false); }
            catch (Exception error) { failures.Add(error); }
            ReleaseLane(failures, lane.Renderer, lane.Resources, lane.FixedImages, lane.Inputs, lane.Natives,
                lane.Budget, lane.Device, lane.SvgResources, lane.SvgOwners, previewPorts, lane.DeviceOwner);
            previewPorts = null;
        }
        try { sharedVideo?.Dispose(); }
        catch (Exception error) { failures.Add(error); }
        ThrowCleanupFailures(failures);
    }

    internal static async ValueTask ReleaseAsync(IEvaluatedFrameSource? source, SkiaRenderPipeline? renderer,
        SceneImageEffectResources? resources, IDisposable? fixedImages, IReadOnlyList<SkiaGraphSurface> inputs,
        IReadOnlyList<CompiledPackageGraphExports> natives, ImageSurfaceBudgetSession? budget, ISkiaRenderDevice? device = null,
        SceneSvgEffectResources? svgResources = null, IReadOnlyList<PackageSvgResources>? svgOwners = null,
        IDisposable? previewPorts = null)
    {
        List<Exception> failures = [];
        try { if (source is not null) await source.DisposeAsync().ConfigureAwait(false); }
        catch (Exception error) { failures.Add(error); }
        ReleaseLane(failures, renderer, resources, fixedImages, inputs, natives, budget, device, svgResources, svgOwners, previewPorts);
        ThrowCleanupFailures(failures);
    }

    private static void ReleaseLane(List<Exception> failures, SkiaRenderPipeline? renderer, SceneImageEffectResources? resources,
        IDisposable? fixedImages, IReadOnlyList<SkiaGraphSurface> inputs, IReadOnlyList<CompiledPackageGraphExports> natives,
        ImageSurfaceBudgetSession? budget, ISkiaRenderDevice? device, SceneSvgEffectResources? svgResources,
        IReadOnlyList<PackageSvgResources>? svgOwners, IDisposable? previewPorts, RuntimeGpuPreparation? deviceOwner = null)
    {
        // External lease delivery/completion can run outside the session gate.
        // Every synchronous shared-device owner is retired under its same gate.
        lock (device?.SynchronizationRoot ?? new object())
        {
            Release(previewPorts);
            Release(renderer); Release(svgResources);
            if (svgOwners is not null) foreach (var svg in svgOwners.Reverse()) Release(svg);
            Release(resources); Release(fixedImages);
            foreach (var input in inputs) Release(input);
            foreach (var native in natives) Release(native);
            Release(budget);
            if (deviceOwner is not null && failures.Count == 0) deviceOwner.ReturnDevice(device!);
            else Release(device);
        }
        void Release(IDisposable? value)
        {
            try { value?.Dispose(); }
            catch (Exception error) { failures.Add(error); }
        }
    }

    private static void ThrowCleanupFailures(List<Exception> failures)
    {
        if (failures.Count == 0) return;
        failures[0].Data["RuntimeCleanupFailures"] = failures.ToArray();
        System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(failures[0]).Throw();
    }
}
