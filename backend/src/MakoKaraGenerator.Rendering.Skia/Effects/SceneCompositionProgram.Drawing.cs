using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SceneCompositionProgram
{
    private SkiaGraphSurface Raster(GraphRect shape, ImageGraphFrameContext frame, ShaderSurfaceKind kind, Action<SKCanvas> draw,
        ImageSurfaceBudgetFrame resources, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        resources.ChargeScenePass(cancellationToken);
        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Raster);
        int width = checked((int)Math.Round(shape.Width * frame.DensityX)), height = checked((int)Math.Round(shape.Height * frame.DensityY));
        int bytesPerPixel = kind == ShaderSurfaceKind.Color ? 8 : 4;
        ImageSurfaceReservation? reservation = resources.Reserve(1, checked((long)width * height * bytesPerPixel), "ImageGraphRaster");
        try
        {
            using var surface = _device.CreateSurface(kind == ShaderSurfaceKind.Color
                ? SkiaColorSpaces.LinearColor(width, height)
                : new SKImageInfo(width, height, SKColorType.Bgra8888, SKAlphaType.Premul));
            var canvas = surface.Canvas; canvas.ClipRect(new(0, 0, width, height)); canvas.Clear(SKColors.Transparent);
            canvas.SetMatrix(Matrix(new(frame.DensityX, 0, 0, frame.DensityY, -shape.Left * frame.DensityX, -shape.Top * frame.DensityY)));
            cancellationToken.ThrowIfCancellationRequested(); draw(canvas); cancellationToken.ThrowIfCancellationRequested();
            // 同设备快照保留绘制依赖。颜色校验的 ReadPixels 会等待完成，无需在快照前额外等一次。
            if (_pixelChecks) _device.SubmitWithoutWait(surface);
            var image = surface.Snapshot();
            if (image == null) throw Error("GraphSurfaceSnapshotFailed", "bounds", "无法固定产物。");
            try
            {
                bool check = _pixelChecks && kind == ShaderSurfaceKind.Color;
                if (check) GraphPixelValidation.Validate(image, _device, "host/scene-composition", "output", cancellationToken);
                var result = SkiaGraphSurface.Own(image, new(shape, GraphCoordinateSpace.Canvas, SceneMatrix.Identity, frame.DensityX, frame.DensityY), kind, _device, reservation, AcquireDeviceLease());
                if (check) result.MarkColorPixelsValidated(_device);
                reservation = null; return result;
            }
            catch { image.Dispose(); throw; }
        }
        finally { reservation?.Dispose(); }
    }
    private static void Draw(SKCanvas canvas, GraphRect bounds, SKShader shader, SKBlendMode blend = SKBlendMode.Src, double opacity = 1, SKImageFilter? filter = null)
    {
        using var paint = new SKPaint { Shader = shader, BlendMode = blend, ColorF = new(1, 1, 1, (float)opacity), ImageFilter = filter, IsAntialias = false };
        canvas.DrawRect(new SKRect((float)bounds.Left, (float)bounds.Top, (float)bounds.Right, (float)bounds.Bottom), paint);
    }
    private SKShader InputShader(SkiaGraphSurface surface, GraphEdgeMode edge)
    {
        var d = surface.Descriptor;
        SKMatrix imageToLogical = Matrix(new(1 / d.DensityX, 0, 0, 1 / d.DensityY, d.Bounds.Left, d.Bounds.Top));
        var sampling = new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.None);
        SKImage source = surface.Image;
        SKImage? raster = null;
        if (!ReferenceEquals(surface.Device, _device))
        {
            raster = surface.Device?.RasterizeImage(source) ?? source.ToRasterImage(true);
            if (raster is null) throw Error("GraphSurfaceReadbackFailed", "input", "跨 Skia device 的图像无法转换为 CPU 图像。");
            source = raster;
        }
        try
        {
            return surface.Kind == ShaderSurfaceKind.Coverage
                ? source.ToRawShader(Edge(edge), Edge(edge), sampling, imageToLogical)
                : source.ToShader(Edge(edge), Edge(edge), sampling, imageToLogical);
        }
        finally
        {
            if (raster is not null && !ReferenceEquals(raster, surface.Image)) raster.Dispose();
        }
    }
    private static SKShaderTileMode Edge(GraphEdgeMode edge) => edge switch
    { GraphEdgeMode.Transparent => SKShaderTileMode.Decal, GraphEdgeMode.Clamp => SKShaderTileMode.Clamp, GraphEdgeMode.Repeat => SKShaderTileMode.Repeat, _ => throw new ArgumentOutOfRangeException(nameof(edge)) };
    private static SKMatrix Matrix(SceneMatrix matrix)
    {
        var native = new SKMatrix(Native(matrix.A), Native(matrix.C), Native(matrix.Tx), Native(matrix.B), Native(matrix.D), Native(matrix.Ty), 0, 0, 1);
        if (!native.TryInvert(out var inverse) || !float.IsFinite(inverse.ScaleX) || !float.IsFinite(inverse.ScaleY) || !float.IsFinite(inverse.SkewX)
            || !float.IsFinite(inverse.SkewY) || !float.IsFinite(inverse.TransX) || !float.IsFinite(inverse.TransY))
            throw Error("GraphNativeMatrixRange", "matrix", "double 矩阵无法作为可逆 float32 执行。");
        return native;
    }
    private static float Native(double value)
    {
        float converted = (float)value;
        if (!double.IsFinite(value) || !float.IsFinite(converted) || (value != 0 && converted == 0))
            throw Error("GraphNativeValueRange", "geometry", "实际 float32 溢出或非零下溢。");
        return converted;
    }
}
