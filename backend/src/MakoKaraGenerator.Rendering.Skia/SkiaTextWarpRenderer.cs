using System.Collections.Immutable;
using System.Runtime.CompilerServices;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaTextWarpRenderer
{
    private readonly ConditionalWeakTable<ImageSurfaceBudgetFrame, TextGeometryProjectionBudget> _warpProjectionBudgets = new();

    internal static bool HasEffectiveWarp(TextGeometryMapping? mapping)
        => mapping?.Plane is not null || mapping?.Steps.Any(static step => step is TextGeometryMapping.Grid { Warp.IsIdentity: false }
            or TextGeometryMapping.Deformer { IsIdentity: false }) == true;

    /// <summary>
    /// 将一次文字绘制先在源坐标中光栅化，再用带源坐标的精确三角网格绘制到目标画布。
    /// 纹理坐标使用局部表面的像素坐标；表面外沿留出透明 gutter，避免线性采样把边缘颜色带入邻接三角。
    /// </summary>
    internal void DrawWarpedTextLayer(ISkiaRenderDevice device, ImageSurfaceBudgetSession surfaceBudget,
        SKCanvas target, RenderRequest request, TextTarget textTarget,
        TextGeometryMapping mapping, Rect2 sourceBounds, ImageSurfaceBudgetFrame? resources, CapturePaint? capture, Action<SKCanvas, CapturePaint?> drawSource,
        SKBlendMode meshBlend = SKBlendMode.SrcOver, bool overlay = false)
    {
        request.CancellationToken.ThrowIfCancellationRequested();
        try { Draw(); }
        catch (Exception error) when (!overlay && error is not (OperationCanceledException or EffectFailureException)
            && (capture?.MaterialOperation != true || error is EffectOutputException
                { Code: "WarpOutsideDomain" or "WarpGeometryBudgetExceeded" or "InvalidTextGeometryMapping" or "InvalidDeformerFold" }))
        {
            string code = error switch
            {
                PreparedFrameException frame => frame.Code, EffectOutputException output => output.Code,
                ImageSurfaceBudgetException budget => budget.Code, _ => "WarpRenderingFailed",
            };
            if (mapping.Plane is not null)
            {
                var projection = FindProjectionOwner(request.PreparedFrame!, textTarget);
                throw new EffectFailureException(projection.InstanceId, projection.ArtifactHash, "RenderProjection", request.TimeUs,
                    code, error, projection.PackageIdentity);
            }
            var owner = FindWarpOwner(request.PreparedFrame!, textTarget);
            throw new EffectFailureException(owner.InstanceId, owner.ArtifactHash, "RenderTextWarp", request.TimeUs,
                code, error, owner.PackageIdentity);
        }
        void Draw()
        {
            if (mapping.Plane?.SideOn == true) return;
            // Ganesh 的透视路径覆盖会随字形缓存次序变化。先在局部平面着色，
            // 然后让同一原生 4×4 矩阵投影线性纹理，避免随机跳转改变边缘像素。
            bool flat = !HasEffectiveWarp(mapping.Planar ?? mapping);
            bool perspective = mapping.Plane is { } plane && (plane.P != 0 || plane.Q != 0);
            if (flat && !perspective)
            {
                DrawPlane(() => drawSource(target, capture));
                return;
            }

            void DrawPlane(Action drawLayer)
            {
                target.Save();
                try
                {
                    if (mapping.Plane is not null && !InstallProjection(target, mapping, sourceBounds)) return;
                    // Canvas concatenation is parent-first; mapping steps are leaf-first.
                    foreach (var step in mapping.Steps.Reverse())
                        if (step is TextGeometryMapping.Affine affine)
                        {
                            var m = affine.Matrix;
                            target.Concat(new SKMatrix((float)m.A, (float)m.C, (float)m.Tx,
                                (float)m.B, (float)m.D, (float)m.Ty, 0, 0, 1));
                        }
                    drawLayer();
                }
                finally { target.Restore(); }
            }
            using var ownFrame = resources is null ? surfaceBudget.BeginFrame() : null;
            var budget = resources ?? ownFrame!;
            var canvas = target.TotalMatrix;
            TextGeometryProjectionMesh? mesh = null;
            double density;
            if (!flat || !TryPlaneDensity(mapping, sourceBounds, canvas, out density))
            {
                mesh = mapping.ProjectForDrawing(sourceBounds, ProjectionBudget(budget),
                    new(canvas.ScaleX, canvas.SkewY, canvas.SkewX, canvas.ScaleY, 0, 0), request.CancellationToken);
                if (mesh.TriangleCount == 0) return;
                density = WarpRasterDensity(mesh, canvas);
            }

            const int gutter = 2;
            double pixelLeft = Math.Floor(sourceBounds.Left * density) - gutter;
            double pixelTop = Math.Floor(sourceBounds.Top * density) - gutter;
            double left = pixelLeft / density, top = pixelTop / density;
            double width = Math.Ceiling(sourceBounds.Right * density) + gutter - pixelLeft;
            double height = Math.Ceiling(sourceBounds.Bottom * density) + gutter - pixelTop;
            if (!double.IsFinite(width) || !double.IsFinite(height) || width <= 0 || height <= 0 || width > surfaceBudget.Limits.MaximumPixelDimension
                || height > surfaceBudget.Limits.MaximumPixelDimension)
                throw new PreparedFrameException("WarpSurfaceBudgetExceeded", "文字网格源表面尺寸超过固定上限。");
            long bytes = checked((long)width * (long)height * 8);
            using var reservation = budget.Reserve(1, bytes, "WarpTextSource");
            using var surface = device.CreateSurface(SkiaColorSpaces.LinearColor((int)width, (int)height));
            request.CancellationToken.ThrowIfCancellationRequested();
            surface.Canvas.ClipRect(new(0, 0, (float)width, (float)height));
            surface.Canvas.Clear(SKColors.Transparent);
            surface.Canvas.Scale((float)density);
            surface.Canvas.Translate((float)-left, (float)-top);
            var sourceCapture = capture ?? new CapturePaint(GraphInputSource.TargetColor,
                new(true, true, true, false, SceneCaptureRegion.FillAndStroke), null);
            drawSource(surface.Canvas, sourceCapture with { Budget = budget, PixelBytes = bytes });
            request.CancellationToken.ThrowIfCancellationRequested();
            device.SubmitWithoutWait(surface);
            request.CancellationToken.ThrowIfCancellationRequested();
            using var image = surface.Snapshot()
                ?? throw new PreparedFrameException("WarpSurfaceSnapshotFailed", "文字网格源表面无法建立纹理快照。");

            if (flat)
            {
                using var planarPaint = new SKPaint { BlendMode = meshBlend };
                var dest = new SKRect((float)left, (float)top, (float)(left + width / density), (float)(top + height / density));
                DrawPlane(() => target.DrawImage(image, dest, new SKSamplingOptions(SKFilterMode.Linear), planarPaint));
                return;
            }

            SKPoint[] positions = [.. mesh!.DestinationVertices.Select(ToSkPoint)];
            SKPoint[] texture = [.. mesh.SourceVertices.Select(point =>
                new SKPoint((float)((point.X - left) * density), (float)((point.Y - top) * density)))];
            using var vertices = SKVertices.CreateCopy(SKVertexMode.Triangles, positions, texture, null, mesh.TriangleIndices.ToArray())
                ?? throw new PreparedFrameException("WarpMeshAllocationFailed", "文字网格无法分配原生顶点。");
            using var shader = image.ToShader(SKShaderTileMode.Decal, SKShaderTileMode.Decal,
                new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.None));
            using var paint = new SKPaint { Shader = shader, BlendMode = meshBlend, IsAntialias = true };
            request.CancellationToken.ThrowIfCancellationRequested();
            target.DrawVertices(vertices, SKBlendMode.Modulate, paint);
        }
    }

    // 未裁剪平面由原生矩阵绘制。其雅可比乘 w² 后关于源坐标为仿射函数，
    // 角点处 w·最大奇异值 的最大值除以最小 w 即全域上界。无需为测密度构造细分三角网。
    internal static bool TryPlaneDensity(TextGeometryMapping mapping, Rect2 bounds, SKMatrix canvas, out double density)
    {
        density = 0;
        var plane = mapping.Plane!;
        var m = Affine2.Identity;
        foreach (var step in mapping.Steps)
            if (step is TextGeometryMapping.Affine affine) m = affine.Matrix.Compose(m);
        double minimumW = double.PositiveInfinity, maximum = 0;
        for (int i = 0; i < 4; i++)
        {
            var point = m.Map(new((i & 1) == 0 ? bounds.Left : bounds.Right, i < 2 ? bounds.Top : bounds.Bottom));
            double z = plane.Depth(point);
            if (z < plane.MinZ || z > plane.MaxZ) return false;
            double w = plane.Denominator(point);
            var x = plane.Vector(point, new(m.A, m.B));
            var y = plane.Vector(point, new(m.C, m.D));
            minimumW = Math.Min(minimumW, w);
            maximum = Math.Max(maximum, w * RasterScale(canvas, x.X, x.Y, y.X, y.Y));
        }
        density = Math.Max(1, Math.Ceiling(maximum / minimumW - 1e-9));
        return true;
    }

    private static double RasterScale(SKMatrix canvas, double ja, double jb, double jc, double jd)
    {
        double ma = canvas.ScaleX * ja + canvas.SkewX * jb, mb = canvas.SkewY * ja + canvas.ScaleY * jb;
        double mc = canvas.ScaleX * jc + canvas.SkewX * jd, md = canvas.SkewY * jc + canvas.ScaleY * jd;
        double first = ma * ma + mb * mb, second = mc * mc + md * md, cross = ma * mc + mb * md;
        double discriminant = Math.Sqrt((first - second) * (first - second) + 4 * cross * cross);
        double scale = Math.Sqrt((first + second + discriminant) / 2);
        if (!double.IsFinite(scale) || scale > float.MaxValue)
            throw new PreparedFrameException("WarpSurfaceBudgetExceeded", "网格源采样密度超出有限表面范围。");
        return scale;
    }

    // 每个输出三角的 source→destination Jacobian，再乘实际画布/输出密度。
    // 最大奇异值决定全源表面采样密度，不夹低密度或静默降质；超限由表面账拒绝。
    private static double WarpRasterDensity(TextGeometryProjectionMesh mesh, SKMatrix canvas)
    {
        double maximum = 1;
        for (int index = 0; index < mesh.TriangleIndices.Length; index += 3)
        {
            int i = mesh.TriangleIndices[index], j = mesh.TriangleIndices[index + 1], k = mesh.TriangleIndices[index + 2];
            var a = mesh.SourceVertices[i]; var b = mesh.SourceVertices[j]; var c = mesh.SourceVertices[k];
            double bx = b.X - a.X, by = b.Y - a.Y, cx = c.X - a.X, cy = c.Y - a.Y;
            double determinant = bx * cy - by * cx;
            if (determinant == 0) continue;
            var x = mesh.DestinationVertices[i]; var y = mesh.DestinationVertices[j]; var z = mesh.DestinationVertices[k];
            double ja = ((y.X - x.X) * cy - (z.X - x.X) * by) / determinant;
            double jb = ((y.Y - x.Y) * cy - (z.Y - x.Y) * by) / determinant;
            double jc = ((z.X - x.X) * bx - (y.X - x.X) * cx) / determinant;
            double jd = ((z.Y - x.Y) * bx - (y.Y - x.Y) * cx) / determinant;
            double scale = RasterScale(canvas, ja, jb, jc, jd);
            maximum = Math.Max(maximum, scale);
        }
        // Directed ceiling removes unstable sub-pixel density changes and never undersamples;
        // tolerate tiny IEEE-754 rounding noise above integer scales (e.g. pure translations).
        return Math.Max(1, Math.Ceiling(maximum - 1e-9));
    }

    private static PreparedTextWarpBinding FindWarpOwner(PreparedRenderFrame prepared, TextTarget target)
    {
        var exact = prepared.TextWarps.FirstOrDefault(binding => binding.Target == target && binding.HasMapping);
        if (exact is not null) return exact;
        TokenFamilyTarget? family = target switch
        {
            TextTarget.Family value => value.Value,
            TextTarget.Base value => new(value.Value.TokenId, value.Value.BindingId),
            TextTarget.Cluster value => new(value.Value.TokenId, value.Value.BindingId), _ => null,
        };
        if (family is not null)
        {
            if (target is not TextTarget.Cluster { Value.RubyId: not null })
            {
                var basic = new TextTarget.Base(new(family.TokenId, family.BindingId));
                var basis = prepared.TextWarps.FirstOrDefault(binding => binding.Target == basic && binding.HasMapping);
                if (basis is not null) return basis;
            }
            return prepared.TextWarps.FirstOrDefault(binding => binding.Target == new TextTarget.Family(family) && binding.HasMapping)
                ?? prepared.TextWarps.First(binding => binding.HasMapping && binding.Target is TextTarget.Cluster cluster
                    && cluster.Value.TokenId == family.TokenId && cluster.Value.BindingId == family.BindingId);
        }
        throw new PreparedFrameException("InvalidWarpTarget", "网格像素输出缺少固定作者归属。");
    }

    private static SKPoint ToSkPoint(Point2 point)
    {
        float x = (float)point.X, y = (float)point.Y;
        if (!float.IsFinite(x) || !float.IsFinite(y))
            throw new PreparedFrameException("UnsupportedNativeCoordinates", "文字网格顶点超出后端有限坐标范围。");
        return new(x, y);
    }

    /// <summary>准备帧映射最后一步固定为原始 world matrix；主画布已应用该矩阵时只保留局部步骤。</summary>
    internal static TextGeometryMapping WithoutWorld(TextGeometryMapping mapping)
    {
        if (mapping.Steps.IsEmpty) return mapping;
        var last = mapping.Steps[^1];
        if (last is not TextGeometryMapping.Affine world) return mapping;
        var local = new TextGeometryMapping(mapping.Steps.RemoveAt(mapping.Steps.Length - 1));
        return mapping.Plane is { } plane ? new(local, plane.InBasis(world.Matrix)) : local;
    }

    internal static Rect2 TextSourceBounds(ShapedLine shaped, float origin, float baseline,
        ImmutableArray<int> drawUnitIndices)
    {
        IEnumerable<ShapedDrawUnit> units = drawUnitIndices.IsDefault
            ? shaped.DrawUnits
            : drawUnitIndices.Select(index => shaped.DrawUnits[index]);
        var selected = units.ToArray();
        if (selected.Length == 0) return new(origin, baseline, origin, baseline);
        double left = double.PositiveInfinity, top = double.PositiveInfinity;
        double right = double.NegativeInfinity, bottom = double.NegativeInfinity;
        foreach (var unit in selected)
        {
            var glyphs = unit.Glyphs;
            foreach (var glyph in glyphs)
            {
                if (glyph.InkBounds is not { } ink) continue;
                left = Math.Min(left, origin + ink.Left); top = Math.Min(top, baseline + ink.Top);
                right = Math.Max(right, origin + ink.Right); bottom = Math.Max(bottom, baseline + ink.Bottom);
            }
            if (glyphs.IsEmpty)
            {
                left = Math.Min(left, origin + unit.X); right = Math.Max(right, origin + unit.X + unit.Advance);
                top = Math.Min(top, baseline + unit.Ascent); bottom = Math.Max(bottom, baseline + unit.Descent);
            }
        }
        if (!double.IsFinite(left) || !double.IsFinite(top) || !double.IsFinite(right) || !double.IsFinite(bottom))
        {
            left = origin + selected.Min(static unit => unit.X); right = origin + selected.Max(static unit => unit.X + unit.Advance);
            top = baseline + selected.Min(static unit => unit.Ascent); bottom = baseline + selected.Max(static unit => unit.Descent);
        }
        return new(left, top, Math.Max(right, left), Math.Max(bottom, top));
    }

    internal TextGeometryProjectionBudget ProjectionBudget(ImageSurfaceBudgetFrame frame)
        => _warpProjectionBudgets.GetValue(frame, static _ => new());

    internal static bool HasOnlyRubyWarp(TokenGeometrySample? geometry)
        => geometry is not null && geometry.Clusters.Any(static cluster => cluster.Target.RubyId is not null
            && HasEffectiveWarp(cluster.Geometry.Mapping))
            && geometry.Clusters.Where(static cluster => cluster.Target.RubyId is null)
                .All(static cluster => cluster.Geometry.Mapping is { } mapping && WithoutWorld(mapping).IsIdentity);

    internal static IEnumerable<ImmutableArray<TextClusterGeometrySample>> MappingRuns(IEnumerable<TextClusterGeometrySample> clusters,
        IReadOnlyDictionary<int, double>? opacities = null, IReadOnlyDictionary<int, LyricStyle>? styles = null)
    {
        var run = ImmutableArray.CreateBuilder<TextClusterGeometrySample>();
        foreach (var cluster in clusters.OrderBy(static item => item.Target.UnitIndex))
        {
            if (run.Count > 0 && (run[0].Geometry.Mapping != cluster.Geometry.Mapping
                || styles?.ContainsKey(run[0].Target.UnitIndex) == true || styles?.ContainsKey(cluster.Target.UnitIndex) == true
                || opacities?.GetValueOrDefault(run[0].Target.UnitIndex, 1) != opacities?.GetValueOrDefault(cluster.Target.UnitIndex, 1)))
            {
                yield return run.ToImmutable();
                run.Clear();
            }
            run.Add(cluster);
        }
        if (run.Count > 0) yield return run.ToImmutable();
    }
}
