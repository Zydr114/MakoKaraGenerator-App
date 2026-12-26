using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaOverlayRenderer
{
    internal static bool IsGlobal(OverlayBatch batch, OverlayLayer layer)
        => batch.Layer == layer && batch is not DynamicVisualBatch { Placement: not (VisualLayer.BehindText or VisualLayer.AboveText) };

    private SkiaGraphSurface MeshTexture(ImageHandle image) => imageEffects?.GetSpriteImage(image)
        ?? throw new PreparedFrameException("SpriteResourcesRequired", "网格贴图需要帧外固定图片集合。");

    private static SKMatrix NativeMatrix(Affine2 t)
        => new((float)t.A, (float)t.C, (float)t.Tx, (float)t.B, (float)t.D, (float)t.Ty, 0, 0, 1);

    private void ValidateDynamic(DynamicVisualBatch batch)
    {
        if (batch.Texture is { } texture) _ = MeshTexture(texture);
        if (batch.Path is { } path)
        {
            foreach (var contour in path.Contours)
                foreach (var point in contour.Points)
                    NativePoint(point, batch.StrokeWidth, positive: batch.StrokeWidth > 0);
            return;
        }
        ValidateNativeMesh(batch.Mesh!, batch.Transforms);
    }

    private static void ValidateNativeMesh(Mesh2D mesh, System.Collections.Immutable.ImmutableArray<Affine2> transforms)
    {
        var positions = new SKPoint[mesh.Vertices.Length];
        foreach (var transform in transforms)
        {
            var matrix = NativeMatrix(transform);
            if (!matrix.TryInvert(out _))
                throw new PreparedFrameException("UnsupportedNativeOverlay", "实例矩阵在后端精度下不可逆。");
            for (int i = 0; i < positions.Length; i++)
            {
                var vertex = mesh.Vertices[i].Position;
                positions[i] = matrix.MapPoint((float)vertex.X, (float)vertex.Y);
                if (!float.IsFinite(positions[i].X) || !float.IsFinite(positions[i].Y))
                    throw new PreparedFrameException("UnsupportedNativeOverlay", "实例顶点超出后端精度。");
            }
            for (int i = 0; i < mesh.Indices.Length; i += 3)
            {
                var a = positions[mesh.Indices[i]];
                var b = positions[mesh.Indices[i + 1]];
                var c = positions[mesh.Indices[i + 2]];
                float area = (b.X - a.X) * (c.Y - a.Y) - (b.Y - a.Y) * (c.X - a.X);
                if (!float.IsFinite(area) || area == 0)
                    throw new PreparedFrameException("UnsupportedNativeOverlay", "实例三角形在后端精度下退化。");
            }
        }
    }

    internal void DrawDynamic(SKCanvas canvas, RenderRequest request, DynamicVisualBatch batch)
    {
        request.CancellationToken.ThrowIfCancellationRequested();
        if (batch.ItemCount == 0) return;
        OverlayOperation(request.PreparedFrame!, batch, "DynamicVisual", () =>
        {
            using SKPaint paint = new() { IsAntialias = request.Quality != RenderQuality.Draft, Color = SKColors.White };
            if (batch.Path is { } path)
            {
                using SKPath shape = new() { FillType = batch.FillRule == PathFillRule.EvenOdd ? SKPathFillType.EvenOdd : SKPathFillType.Winding };
                foreach (var contour in path.Contours)
                {
                    request.CancellationToken.ThrowIfCancellationRequested();
                    shape.MoveTo((float)contour.Points[0].X, (float)contour.Points[0].Y);
                    for (int i = 1; i < contour.Points.Length; i++)
                        shape.LineTo((float)contour.Points[i].X, (float)contour.Points[i].Y);
                    if (contour.IsClosed) shape.Close();
                }
                paint.Color = OverlayColor(batch.Color);
                if (batch.StrokeWidth > 0)
                {
                    paint.Style = SKPaintStyle.Stroke; paint.StrokeWidth = (float)batch.StrokeWidth;
                    paint.StrokeCap = SKStrokeCap.Butt; paint.StrokeJoin = SKStrokeJoin.Round;
                }
                canvas.DrawPath(shape, paint);
            }
            else DrawMesh(canvas, paint, request, batch);
            return true;
        });
    }

    private void DrawMesh(SKCanvas canvas, SKPaint paint, RenderRequest request, DynamicVisualBatch batch)
    {
        var mesh = batch.Mesh!;
        using var vertices = SKVertices.CreateCopy(SKVertexMode.Triangles,
            [.. mesh.Vertices.Select(v => new SKPoint((float)v.Position.X, (float)v.Position.Y))],
            batch.Texture is null ? null : [.. mesh.Vertices.Select(v => new SKPoint((float)v.UV.X, (float)v.UV.Y))],
            [.. mesh.Vertices.Select(v => OverlayColor(v.Color))], [.. mesh.Indices.Select(i => checked((ushort)i))])
            ?? throw new PreparedFrameException("UnsupportedNativeOverlay", "无法构造后端网格。");
        if (batch.Texture is { } texture)
        {
            var image = MeshTexture(texture).ImageForDevice(device, out var raster);
            using (raster)
            using (var shader = SceneSpriteProgram.CreateShader(image, new(0, 0, 1, 1), request.CancellationToken))
            {
                paint.Shader = shader;
                try { DrawInstances(); }
                finally { paint.Shader = null; }
            }
        }
        else DrawInstances();

        void DrawInstances()
        {
            foreach (var transform in batch.Transforms)
            {
                request.CancellationToken.ThrowIfCancellationRequested();
                canvas.Save();
                try
                {
                    canvas.Concat(NativeMatrix(transform));
                    canvas.DrawVertices(vertices, SKBlendMode.Modulate, paint);
                }
                finally { canvas.Restore(); }
            }
        }
    }
}
