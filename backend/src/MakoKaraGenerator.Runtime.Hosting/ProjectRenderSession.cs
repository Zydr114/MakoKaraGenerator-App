using System.Buffers;
using System.Collections.Immutable;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Channels;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Projection;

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
    ReadOnlyMemory<byte>[]? fonts = null,
    string? backgroundGrantKey = null,
    bool graphPixelChecks = true,
    IReadOnlyList<IEvaluatedFrameSource>? prepareSources = null,
    int? maxConcurrencyOverride = null,
    Func<long, CancellationToken, Task>? prepareHookForTests = null)
    : IPreviewRenderSession, ISceneMeasurementSession, IConcurrentRenderFrameSession, IRenderSessionDiagnostics, IFastPixelFormatSupport, IGpuZeroCopyExportRenderSession
{
    internal ProjectRenderSession(ProjectSnapshot snapshot, SkiaRenderPipeline renderer, IEvaluatedFrameSource? source,
        SceneImageEffectResources? resources, IReadOnlyList<CompiledPackageGraphExports> natives, IReadOnlyList<SkiaGraphSurface> inputs,
        ImageSurfaceBudgetSession? budget, IDisposable? fixedImages)
        : this(snapshot, [new(renderer, resources, natives, inputs, budget, fixedImages, null)], source, null, false, false) { }

    private ProjectSnapshot _snapshot = snapshot;
    private IEvaluatedFrameSource? _source = source;
    private readonly Channel<RenderLane> _lanes = CreateLanePool(lanes);
    private readonly Channel<IEvaluatedFrameSource>? _prepareSources = prepareSources is { Count: > 0 } ? CreatePrepareSourcePool(prepareSources) : null;
    private readonly IReadOnlyList<IEvaluatedFrameSource>? _ownedPrepareSources = prepareSources;
    private readonly int _maxConcurrency = Math.Max(lanes.Count, maxConcurrencyOverride ?? (prepareSources?.Count ?? 1));
    private readonly SemaphoreSlim _prepareGate = new(1, 1);
    private readonly object _staticFrameGate = new();
    private StaticFrameCacheEntry? _lastStaticFrame;
    private readonly string _telemetrySession = Guid.NewGuid().ToString("N");
    private PreviewPortSessionManager? _previewPorts = borrowedPreviewPorts
        ?? (enablePreviewStream && lanes[0].Device is { } previewDevice ? new PreviewPortSessionManager(previewDevice) : null);
    private readonly SkiaSceneGeometry.LayoutCache _sourceLayouts = sourceLayouts ?? new();
    private readonly ReadOnlyMemory<byte>[] _fonts = fonts ?? [];
    private readonly string _fontIdentity = ComputeFontIdentity(fonts ?? []);
    private readonly string _activeEffectClosure = ComputeActiveEffectResourceClosure(snapshot);
    private readonly string? _backgroundGrantKey = backgroundGrantKey;
    private readonly bool _graphPixelChecks = graphPixelChecks;
    private bool _transferredPreviewOwnership;

    private static Channel<RenderLane> CreateLanePool(IReadOnlyList<RenderLane> lanes)
    {
        var pool = Channel.CreateBounded<RenderLane>(lanes.Count);
        foreach (var lane in lanes) pool.Writer.TryWrite(lane);
        return pool;
    }

    private static Channel<IEvaluatedFrameSource> CreatePrepareSourcePool(IReadOnlyList<IEvaluatedFrameSource> sources)
    {
        var pool = Channel.CreateBounded<IEvaluatedFrameSource>(sources.Count);
        foreach (var item in sources) pool.Writer.TryWrite(item);
        return pool;
    }

    private sealed class RefCountedPixelBuffer
    {
        private byte[]? _buffer;
        private int _refCount = 1;

        internal RefCountedPixelBuffer(int length)
        {
            _buffer = ArrayPool<byte>.Shared.Rent(length);
            Length = length;
        }

        internal int Length { get; }
        internal Span<byte> WritableSpan => _buffer.AsSpan(0, Length);
        internal byte[] RawArray => _buffer!;

        internal bool TryAddRef()
        {
            while (true)
            {
                int current = Volatile.Read(ref _refCount);
                if (current <= 0) return false;
                if (Interlocked.CompareExchange(ref _refCount, current + 1, current) == current)
                    return true;
            }
        }

        internal void Release()
        {
            if (Interlocked.Decrement(ref _refCount) == 0)
            {
                byte[]? buffer = Interlocked.Exchange(ref _buffer, null);
                if (buffer is not null)
                    ArrayPool<byte>.Shared.Return(buffer);
            }
        }
    }

    private sealed record StaticFrameCacheEntry(
        string Key,
        int Width,
        int Height,
        PixelFormat Format,
        RefCountedPixelBuffer Pixels,
        int PixelLength,
        ImmutableArray<RenderMaterialDiagnostic> MaterialDiagnostics,
        ImmutableArray<RenderImageEffectDiagnostic> ImageEffectDiagnostics,
        RuntimeDiagnosticSnapshot DiagnosticSnapshot);

    /// <inheritdoc/>
    public string? RenderDeviceName => lanes[0].Device?.Info.Device;

    /// <inheritdoc/>
    public uint? RenderVendorId => lanes[0].Device?.PreviewIdentity.VendorId;

    /// <inheritdoc/>
    public int RenderLaneCount => lanes.Count;

    /// <inheritdoc/>
    public bool SupportsNv12Output => true;

    /// <inheritdoc/>
    public bool SupportsStraightBgraOutput => lanes[0].Device is VulkanSkiaRenderDevice;

    /// <inheritdoc/>
    public bool SupportsGpuZeroCopyExport =>
        !_disposed
        && OperatingSystem.IsLinux()
        && lanes.Count >= 1
        && lanes.All(static lane => lane.Device is VulkanSkiaRenderDevice { SupportsDmaBufExport: true })
        && GpuExportNative.IsAvailable;

    /// <inheritdoc/>
    public ValueTask<IGpuZeroCopyExportChannel?> TryOpenGpuZeroCopyExportAsync(
        GpuZeroCopyExportConfig config,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(config);
        cancellationToken.ThrowIfCancellationRequested();
        if (!SupportsGpuZeroCopyExport)
            return ValueTask.FromResult<IGpuZeroCopyExportChannel?>(null);

        VulkanSkiaRenderDevice[] vkDevices = new VulkanSkiaRenderDevice[lanes.Count];
        for (int i = 0; i < lanes.Count; i++)
        {
            if (lanes[i].Device is not VulkanSkiaRenderDevice vkDevice)
                return ValueTask.FromResult<IGpuZeroCopyExportChannel?>(null);
            vkDevices[i] = vkDevice;
        }

        VulkanGpuZeroCopyEncoder? encoder = VulkanGpuZeroCopyEncoder.TryCreateMulti(vkDevices, config);
        if (encoder is null)
            return ValueTask.FromResult<IGpuZeroCopyExportChannel?>(null);

        return ValueTask.FromResult<IGpuZeroCopyExportChannel?>(new GpuZeroCopyExportChannel(this, lanes, encoder));
    }

    public int MaxConcurrency => _maxConcurrency;
    private long _telemetrySequence;
    private bool _disposed;

    public bool SupportsPreviewFrames => !_disposed && !_transferredPreviewOwnership && _previewPorts is { IsHealthy: true };
    public string BackendApi => lanes[0].Device?.Info.Backend ?? PreviewWireConventions.ApiCpu;
    internal ProjectSnapshot CurrentSnapshot => Volatile.Read(ref _snapshot);
    internal bool GraphPixelChecks => _graphPixelChecks;
    internal string? BackgroundGrantKey => _backgroundGrantKey;
    internal SkiaSceneGeometry.LayoutCache SourceLayouts => _sourceLayouts;
    internal string FontIdentity => _fontIdentity;

    /// <summary>按实际字体内容计算稳定身份，用于判断 LayoutCache 与快路径热更新是否可安全复用。</summary>
    internal static string ComputeFontIdentity(IReadOnlyList<ReadOnlyMemory<byte>> fonts)
    {
        if (fonts.Count == 0) return "no-fonts";
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        Span<byte> lenBytes = stackalloc byte[4];
        System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(lenBytes, fonts.Count);
        hash.AppendData(lenBytes);
        for (int i = 0; i < fonts.Count; i++)
        {
            ReadOnlySpan<byte> fontSpan = fonts[i].Span;
            System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(lenBytes, fontSpan.Length);
            hash.AppendData(lenBytes);
            hash.AppendData(fontSpan);
        }
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    /// <summary>
    /// 按实际启用效果资源闭包（启用实例 + 运行时源材质引用的包集合、包内容身份及表面内存预算）计算兼容性身份。
    /// 当工程包列表不变但启用实例或预算变化时，身份必然改变，避免快路径缺失 native 图片/材质/图程序或沿用旧预算。
    /// </summary>
    internal static string ComputeActiveEffectResourceClosure(ProjectSnapshot snapshot)
    {
        bool hasEffects = ProjectRuntimeEffectInputs.Fingerprint(snapshot) is not null;
        if (!hasEffects)
            return $"none|budget:{snapshot.Effects.Budgets.SurfaceMemoryBytes}";

        var activeKeys = new SortedSet<(string PackageId, string Revision)>(
            Comparer<(string PackageId, string Revision)>.Create(static (a, b) =>
            {
                int cmp = StringComparer.Ordinal.Compare(a.PackageId, b.PackageId);
                return cmp != 0 ? cmp : StringComparer.Ordinal.Compare(a.Revision, b.Revision);
            }));

        foreach (var instance in snapshot.Effects.Instances)
        {
            if (instance.Enabled)
                activeKeys.Add((instance.PackageId, instance.Revision));
        }
        foreach (var reference in SourceMaterialCatalog.CollectForRuntime(
            snapshot.StyleOverride, snapshot.Lyrics, snapshot.LyricPresentation, snapshot.PresetApplications))
        {
            activeKeys.Add((reference.Material.PackageId, reference.Material.Revision));
        }

        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var header = $"effects|budget:{snapshot.Effects.Budgets.SurfaceMemoryBytes}|count:{activeKeys.Count}";
        hash.AppendData(Encoding.UTF8.GetBytes(header));
        foreach (var key in activeKeys)
        {
            hash.AppendData(Encoding.UTF8.GetBytes($"|{key.PackageId}@{key.Revision}"));
            var pkg = snapshot.Effects.Packages.FirstOrDefault(p =>
                string.Equals(p.PackageId, key.PackageId, StringComparison.Ordinal)
                && string.Equals(p.Revision, key.Revision, StringComparison.Ordinal));
            if (pkg is not null)
            {
                hash.AppendData(pkg.Manifest.AsSpan());
                foreach (var file in pkg.Files)
                {
                    hash.AppendData(Encoding.UTF8.GetBytes($"/{file.Role}:{file.Path}:{file.Content.Length}"));
                    // 内容寻址 revision 已隐含文件内容；对非 sha256 revision 额外混入文件字节防止草稿原地篡改。
                    if (!key.Revision.StartsWith("sha256:", StringComparison.Ordinal))
                        hash.AppendData(file.Content.AsSpan());
                }
            }
        }
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    /// <summary>检查是否可在保留整套 GPU/Skia/背景/3 槽池的前提下原地热替换快照（仅重建脚本求值器）。</summary>
    internal bool CanFastHotSwap(
        ProjectSnapshot nextSnapshot,
        string? nextBackgroundGrantKey,
        bool nextGraphPixelChecks,
        string nextFontIdentity)
    {
        if (_disposed || _transferredPreviewOwnership || _previewPorts is not { IsHealthy: true } || lanes.Count != 1)
            return false;
        if (nextGraphPixelChecks != _graphPixelChecks)
            return false;
        if (!string.Equals(_backgroundGrantKey, nextBackgroundGrantKey, StringComparison.Ordinal))
            return false;
        if (!string.Equals(_fontIdentity, nextFontIdentity, StringComparison.Ordinal))
            return false;
        ProjectSnapshot current = Volatile.Read(ref _snapshot);
        if (current.Composition.CanvasWidth != nextSnapshot.Composition.CanvasWidth
            || current.Composition.CanvasHeight != nextSnapshot.Composition.CanvasHeight)
            return false;
        if (!string.Equals(_activeEffectClosure, ComputeActiveEffectResourceClosure(nextSnapshot), StringComparison.Ordinal))
            return false;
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
        var previewTiming = PreviewTimings.Current;
        previewTiming?.Lap();
        CompiledProjectEffects compiled = await CompiledProjectEffects.CompileAsync(
            nextSnapshot,
            compiler,
            new PackageImageValidator(),
            new PackageShaderValidator(),
            new PackageImageGraphValidator(),
            new PackageMaterialValidator(),
            new PackageSvgValidator(),
            token).ConfigureAwait(false);
        if (!compiled.Succeeded) throw new ProjectEffectCompilationException(compiled);
        if (previewTiming is not null) previewTiming.Compile = previewTiming.Lap();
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
            ClearStaticFrameCache();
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

    // 仅在旧消费者、渲染任务和已发布帧均已排空后调用。新管理器分配独立的 producer epoch。
    internal async ValueTask ResetDrainedPreviewOutputAsync(CancellationToken token)
    {
        await _prepareGate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            ObjectDisposedException.ThrowIf(_disposed || _transferredPreviewOwnership, this);
            if (lanes.Count != 1 || lanes[0].Device is not { } device || _previewPorts is not { IsHealthy: true } ports)
                throw new GpuPreviewException("GpuPreviewUnavailable", "No healthy preview output to replace.");
            ports.Dispose();
            _previewPorts = new(device);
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
            ProjectSnapshot currentSnapshot = Volatile.Read(ref _snapshot);
            scope = PerformanceTelemetry.BeginFrame(_telemetrySession, lane.Device?.Info.Backend == "vulkan" ? "gpu" : "cpu",
                Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight, capture: request.Inspect);

            // 无动态脚本/视频背景时的确定性静态帧跳过（0 像素误差）。
            string? staticKey = TryComputeStaticFrameKey(currentSnapshot, request, target, _sourceLayouts, out bool emptyScene);
            if (staticKey is not null && TryCloneCachedStaticFrame(staticKey, target, request.TimeUs) is { } cachedHit)
            {
                scope.SetOutcome("ok");
                scope.Dispose();
                linked.Dispose();
                _lanes.Writer.TryWrite(lane);
                _prepareGate.Release();
                return Task.FromResult(cachedHit);
            }

            var (drawRequest, effects) = await EvaluateFrameAsync(
                pooledSource: null,
                lane,
                request,
                prepareGateHeld: true,
                linked.Token).ConfigureAwait(false);

            // 透明导出空白帧快路径：无歌词/前奏/效果输出时直接返回全零像素，0 GPU 提交、0 ReadPixels。
            if (TryCreateEmptyTransparentFrame(currentSnapshot, request, target, drawRequest.PreparedFrame, emptyScene) is { } emptyFrame)
            {
                scope.SetOutcome("ok");
                scope.Dispose();
                linked.Dispose();
                _lanes.Writer.TryWrite(lane);
                _prepareGate.Release();
                return Task.FromResult(emptyFrame);
            }
            // The draw owns the lane and linked token even if cancellation arrives before it starts.
            var draw = Task.Run(() =>
            {
                try
                {
                    linked.Token.ThrowIfCancellationRequested();
                    var frame = lane.Renderer.Render(drawRequest);
                    if (staticKey is not null) StoreStaticFrameCache(staticKey, frame);
                    scope.SetOutcome("ok");
                    if (request.Inspect)
                    {
                        try { frame.AttachInspection(RenderFrameInspection.Build(currentSnapshot, drawRequest.PreparedFrame, effects, scope.Capture(), sessionOpenMs: null)); }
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
        if (lanes.Count == 1)
            return await BeginSingleDevicePipelineRenderAsync(request, cancellationToken).ConfigureAwait(false);

        var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, request.CancellationToken);
        RenderLane? acquired = null;
        try
        {
            ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
            ProjectSnapshot currentSnapshot = Volatile.Read(ref _snapshot);
            if (!ReferenceEquals(request.Project, currentSnapshot))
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
            // 多 lane 导出中每个 lane 拥有独立 FrameEffectHost，PrepareAsync 与 Render 在各自工作线程并行执行。
            return Task.Run(async () =>
            {
                bool laneReturned = false;
                var scope = PerformanceTelemetry.BeginFrame(_telemetrySession, lane.Device?.Info.Backend == "vulkan" ? "gpu" : "cpu",
                    Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight, capture: request.Inspect);
                try
                {
                    linked.Token.ThrowIfCancellationRequested();
                    string? staticKey = TryComputeStaticFrameKey(currentSnapshot, request, target, _sourceLayouts, out bool emptyScene);
                    if (staticKey is not null && TryCloneCachedStaticFrame(staticKey, target, request.TimeUs) is { } cachedHit)
                    {
                        scope.SetOutcome("ok");
                        return cachedHit;
                    }

                    var (drawRequest, effects) = await EvaluateFrameAsync(
                        pooledSource: null,
                        lane,
                        request,
                        prepareGateHeld: false,
                        linked.Token).ConfigureAwait(false);

                    if (TryCreateEmptyTransparentFrame(currentSnapshot, request, target, drawRequest.PreparedFrame, emptyScene) is { } emptyFrame)
                    {
                        scope.SetOutcome("ok");
                        return emptyFrame;
                    }

                    linked.Token.ThrowIfCancellationRequested();
                    var frame = staticKey is not null ? lane.Renderer.Render(drawRequest)
                        : lane.Renderer.RenderExport(drawRequest, () =>
                        {
                            laneReturned = true;
                            _lanes.Writer.TryWrite(lane);
                        });
                    if (staticKey is not null) StoreStaticFrameCache(staticKey, frame);
                    scope.SetOutcome("ok");
                    if (request.Inspect)
                    {
                        try { frame.AttachInspection(RenderFrameInspection.Build(currentSnapshot, drawRequest.PreparedFrame, effects, scope.Capture(), sessionOpenMs: null)); }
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
                    if (!laneReturned) _lanes.Writer.TryWrite(lane);
                }
            }, CancellationToken.None);
        }
        catch
        {
            linked.Dispose();
            if (acquired is not null) _lanes.Writer.TryWrite(acquired);
            throw;
        }
    }

    /// <summary>单共享 VkDevice + 多核并行 CPU PrepareAsync 流水线：准备阶段多核并发，GPU 渲染单设备零争抢。</summary>
    private async ValueTask<Task<RenderFrame>> BeginSingleDevicePipelineRenderAsync(RenderRequest request, CancellationToken cancellationToken)
    {
        var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, request.CancellationToken);
        IEvaluatedFrameSource? acquiredPrepSource = null;
        try
        {
            ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
            ProjectSnapshot currentSnapshot = Volatile.Read(ref _snapshot);
            if (!ReferenceEquals(request.Project, currentSnapshot))
                throw new PreparedFrameException("RenderSessionInputsMismatch", "像素会话不属于当前快照。");

            acquiredPrepSource = await AcquirePooledPrepareSourceAsync(linked.Token).ConfigureAwait(false);

            var target = request.ResolveTarget();
            return Task.Run(async () =>
            {
                var scope = PerformanceTelemetry.BeginFrame(_telemetrySession, lanes[0].Device?.Info.Backend == "vulkan" ? "gpu" : "cpu",
                    Interlocked.Increment(ref _telemetrySequence), target.PixelWidth, target.PixelHeight, capture: request.Inspect);
                RenderLane? acquiredLane = null;
                try
                {
                    linked.Token.ThrowIfCancellationRequested();
                    string? staticKey = TryComputeStaticFrameKey(currentSnapshot, request, target, _sourceLayouts, out bool emptyScene);
                    if (staticKey is not null && TryCloneCachedStaticFrame(staticKey, target, request.TimeUs) is { } cachedHit)
                    {
                        scope.SetOutcome("ok");
                        return cachedHit;
                    }

                    RenderRequest drawRequest;
                    ImmutableArray<RenderEffectInstanceInfo> effects = [];
                    try
                    {
                        (drawRequest, effects) = await EvaluateFrameAsync(
                            acquiredPrepSource,
                            lanes[0],
                            request,
                            prepareGateHeld: false,
                            linked.Token).ConfigureAwait(false);
                    }
                    finally
                    {
                        ReleasePooledPrepareSource(ref acquiredPrepSource);
                    }

                    if (TryCreateEmptyTransparentFrame(currentSnapshot, request, target, drawRequest.PreparedFrame, emptyScene) is { } emptyFrame)
                    {
                        scope.SetOutcome("ok");
                        return emptyFrame;
                    }

                    linked.Token.ThrowIfCancellationRequested();
                    try
                    {
                        acquiredLane = await _lanes.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
                    }
                    catch (ChannelClosedException)
                    {
                        throw new ObjectDisposedException(nameof(ProjectRenderSession));
                    }
                    ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);

                    // 在拿到单 GPU 锁前再次检查静态帧缓存（可能刚好被前一个并发帧算完）。
                    if (staticKey is not null && TryCloneCachedStaticFrame(staticKey, target, request.TimeUs) is { } lateHit)
                    {
                        scope.SetOutcome("ok");
                        return lateHit;
                    }

                    var frame = staticKey is not null ? acquiredLane.Renderer.Render(drawRequest)
                        : acquiredLane.Renderer.RenderExport(drawRequest, () =>
                        {
                            _lanes.Writer.TryWrite(acquiredLane);
                            acquiredLane = null;
                        });
                    if (staticKey is not null) StoreStaticFrameCache(staticKey, frame);
                    scope.SetOutcome("ok");
                    if (request.Inspect)
                    {
                        try { frame.AttachInspection(RenderFrameInspection.Build(currentSnapshot, drawRequest.PreparedFrame, effects, scope.Capture(), sessionOpenMs: null)); }
                        catch (Exception error) when (error is not OperationCanceledException) { }
                        catch { frame.Dispose(); throw; }
                    }
                    return frame;
                }
                catch (OperationCanceledException) { scope.SetOutcome("cancelled"); throw; }
                finally
                {
                    ReleasePooledPrepareSource(ref acquiredPrepSource);
                    if (acquiredLane is not null)
                        _lanes.Writer.TryWrite(acquiredLane);
                    scope.Dispose();
                    linked.Dispose();
                }
            }, CancellationToken.None);
        }
        catch
        {
            linked.Dispose();
            ReleasePooledPrepareSource(ref acquiredPrepSource);
            throw;
        }
    }

    private async ValueTask<IEvaluatedFrameSource?> AcquirePooledPrepareSourceAsync(CancellationToken token)
    {
        if (_prepareSources is null)
            return null;
        IEvaluatedFrameSource acquired;
        try
        {
            acquired = await _prepareSources.Reader.ReadAsync(token).ConfigureAwait(false);
        }
        catch (ChannelClosedException)
        {
            throw new ObjectDisposedException(nameof(ProjectRenderSession));
        }
        if (Volatile.Read(ref _disposed))
        {
            _prepareSources.Writer.TryWrite(acquired);
            throw new ObjectDisposedException(nameof(ProjectRenderSession));
        }
        return acquired;
    }

    private void ReleasePooledPrepareSource(ref IEvaluatedFrameSource? acquired)
    {
        if (acquired is not null && _prepareSources is not null)
        {
            _prepareSources.Writer.TryWrite(acquired);
            acquired = null;
        }
    }

    /// <summary>统一单路、多路、单设备多 Prepare 及零拷贝导出的求值器获取与 PrepareAsync 执行逻辑。</summary>
    private async Task<(RenderRequest Draw, ImmutableArray<RenderEffectInstanceInfo> Effects)> EvaluateFrameAsync(
        IEvaluatedFrameSource? pooledSource,
        RenderLane? lane,
        RenderRequest request,
        bool prepareGateHeld,
        CancellationToken token)
    {
        IEvaluatedFrameSource? activeSource = pooledSource ?? lane?.Source ?? _source;
        request = request with { CancellationToken = token };
        if (activeSource is null)
            return (PreparedShutterExposure.ResolveForDrawing(request), []);

        bool needsGate = pooledSource is null && lane?.Source is null && !prepareGateHeld;
        if (needsGate)
            await _prepareGate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            if (prepareHookForTests is not null)
                await prepareHookForTests(request.TimeUs, token).ConfigureAwait(false);
            RenderRequest prepared;
            using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                prepared = await PreparedShutterExposure.PrepareAsync(request, activeSource).ConfigureAwait(false);

            ImmutableArray<RenderEffectInstanceInfo> effects = [];
            if (request.Inspect && activeSource is IEvaluatedFrameInspectionSource inspection)
            {
                try { effects = inspection.DescribeEffects(); }
                catch (Exception error) when (error is not OperationCanceledException) { }
            }
            return (prepared, effects);
        }
        finally
        {
            if (needsGate)
                _prepareGate.Release();
        }
    }

    private static bool HasNoText(SceneFrame scene) =>
        scene.Lines.IsEmpty && scene.LeadIns.IsEmpty && scene.TextMarks.IsEmpty;

    internal static string? TryComputeStaticFrameKey(ProjectSnapshot snapshot, RenderRequest request, RenderTarget target,
        SkiaSceneGeometry.LayoutCache? layouts, out bool emptyScene)
    {
        emptyScene = false;
        // 中心帧空白或静止并不代表快门窗口内的每个时刻也一样。
        if (request.Inspect || request.LayoutLineId is not null || PreparedShutterExposure.Required(request))
            return null;

        bool canDeduplicate = snapshot.EffectInputsFingerprint is null
            && (request.TransparentBackground || !snapshot.Background.HasVideo);
        if (!canDeduplicate && !request.TransparentBackground)
            return null;

        SceneFrame sampled = LyricSceneSampler.SampleFrame(snapshot, request.TimeUs, request.CancellationToken);
        emptyScene = HasNoText(sampled);
        if (!canDeduplicate)
            return null;

        // 与 Skia 测量使用相同的装载样式。进度已经夹到 0 或 1 时，容器、片段或词元模板的羽化仍可能移动。
        if (!sampled.Lines.IsEmpty)
            sampled = PresetSceneStyleProjection.ApplyLines(snapshot, sampled);

        var sb = new StringBuilder(256);
        sb.Append(request.TransparentBackground ? 'T' : 'O')
            .Append('|').Append((int)request.OutputFormat)
            .Append('|').Append(target.PixelWidth).Append('x').Append(target.PixelHeight)
            .Append('|').Append((int)request.Quality)
            .Append('|').Append(sampled.Lines.Length).Append('|').Append(sampled.LeadIns.Length).Append('|').Append(sampled.TextMarks.Length);
        foreach (var line in sampled.Lines)
        {
            sb.Append(";L:").Append(line.ElementId).Append('|').Append(line.ParentId).Append('|').Append(line.SlotId ?? "")
                .Append('|').Append(line.DisplayClipId ?? "").Append('|').Append(line.BindingId ?? "")
                .Append('|').Append((int)line.DisplayPhase).Append('|').Append(line.CueId ?? "");
            // 快照切换会清空缓存。没有演唱来源的行在同一装载内不需要逐字记录进度。
            if (line.Content.Lyric is null && line.LeadIn is null) continue;
            // 按真实排版宽度与扫字羽化/高亮峰宽精确判定当前是否处于不夹值扫字过渡带内，避免长延音/窄字/宽羽化误复用冻结画面。
            if (SkiaSceneGeometry.HasActiveWipeTransition(line, snapshot.LyricStyle, request.TimeUs, layouts))
                return null;
            sb.Append('|').Append(BitConverter.DoubleToInt64Bits(line.Frame.LineProgress));
            foreach (var tok in line.Frame.Tokens)
            {
                sb.Append(',').Append(tok.Index)
                    .Append(':').Append(BitConverter.DoubleToInt64Bits(tok.Progress))
                    .Append(':').Append((int)tok.Source)
                    .Append(':').Append(tok.IsCurrent ? '1' : '0');
                if (tok.ActiveSegment is { } seg)
                    sb.Append(seg.InGap ? ":G" : ":S").Append(BitConverter.DoubleToInt64Bits(seg.WeightEnd));
                if (tok.Bridge is { } bridge)
                    sb.Append(bridge.IsHardSung ? ":B1" : ":B0");
            }
            if (!line.Frame.RubySegments.IsEmpty)
            {
                sb.Append("#R:");
                foreach (var ruby in line.Frame.RubySegments)
                    sb.Append(ruby.RubyId).Append('/').Append(ruby.SegmentIndex)
                        .Append(':').Append(BitConverter.DoubleToInt64Bits(ruby.Progress))
                        .Append(':').Append((int)ruby.Source)
                        .Append(':').Append(ruby.IsCurrent ? '1' : '0').Append(',');
            }
            if (line.LeadIn is { } li)
            {
                sb.Append("#LI:").Append(li.CueId)
                    .Append(':').Append(BitConverter.DoubleToInt64Bits(li.NormalizedProgress))
                    .Append(':').Append(BitConverter.DoubleToInt64Bits(li.GroupBlinkOpacity));
                foreach (var unit in li.Units)
                    sb.Append('|').Append(unit.Index)
                        .Append(':').Append(unit.IsElapsed ? '1' : '0')
                        .Append(':').Append(BitConverter.DoubleToInt64Bits(unit.WipeProgress))
                        .Append(':').Append(BitConverter.DoubleToInt64Bits(unit.UnitOpacity))
                        .Append(':').Append(BitConverter.DoubleToInt64Bits(unit.OffsetXPx));
            }
        }
        foreach (var leadIn in sampled.LeadIns)
        {
            sb.Append(";SLI:").Append(leadIn.CueId).Append('|').Append(leadIn.ContainerId)
                .Append('|').Append(leadIn.ElapsedMarks)
                .Append('|').Append(BitConverter.DoubleToInt64Bits(leadIn.NormalizedProgress))
                .Append('|').Append(BitConverter.DoubleToInt64Bits(leadIn.BlinkOpacity));
        }
        foreach (var mark in sampled.TextMarks)
        {
            sb.Append(";TM:").Append(mark.NodeId).Append('|').Append(mark.CueId)
                .Append('|').Append(mark.MarkIndex).Append('|').Append(mark.IsElapsed ? '1' : '0')
                .Append('|').Append(mark.Text);
        }
        return sb.ToString();
    }

    private RenderFrame? TryCloneCachedStaticFrame(string key, RenderTarget target, long timeUs)
    {
        StaticFrameCacheEntry? entry;
        lock (_staticFrameGate)
        {
            entry = _lastStaticFrame;
            if (entry is null || !string.Equals(entry.Key, key, StringComparison.Ordinal)
                || entry.Width != target.PixelWidth || entry.Height != target.PixelHeight
                || !entry.Pixels.TryAddRef())
                return null;
        }

        try
        {
            byte[] rented = ArrayPool<byte>.Shared.Rent(entry.PixelLength);
            Buffer.BlockCopy(entry.Pixels.RawArray, 0, rented, 0, entry.PixelLength);
            return new RenderFrame(rented, target, entry.Format, timeUs, pooledBuffer: true)
            {
                MaterialDiagnostics = entry.MaterialDiagnostics,
                ImageEffectDiagnostics = entry.ImageEffectDiagnostics,
                DiagnosticSnapshot = entry.DiagnosticSnapshot,
            };
        }
        finally
        {
            entry.Pixels.Release();
        }
    }

    private void StoreStaticFrameCache(string key, RenderFrame frame)
    {
        var pixels = frame.PixelMemory.Span;
        lock (_staticFrameGate)
        {
            if (Volatile.Read(ref _disposed)) return;
            if (_lastStaticFrame is { } existing && string.Equals(existing.Key, key, StringComparison.Ordinal))
                return;
        }

        // 已发布缓存缓冲完全不可变：在锁外填充新的引用计数池化缓冲，避免与并发读者的 BlockCopy 产生数据竞争。
        var publishedBuffer = new RefCountedPixelBuffer(pixels.Length);
        pixels.CopyTo(publishedBuffer.WritableSpan);
        var nextEntry = new StaticFrameCacheEntry(
            key,
            frame.Width,
            frame.Height,
            frame.Format,
            publishedBuffer,
            pixels.Length,
            frame.MaterialDiagnostics,
            frame.ImageEffectDiagnostics,
            frame.DiagnosticSnapshot);

        RefCountedPixelBuffer? retired = null;
        lock (_staticFrameGate)
        {
            if (Volatile.Read(ref _disposed)
                || (_lastStaticFrame is { } existing && string.Equals(existing.Key, key, StringComparison.Ordinal)))
            {
                retired = publishedBuffer;
            }
            else
            {
                retired = _lastStaticFrame?.Pixels;
                _lastStaticFrame = nextEntry;
            }
        }
        retired?.Release();
    }

    private void ClearStaticFrameCache()
    {
        RefCountedPixelBuffer? retired;
        lock (_staticFrameGate)
        {
            retired = _lastStaticFrame?.Pixels;
            _lastStaticFrame = null;
        }
        retired?.Release();
    }

    internal static bool IsDefinitelyEmptyTransparentFrame(RenderRequest request, PreparedRenderFrame? prepared, bool sampledSceneEmpty)
    {
        if (!request.TransparentBackground || request.Inspect || request.LayoutLineId is not null || !sampledSceneEmpty
            || PreparedShutterExposure.Required(request))
            return false;
        if (prepared is null)
            return true;

        // SDK v2 退场效果（ExitReplica）会在 EvaluateFrameAsync 阶段向最终场景补充退场行，
        // 必须以最终准备完成的 Scene / HierarchyScene 为准，且所有覆盖层/材质/粒子/变换/诊断均为空时才可跳过渲染。
        if (!HasNoText(prepared.Scene) || !HasNoText(prepared.HierarchyScene))
            return false;
        if (!prepared.OverlayBatches.IsEmpty || !prepared.DotBatches.IsEmpty
            || !prepared.ImageEffects.IsEmpty || !prepared.Materials.IsEmpty
            || !prepared.BaseMaterials.IsEmpty || !prepared.V2Particles.IsEmpty
            || !prepared.TokenTransforms.IsEmpty || !prepared.TokenStyles.IsEmpty
            || !prepared.LineTransforms.IsEmpty || !prepared.GroupTransforms.IsEmpty
            || !prepared.MarkTransforms.IsEmpty || !prepared.MarkStyles.IsEmpty
            || !prepared.BaseTransforms.IsEmpty || !prepared.BaseStyles.IsEmpty
            || !prepared.ClusterTransforms.IsEmpty || !prepared.TextWarps.IsEmpty || !prepared.Projections.IsEmpty
            || !prepared.TransientGlows.IsEmpty || !prepared.TransientShadows.IsEmpty
            || prepared.DiagnosticSnapshot.Count > 0 || !prepared.ConflictDiagnostics.IsEmpty)
            return false;
        foreach (var particleSnapshot in prepared.V2ParticleSnapshots)
        {
            if (!particleSnapshot.Alive.IsEmpty || !particleSnapshot.Trails.IsEmpty)
                return false;
        }
        return true;
    }

    private static RenderFrame? TryCreateEmptyTransparentFrame(ProjectSnapshot snapshot, RenderRequest request, RenderTarget target,
        PreparedRenderFrame? prepared, bool emptyScene)
    {
        _ = snapshot;
        if (!IsDefinitelyEmptyTransparentFrame(request, prepared, emptyScene))
            return null;
        int required = checked(target.PixelWidth * 4 * target.PixelHeight);
        byte[] buffer = ArrayPool<byte>.Shared.Rent(required);
        Array.Clear(buffer, 0, required);
        PixelFormat emptyFormat = request.OutputFormat == PixelFormat.Bgra8888Straight
            ? PixelFormat.Bgra8888Straight
            : PixelFormat.Bgra8888Premultiplied;
        return new RenderFrame(buffer, target, emptyFormat, request.TimeUs, pooledBuffer: true);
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
                RenderRequest drawRequest;
                using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                    drawRequest = await PreparedShutterExposure.PrepareAsync(request with { CancellationToken = linked.Token },
                        _source, includeCenter: false).ConfigureAwait(false);
                var timing = PreviewTimings.Current;
                if (timing != null) timing.Prepare = PreviewTimings.Elapsed(prepareStart);
                long drawStart = PreviewTimings.Start(timing);
                PreviewRenderFrame frame = lanes[0].Renderer.RenderToPreview(
                    drawRequest,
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
                RenderRequest drawRequest;
                var pooled = await AcquirePooledPrepareSourceAsync(linked.Token).ConfigureAwait(false);
                try
                {
                    using (PerformanceTelemetry.Measure(PerformancePhase.Prepare))
                        drawRequest = await PreparedShutterExposure.PrepareAsync(request with { CancellationToken = linked.Token },
                            pooled ?? lane.Source ?? _source, includeCenter: true).ConfigureAwait(false);
                }
                finally { ReleasePooledPrepareSource(ref pooled); }
                MeasuredRenderFrame measured = await Task.Run(() => lane.Renderer.MeasureAndRender(drawRequest,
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
            ClearStaticFrameCache();
            for (int i = 0; i < lanes.Count; i++)
                await _lanes.Reader.ReadAsync().ConfigureAwait(false);
            _lanes.Writer.Complete();
            if (_prepareSources is not null && _ownedPrepareSources is not null)
            {
                for (int i = 0; i < _ownedPrepareSources.Count; i++)
                    await _prepareSources.Reader.ReadAsync().ConfigureAwait(false);
                _prepareSources.Writer.Complete();
                foreach (var ps in _ownedPrepareSources)
                {
                    try { await ps.DisposeAsync().ConfigureAwait(false); } catch { }
                }
            }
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

    private sealed class GpuZeroCopyExportChannel : IGpuZeroCopyExportChannel
    {
        private readonly ProjectRenderSession _owner;
        private readonly IReadOnlyList<RenderLane> _lanes;
        private readonly VulkanGpuZeroCopyEncoder _encoder;
        private readonly Channel<int> _freeLaneIndices;
        private Task _enqueueTail = Task.CompletedTask;
        private bool _hasScheduledFrame;
        private string? _lastScheduledStaticKey;
        private ImmutableArray<RenderMaterialDiagnostic> _lastMaterialDiagnostics = [];
        private ImmutableArray<RenderImageEffectDiagnostic> _lastImageEffectDiagnostics = [];
        private RuntimeDiagnosticSnapshot _lastDiagnosticSnapshot = RuntimeDiagnosticSnapshot.Empty;
        private int _aborted;
        private bool _disposed;

        internal GpuZeroCopyExportChannel(
            ProjectRenderSession owner,
            IReadOnlyList<RenderLane> lanes,
            VulkanGpuZeroCopyEncoder encoder)
        {
            _owner = owner;
            _lanes = lanes;
            _encoder = encoder;
            _freeLaneIndices = Channel.CreateBounded<int>(lanes.Count);
            for (int i = 0; i < lanes.Count; i++)
                _freeLaneIndices.Writer.TryWrite(i);
        }

        // 单路允许最多 _owner.MaxConcurrency 帧并行 CPU Prepare，按帧序获取唯一 lane 与双缓冲槽位避免乱序死锁；
        // 多路按 laneCount * 2 精确匹配双缓冲 DMA-BUF 槽位上限。
        public int MaxConcurrency => _lanes.Count == 1 ? Math.Max(_owner.MaxConcurrency, 2) : _lanes.Count * 2;
        public string ActualVideoEncoder => VulkanGpuZeroCopyEncoder.ActualVideoEncoder;
        public string HardwareEncoderSettings => _encoder.HardwareEncoderSettings;
        public long CurrentOutputBytes => _encoder.CurrentOutputBytes;
        public int FramesWritten => _encoder.FramesWritten;

        public async ValueTask<Task<GpuZeroCopyFrameResult>> BeginRenderAndSubmitAsync(
            RenderRequest request,
            long frameIndex,
            bool capturePreviewBgra,
            CancellationToken cancellationToken = default)
        {
            ArgumentNullException.ThrowIfNull(request);
            ObjectDisposedException.ThrowIf(_disposed || _owner._disposed, this);
            ProjectSnapshot currentSnapshot = Volatile.Read(ref _owner._snapshot);
            if (!ReferenceEquals(request.Project, currentSnapshot))
                throw new PreparedFrameException("RenderSessionInputsMismatch", "渲染会话不属于当前快照。");

            var target = request.ResolveTarget();
            string? staticKey = TryComputeStaticFrameKey(currentSnapshot, request, target, _owner._sourceLayouts, out _);

            Task previousEnqueue = _enqueueTail;
            var myEnqueueDone = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            _enqueueTail = myEnqueueDone.Task;

            // 确定性静态帧在准入阶段即跳过全部 CPU/GPU 渲染，直接复用上一帧驻留显存的 NV12 表面。
            if (staticKey is not null
                && !capturePreviewBgra
                && _hasScheduledFrame
                && string.Equals(staticKey, _lastScheduledStaticKey, StringComparison.Ordinal))
            {
                return Task.Run(async () =>
                {
                    try
                    {
                        await previousEnqueue.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                        cancellationToken.ThrowIfCancellationRequested();
                        if (Volatile.Read(ref _aborted) != 0)
                            throw new OperationCanceledException(cancellationToken);
                        _encoder.EnqueueFrame(frameIndex, 0, 0, repeatPrevious: true);
                        return new GpuZeroCopyFrameResult
                        {
                            TimeUs = request.TimeUs,
                            RepeatedPrevious = true,
                            MaterialDiagnostics = _lastMaterialDiagnostics,
                            ImageEffectDiagnostics = _lastImageEffectDiagnostics,
                            DiagnosticSnapshot = _lastDiagnosticSnapshot,
                        };
                    }
                    catch (OperationCanceledException)
                    {
                        Interlocked.Exchange(ref _aborted, 1);
                        _encoder.Cancel();
                        throw;
                    }
                    catch
                    {
                        Interlocked.Exchange(ref _aborted, 1);
                        throw;
                    }
                    finally
                    {
                        myEnqueueDone.TrySetResult();
                    }
                }, CancellationToken.None);
            }

            _hasScheduledFrame = true;
            _lastScheduledStaticKey = staticKey;

            bool singleDeviceMultiPrepare = _lanes.Count == 1 && _owner._prepareSources is not null;
            IEvaluatedFrameSource? acquiredPrepSource = null;
            int acquiredLaneIndex = -1;
            try
            {
                if (singleDeviceMultiPrepare)
                {
                    acquiredPrepSource = await _owner.AcquirePooledPrepareSourceAsync(cancellationToken).ConfigureAwait(false);
                }
                else
                {
                    acquiredLaneIndex = await _freeLaneIndices.Reader.ReadAsync(cancellationToken).ConfigureAwait(false);
                }
            }
            catch
            {
                _owner.ReleasePooledPrepareSource(ref acquiredPrepSource);
                myEnqueueDone.TrySetResult();
                throw;
            }

            return Task.Run(async () =>
            {
                int laneIndex = acquiredLaneIndex;
                bool laneAcquired = laneIndex >= 0;
                bool laneReturned = false;
                bool slotAcquired = false;
                bool enqueued = false;
                uint slotIndex = 0;
                GpuZeroCopyFrameResult? result = null;
                bool waitedForPrevious = false;
                try
                {
                    using var linked = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, request.CancellationToken);
                    RenderRequest drawRequest;
                    try
                    {
                        RenderLane? prepareLane = laneAcquired ? _lanes[laneIndex] : _lanes[0];
                        (drawRequest, _) = await _owner.EvaluateFrameAsync(
                            acquiredPrepSource,
                            prepareLane,
                            request,
                            prepareGateHeld: false,
                            linked.Token).ConfigureAwait(false);
                    }
                    finally
                    {
                        _owner.ReleasePooledPrepareSource(ref acquiredPrepSource);
                    }

                    linked.Token.ThrowIfCancellationRequested();
                    if (singleDeviceMultiPrepare)
                    {
                        // 单 VkDevice 模式下 CPU Prepare 已完全并行并归还求值槽位；
                        // 必须等待前序帧完成入队后再按帧序获取唯一 lane 与 DMA-BUF 槽位，
                        // 彻底避免后续帧抢占全部槽位导致最早未提交帧循环等待死锁，同时保持 GPU 与异步 VAAPI 线程双缓冲重叠。
                        await previousEnqueue.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                        waitedForPrevious = true;
                        linked.Token.ThrowIfCancellationRequested();
                        if (Volatile.Read(ref _aborted) != 0)
                            throw new OperationCanceledException(linked.Token);
                        laneIndex = await _freeLaneIndices.Reader.ReadAsync(linked.Token).ConfigureAwait(false);
                        laneAcquired = true;
                        RenderLane lane = _lanes[laneIndex];

                        slotIndex = _encoder.AcquireLaneSlot(laneIndex, linked.Token);
                        slotAcquired = true;

                        result = lane.Renderer.RenderToPackedNv12Target(
                            drawRequest,
                            _encoder.GetPackedNv12Surface(laneIndex),
                            capturePreviewBgra);
                        _encoder.FlushAndCopyLaneSlot(laneIndex, slotIndex);

                        linked.Token.ThrowIfCancellationRequested();
                        _encoder.EnqueueFrame(frameIndex, laneIndex, slotIndex, repeatPrevious: false);
                        enqueued = true;

                        _freeLaneIndices.Writer.TryWrite(laneIndex);
                        laneReturned = true;
                    }
                    else
                    {
                        RenderLane lane = _lanes[laneIndex];

                        // 多路或严格单帧准入模式下，本帧自准入起已独占该 lane，
                        // 获取本 lane 的空闲 DMA-BUF 槽位后可与其他 lane 并行完成 Skia 绘制与 GPU 拷贝。
                        slotIndex = _encoder.AcquireLaneSlot(laneIndex, linked.Token);
                        slotAcquired = true;

                        result = lane.Renderer.RenderToPackedNv12Target(
                            drawRequest,
                            _encoder.GetPackedNv12Surface(laneIndex),
                            capturePreviewBgra);
                        _encoder.FlushAndCopyLaneSlot(laneIndex, slotIndex);

                        // 同一提交队列上的屏障保护 staging_image 复用，独立槽位的 fence 由编码线程在读取前等待。
                        _freeLaneIndices.Writer.TryWrite(laneIndex);
                        laneReturned = true;

                        await previousEnqueue.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                        waitedForPrevious = true;
                        linked.Token.ThrowIfCancellationRequested();
                        if (Volatile.Read(ref _aborted) != 0)
                            throw new OperationCanceledException(linked.Token);

                        _encoder.EnqueueFrame(frameIndex, laneIndex, slotIndex, repeatPrevious: false);
                        enqueued = true;
                    }

                    _lastMaterialDiagnostics = result.MaterialDiagnostics;
                    _lastImageEffectDiagnostics = result.ImageEffectDiagnostics;
                    _lastDiagnosticSnapshot = result.DiagnosticSnapshot;
                    var completed = result;
                    result = null;
                    return completed;
                }
                catch (OperationCanceledException)
                {
                    Interlocked.Exchange(ref _aborted, 1);
                    _encoder.Cancel();
                    throw;
                }
                catch
                {
                    // 先释放自身可能持有的槽位与 lane，并等待前序帧完成有序提交后再标记中止，
                    // 既不干扰更早帧正常收尾，也阻止更晚帧跳过本帧乱序入队。
                    if (slotAcquired && !enqueued)
                    {
                        _encoder.ReleaseLaneSlot(laneIndex, slotIndex);
                        slotAcquired = false;
                    }
                    if (laneAcquired && !laneReturned)
                    {
                        _freeLaneIndices.Writer.TryWrite(laneIndex);
                        laneReturned = true;
                    }
                    if (!waitedForPrevious)
                        await previousEnqueue.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                    Interlocked.Exchange(ref _aborted, 1);
                    throw;
                }
                finally
                {
                    _owner.ReleasePooledPrepareSource(ref acquiredPrepSource);
                    result?.Dispose();
                    if (slotAcquired && !enqueued)
                        _encoder.ReleaseLaneSlot(laneIndex, slotIndex);
                    if (laneAcquired && !laneReturned)
                        _freeLaneIndices.Writer.TryWrite(laneIndex);
                    myEnqueueDone.TrySetResult();
                }
            }, CancellationToken.None);
        }

        public async ValueTask<GpuZeroCopyExportStats> FinishAsync(CancellationToken cancellationToken = default)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            await _enqueueTail.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            cancellationToken.ThrowIfCancellationRequested();
            return _encoder.Finish();
        }

        public async ValueTask DisposeAsync()
        {
            if (_disposed) return;
            _disposed = true;
            // 若仍有任务因取消或异常阻塞在原生槽位等待，先触发原生取消将其唤醒再排空任务队列。
            if (!_enqueueTail.IsCompleted)
                _encoder.Cancel();
            await _enqueueTail.ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
            _encoder.Dispose();
        }
    }
}
