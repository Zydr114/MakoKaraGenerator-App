using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;
using static MakoKaraGenerator.Rendering.Skia.SkiaWipeRenderer;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Rendering;
using static MakoKaraGenerator.Rendering.Skia.SkiaTextWarpRenderer;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private static bool HasTextPartitions(PreparedRenderFrame? prepared, string binding, string? token = null)
    {
        if (prepared is null) return false;
        foreach (var item in prepared.BaseTransforms) if (Matches(item.Target.TokenId, item.Target.BindingId)) return true;
        foreach (var item in prepared.BaseStyles) if (Matches(item.Target.TokenId, item.Target.BindingId)) return true;
        foreach (var item in prepared.ClusterTransforms) if (Matches(item.Target.TokenId, item.Target.BindingId)) return true;
        if (!prepared.TransientGlows.IsEmpty || !prepared.TransientShadows.IsEmpty)
            foreach (var geometry in prepared.FinalGeometry)
            {
                if (!Matches(geometry.WithRuby.TokenId, geometry.WithRuby.BindingId)) continue;
                if (Active(geometry.BaseOnly) || !geometry.Ruby.IsEmpty && Active(geometry.WithRuby)) return true;
            }
        return false;
        bool Active(TextTarget target) => !prepared.GetTransientGlows(target).IsEmpty || !prepared.GetTransientShadows(target).IsEmpty;
        bool Matches(Fx.TokenId source, Fx.BindingId load) => load.Value == binding && (token is null || source.Value == token);
    }

    private static bool HasBaseDecorations(PreparedRenderFrame? prepared, string binding, string token)
    {
        if (prepared is null || prepared.TransientGlows.IsEmpty && prepared.TransientShadows.IsEmpty) return false;
        BaseTokenTarget target = new(new(token), new(binding));
        return !prepared.GetTransientGlows(target).IsEmpty || !prepared.GetTransientShadows(target).IsEmpty;
    }

    private static bool HasOnlyRubyPartitions(PreparedRenderFrame? prepared, string binding, string token)
    {
        if (prepared is null || prepared.BaseTransforms.Any(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token)
            || prepared.BaseStyles.Any(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token)) return false;
        var clusters = prepared.ClusterTransforms.Where(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token).ToArray();
        return clusters.Length > 0 && clusters.All(static item => item.Target.RubyId is not null);
    }

    // A run is a contiguous slice of the original shaped line or annotation. Its mapping
    // and unit membership are frozen once and reused by every part and mask pass.
    private sealed record TextRun(int? Token, RubyLayout? Ruby, LyricStyle Style, ImmutableArray<int> Units,
        Affine2 Matrix, TextClusterTarget? WarpTarget = null, TextGeometryMapping? Mapping = null,
        ImmutableArray<PreparedTransientGlow> TransientGlows = default,
        ImmutableArray<PreparedTransientShadow> TransientShadows = default,
        bool OwnUnsungGlow = false, bool OwnSungGlow = false);

    private static IEnumerable<TextRun> PlanTextRuns(PreparedRenderFrame? prepared, SceneLineSample scene, int index,
        RubyLayout? ruby, LyricStyle familyStyle, ImmutableArray<int> units, Affine2 family, TokenGeometrySample? warped)
    {
        var id = scene.Frame.Line!.Tokens[index].Id;
        BaseTokenTarget target = new(new(id), new(scene.BindingId!));
        TextTarget leaf = ruby is null ? new TextTarget.Base(target) : new TextTarget.Family(new(target.TokenId, target.BindingId));
        var glows = prepared?.GetTransientGlows(leaf) ?? [];
        var shadows = prepared?.GetTransientShadows(leaf) ?? [];
        var overlay = scene.Frame.Line.Tokens[index].StyleOverride;
        var familyUpdate = prepared?.TokenStyles.FirstOrDefault(item => item.Target.BindingId == target.BindingId
            && item.Target.TokenId == target.TokenId)?.Update;
        var baseUpdate = ruby is null ? prepared?.BaseStyles.FirstOrDefault(item => item.Target == target)?.Update : null;
        // 光源由写入的属性决定，单独修改填充、变换或材质不拆开继承的行光。
        TextRun WithTransients(TextRun value) => value with
        {
            TransientGlows = glows, TransientShadows = shadows,
            OwnUnsungGlow = overlay?.Glow.IsSet == true || familyUpdate?.Unsung.Glow is not null || baseUpdate?.Unsung.Glow is not null,
            OwnSungGlow = overlay?.Sung?.Glow.IsSet == true || overlay?.Glow.IsSet == true && familyStyle.Sung.Glow.FollowsUnsung
                || familyUpdate?.Sung.Glow is not null || baseUpdate?.Sung.Glow is not null,
        };
        var style = baseUpdate is not null
            ? prepared!.GetBaseDrawingStyle(target) : familyStyle;
        if (warped is not null)
        {
            foreach (var group in MappingRuns(warped.Clusters.Where(cluster => cluster.Target.RubyId?.Value == ruby?.Id)))
                yield return WithTransients(new(index, ruby, style, [.. group.Select(cluster => cluster.Target.UnitIndex)], Affine2.Identity,
                    group[0].Target, WithoutWorld(group[0].Geometry.Mapping!)));
            yield break;
        }

        var matrix = ruby is null && prepared?.BaseTransforms.FirstOrDefault(item => item.Target == target) is { } basic
            ? family.Compose(basic.LocalMatrix) : family;
        var transforms = prepared?.ClusterTransforms.Where(item => item.Target.TokenId.Value == id
            && item.Target.BindingId.Value == scene.BindingId && item.Target.RubyId?.Value == ruby?.Id)
            .ToDictionary(item => item.Target.UnitIndex);
        if (transforms is not { Count: > 0 })
        {
            yield return WithTransients(new(index, ruby, style, units, matrix));
            yield break;
        }
        var selected = units.IsDefault ? Enumerable.Range(0, ruby!.Shaped.DrawUnits.Length) : units.AsEnumerable();
        var run = ImmutableArray.CreateBuilder<int>();
        foreach (int unit in selected)
        {
            if (!transforms.TryGetValue(unit, out var cluster)) { run.Add(unit); continue; }
            if (run.Count > 0) { yield return WithTransients(new(index, ruby, style, run.ToImmutable(), matrix)); run.Clear(); }
            yield return WithTransients(new(index, ruby, style, [unit], matrix.Compose(cluster.LocalMatrix)));
        }
        if (run.Count > 0) yield return WithTransients(new(index, ruby, style, run.ToImmutable(), matrix));
    }

    private void ProjectTextRun(SKCanvas canvas, RenderRequest request, TextRun run, ShapedLine shaped, float origin,
        float baseline, ImageSurfaceBudgetFrame? resources, CapturePaint? capture, Action<SKCanvas, CapturePaint?> draw,
        SKBlendMode meshBlend = SKBlendMode.SrcOver)
    {
        if (run.Mapping is not null)
        {
            var frame = request.PreparedFrame!;
            var target = new TextTarget.Cluster(run.WarpTarget!);
            var bounds = run.Ruby is { } entry
                ? frame.WarpDecoratedBounds(TextSourceBounds(entry.Shaped, origin + entry.X,
                    baseline + entry.Baseline, run.Units), run.Style.ScaleDecorations(entry.Scale), target, entry.Scale)
                : frame.WarpDecoratedBounds(TextSourceBounds(shaped, origin, baseline, run.Units), run.Style, target);
            _textWarp.DrawWarpedTextLayer(_device, _surfaceBudget, canvas, request, target,
                run.Mapping, bounds, resources ?? capture?.Budget, capture, draw, meshBlend);
            return;
        }
        if (run.Matrix == Affine2.Identity) { draw(canvas, capture); return; }
        using var restore = new SKAutoCanvasRestore(canvas, true);
        var m = run.Matrix;
        canvas.Concat(new SKMatrix((float)m.A, (float)m.C, (float)m.Tx, (float)m.B, (float)m.D, (float)m.Ty, 0, 0, 1));
        draw(canvas, capture);
    }
}
