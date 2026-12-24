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
    Func<IVideoFrameProvider, IBackgroundFrameSourceResolver>? sharedBackgroundResolverFactory = null)
    : IParallelRenderFrameSessionFactory
{
    private readonly SkiaRenderBackendOptions? _renderBackendOptions = renderBackend is null ? null : SkiaRenderBackendOptions.Parse(renderBackend);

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

    private async Task<IRenderFrameSession> CreateCoreAsync(ProjectSnapshot snapshot, int maxConcurrency, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        var backend = _renderBackendOptions ?? SkiaRenderBackendOptions.FromEnvironment();
        bool vulkan = backend.Backend == SkiaRenderBackend.Vulkan;
        int laneCount = enableGpuPreview ? 1 : Math.Clamp(maxConcurrency, 1, vulkan ? 6 : 8);
        if (gpuPreparation is not null && (!enableGpuPreview || !vulkan))
            throw new InvalidOperationException("GPU 预热只能转移给显式 Vulkan shared preview 会话。");
        PreviewTransportKind? transport = enableGpuPreview
            ? PreviewTransportSelector.Resolve(vulkan ? PreviewWireConventions.ApiVulkan : PreviewWireConventions.ApiCpu, previewTransport)
            : null;
        if (enableGpuPreview) backend = backend with { EnableGpuPreview = true, PreviewTransport = transport };

        ReadOnlyMemory<byte>[] fonts = [
            .. snapshot.Effects.Packages.SelectMany(package => package.Files)
                .Where(file => file.Role == "font").Select(file => file.Content.AsMemory()),
            .. extraFonts ?? [],
        ];
        SkiaTextLayoutEngine? LayoutEngine() => fonts.Length == 0 ? null : new SkiaTextLayoutEngine(fonts);
        SkiaSceneGeometry.LayoutCache sourceLayouts = new();
        bool hasEffects = ProjectRuntimeEffectInputs.Fingerprint(snapshot) is not null;
        var sharedVideo = laneCount > 1 && snapshot.Background.HasVideo && backgroundResolverFactory is null
            ? new SharedVideoFrameProvider(videos, ownsInner: false) : null;
        var lanes = new RenderLane[laneCount];
        CompiledProjectEffects? compiled = null;
        IEvaluatedFrameSource? source = null;
        try
        {
            await CreateLaneAsync(0).ConfigureAwait(false);
            if (laneCount > 1)
            {
                // Device and native resource creation are synchronous within each lane.
                await Task.WhenAll(Enumerable.Range(1, laneCount - 1)
                    .Select(index => Task.Run(() => CreateLaneAsync(index), token))).ConfigureAwait(false);
            }

            if (compiled is not null)
            {
                using var sharedProjection = laneCount > 1
                    ? new PreviewProjectionCache().Bind(snapshot, ProjectRuntimeEffectInputs.Fingerprint(snapshot) ?? "multi-lane")
                    : null;
                Func<IEvaluatedFrameSourceFactory> CreateFrameFactory = () =>
                {
                    object geometryGate = laneCount == 1 ? lanes[0].Device!.SynchronizationRoot : new object();
                    SkiaSceneGeometry Geometry() => new(LayoutEngine(), fonts.Length != 0, sourceLayouts, geometryGate);
                    return layoutReference || editingLineId is not null
                        ? compiled.CreateFactory(() => new MeasurementGeometryProvider(Geometry(), layoutReference, editingLineId, editingCueId),
                            mediaBinding, sourceGeometryFactory: Geometry)
                        : compiled.CreateFactory(Geometry, mediaBinding);
                };
                if (laneCount == 1)
                {
                    source = await CreateFrameFactory().CreateAsync(snapshot, token).ConfigureAwait(false);
                }
                else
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
            }
            token.ThrowIfCancellationRequested();
            return new ProjectRenderSession(snapshot, lanes, source, sharedVideo, enableGpuPreviewBenchmark, enableGpuPreview);
        }
        catch (Exception error)
        {
            try { await ProjectRenderSession.ReleaseLanesAsync(source, lanes.OfType<RenderLane>().ToArray(), sharedVideo).ConfigureAwait(false); }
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
                device = gpuPreparation?.TakeDevice() ?? SkiaRenderDeviceFactory.Create(backend);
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
                lanes[laneIndex] = new RenderLane(renderer, resources, natives, inputs, budget, fixedImages, device, svgResources, svgOwners, gpuPreparation);
            }
            catch (Exception error)
            {
                List<Exception> cleanupFailures = [];
                try { await ProjectRenderSession.ReleaseAsync(null, renderer, resources, fixedImages, inputs, natives, budget, device, svgResources, svgOwners).ConfigureAwait(false); }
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
