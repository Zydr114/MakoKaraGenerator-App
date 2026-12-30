using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    // 只在最终目标仍有真实身份时建立局部输入。图的采样表面保持画布空间，避免重采样颜色。
    internal ImageGraphFrameContext BindObjectCoordinates(RenderRequest request, ImageGraphFrameContext frame,
        CompiledImageGraphDefinition plan, SceneCaptureTarget target, EffectInstanceId? owner, bool? ruby = null, TextClusterTarget? clusterTarget = null)
    {
        var space = plan.Definition.Space;
        var spectrum = plan.NeedsAudioSpectrum ? request.Project.AudioSpectrum : null;
        if (space == GraphCoordinateSpace.Canvas && !plan.NeedsShaderInputs)
            return spectrum is null ? frame : frame with { ShaderInputs = new SkiaGraphShaderInputs { AudioSpectrum = spectrum } };
        var prepared = request.PreparedFrame!;
        TokenGeometrySample? token = target switch
        {
            SceneCaptureTarget.Token value => prepared.FinalGeometry.FirstOrDefault(t => t.WithRuby == value.Target),
            SceneCaptureTarget.Base value => prepared.FinalGeometry.FirstOrDefault(t => t.BaseOnly == value.Target),
            _ => null,
        };
        var lineTarget = target is SceneCaptureTarget.Line lineValue ? lineValue.Target
            : token is not null ? new LineTarget(token.LineId, token.WithRuby.BindingId) : null;
        var line = lineTarget is null ? null : prepared.FinalLineGeometry.FirstOrDefault(t => t.Target == lineTarget);
        var member = target switch
        {
            SceneCaptureTarget.Base => token?.BaseGeometry,
            SceneCaptureTarget.Token => token?.FamilyGeometry,
            SceneCaptureTarget.Line => line?.BaseGeometry,
            SceneCaptureTarget.Mark mark => prepared.FinalMarkGeometry.FirstOrDefault(t => t.Target == mark.Target)?.Geometry,
            _ => null,
        };
        var group = target is SceneCaptureTarget.Group g ? prepared.FinalGroupGeometry.FirstOrDefault(t => t.Target == g.Target) : null;
        if (space == GraphCoordinateSpace.Token && token is null || space == GraphCoordinateSpace.Line && line is null)
            throw new PreparedFrameException("GraphSpaceTargetMismatch", "图空间与实际捕获目标不匹配。");
        var instance = owner is { } id ? request.Project.Effects.Instances.FirstOrDefault(x => x.Id == id.Value) : null;
        var scene = lineTarget is null ? null : prepared.HierarchyScene.Lines.FirstOrDefault(x => x.BindingId == lineTarget.BindingId.Value);
        var raw = member?.AdvanceBounds ?? group?.ReferenceBounds;
        if (raw is not { } rect) throw new PreparedFrameException("GraphSpaceTargetMissing", "缺少局部坐标对应的几何。");
        var world = member?.BaseWorldMatrix ?? group!.BaseWorldMatrix;
        if (!world.TryInverse(out var inverse)) throw new PreparedFrameException("InvalidGraphTransform", "局部参考矩阵不可逆。");

        var rows = token is not null ? [token] : line is not null
            ? prepared.FinalGeometry.Where(t => t.WithRuby.BindingId == line.Target.BindingId).ToArray()
            : Array.Empty<TokenGeometrySample>();
        var clusters = rows.SelectMany(t => t.Clusters)
            .Where(c => (ruby is null || (c.Target.RubyId is not null) == ruby) && (clusterTarget is null || c.Target == clusterTarget))
            .DistinctBy(c => c.Target).OrderBy(c => c.Target.RubyId.HasValue)
            .ThenBy(c => c.Geometry.AdvanceBounds.Left).ToArray();
        var glyph = clusters.Length == 1 ? DrawingGeometry(prepared, clusters[0]) : member;
        var anchor = space == GraphCoordinateSpace.Line && line is not null ? line.BaseGeometry.AdvanceBounds : rect;
        if (glyph is not null && clusters.Length == 1 && !glyph.BaseWorldMatrix.TryInverse(out inverse))
            throw new PreparedFrameException("InvalidGraphTransform", "字形矩阵不可逆。");
        var local = member?.InkBounds;
        var source = token?.ProgressPath ?? line?.ProgressPath;
        ImmutableArray<SweepSegment> segments = token?.SweepSegments ?? [];
        if (token is null && scene?.Content.Time is { } range && range.EndUs > range.StartUs)
            segments = [new(new(range.StartUs, range.EndUs), 0, 1)];
        var sweep = SweepSample.At(source, segments, request.TimeUs);
        var exit = scene?.ExitReplica;
        long duration = instance is null || exit is null ? 0
            : request.Project.Effects.GetPackage(instance.PackageId, instance.Revision).LineExitDurationUs;
        double fontSize = token is not null ? prepared.GetEffectiveTokenDrawingStyle(token.WithRuby).FontSizePx
            : scene is not null ? SkiaSceneGeometry.LineBaseStyle(request.Project.LyricStyle, scene).FontSizePx
            : request.Project.LyricStyle.FontSizePx;
        var inputs = new SkiaGraphShaderInputs
        {
            AudioSpectrum = spectrum,
            CanvasToLocal = new(inverse.A, inverse.B, inverse.C, inverse.D, inverse.Tx, inverse.Ty),
            TargetBounds = Box(anchor), LineBounds = Box(line?.BaseGeometry.AdvanceBounds ?? rect),
            TokenBounds = Box(token?.BaseGeometry.AdvanceBounds ?? rect), InkBounds = Box(local ?? rect),
            GlyphBounds = Box(glyph?.InkBounds ?? glyph?.AdvanceBounds ?? rect), FontSize = fontSize,
            VisualIndex = token is null ? 0 : prepared.FinalGeometry.Count(t => t.WithRuby.BindingId == token.WithRuby.BindingId
                && t.BaseGeometry.AdvanceBounds.Left < token.BaseGeometry.AdvanceBounds.Left),
            ClusterCount = clusters.Length, Seed = instance?.Seed ?? 0,
            RevealProgress = scene?.LoadStartUs is long start && scene.Content.Time is { } performance && performance.StartUs > start
                ? Math.Clamp((double)(request.TimeUs - start) / (performance.StartUs - start), 0, 1) : 1,
            ExitProgress = exit is null ? 0 : duration == 0 ? 1 : Math.Clamp((double)(request.TimeUs - exit.HideTimeUs) / duration, 0, 1),
            SingingProgress = sweep.Progress, SweepProgress = sweep.Progress, SweepSpeed = sweep.Speed,
            SweepDirection = sweep.Direction, SweepPositionX = sweep.Position.X,
            SweepStarted = sweep.IsAvailable && request.TimeUs >= segments[0].TimeRange.StartUs,
            SweepSegments = !sweep.IsAvailable ? [] : [.. segments.Select(segment => new GraphSweepSegment(
                TextProgressPath.XAt(source!.StartX, source.EndX, segment.StartProgress),
                TextProgressPath.XAt(source.StartX, source.EndX, segment.EndProgress),
                segment.TimeRange.StartUs, segment.TimeRange.EndUs))],
        };
        if (plan.NeedsLocalMapping && (glyph?.Mapping?.HasWarp == true || clusters.Length > 1))
        {
            GeometrySample[] units = clusters.Length == 0 && glyph is not null ? [glyph] : [.. clusters.Select(c => DrawingGeometry(prepared, c))];
            inputs = inputs with
            {
                CreateLocalMap = (resources, ct) => CreateLocalMap(frame, units, resources, false, ct),
                CreateGlyphMap = (resources, ct) => CreateLocalMap(frame, units, resources, true, ct),
            };
        }
        return frame with { ShaderInputs = inputs };

        static GraphRect Box(Rect2 r) => new(r.Left, r.Top, r.Width == 0 ? r.Left + 1 : r.Right, r.Height == 0 ? r.Top + 1 : r.Bottom);
    }

    private static readonly Lazy<SKRuntimeEffect> LocalCoordinateProgram = new(() => SKRuntimeEffect.CreateShader("""
        uniform float4 box;
        half4 main(float2 p) { return half4(p, (p - box.xy) / box.zw); }
        """, out string error) ?? throw new InvalidOperationException(error));

    // 在与颜色捕获一致的像素中心插值源顶点。RG 为原始 XY，BA 为字簇墨迹 UV，数据走 raw 采样。
    private (SKShader, IDisposable?) CreateLocalMap(ImageGraphFrameContext frame, GeometrySample[] units,
        ImageSurfaceBudgetFrame resources, bool glyphLocal, CancellationToken cancellation)
    {
        var target = frame.TargetBounds;
        double dx = frame.DensityX, dy = frame.DensityY;
        double x = Math.Floor(target.Left * dx), y = Math.Floor(target.Top * dy);
        int w = checked((int)(Math.Ceiling(target.Right * dx) - x)), h = checked((int)(Math.Ceiling(target.Bottom * dy) - y));
        resources.ChargeScenePass(cancellation);
        var reserve = resources.Reserve(1, checked((long)w * h * 8), "GlyphLocalCoordinates");
        try
        {
            using var surface = _device.CreateSurface(new(w, h, SKColorType.RgbaF16, SKAlphaType.Premul));
            var canvas = surface.Canvas;
            canvas.Clear(new SKColorF(-65504, 0, 0, 1));
            canvas.SetMatrix(CaptureMatrix(new(dx, 0, 0, dy, -x, -y)));
            var budget = new TextGeometryProjectionBudget();
            foreach (var unit in units)
            {
                cancellation.ThrowIfCancellationRequested();
                if (unit.InkBounds is not { Width: > 0, Height: > 0 } ink) continue;
                var mapping = unit.Mapping ?? new TextGeometryMapping([new TextGeometryMapping.Affine(unit.BaseWorldMatrix)]);
                var mesh = mapping.ProjectForDrawing(ink, budget, new(dx, 0, 0, dy, 0, 0), cancellation);
                if (mesh.TriangleCount == 0 || mapping.Plane?.SideOn == true) continue;
                using var vertices = SKVertices.CreateCopy(SKVertexMode.Triangles,
                    mesh.DestinationVertices.Select(Point).ToArray(), mesh.SourceVertices.Select(Point).ToArray(), null, mesh.TriangleIndices.ToArray());
                using var uniforms = new SKRuntimeEffectUniforms(LocalCoordinateProgram.Value);
                uniforms.Add("box", new[] { (float)ink.Left, (float)ink.Top, glyphLocal ? 1 : (float)ink.Width, glyphLocal ? 1 : (float)ink.Height });
                using var children = new SKRuntimeEffectChildren(LocalCoordinateProgram.Value);
                using var shader = LocalCoordinateProgram.Value.ToShader(uniforms, children);
                using var paint = new SKPaint { Shader = shader, BlendMode = SKBlendMode.Src };
                canvas.DrawVertices(vertices, SKBlendMode.Modulate, paint);
            }
            using var image = surface.Snapshot();
            var local = CaptureMatrix(new(1 / dx, 0, 0, 1 / dy, x / dx, y / dy));
            return (image.ToRawShader(SKShaderTileMode.Decal, SKShaderTileMode.Decal, new SKSamplingOptions(SKFilterMode.Nearest), local), reserve);
        }
        catch { reserve.Dispose(); throw; }
        static SKPoint Point(Point2 p) => new((float)p.X, (float)p.Y);
    }
}
