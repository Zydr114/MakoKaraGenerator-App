using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Abstractions;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Projection;

namespace MakoKaraGenerator.Runtime.Hosting;

/// <summary>组合根实际装配：固定包、分析和native资源到独立异步像素会话。</summary>
/// <remarks>
/// <paramref name="graphPixelChecks"/> 控制图／材质逐像素检查（颜色预乘、材质区域越界）：作者草稿、包验证与测试开启（默认），
/// 已采用包的正式预览与导出关闭；关闭时节点之间不为检查同步提交或读回，像素与开启时相同。
/// <paramref name="extraFonts"/> 允许无头工具注入额外的内存字体（优先级低于包内自带字体、高于系统字体回退）。
/// </remarks>
public sealed class ProjectRenderSessionFactory(IScriptCompilationService compiler, IVideoFrameProvider videos,
    Func<IBackgroundFrameSourceResolver>? backgroundResolverFactory = null,
    bool layoutReference = false, string? editingLineId = null, string? editingCueId = null,
    string? renderBackend = null, bool enableGpuPreview = false, bool enableGpuPreviewBenchmark = false, RuntimeGpuPreparation? gpuPreparation = null,
    ProjectMediaFeatureBinding? mediaBinding = null, bool graphPixelChecks = true,
    PreviewTransportKind? previewTransport = null,
    IReadOnlyList<ReadOnlyMemory<byte>>? extraFonts = null,
    Func<IVideoFrameProvider, IBackgroundFrameSourceResolver>? sharedBackgroundResolverFactory = null,
    string? backgroundGrantKey = null)
    : IParallelRenderFrameSessionFactory
{
    private readonly SkiaRenderBackendOptions? _renderBackendOptions = renderBackend is null ? null : SkiaRenderBackendOptions.Parse(renderBackend);

    /// <summary>测试专用准备阶段回调钩子，用于确定性模拟乱序准备、延迟与异常。</summary>
    internal Func<long, CancellationToken, Task>? PrepareHookForTests { get; set; }

    /// <summary>异常或未连接窗口下对宿主预生成的共享内存令牌做幂等兜底清理。</summary>
    public static void TryCleanupUnopenedShm(string? shmToken) => ShmPoolBackingFactory.TryCleanupUnopened(shmToken);

    /// <inheritdoc/>
    public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default)
        => CreateParallelAsync(snapshot, 1, cancellationToken);

    /// <inheritdoc/>
    public ValueTask<IRenderFrameSession> CreateParallelAsync(ProjectSnapshot snapshot, int maxConcurrency, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(snapshot);
        return new(Task.Run(() => CreateCoreAsync(snapshot, maxConcurrency, cancellationToken), cancellationToken));
    }

    /// <summary>已确认旧消费者排空后，在同一设备上退役整套输出池，保留渲染器和背景源。</summary>
    public static ValueTask ResetDrainedPreviewOutputAsync(IRenderFrameSession session, CancellationToken token)
        => session is ProjectRenderSession current ? current.ResetDrainedPreviewOutputAsync(token)
            : throw new InvalidOperationException("当前会话不支持更换预览输出。");

    /// <summary>在保留活跃连续预览硬件（设备与 3 槽池）的前提下原地热更新或重建会话。</summary>
    public async Task<HotSwapPreviewResult> HotSwapPreviewAsync(
        IRenderFrameSession existingSession,
        ProjectSnapshot nextSnapshot,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(existingSession);
        ArgumentNullException.ThrowIfNull(nextSnapshot);
        if (existingSession is not ProjectRenderSession current)
            throw new InvalidOperationException("当前会话不支持原地热替换。");

        ReadOnlyMemory<byte>[] nextFonts = CollectFonts(nextSnapshot, extraFonts);
        string nextFontIdentity = ProjectRenderSession.ComputeFontIdentity(nextFonts);

        if (current.CanFastHotSwap(nextSnapshot, backgroundGrantKey, graphPixelChecks, nextFontIdentity))
        {
            IEvaluatedFrameSource? nextSource = await current.PrepareFastHotSwapSourceAsync(
                nextSnapshot, compiler, mediaBinding, cancellationToken).ConfigureAwait(false);
            return new HotSwapPreviewResult(
                Session: current,
                CommitAsync: async token =>
                {
                    IEvaluatedFrameSource? previousSource = await current.CommitFastHotSwapAsync(nextSnapshot, nextSource, token).ConfigureAwait(false);
                    return previousSource is null ? null : new AsyncDisposableWrapper(() => previousSource.DisposeAsync());
                },
                DisposeUncommittedAsync: nextSource is null ? null : () => nextSource.DisposeAsync());
        }

        // 通用热替换路径：保持 3 槽 DMA-BUF/SHM 池与 GPU 设备不断开，仅在静止点移交硬件给新会话；
        // 仅当字体内容身份一致时复用 LayoutCache，字体变化时强制重建以避免命中陈旧字形度量。
        bool reuseLayouts = string.Equals(current.FontIdentity, nextFontIdentity, StringComparison.Ordinal);
        return new HotSwapPreviewResult(
            Session: null,
            CommitAsync: null,
            DisposeUncommittedAsync: null,
            RebuildKeepingHardwareAsync: async token =>
            {
                var (device, ports, layouts, deviceOwner) = await current.DetachPreviewHardwareAsync(token).ConfigureAwait(false);
                try
                {
                    IRenderFrameSession rebuilt = await CreateCoreAsync(nextSnapshot, 1, token,
                        borrowedDevice: device, borrowedPreviewPorts: ports,
                        borrowedLayouts: reuseLayouts ? layouts : null,
                        borrowedDeviceOwner: deviceOwner).ConfigureAwait(false);
                    return (rebuilt, new AsyncDisposableWrapper(() => current.DisposeAsync()));
                }
                catch
                {
                    // 建新会话失败时必须释放已移交出的硬件所有权，避免泄露。
                    try { ports.Dispose(); } catch { }
                    try
                    {
                        if (deviceOwner is not null) deviceOwner.ReturnDevice(device);
                        else device.Dispose();
                    }
                    catch { }
                    try { await current.DisposeAsync().ConfigureAwait(false); } catch { }
                    throw;
                }
            });
    }

    private sealed class AsyncDisposableWrapper(Func<ValueTask> dispose) : IAsyncDisposable
    {
        public ValueTask DisposeAsync() => dispose();
    }

    /// <summary>热替换准备结果：支持无锁预准备+静止点原子提交，或静止点移交硬件重建。</summary>
    public sealed record HotSwapPreviewResult(
        IRenderFrameSession? Session,
        Func<CancellationToken, Task<IAsyncDisposable?>>? CommitAsync,
        Func<ValueTask>? DisposeUncommittedAsync,
        Func<CancellationToken, Task<(IRenderFrameSession Rebuilt, IAsyncDisposable OldCleanup)>>? RebuildKeepingHardwareAsync = null);

    private async Task<IRenderFrameSession> CreateCoreAsync(ProjectSnapshot snapshot, int maxConcurrency, CancellationToken token,
        ISkiaRenderDevice? borrowedDevice = null, PreviewPortSessionManager? borrowedPreviewPorts = null,
        SkiaSceneGeometry.LayoutCache? borrowedLayouts = null, RuntimeGpuPreparation? borrowedDeviceOwner = null)
    {
        token.ThrowIfCancellationRequested();
        var backend = _renderBackendOptions ?? SkiaRenderBackendOptions.FromEnvironment();
        bool vulkan = backend.Backend == SkiaRenderBackend.Vulkan;
        // 首个 Vulkan 设备据实际显存与分辨率决定通道数。保留手动覆盖，预览固定单路。
        bool forceLanes = int.TryParse(Environment.GetEnvironmentVariable("MAKO_EXPORT_VULKAN_LANES"), out int envLanes);
        int vulkanExportMaxLanes = forceLanes ? Math.Clamp(envLanes, 1, 6) : 6;
        int laneCount = enableGpuPreview
            ? 1
            : Math.Clamp(maxConcurrency, 1, vulkan ? vulkanExportMaxLanes : 16);
        int prepareConcurrency = enableGpuPreview ? 1 : Math.Clamp(maxConcurrency, 1, vulkan ? 8 : laneCount);
        if (gpuPreparation is not null && (!enableGpuPreview || !vulkan))
            throw new InvalidOperationException("GPU 预热只能转移给显式 Vulkan shared preview 会话。");
        PreviewTransportKind? transport = enableGpuPreview
            ? PreviewTransportSelector.Resolve(vulkan ? PreviewWireConventions.ApiVulkan : PreviewWireConventions.ApiCpu, previewTransport)
            : null;
        if (enableGpuPreview) backend = backend with { EnableGpuPreview = true, PreviewTransport = transport, ConcurrentDeviceCount = 1 };
        else if (vulkan) backend = backend with
        {
            ConcurrentDeviceCount = laneCount,
            AutoExportPixels = forceLanes || laneCount == 1 ? 0 : (long)snapshot.Composition.CanvasWidth * snapshot.Composition.CanvasHeight,
        };

        ReadOnlyMemory<byte>[] fonts = CollectFonts(snapshot, extraFonts);
        SkiaTextLayoutEngine? LayoutEngine() => fonts.Length == 0 ? null : new SkiaTextLayoutEngine(fonts);
        SkiaSceneGeometry.LayoutCache sourceLayouts = borrowedLayouts ?? new();
        bool hasEffects = ProjectRuntimeEffectInputs.Fingerprint(snapshot) is not null;
        var sharedVideo = (laneCount > 1 || prepareConcurrency > 1) && snapshot.Background.HasVideo && backgroundResolverFactory is null
            ? new SharedVideoFrameProvider(videos, ownsInner: false) : null;
        var lanes = new RenderLane[laneCount];
        CompiledProjectEffects? compiled = null;
        IEvaluatedFrameSource? source = null;
        List<IEvaluatedFrameSource>? prepareSources = null;
        try
        {
            await CreateLaneAsync(0).ConfigureAwait(false);
            if (laneCount > 1 && lanes[0].Device is VulkanSkiaRenderDevice gpu)
            {
                laneCount = gpu.ConcurrentDeviceCount;
                Array.Resize(ref lanes, laneCount);
                prepareConcurrency = Math.Min(maxConcurrency, Math.Max(8, laneCount * 2));
            }
            if (laneCount > 1)
            {
                // Device and native resource creation are synchronous within each lane.
                await Task.WhenAll(Enumerable.Range(1, laneCount - 1)
                    .Select(index => Task.Run(() => CreateLaneAsync(index), token))).ConfigureAwait(false);
            }

            if (compiled is not null)
            {
                int sourceCount = laneCount > 1 ? laneCount : prepareConcurrency;
                using var sharedProjection = sourceCount > 1
                    ? new PreviewProjectionCache().Bind(snapshot, ProjectRuntimeEffectInputs.Fingerprint(snapshot) ?? "multi-lane")
                    : null;
                Func<IEvaluatedFrameSourceFactory> CreateFrameFactory = () =>
                {
                    object geometryGate = sourceCount == 1 ? lanes[0].Device!.SynchronizationRoot : new object();
                    SkiaSceneGeometry Geometry() => new(LayoutEngine(), fonts.Length != 0, sourceLayouts, geometryGate);
                    return layoutReference || editingLineId is not null
                        ? compiled.CreateFactory(() => new MeasurementGeometryProvider(Geometry(), layoutReference, editingLineId, editingCueId),
                            mediaBinding, sourceGeometryFactory: Geometry)
                        : compiled.CreateFactory(Geometry, mediaBinding);
                };
                if (sourceCount == 1)
                {
                    source = await CreateFrameFactory().CreateAsync(snapshot, token).ConfigureAwait(false);
                }
                else if (laneCount > 1)
                {
                    var factory = CreateFrameFactory();
                    // 先构建 lane 0 以预热共享的 TimelineProjection 与 SharedSourceBase，再复用给其余并发 lane。
                    lanes[0] = lanes[0] with { Source = await factory.CreateAsync(snapshot, token).ConfigureAwait(false) };
                    for (int laneIndex = 1; laneIndex < laneCount; laneIndex++)
                    {
                        token.ThrowIfCancellationRequested();
                        lanes[laneIndex] = lanes[laneIndex] with
                        {
                            Source = await factory.CreateAsync(snapshot, token).ConfigureAwait(false),
                        };
                    }
                }
                else
                {
                    // 单 VkDevice + 多路并行 CPU PrepareAsync 槽位：先建首槽预热共享投影，再建其余并行槽位。
                    var factory = CreateFrameFactory();
                    prepareSources = new List<IEvaluatedFrameSource>(sourceCount);
                    for (int i = 0; i < sourceCount; i++)
                    {
                        token.ThrowIfCancellationRequested();
                        prepareSources.Add(await factory.CreateAsync(snapshot, token).ConfigureAwait(false));
                    }
                }
            }
            token.ThrowIfCancellationRequested();
            return new ProjectRenderSession(snapshot, lanes, source, sharedVideo, enableGpuPreviewBenchmark, enableGpuPreview,
                borrowedPreviewPorts, sourceLayouts, fonts, backgroundGrantKey, graphPixelChecks,
                prepareSources, prepareConcurrency, PrepareHookForTests);
        }
        catch (Exception error)
        {
            if (prepareSources is not null)
            {
                foreach (var ps in prepareSources)
                    try { await ps.DisposeAsync().ConfigureAwait(false); } catch { }
            }
            try { await ProjectRenderSession.ReleaseLanesAsync(source, lanes.OfType<RenderLane>().ToArray(), sharedVideo, releaseDevice: borrowedDevice is null).ConfigureAwait(false); }
            catch (Exception cleanup) { error.Data["RuntimeCleanupFailures"] = cleanup.Data["RuntimeCleanupFailures"]; }
            throw;
        }

        async Task CreateLaneAsync(int laneIndex)
        {
            List<CompiledPackageGraphExports> natives = []; List<SkiaGraphSurface> inputs = [];
            List<PackageSvgResources> svgOwners = []; SceneSvgEffectResources? svgResources = null;
            SceneImageEffectResources? resources = null;
            IBackgroundFrameSourceResolver? resolver = null; SkiaRenderPipeline? renderer = null;
            ImageSurfaceBudgetSession? budget = null; IDisposable? fixedImages = null;
            ISkiaRenderDevice? device = null;
            try
            {
                token.ThrowIfCancellationRequested();
                device = (laneIndex == 0 ? borrowedDevice : null) ?? gpuPreparation?.TakeDevice() ?? SkiaRenderDeviceFactory.Create(backend);
                if (enableGpuPreview && transport == PreviewTransportKind.DmaBuf &&
                    device is not VulkanSkiaRenderDevice { SupportsDmaBufExport: true })
                    throw new GpuPreviewException("GpuPreviewGpuBackendRequired", "Shared DMA-BUF preview requires an explicitly selected Vulkan backend with export support.");
                ScriptBackendRequirement.RequireSupported(snapshot, device is VulkanSkiaRenderDevice);
                resolver = sharedBackgroundResolverFactory is not null
                    ? sharedBackgroundResolverFactory(sharedVideo ?? videos) ?? throw new InvalidOperationException("背景解析器工厂不能返回空值。")
                    : backgroundResolverFactory is null
                        ? new BackgroundFrameSourceResolver(sharedVideo ?? videos)
                        : backgroundResolverFactory() ?? throw new InvalidOperationException("背景解析器工厂不能返回空值。");
                token.ThrowIfCancellationRequested();
                var timings = PreviewTimings.Current;
                timings?.Lap();
                if (laneIndex == 0 && hasEffects)
                {
                    compiled = await CompiledProjectEffects.CompileAsync(snapshot, compiler, new PackageImageValidator(), new PackageShaderValidator(),
                        new PackageImageGraphValidator(), new PackageMaterialValidator(), new PackageSvgValidator(), token).ConfigureAwait(false);
                    if (!compiled.Succeeded) throw new ProjectEffectCompilationException(compiled);
                }
                if (timings != null) timings.Compile = timings.Lap();
                if (compiled is not null) LoadResources(compiled, device);
                renderer = new SkiaRenderPipeline(LayoutEngine(), resolver, budget, resources, ownsLayoutEngine: fonts.Length != 0,
                    device, ownsDevice: false, sourceLayouts, svgResources, graphPixelChecks,
                    ownsBackgroundResolver: true);
                if (timings != null) timings.Resources = timings.Lap();
                token.ThrowIfCancellationRequested();
                lanes[laneIndex] = new RenderLane(renderer, resources, natives, inputs, budget, fixedImages, device, svgResources, svgOwners, borrowedDeviceOwner ?? gpuPreparation);
            }
            catch (Exception error)
            {
                List<Exception> cleanupFailures = [];
                try { await ProjectRenderSession.ReleaseAsync(null, renderer, resources, fixedImages, inputs, natives, budget, device, svgResources, svgOwners, releaseDevice: borrowedDevice is null).ConfigureAwait(false); }
                catch (Exception cleanup) { cleanupFailures.Add(cleanup); }
                // A successfully created pipeline owns its resolver. Before that transfer,
                // including compiler failure and cancellation, this method owns it.
                if (renderer is null)
                {
                    try { resolver?.Dispose(); }
                    catch (Exception cleanup) { cleanupFailures.Add(cleanup); }
                }
                if (cleanupFailures.Count > 0) error.Data["RuntimeCleanupFailures"] = cleanupFailures.ToArray();
                throw;
            }

            void LoadResources(CompiledProjectEffects compiled, ISkiaRenderDevice device)
            {
                budget = new(compiled.GraphBudget);
                List<SceneImageGraphProgram> graphs = []; List<SceneMaterialProgram> materials = [];
                List<KeyValuePair<ImageHandle, SkiaGraphSurface>> spriteImages = [];
                List<KeyValuePair<GraphHandle, IReadOnlyDictionary<string, SkiaGraphInput>>> images = [];
                List<KeyValuePair<MaterialHandle, IReadOnlyDictionary<string, SkiaGraphInput>>> materialImages = [];
                var bounds = new GraphRect(0, 0, snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight);
                long imageBytes = 0; int imageCount = 0;
                foreach (var package in compiled.Packages)
                {
                    token.ThrowIfCancellationRequested();
                    if (package.Definition.ImagePaths.Length > compiled.GraphBudget.MaximumSurfaces - imageCount)
                        throw new EffectPackageException("PackageImageBudgetExceeded", "files", "工程固定图片超过总表面预算。");
                    var native = CompiledPackageGraphExports.CompileWithDevice(package.Definition,
                        compiled.GraphBudget with { MaximumBytes = compiled.GraphBudget.MaximumBytes - imageBytes }, device, graphPixelChecks, token);
                    natives.Add(native);
                    foreach (var path in package.Definition.ImagePaths)
                    {
                        var size = native.GetImagePixelSize(path);
                        imageBytes = checked(imageBytes + (long)size.Width * size.Height * 4); imageCount++;
                        var input = new GraphInputDefinition("fixed", GraphInputSource.ResourceImage, ShaderSurfaceKind.Color, true,
                            GraphBackgroundRequirement.None, GraphCoordinateSpace.Canvas, resourceId: path);
                        var surface = native.GetImageInput(input, new(new(0, 0, size.Width, size.Height), input.Space, SceneMatrix.Identity, 1, 1)).Surface;
                        inputs.Add(surface); spriteImages.Add(KeyValuePair.Create(native.Resources.GetImage(path), surface));
                    }
                    foreach (var graph in package.Definition.Graphs)
                    {
                        var handle = native.Resources.GetGraph(graph.Id); graphs.Add(native.CreateProgram(handle, bounds));
                        images.Add(KeyValuePair.Create(handle, Images(package.Definition.ImageGraphs[graph.GraphPath])));
                    }
                    foreach (var material in package.Definition.Materials)
                    {
                        var handle = native.Resources.GetMaterial(material.Id); materials.Add(native.CreateMaterialProgram(handle, bounds));
                        materialImages.Add(KeyValuePair.Create(handle, Images(package.Definition.ImageGraphs[material.GraphPath])));
                    }
                    IReadOnlyDictionary<string, SkiaGraphInput> Images(EffectPackageImageGraph graph)
                    {
                        Dictionary<string, SkiaGraphInput> result = [];
                        foreach (var input in graph.Plan.Definition.Inputs.Where(input => input.Source == GraphInputSource.ResourceImage || input.Choices.ContainsValue(GraphInputSource.ResourceImage)))
                        {
                            token.ThrowIfCancellationRequested(); var size = native.GetImagePixelSize(input.ResourceId!);
                            var value = native.GetImageInput(input, new(new(0, 0, size.Width, size.Height), input.Space, SceneMatrix.Identity, 1, 1));
                            inputs.Add(value.Surface); result.Add(input.Id, value);
                        }
                        return result;
                    }
                }
                resources = new(graphs, images, materials, materialImages, spriteImages);
                fixedImages = budget.HoldFixedImages(inputs);
                // Existing role:image storage is registered first. SVG borrows the exact
                // same decoded image and session allocation; data images remain SVG-owned.
                for (int index = 0; index < compiled.Packages.Length; index++)
                {
                    token.ThrowIfCancellationRequested();
                    var definition = compiled.Packages[index].Definition;
                    if (definition.SvgResources.ById.IsEmpty) continue;
                    svgOwners.Add(PackageSvgResources.LoadWithDevice(definition.Contents, definition.SvgResources,
                        SvgResourceBudget.Default, device, budget, natives[index].Images, token));
                }
                if (svgOwners.Count != 0) svgResources = new(svgOwners, device);
            }
        }
    }

    /// <summary>按正式渲染的优先级提取包内和附加字体，供绘制与独立文字测量共用。</summary>
    public static ReadOnlyMemory<byte>[] CollectFonts(ProjectSnapshot snapshot, IReadOnlyList<ReadOnlyMemory<byte>>? extraFonts = null) =>
    [
        .. snapshot.Effects.Packages.SelectMany(package => package.Files)
            .Where(file => file.Role == "font").Select(file => file.Content.AsMemory()),
        .. extraFonts ?? [],
    ];

    private sealed class MeasurementGeometryProvider(SkiaSceneGeometry geometry, bool layout,
        string? lineId, string? cueId) : ILineGeometryProvider, IDisposable
    {
        public SceneFrame GetSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId = null)
            => geometry.GetMeasurementSceneFrame(snapshot, timeUs, layout, lineId ?? editingLineId, cueId);
        public LineRenderGeometry? GetLineGeometry(ProjectSnapshot snapshot, string id)
            => GetSceneFrame(snapshot, 0, id).Lines.FirstOrDefault(line => line.Frame.Line?.Id == id)?.Geometry;
        public void Dispose() => geometry.Dispose();
    }
}
