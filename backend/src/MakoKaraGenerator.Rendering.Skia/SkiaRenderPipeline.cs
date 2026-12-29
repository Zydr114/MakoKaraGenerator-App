using System.Buffers;
using System.Collections.Immutable;
using System.Runtime.ExceptionServices;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Text;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;
using static MakoKaraGenerator.Rendering.Skia.SkiaColors;
using static MakoKaraGenerator.Rendering.Skia.SkiaGradientFactory;
using static MakoKaraGenerator.Rendering.Skia.SkiaWipeRenderer;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Core.Effects;
using static MakoKaraGenerator.Rendering.Skia.SkiaTextWarpRenderer;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>
/// Skia 渲染后端：把项目快照与时刻画成一帧像素。
/// </summary>
/// <remarks>
/// <para>
/// 实现 docs/development.md §9.4 的两阶段策略：<b>整行文本只整形一次并确定元素边界，
/// 再在稳定布局上做逐字裁切</b>。因此高亮推进时整行不会重排、不会跳动，
/// 也不需要在每个元素上重复排版。
/// </para>
/// <para>
/// 绘制坐标始终是<b>画布坐标</b>：目标尺寸与画布尺寸的比值被施加在画布变换上。
/// 于是"整画布导出"与"缩小预览"走的是同一段几何代码，草稿预览只是同一张画面的缩略图
/// （docs/development.md §10.3）。
/// </para>
/// <para>
/// 样式全部来自<b>快照</b>（基线 → 行覆盖 → 元素覆盖），请求里不再单独携带样式：
/// 样式现在属于工程数据，"用哪一份样式"因此只有唯一来源（ADR-0024）。
/// </para>
/// <para>
/// 除单次渲染期间的本帧背景作用域外，本类型不保存与帧有关的可变状态，因此可以从界面线程（预览）与
/// 后台线程（导出）各持一个实例安全调用。布局引擎本身不跨线程共享（native 字体对象，
/// docs/decisions.md ADR-0007 的教训）。
/// </para>
/// <para>
/// 整形、布局与测量在 <see cref="SkiaSceneGeometry" /> 里；本类型只负责绘制，持有一个与渲染设备共用同步对象的
/// 几何实例，并把 <see cref="ILineGeometryProvider" /> 的调用转交给它。只需要几何的调用方应直接使用
/// <see cref="SkiaSceneGeometry" />，不必为此创建绘制管线。
/// </para>
/// </remarks>
public sealed partial class SkiaRenderPipeline : IRenderPipeline, ILineGeometryProvider, ISceneImageCapture, IFastPixelFormatSupport, IDisposable
{
    private readonly SkiaSceneGeometry _geometry;
    private readonly IBackgroundFrameSourceResolver _backgroundResolver;
    private readonly bool _ownsBackgroundResolver;
    private readonly ImageSurfaceBudgetSession _surfaceBudget;
    private readonly bool _ownsSurfaceBudget;
    private readonly SceneImageEffectResources? _imageEffects;
    private readonly SkiaImageEffectsFactory _imageEffectsFactory;
    private readonly SkiaTextWarpRenderer _textWarp = new();
    private readonly SkiaWipeRenderer _wipe;
    private readonly SkiaOverlayRenderer _overlays;
    private readonly ISkiaRenderDevice _device;
    private readonly SkiaRenderDeviceLifetime? _deviceLifetime;
    private readonly Lazy<SceneOpacityProgram> _isolationResources = new(static () => new());
    private readonly Lazy<SceneGlowPartitionProgram> _glowPartitionProgram = new(static () => new());
    private readonly SceneCompositionProgram _compositionProgram;
    // 关闭时（正式预览／导出）图、材质与空原始部件判定都不为检查同步提交或读回中间产物。
    private readonly bool _graphPixelChecks;
    private readonly SkiaBackgroundFrameController _backgroundFrames;
    private static readonly Lazy<SKRuntimeEffect> Nv12PackEffect = new(static () =>
    {
        const string source = """
            uniform shader src;
            uniform float uHeight;
            half4 main(float2 p) {
                float px = floor(p.x);
                float py = floor(p.y);
                if (py < uHeight) {
                    float x0 = px * 4.0 + 0.5;
                    float y = py + 0.5;
                    float3 c0 = src.eval(float2(x0,       y)).rgb;
                    float3 c1 = src.eval(float2(x0 + 1.0, y)).rgb;
                    float3 c2 = src.eval(float2(x0 + 2.0, y)).rgb;
                    float3 c3 = src.eval(float2(x0 + 3.0, y)).rgb;
                    const float3 kY = float3(0.25678824, 0.50412941, 0.09790588);
                    const float offY = 16.0 / 255.0;
                    return half4(
                        clamp(dot(c0, kY) + offY, 0.0, 1.0),
                        clamp(dot(c1, kY) + offY, 0.0, 1.0),
                        clamp(dot(c2, kY) + offY, 0.0, 1.0),
                        clamp(dot(c3, kY) + offY, 0.0, 1.0));
                } else {
                    float uy = py - uHeight;
                    float x0 = px * 4.0 + 1.0;
                    float y0 = uy * 2.0 + 1.0;
                    float3 a = src.eval(float2(x0,       y0)).rgb;
                    float3 b = src.eval(float2(x0 + 2.0, y0)).rgb;
                    const float3 kU = float3(-0.14822353, -0.29099216,  0.43921569);
                    const float3 kV = float3( 0.43921569, -0.36778824, -0.07142745);
                    const float offUV = 128.0 / 255.0;
                    return half4(
                        clamp(dot(a, kU) + offUV, 0.0, 1.0),
                        clamp(dot(a, kV) + offUV, 0.0, 1.0),
                        clamp(dot(b, kU) + offUV, 0.0, 1.0),
                        clamp(dot(b, kV) + offUV, 0.0, 1.0));
                }
            }
            """;
        return SKRuntimeEffect.CreateShader(source, out string? error)
            ?? throw new InvalidOperationException($"无法编译 NV12 打包着色器：{error}");
    });

    private static readonly Lazy<SKRuntimeEffect> UnpremultiplyEffect = new(static () =>
    {
        const string source = """
            uniform shader src;
            half4 main(float2 p) {
                float4 c = src.eval(p);
                float a = c.a;
                if (a <= 0.0) return half4(0.0);
                if (a >= 1.0) return half4(c.rgb, 1.0);
                return half4(clamp(c.rgb / a, 0.0, 1.0), a);
            }
            """;
        return SKRuntimeEffect.CreateShader(source, out string? error)
            ?? throw new InvalidOperationException($"无法编译 Straight Alpha 着色器：{error}");
    });

    private SKSurface? _reusableOutputSurface;
    private SKSurface? _reusableSrgbOutputSurface;
    private SKSurface? _reusableNv12OutputSurface;
    private SKSurface? _reusableStraightOutputSurface;
    private (int Width, int Height) _outputSurfaceKey;
    private bool _disposed;

    /// <summary>创建一个渲染管线。</summary>
    /// <param name="layoutEngine">
    /// 文字布局引擎；为 <see langword="null"/> 时自建一个（此时由本实例负责释放）。
    /// </param>
    /// <param name="backgroundResolver">
    /// 背景帧来源的解析器；为 <see langword="null"/> 时使用只认识图片背景的默认实现。
    /// <b>视频背景将来在组合根传入自己的解析器即可接入</b>，本类的绘制代码不变（ADR-0036）。
    /// 传入的实例由调用方负责释放。
    /// </param>
    /// <param name="surfaceBudget">固定会话中间表面账本；null 时自建，传入时借用且不释放。</param>
    public SkiaRenderPipeline(
        SkiaTextLayoutEngine? layoutEngine = null,
        IBackgroundFrameSourceResolver? backgroundResolver = null,
        ImageSurfaceBudgetSession? surfaceBudget = null)
        : this(layoutEngine, backgroundResolver, surfaceBudget, null, false, null, true) { }

    /// <summary>创建借用帧外固定图资源的生产管线；资源集合由调用方在管线后释放。</summary>
    public SkiaRenderPipeline(SkiaTextLayoutEngine? layoutEngine, IBackgroundFrameSourceResolver? backgroundResolver,
        ImageSurfaceBudgetSession? surfaceBudget, SceneImageEffectResources? imageEffects, bool ownsLayoutEngine = false,
        SceneSvgEffectResources? svgEffects = null)
        : this(layoutEngine, backgroundResolver, surfaceBudget, imageEffects, ownsLayoutEngine, null, true, svgEffects: svgEffects) { }

    internal SkiaRenderPipeline(SkiaTextLayoutEngine? layoutEngine, IBackgroundFrameSourceResolver? backgroundResolver,
        ImageSurfaceBudgetSession? surfaceBudget, SceneImageEffectResources? imageEffects, bool ownsLayoutEngine,
        ISkiaRenderDevice? device, bool ownsDevice, SkiaSceneGeometry.LayoutCache? layouts = null, SceneSvgEffectResources? svgEffects = null,
        bool graphPixelChecks = true, bool? ownsBackgroundResolver = null)
    {
        // Create the shared device before allocating any other native resource. A failed
        // explicit Vulkan initialization therefore cannot leak the layout engine or budget.
        _device = device ?? SkiaRenderDeviceFactory.Create();
        _wipe = new(() => _device.Info.Backend.Equals("vulkan", StringComparison.OrdinalIgnoreCase));
        _deviceLifetime = device is null || ownsDevice ? new(_device) : null;
        _ownsBackgroundResolver = ownsBackgroundResolver ?? (backgroundResolver is null);
        _ownsSurfaceBudget = surfaceBudget is null;
        _imageEffects = imageEffects;
        _imageEffectsFactory = new(this, ValidateRequestOnce);
        _graphPixelChecks = graphPixelChecks;
        SkiaSceneGeometry? initializedGeometry = null;
        ImageSurfaceBudgetSession? initializedBudget = null;
        IBackgroundFrameSourceResolver? initializedResolver = null;
        try
        {
            // 几何与绘制共用排版引擎，因此也共用渲染设备的同步对象。
            _geometry = initializedGeometry = new(layoutEngine, ownsLayoutEngine, layouts, _device.SynchronizationRoot);
            _backgroundResolver = initializedResolver = backgroundResolver ?? new BackgroundFrameSourceResolver();
            _backgroundFrames = new(_backgroundResolver, _device is CpuSkiaRenderDevice);
            _surfaceBudget = initializedBudget = surfaceBudget ?? new();
            _overlays = new(_device, imageEffects, svgEffects, _surfaceBudget.Limits);
            _compositionProgram = new(_device, _surfaceBudget.Limits, _deviceLifetime, pixelChecks: graphPixelChecks);
        }
        catch
        {
            _overlays?.Dispose();
            initializedGeometry?.Dispose();
            if (_ownsSurfaceBudget) initializedBudget?.Dispose();
            if (_ownsBackgroundResolver) initializedResolver?.Dispose();
            _deviceLifetime?.Dispose();
            throw;
        }
    }

    /// <inheritdoc/>
    public string BackendName => _device.Info.Backend.Equals("vulkan", StringComparison.OrdinalIgnoreCase)
        ? "Skia（Vulkan Ganesh GPU）" : "Skia（CPU 光栅）";

    /// <inheritdoc/>
    public bool SupportsNv12Output => true;

    /// <inheritdoc/>
    public bool SupportsStraightBgraOutput => _device is VulkanSkiaRenderDevice;

    /// <inheritdoc/>
    public RenderFrame Render(RenderRequest request) => RenderCore(request, null);

    private RenderFrame RenderCore(RenderRequest request, SceneFrame? measuredScene, Func<long, SceneFrame>? measureSample = null)
    {
        lock (_device.SynchronizationRoot)
            return RenderToOutput(request, measuredScene, (surface, info, target, diagnostics) =>
            {
                bool wantNv12 = request.OutputFormat == PixelFormat.Nv12
                    && !request.TransparentBackground
                    && target.PixelWidth % 4 == 0
                    && target.PixelHeight % 2 == 0;
                bool wantStraightGpu = request.OutputFormat == PixelFormat.Bgra8888Straight
                    && request.TransparentBackground
                    && _device is VulkanSkiaRenderDevice;

                SKSurface srgb = _reusableSrgbOutputSurface ?? _device.CreateSurface(info);
                _reusableSrgbOutputSurface = null;
                try
                {
                    // 先在 GPU / SkRasterPipeline 中将线性 RgbaF16 Blit 到 8-bit sRGB 表面：
                    // 避免 Skia 直接 ReadPixels(RgbaF16 -> Bgra8888 sRGB) 走慢速 16.6MB PCIe 传回 + 标量 skcms 转换。
                    using (var image = surface.Snapshot() ?? throw new InvalidOperationException("无法固定线性渲染输出帧。"))
                    using (var copy = new SKPaint { BlendMode = SKBlendMode.Src, IsAntialias = false })
                        srgb.Canvas.DrawImage(image, 0, 0, copy);

                    if (wantNv12)
                    {
                        if (_device is VulkanSkiaRenderDevice)
                        {
                            var frame = ReadGpuPackedNv12Frame(srgb, target, request.TimeUs, diagnostics);
                            _reusableSrgbOutputSurface = srgb;
                            return frame;
                        }
                        else
                        {
                            var frame = ReadCpuConvertedNv12Frame(srgb, info, target, request.TimeUs, diagnostics);
                            _reusableSrgbOutputSurface = srgb;
                            return frame;
                        }
                    }

                    if (wantStraightGpu)
                    {
                        var frame = ReadGpuStraightBgraFrame(srgb, target, request.TimeUs, diagnostics);
                        _reusableSrgbOutputSurface = srgb;
                        return frame;
                    }

                    int stride = checked(target.PixelWidth * 4);
                    byte[] buffer = ArrayPool<byte>.Shared.Rent(checked(stride * target.PixelHeight));
                    try
                    {
                        unsafe
                        {
                            fixed (byte* pixels = buffer)
                                if (!_device.ReadPixels(srgb, info, (IntPtr)pixels, stride))
                                    throw new InvalidOperationException($"Skia {_device.Info.Backend} 表面 readback 失败（{_device.Info}）。");
                        }
                        _reusableSrgbOutputSurface = srgb;
                        return new RenderFrame(buffer, target, PixelFormat.Bgra8888Premultiplied, request.TimeUs, pooledBuffer: true)
                        { MaterialDiagnostics = diagnostics.Materials, ImageEffectDiagnostics = diagnostics.Images, DiagnosticSnapshot = diagnostics.Scene };
                    }
                    catch
                    {
                        ArrayPool<byte>.Shared.Return(buffer);
                        throw;
                    }
                }
                catch
                {
                    srgb.Dispose();
                    throw;
                }
            }, measureSample);
    }

    private RenderFrame ReadGpuPackedNv12Frame(SKSurface srgbSurface, RenderTarget target, long timeUs, DrawDiagnostics diagnostics)
    {
        int width = target.PixelWidth;
        int height = target.PixelHeight;
        int packedWidth = width / 4;
        int packedHeight = height * 3 / 2;
        SKImageInfo packedInfo = new(packedWidth, packedHeight, SKColorType.Rgba8888, SKAlphaType.Premul);
        SKSurface nv12Surface = _reusableNv12OutputSurface ?? _device.CreateSurface(packedInfo);
        _reusableNv12OutputSurface = null;
        byte[] buffer = ArrayPool<byte>.Shared.Rent(checked(width * height * 3 / 2));
        try
        {
            DrawPackedNv12FromSrgb(srgbSurface, nv12Surface, width, height);
            unsafe
            {
                fixed (byte* pixels = buffer)
                    if (!_device.ReadPixels(nv12Surface, packedInfo, (IntPtr)pixels, width))
                        throw new InvalidOperationException($"Skia {_device.Info.Backend} NV12 表面 readback 失败（{_device.Info}）。");
            }
            _reusableNv12OutputSurface = nv12Surface;
            return new RenderFrame(buffer, target, PixelFormat.Nv12, timeUs, pooledBuffer: true)
            { MaterialDiagnostics = diagnostics.Materials, ImageEffectDiagnostics = diagnostics.Images, DiagnosticSnapshot = diagnostics.Scene };
        }
        catch
        {
            nv12Surface.Dispose();
            ArrayPool<byte>.Shared.Return(buffer);
            throw;
        }
    }

    private static void DrawPackedNv12FromSrgb(SKSurface srgbSurface, SKSurface nv12Surface, int width, int height)
    {
        int packedWidth = width / 4;
        int packedHeight = height * 3 / 2;
        using var srgbImage = srgbSurface.Snapshot() ?? throw new InvalidOperationException("无法固定 sRGB 渲染输出帧。");
        using var srcShader = srgbImage.ToShader(SKShaderTileMode.Clamp, SKShaderTileMode.Clamp,
            new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.None));
        var children = new SKRuntimeEffectChildren(Nv12PackEffect.Value) { ["src"] = srcShader };
        var uniforms = new SKRuntimeEffectUniforms(Nv12PackEffect.Value) { ["uHeight"] = (float)height };
        using var shader = Nv12PackEffect.Value.ToShader(uniforms, children)
            ?? throw new InvalidOperationException("无法创建 NV12 打包着色器实例。");
        using var paint = new SKPaint { Shader = shader, BlendMode = SKBlendMode.Src, IsAntialias = false };
        nv12Surface.Canvas.DrawRect(0, 0, packedWidth, packedHeight, paint);
    }

    /// <summary>
    /// 零拷贝导出专用：把整帧直接渲染并打包到原生 Vulkan packed-NV12 目标表面，正常帧零 CPU ReadPixels；
    /// 仅在低频预览采样时才额外读回一帧 BGRA。
    /// </summary>
    internal GpuZeroCopyFrameResult RenderToPackedNv12Target(RenderRequest request, SKSurface packedNv12Surface, bool capturePreviewBgra)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(packedNv12Surface);
        lock (_device.SynchronizationRoot)
            return RenderToOutput(request, null, (surface, info, target, diagnostics) =>
            {
                SKSurface srgb = _reusableSrgbOutputSurface ?? _device.CreateSurface(info);
                _reusableSrgbOutputSurface = null;
                RenderFrame? preview = null;
                try
                {
                    using (var image = surface.Snapshot() ?? throw new InvalidOperationException("无法固定线性渲染输出帧。"))
                    using (var copy = new SKPaint { BlendMode = SKBlendMode.Src, IsAntialias = false })
                        srgb.Canvas.DrawImage(image, 0, 0, copy);

                    DrawPackedNv12FromSrgb(srgb, packedNv12Surface, target.PixelWidth, target.PixelHeight);

                    if (capturePreviewBgra)
                    {
                        int stride = checked(target.PixelWidth * 4);
                        byte[] buffer = ArrayPool<byte>.Shared.Rent(checked(stride * target.PixelHeight));
                        try
                        {
                            unsafe
                            {
                                fixed (byte* pixels = buffer)
                                    if (!_device.ReadPixels(srgb, info, (IntPtr)pixels, stride))
                                        throw new InvalidOperationException($"Skia {_device.Info.Backend} 导出预览 readback 失败。");
                            }
                            preview = new RenderFrame(buffer, target, PixelFormat.Bgra8888Premultiplied, request.TimeUs, pooledBuffer: true);
                        }
                        catch
                        {
                            ArrayPool<byte>.Shared.Return(buffer);
                            throw;
                        }
                    }

                    _reusableSrgbOutputSurface = srgb;
                    return new GpuZeroCopyFrameResult
                    {
                        TimeUs = request.TimeUs,
                        RepeatedPrevious = false,
                        MaterialDiagnostics = diagnostics.Materials,
                        ImageEffectDiagnostics = diagnostics.Images,
                        DiagnosticSnapshot = diagnostics.Scene,
                        PreviewFrame = preview,
                    };
                }
                catch
                {
                    preview?.Dispose();
                    srgb.Dispose();
                    throw;
                }
            });
    }

    private RenderFrame ReadCpuConvertedNv12Frame(SKSurface srgbSurface, SKImageInfo srgbInfo, RenderTarget target, long timeUs, DrawDiagnostics diagnostics)
    {
        int width = target.PixelWidth;
        int height = target.PixelHeight;
        int bgraStride = checked(width * 4);
        int bgraBytes = checked(bgraStride * height);
        int nv12Bytes = checked(width * height * 3 / 2);
        byte[] bgra = ArrayPool<byte>.Shared.Rent(bgraBytes);
        byte[] nv12 = ArrayPool<byte>.Shared.Rent(nv12Bytes);
        try
        {
            unsafe
            {
                fixed (byte* pixels = bgra)
                    if (!_device.ReadPixels(srgbSurface, srgbInfo, (IntPtr)pixels, bgraStride))
                        throw new InvalidOperationException($"Skia {_device.Info.Backend} 表面 readback 失败（{_device.Info}）。");
            }
            ConvertBgraToNv12Bt601(bgra.AsSpan(0, bgraBytes), nv12.AsSpan(0, nv12Bytes), width, height);
            return new RenderFrame(nv12, target, PixelFormat.Nv12, timeUs, pooledBuffer: true)
            { MaterialDiagnostics = diagnostics.Materials, ImageEffectDiagnostics = diagnostics.Images, DiagnosticSnapshot = diagnostics.Scene };
        }
        catch
        {
            ArrayPool<byte>.Shared.Return(nv12);
            throw;
        }
        finally
        {
            ArrayPool<byte>.Shared.Return(bgra);
        }
    }

    private static void ConvertBgraToNv12Bt601(ReadOnlySpan<byte> bgra, Span<byte> nv12, int width, int height)
    {
        int yPlaneSize = width * height;
        int stride = width * 4;
        Span<byte> yPlane = nv12[..yPlaneSize];
        Span<byte> uvPlane = nv12[yPlaneSize..];

        for (int y = 0; y < height; y += 2)
        {
            int row0 = y * stride;
            int row1 = row0 + stride;
            int yOut0 = y * width;
            int yOut1 = yOut0 + width;
            int uvOut = (y >> 1) * width;

            for (int x = 0; x < width; x += 2)
            {
                int i00 = row0 + (x << 2);
                int i01 = i00 + 4;
                int i10 = row1 + (x << 2);
                int i11 = i10 + 4;

                int b00 = bgra[i00], g00 = bgra[i00 + 1], r00 = bgra[i00 + 2];
                int b01 = bgra[i01], g01 = bgra[i01 + 1], r01 = bgra[i01 + 2];
                int b10 = bgra[i10], g10 = bgra[i10 + 1], r10 = bgra[i10 + 2];
                int b11 = bgra[i11], g11 = bgra[i11 + 1], r11 = bgra[i11 + 2];

                yPlane[yOut0 + x]     = (byte)(((66 * r00 + 129 * g00 + 25 * b00 + 128) >> 8) + 16);
                yPlane[yOut0 + x + 1] = (byte)(((66 * r01 + 129 * g01 + 25 * b01 + 128) >> 8) + 16);
                yPlane[yOut1 + x]     = (byte)(((66 * r10 + 129 * g10 + 25 * b10 + 128) >> 8) + 16);
                yPlane[yOut1 + x + 1] = (byte)(((66 * r11 + 129 * g11 + 25 * b11 + 128) >> 8) + 16);

                int rAvg = (r00 + r01 + r10 + r11 + 2) >> 2;
                int gAvg = (g00 + g01 + g10 + g11 + 2) >> 2;
                int bAvg = (b00 + b01 + b10 + b11 + 2) >> 2;

                uvPlane[uvOut + x]     = (byte)Math.Clamp(((-38 * rAvg - 74 * gAvg + 112 * bAvg + 128) >> 8) + 128, 0, 255);
                uvPlane[uvOut + x + 1] = (byte)Math.Clamp(((112 * rAvg - 94 * gAvg - 18 * bAvg + 128) >> 8) + 128, 0, 255);
            }
        }
    }

    private RenderFrame ReadGpuStraightBgraFrame(SKSurface srgbSurface, RenderTarget target, long timeUs, DrawDiagnostics diagnostics)
    {
        int width = target.PixelWidth;
        int height = target.PixelHeight;
        int stride = checked(width * 4);
        SKImageInfo straightInfo = new(width, height, SKColorType.Bgra8888, SKAlphaType.Premul, SkiaColorSpaces.Srgb);
        SKSurface straightSurface = _reusableStraightOutputSurface ?? _device.CreateSurface(straightInfo);
        _reusableStraightOutputSurface = null;
        byte[] buffer = ArrayPool<byte>.Shared.Rent(checked(stride * height));
        try
        {
            using var srgbImage = srgbSurface.Snapshot() ?? throw new InvalidOperationException("无法固定 sRGB 渲染输出帧。");
            using var srcShader = srgbImage.ToShader(SKShaderTileMode.Clamp, SKShaderTileMode.Clamp,
                new SKSamplingOptions(SKFilterMode.Nearest, SKMipmapMode.None));
            var children = new SKRuntimeEffectChildren(UnpremultiplyEffect.Value) { ["src"] = srcShader };
            using var shader = UnpremultiplyEffect.Value.ToShader(new SKRuntimeEffectUniforms(UnpremultiplyEffect.Value), children)
                ?? throw new InvalidOperationException("无法创建 Straight Alpha 着色器实例。");
            using var paint = new SKPaint { Shader = shader, BlendMode = SKBlendMode.Src, IsAntialias = false };
            straightSurface.Canvas.DrawRect(0, 0, width, height, paint);
            unsafe
            {
                fixed (byte* pixels = buffer)
                    if (!_device.ReadPixels(straightSurface, straightInfo, (IntPtr)pixels, stride))
                        throw new InvalidOperationException($"Skia {_device.Info.Backend} Straight Alpha 表面 readback 失败（{_device.Info}）。");
            }
            _reusableStraightOutputSurface = straightSurface;
            return new RenderFrame(buffer, target, PixelFormat.Bgra8888Straight, timeUs, pooledBuffer: true)
            { MaterialDiagnostics = diagnostics.Materials, ImageEffectDiagnostics = diagnostics.Images, DiagnosticSnapshot = diagnostics.Scene };
        }
        catch
        {
            straightSurface.Dispose();
            ArrayPool<byte>.Shared.Return(buffer);
            throw;
        }
    }

    /// <summary>双阶段预览端口输出：BeginFrame 锁定槽位并录制绘制，Commit 完成单次捕获与拆分计时。</summary>
    internal PreviewRenderFrame RenderToPreview(RenderRequest request, IPreviewPort port, long? prepareStartTimestamp = null)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(port);
        long startTimestamp = prepareStartTimestamp ?? System.Diagnostics.Stopwatch.GetTimestamp();
        lock (_device.SynchronizationRoot)
        {
            request = PreparedShutterExposure.ResolveForDrawing(request);
            ValidateRenderPreconditions(request, out Composition composition, out RenderTarget target);
            SKColorType colorType = PreviewTransportSelector.ToSkColorType(port.PoolInfo.PixelFormat);
            SKImageInfo info = new(target.PixelWidth, target.PixelHeight, colorType, SKAlphaType.Premul, SkiaColorSpaces.Srgb);
            using IPreviewFrameTarget frameTarget = port.BeginFrame(_device, info, target);
            var key = (target.PixelWidth, target.PixelHeight);
            if (_outputSurfaceKey != key)
                ReleaseOutputSurface();
            SKSurface linear = _reusableOutputSurface ?? _device.CreateSurface(SkiaColorSpaces.LinearColor(target.PixelWidth, target.PixelHeight));
            _reusableOutputSurface = null;
            try
            {
                DrawDiagnostics diagnostics = DrawExposureToSurface(linear, request, composition, target, null);
                using var image = linear.Snapshot() ?? throw new InvalidOperationException("无法固定线性预览帧。");
                using var copy = new SKPaint { BlendMode = SKBlendMode.Src, IsAntialias = false };
                frameTarget.Surface.Canvas.DrawImage(image, 0, 0, copy);
                long beforeCommit = System.Diagnostics.Stopwatch.GetTimestamp();
                PreviewFrameLease lease = frameTarget.Commit();
                long afterCommit = System.Diagnostics.Stopwatch.GetTimestamp();
                ReleaseOutputSurface();
                _outputSurfaceKey = key;
                _reusableOutputSurface = linear;
                var timings = new PreviewFrameTimings(
                    ElapsedMicroseconds(startTimestamp, beforeCommit),
                    ElapsedMicroseconds(beforeCommit, afterCommit));
                return new PreviewRenderFrame(target, request.TimeUs, lease, timings)
                {
                    MaterialDiagnostics = diagnostics.Materials,
                    ImageEffectDiagnostics = diagnostics.Images,
                    DiagnosticSnapshot = diagnostics.Scene,
                };
            }
            catch
            {
                linear.Dispose();
                throw;
            }
        }
    }

    internal static long ElapsedMicroseconds(long startTimestamp, long endTimestamp)
    {
        long delta = Math.Max(0, endTimestamp - startTimestamp);
        return checked((long)((Int128)delta * 1_000_000 / System.Diagnostics.Stopwatch.Frequency));
    }

    private sealed record DrawDiagnostics(ImmutableArray<RenderMaterialDiagnostic> Materials,
        ImmutableArray<RenderImageEffectDiagnostic> Images, RuntimeDiagnosticSnapshot Scene);

    private void ValidateRenderPreconditions(RenderRequest request, out Composition composition, out RenderTarget target)
    {
        ArgumentNullException.ThrowIfNull(request);
        ObjectDisposedException.ThrowIf(_disposed, this);

        request.CancellationToken.ThrowIfCancellationRequested();
        ValidateRequestOnce(request);
        ValidateNativeOnce(request.PreparedFrame);
        if (_imageEffects is null && request.PreparedFrame is { ImageEffects.IsEmpty: false } pending)
        {
            var owner = pending.ImageEffects[0];
            throw new EffectFailureException(owner.InstanceId, owner.ArtifactHash, "RenderImageEffects", request.TimeUs,
                "ImageEffectResourcesRequired", new PreparedFrameException("ImageEffectResourcesRequired", "生产图效果需要当前修订的固定程序集合，不能忽略图绑定。"), owner.PackageIdentity);
        }

        if (_imageEffects is null && request.PreparedFrame is { Materials.IsEmpty: false } materialFrame)
        {
            var owner = materialFrame.Materials[0];
            throw owner.Owner.Failure("RenderMaterials", request.TimeUs,
                "MaterialResourcesRequired", new PreparedFrameException("MaterialResourcesRequired", "材质须提供真实固定程序集合，不能绘制白色种子。"));
        }
        if (_imageEffects is null && request.PreparedFrame is { BaseMaterials.IsEmpty: false } baseMaterialFrame)
        {
            var binding = baseMaterialFrame.BaseMaterials[0];
            throw binding.Owner.Failure("RenderMaterials", request.TimeUs, "MaterialResourcesRequired",
                MaterialTargetError(new PreparedFrameException("MaterialResourcesRequired", "Base 材质须有固定程序集合。"),
                    new Scripting.V2.TextTarget.Base(binding.Target), "MaterialResourcesRequired"));
        }
        if (_imageEffects is null && request.PreparedFrame?.MaterialLayers.FirstOrDefault(
                layer => layer.Write.Opacity > 0 && layer.Write.Material is Scripting.MaterialValue.PackageMaterial) is { } layer)
            throw layer.Owner.Failure("RenderMaterials", request.TimeUs, "MaterialResourcesRequired",
                new PreparedFrameException("MaterialResourcesRequired", "临时包材质层须有固定程序集合。"));
        composition = request.Project.Composition;
        target = request.ResolveTarget();

        if (target.PixelWidth <= 0 || target.PixelHeight <= 0)
        {
            throw new InvalidOperationException($"渲染目标尺寸非法：{target.PixelWidth}×{target.PixelHeight}。");
        }
    }

    private DrawDiagnostics DrawSceneToSurface(SKSurface surface, RenderRequest request, Composition composition, RenderTarget target,
        SceneFrame? measuredScene, ImageSurfaceBudgetFrame frameResources, SkiaOverlayRenderer.SvgRenderWorkBudget svgWork,
        GroupCompositionBudget? sharedWork)
    {
        using var backgroundScope = _backgroundFrames.BeginBackgroundFrameScope(request);
        ImmutableArray<RenderImageEffectDiagnostic> imageDiagnostics = [];
        ImmutableArray<RenderMaterialDiagnostic> materialDiagnostics = [];
        RuntimeDiagnosticSnapshot sceneDiagnostics = request.PreparedFrame?.DiagnosticSnapshot ?? RuntimeDiagnosticSnapshot.Empty;

        SKCanvas canvas = surface.Canvas;
        using var canvasState = new SKAutoCanvasRestore(canvas, true);
        canvas.ClipRect(new(0, 0, target.PixelWidth, target.PixelHeight));

        // 透明输出（EXPORT-07）：从全透明开始，并且下面不画背景层。
        canvas.Clear(
            request.TransparentBackground
                ? SKColors.Transparent
                : ToSkColor(composition.BackgroundColor));

        double scaleX = target.ScaleXOf(composition);
        double scaleY = target.ScaleYOf(composition);

        canvas.Scale((float)scaleX, (float)scaleY);

        // 先背景后歌词：背景色已在 Clear 时铺满画布，背景图是它上面的一层。
        // 透明输出时两层都不画——底色与背景图都算"背景"。
        if (!request.TransparentBackground)
        {
            _backgroundFrames.DrawBackground(canvas, request, composition);
        }

        // 主绘制包含材质/图等嵌套阶段，不包含背景取帧、快照复制和最终输出提交/回读。
        using var drawing = PerformanceTelemetry.Measure(PerformancePhase.Draw);
        using var spriteImages = _overlays.BorrowSpriteImages(request, frameResources);
        using var svgInputs = _overlays.BorrowSvgInputs(request, frameResources);
        using var backdropFrame = CaptureSceneBackdrop(surface, request, frameResources, svgWork, sharedWork);
        var plan = BuildRenderFramePlan(request, measuredScene);
        bool hasSurfaces = request.PreparedFrame?.OverlayBatches.Any(static batch => batch is Scripting.V2.TextSurfaceBatch) == true;
        bool hasReplacements = request.PreparedFrame is { Replacements.IsEmpty: false }
            && plan.Objects.Values.Any(static step => step.Replacements is not null);
        var work = (hasSurfaces || hasReplacements) && backdropFrame is null ? sharedWork ?? new GroupCompositionBudget() : null;
        using var passes = work is null ? null : frameResources.BeginScenePassBudget(() => work.Pass());
        if (hasSurfaces || hasReplacements)
        {
            var upstream = new ImageSceneRun(request, frameResources, null, surface, plan);
            frameResources.DrawTextSurface = (destination, batch) => DrawTextSurfaceBatch(destination, upstream, batch);
        }
        _overlays.DrawOverlays(canvas, request, Scripting.OverlayLayer.BehindText, frameResources, svgWork);
        imageDiagnostics = ExecuteFramePlan(plan, surface, request, frameResources, backdropFrame, out var drawingDiagnostics, out materialDiagnostics);
        sceneDiagnostics = sceneDiagnostics.Append(drawingDiagnostics);
        _overlays.DrawOverlays(canvas, request, Scripting.OverlayLayer.AboveText, frameResources, svgWork);
        if (request.PreparedFrame is { } preparedVisuals)
            foreach (var batch in preparedVisuals.OverlayBatches.OfType<Scripting.V2.DynamicVisualBatch>())
                if (batch.Placement == Scripting.V2.VisualLayer.Foreground)
                    _overlays.DrawDynamic(canvas, request, batch);


        return new(materialDiagnostics, imageDiagnostics, sceneDiagnostics);
    }

    private T RenderToOutput<T>(RenderRequest request, SceneFrame? measuredScene,
        Func<SKSurface, SKImageInfo, RenderTarget, DrawDiagnostics, T> output, Func<long, SceneFrame>? measureSample = null)
    {
        request = PreparedShutterExposure.ResolveForDrawing(request);
        ValidateRenderPreconditions(request, out Composition composition, out RenderTarget target);
        SKImageInfo outputInfo = new(target.PixelWidth, target.PixelHeight, SKColorType.Bgra8888, SKAlphaType.Premul, SkiaColorSpaces.Srgb);
        SKImageInfo info = SkiaColorSpaces.LinearColor(target.PixelWidth, target.PixelHeight);
        var key = (target.PixelWidth, target.PixelHeight);
        if (_outputSurfaceKey != key)
            ReleaseOutputSurface();

        SKSurface surface = _reusableOutputSurface ?? _device.CreateSurface(info);
        // A resolver can re-enter Render under the same device lock.
        _reusableOutputSurface = null;
        try
        {
            DrawDiagnostics diagnostics = DrawExposureToSurface(surface, request, composition, target, measuredScene, measureSample);
            T result = output(surface, outputInfo, target, diagnostics);
            _reusableOutputSurface?.Dispose();
            _outputSurfaceKey = key;
            _reusableOutputSurface = surface;
            return result;
        }
        catch
        {
            surface.Dispose();
            throw;
        }
    }

    /// <inheritdoc/>
    public LineRenderGeometry? GetLineGeometry(ProjectSnapshot snapshot, string lineId) => _geometry.GetLineGeometry(snapshot, lineId);

    /// <inheritdoc/>
    public SceneFrame GetSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId = null)
        => _geometry.GetSceneFrame(snapshot, timeUs, editingLineId);

    /// <inheritdoc/>
    public LineRenderGeometry? GetNodeGeometry(ProjectSnapshot snapshot, string nodeId, string? editingLineId = null)
        => _geometry.GetNodeGeometry(snapshot, nodeId, editingLineId);

    /// <inheritdoc/>
    public LineRenderGeometry? GetLocalTransformGeometry(ProjectSnapshot snapshot, string lineId)
        => _geometry.GetLocalTransformGeometry(snapshot, lineId);

    /// <summary>同一几何后端的测量采样接缝；效果会话可使用布局代表或固定编辑行。</summary>
    public SceneFrame GetMeasurementSceneFrame(ProjectSnapshot snapshot, long timeUs, bool layoutReference,
        string? editingLineId = null, string? editingCueId = null)
        => _geometry.GetMeasurementSceneFrame(snapshot, timeUs, layoutReference, editingLineId, editingCueId);

    /// <inheritdoc/>
    public void Dispose()
    {
        lock (_device.SynchronizationRoot) DisposeCore();
        GC.SuppressFinalize(this);
    }

    private void ReleaseOutputSurface()
    {
        _reusableOutputSurface?.Dispose();
        _reusableOutputSurface = null;
        _reusableSrgbOutputSurface?.Dispose();
        _reusableSrgbOutputSurface = null;
        _reusableNv12OutputSurface?.Dispose();
        _reusableNv12OutputSurface = null;
        _reusableStraightOutputSurface?.Dispose();
        _reusableStraightOutputSurface = null;
    }

    private void DisposeCore()
    {
        if (_disposed)
        {
            return;
        }

        _disposed = true;
        _lastFamilies = null;
        _lastPartitions = null;
        Exception? error = SkiaNativeResourceCleanup.Run(null,
            ReleaseOutputSurface,
            _alphaReadback.Dispose,
            _compositionProgram.Dispose,
            () => { if (_isolationResources.IsValueCreated) _isolationResources.Value.Dispose(); },
            () => { if (_glowPartitionProgram.IsValueCreated) _glowPartitionProgram.Value.Dispose(); },
            _overlays.Dispose,
            () => { if (_ownsSurfaceBudget) _surfaceBudget.Dispose(); },
            _backgroundFrames.Dispose,
            () => { if (_ownsBackgroundResolver) _backgroundResolver.Dispose(); },
            _geometry.Dispose,
            () => _deviceLifetime?.Dispose());
        if (error is not null)
        {
            ExceptionDispatchInfo.Capture(error).Throw();
        }
    }

    private LineLayout DrawingLayout(SceneLineSample scene, LyricStyle style) => scene.Caption is { } caption
        ? _geometry.GetCaptionLayout(caption)
        : _geometry.GetLineLayout(scene.Frame.Line!, style);

    private void DrawSceneLine(SKCanvas canvas, RenderRequest request, Composition composition, SceneLineSample scene, CapturePaint? capture = null, ImageSurfaceBudgetFrame? resources = null)
    {
        LyricFrameSample sample = scene.Frame;
        if (sample.Line is not { } line || string.IsNullOrEmpty(line.Text))
        {
            return;
        }

        LyricStyle lineStyle = LineBaseStyle(request.Project.LyricStyle, line, scene.Branch);

        lineStyle = StaticStyleProjection.DrawingSeed(lineStyle);
        var layout = DrawingLayout(scene, lineStyle);
        TextLayoutOptions options = layout.Run.Options;
        ShapedLine shaped = layout.Shaped;

        if (shaped.Elements.Count == 0)
        {
            return;
        }

        // 独立文字只有展示时钟，既不采样高亮峰，也不将装载时长转换成演唱进度。
        if (scene.Caption is not null)
        {
            DrawSceneLineContent(canvas, request, composition, scene, capture, resources, sample, line, lineStyle, options, layout);
            return;
        }

        // 扫字线高亮的峰按整行采样求出，正文各条绘制路径共用（P3 设计 §10.3）；注音在 DrawRuby 里另求。
        IReadOnlyList<HighlightPeak> previousHighlight = _wipe.BaseHighlight;
        // 脚本写过扫字样式的元素按准备后的绘制描述取高亮（底字输出优先于元素族），其余按元素覆盖与行样式。
        var prepared = PreparedWipes(request.PreparedFrame, scene.BindingId);
        _wipe.BaseHighlight = BuildHighlights(sample, shaped, token => prepared is not null && token.Index < line.Tokens.Length
            && prepared.TryGetValue(line.Tokens[token.Index].Id, out var wipe) ? wipe : ElementWipe(lineStyle, line, token), options.FontSizePx);
        try
        {
            DrawSceneLineContent(canvas, request, composition, scene, capture, resources, sample, line, lineStyle, options, layout);
        }
        finally
        {
            _wipe.BaseHighlight = previousHighlight;
        }
    }

    private sealed record LineFamilies(PreparedRenderFrame Frame, string? Binding,
        Dictionary<string, TokenFamilyTransform>? Transforms, Dictionary<string, TokenFamilyStyle>? Styles,
        Dictionary<string, TokenGeometrySample>? Warps);
    private LineFamilies? _lastFamilies;

    private LineFamilies? GetLineFamilies(PreparedRenderFrame? prepared, string? binding)
    {
        if (prepared is null) return null;
        if (_lastFamilies is { } cached && ReferenceEquals(cached.Frame, prepared) && cached.Binding == binding) return cached;
        Dictionary<string, TokenFamilyTransform>? familyTransforms = null;
        Dictionary<string, TokenFamilyStyle>? familyStyles = null;
        Dictionary<string, TokenGeometrySample>? warpedFamilies = null;
        foreach (var transform in prepared.TokenTransforms)
            if (transform.Target.BindingId.Value == binding)
                (familyTransforms ??= new(StringComparer.Ordinal)).Add(transform.Target.TokenId.Value, transform);
        foreach (var style in prepared.TokenStyles)
            if (style.Target.BindingId.Value == binding)
                (familyStyles ??= new(StringComparer.Ordinal)).Add(style.Target.TokenId.Value, style);
        var linePlane = prepared.Projections.IsEmpty ? null : prepared.FinalLineGeometry
            .FirstOrDefault(line => line.Target.BindingId.Value == binding)?.BaseGeometry.Mapping?.Plane;
        foreach (var token in prepared.FinalGeometry)
        {
            if (token.WithRuby.BindingId.Value != binding) continue;
            // 整行平面保留整形单元与原有批次，尤其不能切开跨 token 连字。
            if (linePlane is not null && token.Clusters.All(c => c.Geometry.Mapping is { Planar.HasWarp: false } m
                && m.Plane == linePlane) && token.WithRuby.TokenId.Value is { } id
                && !prepared.HierarchyScene.Lines.Any(line => line.BindingId == binding
                    && line.LeadIn?.Units.Any(unit => unit.SyntheticTokenId == id) == true)) continue;
            foreach (var cluster in token.Clusters)
            {
                if (!HasEffectiveWarp(cluster.Geometry.Mapping)) continue;
                (warpedFamilies ??= new(StringComparer.Ordinal)).Add(token.WithRuby.TokenId.Value, token);
                break;
            }
        }
        return _lastFamilies = new(prepared, binding, familyTransforms, familyStyles, warpedFamilies);
    }

    private void DrawSceneLineContent(SKCanvas canvas, RenderRequest request, Composition composition, SceneLineSample scene, CapturePaint? capture,
        ImageSurfaceBudgetFrame? resources, LyricFrameSample sample, LyricLine line, LyricStyle lineStyle, TextLayoutOptions options, LineLayout layout)
    {
        ShapedLine shaped = layout.Shaped;
        ImmutableArray<RubyLayout> ruby = capture?.Recipe.IncludeRuby == false ? [] : layout.Ruby;
        LineRenderGeometry geometry = scene.Geometry!;
        float originX = (float)geometry.OriginX;
        float baselineY = (float)geometry.BaselineY;

        canvas.Save();
        var matrix = geometry.WorldMatrix!.Value;
        canvas.Concat(new SKMatrix((float)matrix.A, (float)matrix.C, (float)matrix.Tx,
            (float)matrix.B, (float)matrix.D, (float)matrix.Ty, 0, 0, 1));

        // 草稿档位关掉抗锯齿：只影响画质成本，不影响几何（roadmap RENDER-04 的底线）。
        bool antialias = request.Quality != RenderQuality.Draft;

        var families = GetLineFamilies(request.PreparedFrame, scene.BindingId);
        ExecuteLinePlan(canvas, request, request.PreparedFrame, scene, shaped, options, ruby,
            lineStyle, composition, originX, baselineY, antialias, families?.Transforms, families?.Styles, capture, families?.Warps, resources ?? capture?.Budget);
        canvas.Restore();
    }

    private static LineSpan? SharedGradientSpan(SceneLineSample scene) =>
        scene.LeadIn?.Geometry is { SharedHorizontalGradientLeft: { } left, SharedHorizontalGradientRight: { } right }
            ? new((float)left, (float)(right - left)) : null;

    /// <summary>
    /// 把有元素级覆盖的元素按它们自己的样式重画一遍（颜色族、描边、阴影、不透明度）。
    /// </summary>
    /// <param name="canvas">目标画布。</param>
    /// <param name="shaped">整行布局。</param>
    /// <param name="options">布局选项。</param>
    /// <param name="sample">时刻采样结果。</param>
    /// <param name="line">当前行。</param>
    /// <param name="originX">整行左端横坐标。</param>
    /// <param name="baselineY">基线纵坐标。</param>
    /// <param name="antialias">是否开抗锯齿。</param>
    /// <param name="lineStyle">行样式，作为元素没有覆盖时的回退。</param>
    /// <param name="composition">当前合成尺寸，用于画布坐标渐变。</param>
    /// <param name="isSungPass">是否为"已唱区域补色"这一遍。</param>
    /// <param name="drawUnitIndices">要绘制的固定单元；default 为整行，空数组不画。</param>
    /// <param name="excludedTokens">已经按独立固定单元绘制的源覆盖。</param>
    /// <param name="capture">显式捕获通道；null 保持常规颜色绘制。</param>
    /// <param name="lineSpan">自动行内前奏与歌词共用的渐变横向范围。</param>
    /// <param name="lineOpacity">在元素覆盖之后应用的行装载因子。</param>
    private void DrawTokenOverrides(
        SKCanvas canvas,
        ShapedLine shaped,
        TextLayoutOptions options,
        LyricFrameSample sample,
        LyricLine line,
        float originX,
        float baselineY,
        bool antialias,
        LyricStyle lineStyle,
        Composition composition,
        bool isSungPass,
        ImmutableArray<int> drawUnitIndices = default, HashSet<int>? excludedTokens = null, CapturePaint? capture = null, LineSpan? lineSpan = null, double lineOpacity = 1)
    {
        foreach (TokenSample token in sample.Tokens)
        {
            if (excludedTokens?.Contains(token.Index) == true) continue;
            if (ElementOverlay(line, token) is not { } overlay)
            {
                continue;
            }

            var bounds = canvas.LocalClipBounds;
            SKRect box = ElementBox(originX, shaped, token, bounds, CapturePadding(lineStyle, overlay, capture));

            // 外层已按每个元素的实际进度剪裁；这里只限定该覆盖自身的装饰区域。
            if (box.Right <= box.Left)
            {
                continue;
            }

            LyricStyle tokenStyle = ResolveElementStyle(lineStyle, overlay);
            float originalOpacity = tokenStyle.Opacity;
            if (lineOpacity != 1) tokenStyle = tokenStyle with { Opacity = (float)(tokenStyle.Opacity * lineOpacity) };

            RgbaColor color = isSungPass ? tokenStyle.SungColor : tokenStyle.UnsungColor;
            GradientSpec? gradient = isSungPass
                ? tokenStyle.SungFill.Gradient
                : tokenStyle.UnsungFill.Gradient;

            canvas.Save();
            canvas.ClipRect(box);
            DrawStyledLine(
                canvas,
                shaped,
                options,
                originX,
                baselineY,
                color,
                gradient,
                tokenStyle,
                composition,
                antialias,
                drawUnitIndices, capture, isSungPass, lineSpan: lineSpan, originalOpacity: originalOpacity);
            canvas.Restore();
        }
    }

    /// <summary>这个元素要脱离整行、按自己的样式重画的覆盖；不需要重画时为 <see langword="null"/>。</summary>
    private static LyricStyleOverride? ElementOverlay(LyricLine line, TokenSample token) =>
        token.Index < line.Tokens.Length && TokenStyleSupport.HasDrawableOverride(line.Tokens[token.Index].StyleOverride)
            ? line.Tokens[token.Index].StyleOverride
            : null;

    /// <summary>元素解析后的羽化比例：元素覆盖写了就用覆盖的值，否则用行样式的。</summary>
    private static double FeatherRatio(LyricStyle lineStyle, LyricLine line, TokenSample token) =>
        token.Index < line.Tokens.Length && line.Tokens[token.Index].StyleOverride?.Wipe?.FeatherRatio is { } ratio
            ? ratio : lineStyle.Wipe.FeatherRatio;

    /// <summary>元素的像素对齐字框；"排除基线"与"重画元素"两遍共用同一个矩形。</summary>
    /// <param name="originX">整行左端横坐标。</param>
    /// <param name="shaped">整行布局。</param>
    /// <param name="token">元素采样。</param>
    /// <param name="bounds">当前剪裁区的上下边界。</param>
    /// <param name="padding">装饰外扩量。</param>
    /// <returns>字框。</returns>
    /// <remarks>
    /// <para>
    /// 两遍的可见区域必须严格互补，否则接缝处会漏出被排除那一遍画的描边／阴影
    /// （实测表现为边界上一列半透明的基线颜色）。
    /// </para>
    /// <para>
    /// 两遍的矩形由同一段算式得出（同一个字框、同一个外扩量），因此严格互补。
    /// 卡拉 OK 进度那条边界不在此列：它是"已唱到哪"，仍按自己的方式画。
    /// </para>
    /// </remarks>
    private static SKRect ElementBox(float originX, ShapedLine shaped, TokenSample token, SKRect bounds, float padding)
    {
        float left = originX + shaped.XAt(token.Utf16Start) - padding;
        float right = originX + shaped.XAt(token.Utf16End) + padding;

        return new SKRect(left, bounds.Top, MathF.Max(right, left), bounds.Bottom);
    }

    /// <summary>关掉进入动画的不透明度图层（只有开过才关）。</summary>
    private static void RestoreAnimationLayer(SKCanvas canvas, bool hasLayer)
    {
        if (hasLayer)
        {
            canvas.Restore();
        }
    }

    internal static (SKColor[] Colors, float[] Positions) HardEdgeStops(GradientSpec gradient, float opacity, double softness)
        => SkiaGradientFactory.HardEdgeStops(new GradientSampler.EvaluatedStops(gradient), opacity, softness);

    internal static SKBitmap CreateBackgroundSnapshot(SKBitmap source)
        => SkiaBackgroundFrameController.CreateBackgroundSnapshot(source);

    internal static Scripting.Affine2 SvgPhysicalMatrix(SKMatrix canvas, Scripting.Affine2 local)
        => SkiaOverlayRenderer.SvgPhysicalMatrix(canvas, local);

    internal bool ForceWipeBand
    {
        get => _wipe.ForceWipeBand;
        set => _wipe.ForceWipeBand = value;
    }

    /// <summary>合成本帧一个真实目标的完整有序实例链，保留之前的替换范围；不调用脚本，不写主画布。</summary>
    /// <remarks>调用者负责依次执行各图、提供前一 TargetColor 及保留其产物；正式父子调度后续接入。</remarks>
    public SkiaGraphSurface CompositeSceneImageEffectChain(RenderRequest request, IReadOnlyList<SceneImageEffectResult> results,
        SceneImageGraphProgram lastProgram, SkiaGraphSurface below, ImageSurfaceBudgetFrame? surfaceBudget = null, double opacity = 1)
    {
        ArgumentNullException.ThrowIfNull(request); ArgumentNullException.ThrowIfNull(results); ArgumentNullException.ThrowIfNull(lastProgram);
        ArgumentNullException.ThrowIfNull(below); ObjectDisposedException.ThrowIf(_disposed, this);
        return _imageEffectsFactory.CompositeSceneImageEffectChain(request, results, lastProgram, below, _surfaceBudget, surfaceBudget, opacity);
    }

    /// <summary>执行本帧真实绑定，产出调用方拥有的图结果；不向主画布自动合成，不调用作者代码。</summary>
    /// <param name="request">匹配的固定准备帧和输出密度。</param><param name="binding">本准备帧的真实实例请求。</param>
    /// <param name="program">帧外固定资源／已编译图及显式捕获配方。</param>
    /// <param name="externalInputs">由调用者提供的下层／包图片及显式外部媒体；未提供媒体／底色时捕获真实工程背景，不补缺失默认。</param>
    /// <param name="previousTarget">同目标上一实例产物；null 表示捕获处理前目标，借用不释放。</param>
    /// <param name="surfaceBudget">本帧共享活动账；null 时自建本次调用的帧账，产物仍保留会话计费。</param>
    public SceneImageEffectResult ExecuteSceneImageEffect(RenderRequest request, PreparedImageEffectBinding binding,
        SceneImageGraphProgram program, IReadOnlyDictionary<string, SkiaGraphInput> externalInputs, SkiaGraphSurface? previousTarget,
        ImageSurfaceBudgetFrame? surfaceBudget = null)
    {
        ArgumentNullException.ThrowIfNull(request); ArgumentNullException.ThrowIfNull(binding); ArgumentNullException.ThrowIfNull(program);
        ArgumentNullException.ThrowIfNull(externalInputs); ObjectDisposedException.ThrowIf(_disposed, this);
        using var ownFrame = surfaceBudget is null ? _surfaceBudget.BeginFrame() : null;
        using var backgroundScope = _backgroundFrames.BeginBackgroundFrameScope(request); // 可用性判断与捕获共用本帧背景，不重复取帧
        var resources = surfaceBudget ?? ownFrame!;
        return _imageEffectsFactory.ExecuteSceneImageEffect(request, binding, program, externalInputs, previousTarget, resources, _backgroundFrames);
    }
}
