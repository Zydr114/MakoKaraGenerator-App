using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaOverlayRenderer
{
    private static void ValidateTextSurface(TextSurfaceBatch batch, long timeUs)
    {
        if (batch.Source.TimeUs != timeUs)
            throw new PreparedFrameException("InvalidTextSurface", "不能跨采样复用文字表面。");
        var bounds = batch.Source.Bounds;
        foreach (var transform in batch.Transforms)
        {
            var matrix = NativeMatrix(transform);
            if (!matrix.TryInvert(out _))
                throw new PreparedFrameException("UnsupportedNativeOverlay", "文字实例矩阵在后端精度下不可逆。");
            var rect = matrix.MapRect(new SKRect((float)bounds.Left, (float)bounds.Top, (float)bounds.Right, (float)bounds.Bottom));
            if (!float.IsFinite(rect.Left) || !float.IsFinite(rect.Top) || !float.IsFinite(rect.Right) || !float.IsFinite(rect.Bottom))
                throw new PreparedFrameException("UnsupportedNativeOverlay", "文字实例超出后端精度。");
        }
        foreach (var mesh in batch.Meshes) ValidateNativeMesh(mesh, [Affine2.Identity]);
    }

    internal void DrawTextCopies(SKCanvas canvas, RenderRequest request, TextSurfaceBatch batch, SkiaGraphSurface surface, double opacity)
    {
        if (opacity <= 0) return;
        var area = surface.Descriptor.Bounds;
        var dest = new SKRect((float)area.Left, (float)area.Top, (float)area.Right, (float)area.Bottom);
        var sampling = new SKSamplingOptions(SKFilterMode.Linear);
        var image = surface.ImageForDevice(device, out var raster);
        try
        {
            using var paint = new SKPaint { ColorF = new(1, 1, 1, (float)opacity) };
            for (int i = 0; i < batch.Transforms.Length; i++)
            {
                request.CancellationToken.ThrowIfCancellationRequested();
                if (!batch.Opacities.IsEmpty)
                {
                    if (batch.Opacities[i] == 0) continue;
                    paint.ColorF = new(1, 1, 1, (float)(batch.Opacities[i] * opacity));
                }
                canvas.Save();
                try
                {
                    canvas.Concat(NativeMatrix(batch.Transforms[i]));
                    canvas.DrawImage(image, dest, sampling, paint);
                }
                finally { canvas.Restore(); }
            }
            if (batch.Meshes.IsEmpty) return;
            using var shader = image.ToShader(SKShaderTileMode.Decal, SKShaderTileMode.Decal, sampling);
            paint.Shader = shader;
            foreach (var mesh in batch.Meshes)
            {
                request.CancellationToken.ThrowIfCancellationRequested();
                if (mesh.Indices.IsEmpty) continue;
                using var vertices = SKVertices.CreateCopy(SKVertexMode.Triangles,
                    [.. mesh.Vertices.Select(v => new SKPoint((float)v.Position.X, (float)v.Position.Y))],
                    [.. mesh.Vertices.Select(v => Pixel(v.UV))],
                    [.. mesh.Vertices.Select(v => OverlayColor(v.Color))], [.. mesh.Indices.Select(i => checked((ushort)i))])
                    ?? throw new PreparedFrameException("UnsupportedNativeOverlay", "无法构造后端文字网格。");
                canvas.DrawVertices(vertices, SKBlendMode.Modulate, paint);
            }
        }
        finally { if (raster is not null && !ReferenceEquals(raster, surface.Image)) raster.Dispose(); }

        // UV 以真实墨迹归一化，捕获图实际包含阴影、描边和对齐余量；框外使用透明采样。
        SKPoint Pixel(Vector2 uv)
        {
            var bounds = batch.Source.Bounds;
            float x = (float)((bounds.Left + uv.X * bounds.Width - area.Left) * image.Width / area.Width);
            float y = (float)((bounds.Top + uv.Y * bounds.Height - area.Top) * image.Height / area.Height);
            if (!float.IsFinite(x) || !float.IsFinite(y))
                throw new PreparedFrameException("UnsupportedNativeOverlay", "文字纹理坐标超出后端精度。");
            return new(x, y);
        }
    }
}
