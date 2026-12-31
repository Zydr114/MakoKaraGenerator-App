using SkiaSharp;
using MakoKaraGenerator.Core.Media;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed class SkiaBackgroundFrameController(IBackgroundFrameSourceResolver resolver, bool cpuRendering) : IDisposable
{
    private readonly VideoBackgroundFrameSource.Snapshot _videoSnapshot = new();

    /// <summary>逐字节固定背景像素；返回的不可变位图由本帧作用域独立拥有。</summary>
    /// <remarks>
    /// 保留来源的颜色类型、alpha 类型与色彩空间，不经过 shader 绘制或预乘往返转换。
    /// 视频来源是 straight-alpha BGRA，因此半透明和全透明像素也保留解码器的原始字节。
    /// 只复制每行有效像素，不读取源行尾 padding；调用期间来源不得被其他线程修改或释放。
    /// </remarks>
    internal static unsafe SKBitmap CreateBackgroundSnapshot(SKBitmap source)
    {
        ArgumentNullException.ThrowIfNull(source);
        ObjectDisposedException.ThrowIf(source.Handle == IntPtr.Zero, source);
        // Info 的色彩空间 wrapper 可与调用方共享；这里不能把它当独占租约 Dispose。
        SKImageInfo info = source.Info;
        if (info.Width <= 0 || info.Height <= 0 || info.BytesPerPixel <= 0)
            throw new InvalidOperationException("无法固定没有有效像素的本帧背景位图。");

        int pixelRowBytes = checked(info.Width * info.BytesPerPixel);
        int sourceRowBytes = source.RowBytes;
        IntPtr sourcePixels = source.GetPixels(out IntPtr sourceLength);
        long sourceRequiredBytes = checked((long)(info.Height - 1) * sourceRowBytes + pixelRowBytes);
        if (sourceRowBytes < pixelRowBytes || sourcePixels == IntPtr.Zero || sourceLength.ToInt64() < sourceRequiredBytes)
            throw new InvalidOperationException("无法读取本帧背景位图的完整像素行。");

        var snapshot = new SKBitmap();
        try
        {
            if (!snapshot.TryAllocPixels(info))
                throw new InvalidOperationException("无法分配本帧背景位图快照。");

            int targetRowBytes = snapshot.RowBytes;
            IntPtr targetPixels = snapshot.GetPixels(out IntPtr targetLength);
            long targetRequiredBytes = checked((long)(info.Height - 1) * targetRowBytes + pixelRowBytes);
            if (targetRowBytes < pixelRowBytes || targetPixels == IntPtr.Zero || targetLength.ToInt64() < targetRequiredBytes)
                throw new InvalidOperationException("无法写入本帧背景位图的完整像素行。");

            if (sourceRowBytes == pixelRowBytes && targetRowBytes == pixelRowBytes)
            {
                Buffer.MemoryCopy((void*)sourcePixels, (void*)targetPixels, targetLength.ToInt64(), targetRequiredBytes);
            }
            else
            {
                for (int y = 0; y < info.Height; y++)
                    Buffer.MemoryCopy((byte*)sourcePixels + (long)y * sourceRowBytes,
                        (byte*)targetPixels + (long)y * targetRowBytes, pixelRowBytes, pixelRowBytes);
            }

            snapshot.SetImmutable();
            return snapshot;
        }
        catch
        {
            snapshot.Dispose();
            throw;
        }
        finally { GC.KeepAlive(source); }
    }

    private BackgroundFrameScope? _backgroundScope;

    /// <summary>画背景层（没有媒体或媒体不可用时什么都不画，只剩背景色）。</summary>
    /// <remarks>
    /// 落位计算在 <c>Core</c> 的 <see cref="BackgroundPlacement" /> 里（纯几何，可单测），
    /// 这里只把两个矩形交给后端。坐标是<b>画布坐标</b>，因此预览缩放自动跟随。
    /// </remarks>
    internal void DrawBackground(SKCanvas canvas, RenderRequest request, Composition composition)
    {
        BackgroundSource background = request.Project.Background;

        // 图片与视频在这里是同一件事：都只是"这一刻要画的一张位图"。
        // ⚠️ 这里原本写的是 HasImage（那时还没有视频）：视频背景会因为这一句被整个跳过，
        // 而且不报错、画面只剩背景色——正是"漏了处理分支"最难看出来的那种表现。
        if (!background.HasMedia)
        {
            return;
        }

        BackgroundFrame? frame = ResolveBackgroundFrame(request);

        if (frame is null)
        {
            return;
        }

        using var drawing = PerformanceTelemetry.Measure(PerformancePhase.Draw);
        DrawBackgroundFrame(canvas, frame, background, composition);
    }

    internal sealed record BackgroundFrame(SKBitmap Bitmap, int SourceWidth, int SourceHeight);

    /// <summary>本次渲染内每个请求只向来源取一次背景帧（来源接口约定「每帧只问一次」）。</summary>
    /// <remarks>
    /// 可变位图（视频每帧复用的那张）每次 DrawBitmap 都会复制像素并以新身份上传纹理；
    /// 多次采样的帧固定一份不可变副本，本帧所有背景绘制共享同一像素引用，GPU 纹理缓存可以命中。
    /// 图片来源解码后即不可变，直接共享，且跨帧命中。
    /// </remarks>
    internal BackgroundFrame? ResolveBackgroundFrame(RenderRequest request)
    {
        if (!request.Project.Background.HasMedia) return null;
        if (_backgroundScope is not { } scope || !ReferenceEquals(scope.Request, request)) return ResolveBackgroundFrameCore(request);
        if (scope.Resolved) return scope.Frame;
        var frame = ResolveBackgroundFrameCore(request);
        if (frame is { Bitmap.IsImmutable: false } && request.PreparedFrame is { } prepared
            && (!prepared.Materials.IsEmpty || !prepared.BaseMaterials.IsEmpty || !prepared.ClusterMaterials.IsEmpty || !prepared.MaterialLayers.IsEmpty
                || !prepared.ImageEffects.IsEmpty || !prepared.GroupOpacities.IsEmpty))
        {
            using var copying = PerformanceTelemetry.Measure(PerformancePhase.BackgroundCopy);
            var copy = CreateBackgroundSnapshot(frame.Bitmap);
            scope.Copy = copy;
            frame = frame with { Bitmap = copy };
        }
        scope.Frame = frame; scope.Resolved = true;
        return frame;
    }

    internal IDisposable? BeginBackgroundFrameScope(RenderRequest request)
    {
        if (_backgroundScope is not null) return null;
        return _backgroundScope = new(this, request);
    }

    private sealed class BackgroundFrameScope(SkiaBackgroundFrameController owner, RenderRequest request) : IDisposable
    {
        internal RenderRequest Request { get; } = request;
        internal bool Resolved { get; set; }
        internal BackgroundFrame? Frame { get; set; }
        internal SKBitmap? Copy { get; set; }
        public void Dispose()
        {
            if (ReferenceEquals(owner._backgroundScope, this)) owner._backgroundScope = null;
            Frame = null; Copy?.Dispose(); Copy = null;
        }
    }

    private BackgroundFrame? ResolveBackgroundFrameCore(RenderRequest request)
    {
        using var acquiring = PerformanceTelemetry.Measure(PerformancePhase.BackgroundAcquire);
        var source = resolver.Resolve(request.Project.Background, request.CancellationToken);
        if (source is null) return null;
        // Raster nearest sampling has a stable integer phase. Vulkan texture sampling at
        // exact texel boundaries can choose either neighbour across the same draw, and a
        // local capture changes that distribution. Allow integer downscaling on Vulkan when
        // no local-capture effects/materials/group-opacities are active so large video
        // backgrounds (e.g. 4K in a smaller preview) avoid redundant PCIe upload traffic.
        bool hasLocalCapture = request.PreparedFrame is { } prepared
            && (!prepared.Materials.IsEmpty || !prepared.BaseMaterials.IsEmpty || !prepared.ClusterMaterials.IsEmpty
                || !prepared.ImageEffects.IsEmpty || !prepared.GroupOpacities.IsEmpty);
        bool allowReduction = cpuRendering || !hasLocalCapture;
        SKBitmap? bitmap;
        if (source is VideoBackgroundFrameSource video && ReferenceEquals(_backgroundScope?.Request, request))
        {
            // 在解码器借用期内直接固定，避免先覆盖可变位图，随后又为材质或 DrawBitmap 完整复制一次。
            bitmap = allowReduction
                ? video.GetFrame(request.TimeUs, request.Project.Composition, request.ResolveTarget(),
                    request.Project.Background.Fit, _videoSnapshot, request.CancellationToken)
                : video.GetFrameCore(request.TimeUs, video.SourceWidth, video.SourceHeight, _videoSnapshot, request.CancellationToken);
        }
        else
        {
            bitmap = allowReduction
                ? source.GetFrame(request.TimeUs, request.Project.Composition, request.ResolveTarget(),
                    request.Project.Background.Fit, request.CancellationToken)
                : source.GetFrame(request.TimeUs, request.CancellationToken);
        }
        return bitmap is null ? null : new BackgroundFrame(bitmap,
            source.SourceWidth > 0 ? source.SourceWidth : bitmap.Width,
            source.SourceHeight > 0 ? source.SourceHeight : bitmap.Height);
    }

    internal static void DrawBackgroundFrame(SKCanvas canvas, BackgroundFrame frame, BackgroundSource background, Composition composition)
    {

        BackgroundPlacement placement = BackgroundPlacement.Compute(
            frame.SourceWidth,
            frame.SourceHeight,
            composition.CanvasWidth,
            composition.CanvasHeight,
            background.Fit);

        if (placement.IsEmpty)
        {
            return;
        }

        // 不用抗锯齿：位图是轴对齐的，抗锯齿只会在边缘引入半透明像素，
        // 让"图片有没有铺到位"变得难以断言，画面本身也不因此更准。
        using SKPaint paint = new();

        var source = placement.Source;
        float scaleX = (float)frame.Bitmap.Width / frame.SourceWidth;
        float scaleY = (float)frame.Bitmap.Height / frame.SourceHeight;
        canvas.DrawBitmap(
            frame.Bitmap,
            ToSkRect(new BackgroundRect(source.X * scaleX, source.Y * scaleY, source.Width * scaleX, source.Height * scaleY)),
            ToSkRect(placement.Destination),
            paint);
    }

    private static SKRect ToSkRect(BackgroundRect rect) =>
        new(rect.X, rect.Y, rect.X + rect.Width, rect.Y + rect.Height);

    public void Dispose()
    {
        _backgroundScope?.Dispose();
        _videoSnapshot.Dispose();
    }

    /// <summary>本帧背景媒体是否可画（按请求缓存，见 ResolveBackgroundFrame）；透明输出不画背景。</summary>
    internal bool BackgroundMediaAvailable(RenderRequest request)
        => !request.TransparentBackground && ResolveBackgroundFrame(request) is not null;

    /// <summary>图／材质的背景输入；<paramref name="capture"/> 按来源取（调用方缓存）本帧背景捕获。</summary>
    /// <remarks>
    /// 不透明输出缺背景媒体（未设置、文件丢失、解码失败或该时刻无帧）时，可选输入以工程底色代替——此时画面的实际背景就是底色；
    /// 必需输入留空，由图执行器与透明输出同路退回包内兜底／旁路，并给出 <c>BackgroundMediaUnavailable</c> 诊断，不让整帧失败。
    /// </remarks>
    internal static SkiaGraphInput? BackgroundInput(GraphInputDefinition declaration, GraphInputSource source, Func<GraphInputSource, SkiaGraphSurface?> capture)
    {
        if (capture(source) is { } surface) return new(surface, source);
        if (source != GraphInputSource.BackgroundMedia || declaration.Required) return null;
        return capture(GraphInputSource.BackgroundColor) is { } color ? new(color, GraphInputSource.BackgroundColor) : null;
    }
}
