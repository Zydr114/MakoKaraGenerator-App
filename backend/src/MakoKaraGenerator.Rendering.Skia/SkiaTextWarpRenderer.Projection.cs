using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaTextWarpRenderer
{
    private static PreparedProjectionBinding FindProjectionOwner(PreparedRenderFrame frame, TextTarget target)
    {
        return frame.Projections.LastOrDefault(binding => binding.Write.Target == target)
            ?? frame.Projections.LastOrDefault(binding => target is TextTarget.Cluster cluster && binding.Write.Target switch
            {
                TextTarget.Base b => cluster.Value.RubyId is null && b.Value.BindingId == cluster.Value.BindingId && b.Value.TokenId == cluster.Value.TokenId,
                TextTarget.Family f => f.Value.BindingId == cluster.Value.BindingId && f.Value.TokenId == cluster.Value.TokenId,
                TextTarget.Line l => l.Value.BindingId == cluster.Value.BindingId,
                _ => false,
            }) ?? frame.Projections[^1];
    }

    // 只在有裁剪时限制作画域。整张平面的 UV 由 Skia 原生 4×4 透视校正，绝不拆成两个屏幕三角。
    private static bool InstallProjection(SKCanvas canvas, TextGeometryMapping mapping, Rect2 bounds)
    {
        var plane = mapping.Plane!;
        bool Inside(double x, double y)
        {
            double z = plane.Depth(mapping.Planar!.MapPoint(new(x, y)));
            return z >= plane.MinZ && z <= plane.MaxZ;
        }
        if (!Inside(bounds.Left, bounds.Top) || !Inside(bounds.Right, bounds.Top)
            || !Inside(bounds.Left, bounds.Bottom) || !Inside(bounds.Right, bounds.Bottom))
        {
            var points = mapping.ProjectedOutline(bounds, new());
            if (points.Length < 3) return false;
            using var path = new SKPath();
            path.AddPoly([.. points.Select(ToSkPoint)], true);
            canvas.ClipPath(path, SKClipOperation.Intersect, true);
        }
        var a = plane.Numerator;
        SKMatrix44 native = new SKMatrix(F(a.A), F(a.C), F(a.Tx), F(a.B), F(a.D), F(a.Ty), F(plane.P), F(plane.Q), F(plane.R));
        canvas.Concat(native);
        return true;

        static float F(double value) => float.IsFinite((float)value) ? (float)value
            : throw new PreparedFrameException("UnsupportedNativeCoordinates", "透视系数超出后端精度。");
    }
}

public sealed partial class SkiaRenderPipeline
{
    private static void ApplyLineProjection(PreparedRenderFrame frame, SceneLineSample scene, List<TextRun> runs)
    {
        var line = frame.FinalLineGeometry.FirstOrDefault(item => item.Target.BindingId.Value == scene.BindingId);
        if (line?.BaseGeometry.Mapping is not { Plane: not null } mapping) return;
        var plane = SkiaTextWarpRenderer.WithoutWorld(mapping).Plane!;
        for (int i = 0; i < runs.Count; i++)
        {
            var run = runs[i];
            if (run.Mapping is not null) continue;
            var local = run.Matrix == Affine2.Identity ? TextGeometryMapping.Identity
                : new([new TextGeometryMapping.Affine(run.Matrix)]);
            runs[i] = run with { Mapping = new(local, plane), Matrix = Affine2.Identity, WarpTarget = new TextTarget.Line(line.Target), Depth = line.BaseGeometry.Depth };
        }
    }
}
