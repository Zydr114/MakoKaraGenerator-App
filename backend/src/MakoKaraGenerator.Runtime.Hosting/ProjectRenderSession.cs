using System.Collections.Immutable;
using System.Diagnostics;
using System.Threading.Channels;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;

namespace MakoKaraGenerator.Runtime.Hosting;

internal sealed record RenderLane(SkiaRenderPipeline Renderer, SceneImageEffectResources? Resources,
    IReadOnlyList<CompiledPackageGraphExports> Natives, IReadOnlyList<SkiaGraphSurface> Inputs,
    ImageSurfaceBudgetSession? Budget, IDisposable? FixedImages, ISkiaRenderDevice? Device,
    SceneSvgEffectResources? SvgResources = null, IReadOnlyList<PackageSvgResources>? SvgOwners = null,
    RuntimeGpuPreparation? DeviceOwner = null, IEvaluatedFrameSource? Source = null);

internal sealed class ProjectRenderSession(ProjectSnapshot snapshot, IReadOnlyList<RenderLane> lanes, IEvaluatedFrameSource? source,
    IDisposable? sharedVideo, bool enableGpuPreviewBenchmark, bool enablePreviewStream,
    PreviewPortSessionManager? borrowedPreviewPorts = null,
    SkiaSceneGeometry.LayoutCache? sourceLayouts = null,
    CompiledProjectEffects? compiledEffects = null,
    ReadOnlyMemory<byte>[]? fonts = null,
    string? backgroundGrantKey = null,
    bool graphPixelChecks = true)
    : IPreviewRenderSession, ISceneMeasurementSession, IConcurrentRenderFrameSession, IRenderSessionDiagnostics
{
    internal ProjectRenderSession(ProjectSnapshot snapshot, SkiaRenderPipeline renderer, IEvaluatedFrameSource? source,
        SceneImageEffectResources? resources, IReadOnlyList<CompiledPackageGraphExports> natives, IReadOnlyList<SkiaGraphSurface> inputs,
        ImageSurfaceBudgetSession? budget, IDisposable? fixedImages)
        : this(snapshot, [new(renderer, resources, natives, inputs, budget, fixedImages, null)], source, null, false, false) { }

    private ProjectSnapshot _snapshot = snapshot;
    private IEvaluatedFrameSource? _source = source;
    private readonly Channel<RenderLane> _lanes = CreateLanePool(lanes);
    private readonly SemaphoreSlim _prepareGate = new(1, 1);
    private readonly string _telemetrySession = Guid.NewGuid().ToString("N");
    private PreviewPortSessionManager? _previewPorts = borrowedPreviewPorts
        ?? (enablePreviewStream && lanes[0].Device is { } previewDevice ? new PreviewPortSessionManager(previewDevice) : null);
    private readonly SkiaSceneGeometry.LayoutCache _sourceLayouts = sourceLayouts ?? new();
    private readonly CompiledProjectEffects? _compiledEffects = compiledEffects;
    private readonly ReadOnlyMemory<byte>[] _fonts = fonts ?? [];
    private readonly string? _backgroundGrantKey = backgroundGrantKey;
    private readonly bool _graphPixelChecks = graphPixelChecks;
    private bool _transferredPreviewOwnership;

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

    public bool SupportsPreviewFrames => !_disposed && !_transferredPreviewOwnership && _previewPorts is { IsHealthy: true };
    public string BackendApi => lanes[0].Device?.Info.Backend ?? PreviewWireConventions.ApiCpu;
    internal ProjectSnapshot CurrentSnapshot => Volatile.Read(ref _snapshot);
    internal bool GraphPixelChecks => _graphPixelChecks;
    internal string? BackgroundGrantKey => _backgroundGrantKey;
    internal SkiaSceneGeometry.LayoutCache SourceLayouts => _sourceLayouts;

    /// <summary>检查是否可在保留整套 GPU/Skia/背景/3 槽池的前提下原地热替换快照（仅重建脚本求值器）。</summary>
    internal bool CanFastHotSwap(ProjectSnapshot nextSnapshot, string? nextBackgroundGrantKey, bool nextGraphPixelChecks)
    {
        if (_disposed || _transferredPreviewOwnership || _previewPorts is not { IsHealthy: true } || lanes.Count != 1)
            return false;
        if (nextGraphPixelChecks != _graphPixelChecks)
            return false;
        if (!string.Equals(_backgroundGrantKey, nextBackgroundGrantKey, StringComparison.Ordinal))
            return false;
        ProjectSnapshot current = Volatile.Read(ref _snapshot);
        if (current.Composition.CanvasWidth != nextSnapshot.Composition.CanvasWidth
            || current.Composition.CanvasHeight != nextSnapshot.Composition.CanvasHeight)
            return false;
        if (!SamePackageClosure(current, nextSnapshot))
            return false;
        // 若此前无包图/材质预算，而新快照现在需要包效果，则走完整热换（仍保留 3 槽池与设备）。
        bool hadEffects = ProjectRuntimeEffectInputs.Fingerprint(current) is not null;
        bool hasEffects = ProjectRuntimeEffectInputs.Fingerprint(nextSnapshot) is not null;
        if (!hadEffects && hasEffects)
            return false;
        return true;
    }

    private static bool SamePackageClosure(ProjectSnapshot a, ProjectSnapshot b)
    {
        var pa = a.Effects.Packages;
        var pb = b.Effects.Packages;
        if (pa.Length != pb.Length) return false;
        for (int i = 0; i < pa.Length; i++)
        {
            if (!string.Equals(pa[i].PackageId, pb[i].PackageId, StringComparison.Ordinal)
                || !string.Equals(pa[i].Revision, pb[i].Revision, StringComparison.Ordinal))
                return false;
        }
        return true;
    }

    /// <summary>构建原地热替换所需的轻量求值器（可在不阻塞渲染循环的线程上预先完成）。</summary>
    internal async Task<IEvaluatedFrameSource?> PrepareFastHotSwapSourceAsync(
        ProjectSnapshot nextSnapshot,
        IScriptCompilationService compiler,
        ProjectMediaFeatureBinding? mediaBinding,
        CancellationToken token)
    {
        bool hasEffects = ProjectRuntimeEffectInputs.Fingerprint(nextSnapshot) is not null;
        if (!hasEffects) return null;
        CompiledProjectEffects? compiled = _compiledEffects;
        if (compiled is null)
        {
            compiled = await CompiledProjectEffects.CompileAsync(nextSnapshot, compiler, new PackageImageValidator(), new PackageShaderValidator(),
                new PackageImageGraphValidator(), new PackageMaterialValidator(), new PackageSvgValidator(), token).ConfigureAwait(false);
            if (!compiled.Succeeded) throw new ProjectEffectCompilationException(compiled);
        }
        else
        {
            // 若脚本实例或绑定变了，重新走 CompiledProjectEffects.CompileAsync（命中内存包缓存，毫秒级）。
            compiled = await CompiledProjectEffects.CompileAsync(nextSnapshot, compiler, new PackageImageValidator(), new PackageShaderValidator(),
                new PackageImageGraphValidator(), new PackageMaterialValidator(), new PackageSvgValidator(), token).ConfigureAwait(false);
            if (!compiled.Succeeded) throw new ProjectEffectCompilationException(compiled);
        }
        object geometryGate = lanes[0].Device!.SynchronizationRoot;
        SkiaTextLayoutEngine? LayoutEngine() => _fonts.Length == 0 ? null : new SkiaTextLayoutEngine(_fonts);
        SkiaSceneGeometry Geometry() => new(LayoutEngine(), _fonts.Length != 0, _sourceLayouts, geometryGate);
        return await compiled.CreateFactory(Geometry, mediaBinding).CreateAsync(nextSnapshot, token).ConfigureAwait(false);
    }

    /// <summary>在静止点原子提交原地热替换后的快照与求值器，返回需异步释放的旧求值器。</summary>
    internal async ValueTask<IEvaluatedFrameSource?> CommitFastHotSwapAsync(
        ProjectSnapshot nextSnapshot,
        IEvaluatedFrameSource? nextSource,
        CancellationToken token)
    {
        await _prepareGate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed || _transferredPreviewOwnership, this);
            IEvaluatedFrameSource? previous = _source;
            Volatile.Write(ref _snapshot, nextSnapshot);
            _source = nextSource;
            return previous;
        }
        finally { _prepareGate.Release(); }
    }

    /// <summary>从当前预览会话安全移交活跃的 GPU 设备与 3 槽池所有权，供热重建新会话复用。</summary>
    internal async ValueTask<(ISkiaRenderDevice Device, PreviewPortSessionManager PreviewPorts, SkiaSceneGeometry.LayoutCache Layouts, RuntimeGpuPreparation? DeviceOwner)>
        DetachPreviewHardwareAsync(CancellationToken token)
    {
        await _prepareGate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed || _transferredPreviewOwnership, this);
            if (lanes.Count != 1 || lanes[0].Device is not { } device || _previewPorts is not { IsHealthy: true } ports)
                throw new InvalidOperationException("当前预览会话没有可移交的活跃设备或预览池。");
            _transferredPreviewOwnership = true;
            _previewPorts = null;
            return (device, ports, _sourceLayouts, lanes[0].DeviceOwner);
        }
        finally { _prepareGate.Release(); }
    }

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
            if (!ReferenceEquals(request.Project, Volatile.Read(ref _snapshot)))
                throw new PreparedFrameException("RenderSessionInputsMismatch", "像素会话不属于当前快照。");
            var lane = acquired = await _lanes.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
            var target = request.ResolveTarget();
            scope = PerformanceTelemetry.BeginFrame(_telemetrySession, lane.Device?.Info.Backend == "vulkan" ? "gpu" : "cpu",
                Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight, capture: request.Inspect);
            var activeSource = lane.Source ?? _source;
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
            ProjectSnapshot currentSnapshot = Volatile.Read(ref _snapshot);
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
                        try { frame.AttachInspection(RenderFrameInspection.Build(currentSnapshot, prepared, effects, scope.Capture(), sessionOpenMs: null)); }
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
            if (!ReferenceEquals(request.Project, Volatile.Read(ref _snapshot)))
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
            var activeSource = lane.Source ?? _source;
            ProjectSnapshot currentSnapshot = Volatile.Read(ref _snapshot);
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
                        try { frame.AttachInspection(RenderFrameInspection.Build(currentSnapshot, prepared, effects, scope.Capture(), sessionOpenMs: null)); }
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
            if (!ReferenceEquals(request.Project, Volatile.Read(ref _snapshot)))
                throw new PreparedFrameException("RenderSessionInputsMismatch", "预览会话不属于当前快照。");
            var target = request.ResolveTarget();
            IPreviewPort port = _previewPorts.RequireCurrentPort(target);
            using var frameScope = PerformanceTelemetry.BeginFrame(_telemetrySession,
                lanes[0].Device?.Info.Backend == "vulkan" ? "gpu" : "cpu", Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight);
            try
            {
                long prepareStart = Stopwatch.GetTimestamp();
                PreparedRenderFrame? prepared;
                var activeSource = _source;
                using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                    prepared = activeSource is null ? null : await activeSource.PrepareAsync(request.TimeUs,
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
            if (!ReferenceEquals(request.Project, Volatile.Read(ref _snapshot)))
                throw new PreparedFrameException("SceneMeasurementUnsupported", "测量需要同一固定源会话。");
            var lane = acquired = await _lanes.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
            var target = request.ResolveTarget();
            using var frameScope = PerformanceTelemetry.BeginFrame(_telemetrySession,
                lanes[0].Device?.Info.Backend == "vulkan" ? "gpu" : "cpu", Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight);
            try
            {
                PreparedRenderFrame? prepared;
                var activeSource = _source;
                using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                    prepared = activeSource is null ? null : await activeSource.PrepareAsync(request.TimeUs,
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
            await ReleaseLanesAsync(_source, lanes, sharedVideo, _previewPorts, releaseDevice: !_transferredPreviewOwnership).ConfigureAwait(false);
        }
        finally { _prepareGate.Release(); }
    }

    internal static async ValueTask ReleaseLanesAsync(IEvaluatedFrameSource? source, IReadOnlyList<RenderLane> lanes,
        IDisposable? sharedVideo, IDisposable? previewPorts = null, bool releaseDevice = true)
    {
        List<Exception> failures = [];
        try { if (source is not null) await source.DisposeAsync().ConfigureAwait(false); }
        catch (Exception error) { failures.Add(error); }
        foreach (var lane in lanes)
        {
            try { if (lane.Source is not null) await lane.Source.DisposeAsync().ConfigureAwait(false); }
            catch (Exception error) { failures.Add(error); }
            ReleaseLane(failures, lane.Renderer, lane.Resources, lane.FixedImages, lane.Inputs, lane.Natives,
                lane.Budget, lane.Device, lane.SvgResources, lane.SvgOwners, previewPorts, lane.DeviceOwner, releaseDevice);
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
        IDisposable? previewPorts = null, bool releaseDevice = true)
    {
        List<Exception> failures = [];
        try { if (source is not null) await source.DisposeAsync().ConfigureAwait(false); }
        catch (Exception error) { failures.Add(error); }
        ReleaseLane(failures, renderer, resources, fixedImages, inputs, natives, budget, device, svgResources, svgOwners, previewPorts, releaseDevice: releaseDevice);
        ThrowCleanupFailures(failures);
    }

    private static void ReleaseLane(List<Exception> failures, SkiaRenderPipeline? renderer, SceneImageEffectResources? resources,
        IDisposable? fixedImages, IReadOnlyList<SkiaGraphSurface> inputs, IReadOnlyList<CompiledPackageGraphExports> natives,
        ImageSurfaceBudgetSession? budget, ISkiaRenderDevice? device, SceneSvgEffectResources? svgResources,
        IReadOnlyList<PackageSvgResources>? svgOwners, IDisposable? previewPorts, RuntimeGpuPreparation? deviceOwner = null,
        bool releaseDevice = true)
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
            if (releaseDevice)
            {
                if (deviceOwner is not null && failures.Count == 0) deviceOwner.ReturnDevice(device!);
                else Release(device);
            }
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
