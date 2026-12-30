using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class CompiledImageGraph
{
    private SkiaGraphSurface DrawNode(ImageGraphNode node, GraphRect shape, ImageGraphFrameContext frame,
        Dictionary<GraphReference, SkiaGraphSurface> inputs, Dictionary<string, ResolvedGraphTransform> transforms,
        ImageSurfaceBudgetFrame resources, TextureInputs? textures, CancellationToken cancellationToken)
    {
        ShaderSurfaceKind kind = Plan.Types[GraphReference.Node(node.Id)];
        if (node is ImageGraphNode.RuntimeShader runtime)
        {
            var children = new Dictionary<string, RuntimeShaderInput>(StringComparer.Ordinal); var owned = new List<SKShader>();
            IDisposable? localReservation = null, glyphReservation = null;
            try
            {
                foreach (var pair in runtime.Children)
                {
                    var surface = textures?.GetValueOrDefault((runtime.Id, pair.Key)) ?? inputs[pair.Value];
                    var shader = InputShader(surface, node.Bounds.Edge);
                    owned.Add(shader); children.Add(pair.Key, new(shader, surface.Kind));
                }
                var program = _programs[runtime.ProgramId];
                var uniforms = ShaderHostBindings.Bind(ImageGraphBindings.Uniforms(runtime, Plan, frame), program.Definition, frame);
                if (program.Definition.Expansion?.NeedsLocal == true)
                {
                    SKShader localMap;
                    if (frame.ShaderInputs is SkiaGraphShaderInputs { CreateLocalMap: { } create })
                        (localMap, localReservation) = create(resources, cancellationToken);
                    else localMap = SKShader.CreateColor(SKColors.Transparent);
                    owned.Add(localMap);
                    children.Add("mkgLocalMap", new(localMap, ShaderSurfaceKind.Coverage));
                }
                if (program.Definition.Expansion?.Fields.Contains("glyphLocal") == true)
                {
                    SKShader glyphMap;
                    if (frame.ShaderInputs is SkiaGraphShaderInputs { CreateGlyphMap: { } createGlyph })
                        (glyphMap, glyphReservation) = createGlyph(resources, cancellationToken);
                    else glyphMap = SKShader.CreateColor(SKColors.Transparent);
                    owned.Add(glyphMap);
                    children.Add("mkgGlyphMap", new(glyphMap, ShaderSurfaceKind.Coverage));
                }
                using var native = program.CreateShader(uniforms, children, cancellationToken);
                return Raster(shape, NodeFrame(node, frame), kind, canvas => Draw(canvas, shape, native), resources, cancellationToken, runtime.Format);
            }
            finally { foreach (var shader in owned) shader.Dispose(); localReservation?.Dispose(); glyphReservation?.Dispose(); }
        }
        if (node is ImageGraphNode.Mask mask)
        {
            using var color = InputShader(inputs[mask.Color], node.Bounds.Edge); using var coverage = InputShader(inputs[mask.Coverage], node.Bounds.Edge);
            using var shader = _mask.CreateShader(MakoKaraGenerator.Scripting.UniformValues.Empty, new Dictionary<string, RuntimeShaderInput>
                { ["color"] = new(color, ShaderSurfaceKind.Color), ["coverage"] = new(coverage, ShaderSurfaceKind.Coverage) }, cancellationToken);
            return Raster(shape, frame, kind, canvas => Draw(canvas, shape, shader), resources, cancellationToken);
        }
        if (node is ImageGraphNode.Transform transform)
        {
            using var input = InputShader(inputs[transform.Input], node.Bounds.Edge); using var shader = input.WithLocalMatrix(transforms[node.Id].Matrix);
            return Raster(shape, frame, kind, canvas => Draw(canvas, shape, shader), resources, cancellationToken);
        }
        if (node is ImageGraphNode.Blend blend)
        {
            using var background = InputShader(inputs[blend.Background], node.Bounds.Edge); using var foreground = InputShader(inputs[blend.Foreground], node.Bounds.Edge);
            var mode = blend.Mode switch { GraphBlendMode.SourceOver => SKBlendMode.SrcOver, GraphBlendMode.Plus => SKBlendMode.Plus, GraphBlendMode.Multiply => SKBlendMode.Multiply, _ => throw Error("InvalidGraphBlend", "nodes." + blend.Id, "未知混合方式。") };
            return Raster(shape, frame, kind, canvas => { Draw(canvas, shape, background); Draw(canvas, shape, foreground, mode); }, resources, cancellationToken);
        }
        if (node is ImageGraphNode.Blur blur)
        {
            using var scratch = resources.Reserve(2, checked(SizeBytes(shape, frame, kind) * 2), "ImageGraphBlurScratch");
            using var shader = InputShader(inputs[blur.Input], node.Bounds.Edge);
            float sigma = Native(ImageGraphBindings.Number(blur.SigmaPx, frame.Parameters));
            using var filter = SKImageFilter.CreateBlur(sigma, sigma, Edge(node.Bounds.Edge));
            if (filter == null) throw Error("GraphFilterCreationFailed", "nodes." + node.Id, "锁定后端未返回模糊滤镜。");
            return Raster(shape, frame, kind, canvas => Draw(canvas, shape, shader, filter: filter), resources, cancellationToken);
        }
        throw Error("UnsupportedGraphOperation", "nodes." + node.Id, "未支持操作。");
    }
    private SkiaGraphSurface Raster(GraphRect shape, ImageGraphFrameContext frame, ShaderSurfaceKind kind, Action<SKCanvas> draw,
        ImageSurfaceBudgetFrame resources, CancellationToken cancellationToken, ShaderSurfaceFormat format = ShaderSurfaceFormat.Auto)
    {
        resources.ChargeScenePass(cancellationToken);
        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Raster);
        int width = checked((int)Math.Round(shape.Width * frame.DensityX)), height = checked((int)Math.Round(shape.Height * frame.DensityY));
        var info = SurfaceInfo(width, height, kind, format);
        int bytesPerPixel = info.BytesPerPixel;
        ImageSurfaceReservation? reservation = resources.Reserve(1, checked((long)width * height * bytesPerPixel), "ImageGraphRaster");
        try
        {
            using var surface = _device.CreateSurface(info);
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
                if (check) GraphPixelValidation.Validate(image, _device, Plan.Definition.Id, "output", cancellationToken);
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
            return surface.Kind != ShaderSurfaceKind.Color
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
    private SKMatrix Matrix(SceneMatrix matrix)
    {
        var native = new SKMatrix(Native(matrix.A), Native(matrix.C), Native(matrix.Tx), Native(matrix.B), Native(matrix.D), Native(matrix.Ty), 0, 0, 1);
        if (!native.TryInvert(out var inverse) || !float.IsFinite(inverse.ScaleX) || !float.IsFinite(inverse.ScaleY) || !float.IsFinite(inverse.SkewX)
            || !float.IsFinite(inverse.SkewY) || !float.IsFinite(inverse.TransX) || !float.IsFinite(inverse.TransY))
            throw Error("GraphNativeMatrixRange", "matrix", "double 矩阵无法作为可逆 float32 执行。");
        return native;
    }
    private float Native(double value)
    {
        float converted = (float)value;
        if (!double.IsFinite(value) || !float.IsFinite(converted) || (value != 0 && converted == 0))
            throw Error("GraphNativeValueRange", "geometry", "实际 float32 溢出或非零下溢。");
        return converted;
    }
}
