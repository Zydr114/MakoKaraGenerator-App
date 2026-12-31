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
        if (prepared.GetOpacityPartitions(new(binding)) is { } changed && (token is null || changed.Contains(new(token)))) return true;
        if (!prepared.ClusterStyles.IsEmpty && (token is null
            ? prepared.ClusterStyles.Keys.Any(item => item.BindingId.Value == binding)
            : !prepared.GetClusterStyles(new(new(token), new(binding))).IsEmpty)) return true;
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
        if (prepared is { ClusterStyles.IsEmpty: false } && prepared.GetClusterStyles(new(new(token), new(binding)))
            .Any(static style => style.Target.RubyId is null)) return true;
        if (prepared is null || prepared.TransientGlows.IsEmpty && prepared.TransientShadows.IsEmpty) return false;
        BaseTokenTarget target = new(new(token), new(binding));
        return !prepared.GetTransientGlows(target).IsEmpty || !prepared.GetTransientShadows(target).IsEmpty;
    }

    private static bool HasOnlyRubyPartitions(PreparedRenderFrame? prepared, string binding, string token)
    {
        if (prepared is null || prepared.BaseTransforms.Any(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token)
            || prepared.BaseStyles.Any(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token)) return false;
        var clusters = prepared.ClusterTransforms.Where(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token).ToArray();
        var opacity = prepared.GetOpacityPartitions(new(binding))?[new(token)];
        var styles = prepared.GetClusterStyles(new(new(token), new(binding)));
        return (clusters.Length > 0 || opacity?.Any() == true || !styles.IsEmpty)
            && styles.All(static item => item.Target.RubyId is not null) && clusters.All(static item => item.Target.RubyId is not null)
            && opacity?.Any(static item => item.RubyId is null) != true;
    }

    // A run is a contiguous slice of the original shaped line or annotation. Its mapping
    // and unit membership are frozen once and reused by every part and mask pass.
    private sealed record TextRun(int? Token, RubyLayout? Ruby, LyricStyle Style, ImmutableArray<int> Units,
        Affine2 Matrix, TextTarget? WarpTarget = null, TextGeometryMapping? Mapping = null,
        ImmutableArray<PreparedTransientGlow> TransientGlows = default,
        ImmutableArray<PreparedTransientShadow> TransientShadows = default,
        bool OwnUnsungGlow = false, bool OwnSungGlow = false, double OpacityFactor = 1, float? OriginalOpacity = null, double Depth = 0,
        TextLayoutOptions? FontOptions = null, PresetStyleResolution? Resolution = null);

    private static IEnumerable<TextRun> PlanTextRuns(PreparedRenderFrame? prepared, SceneLineSample scene, int index,
        RubyLayout? ruby, LyricStyle familyStyle, ImmutableArray<int> units, Affine2 family, TokenGeometrySample? warped, bool applyOpacity)
    {
        var token = scene.Content.Tokens[index];
        var id = token.Id;
        BaseTokenTarget target = new(new(id), new(scene.BindingId!));
        TextTarget leaf = ruby is null ? new TextTarget.Base(target) : new TextTarget.Family(new(target.TokenId, target.BindingId));
        var glows = prepared?.GetTransientGlows(leaf) ?? [];
        var shadows = prepared?.GetTransientShadows(leaf) ?? [];
        // 未经过预设投影的单元直接保留作者覆写。经过投影的分区由属性来源判断静态光源。
        var overlay = token.Resolution is null ? token.StyleOverride : null;
        var familyUpdate = prepared is { TokenStyles.IsEmpty: false } ? prepared.TokenStyles.FirstOrDefault(item =>
            item.Target.BindingId == target.BindingId && item.Target.TokenId == target.TokenId)?.Update : null;
        var baseUpdate = ruby is null && prepared is { BaseStyles.IsEmpty: false }
            ? prepared.BaseStyles.FirstOrDefault(item => item.Target == target)?.Update : null;
        // 光源由写入的属性决定，单独修改填充、变换或材质不拆开继承的行光。
        TextRun WithTransients(TextRun value) => value with
        {
            TransientGlows = glows, TransientShadows = shadows, Resolution = token.Resolution,
            OwnUnsungGlow = overlay?.Glow.IsSet == true || familyUpdate?.Unsung.Glow is not null || baseUpdate?.Unsung.Glow is not null,
            OwnSungGlow = overlay?.Sung?.Glow.IsSet == true || overlay?.Glow.IsSet == true && familyStyle.Sung.Glow.FollowsUnsung
                || familyUpdate?.Sung.Glow is not null || baseUpdate?.Sung.Glow is not null,
        };
        var style = baseUpdate is not null
            ? prepared!.GetBaseDrawingStyle(target) : familyStyle;
        var opacities = !applyOpacity ? null : prepared?.GetOpacityPartitions(target.BindingId)?[target.TokenId]
            .Where(item => item.RubyId?.Value == ruby?.Id).ToDictionary(item => item.UnitIndex, item => prepared.GetClusterOpacity(item));
        var overrides = prepared is { ClusterStyles.IsEmpty: false }
            ? prepared.GetClusterStyles(target).Where(item => item.Target.RubyId?.Value == ruby?.Id)
                .ToDictionary(item => item.Target.UnitIndex, item => item.Drawing)
            : null;
        if (warped is not null)
        {
            foreach (var group in MappingRuns(warped.Clusters.Where(cluster => cluster.Target.RubyId?.Value == ruby?.Id), opacities, overrides))
            {
                double factor = opacities?.GetValueOrDefault(group[0].Target.UnitIndex, 1) ?? 1;
                if (factor != 0)
                    yield return WithTransients(new(index, ruby, overrides?.GetValueOrDefault(group[0].Target.UnitIndex) ?? style,
                        [.. group.Select(cluster => cluster.Target.UnitIndex)], Affine2.Identity,
                        new TextTarget.Cluster(group[0].Target), WithoutWorld(group[0].Geometry.Mapping!), OpacityFactor: factor,
                        Depth: group[0].Geometry.Mapping!.Plane is null ? 0 : group.Average(c => c.Geometry.Depth)));
            }
            yield break;
        }

        var matrix = ruby is null && prepared?.BaseTransforms.FirstOrDefault(item => item.Target == target) is { } basic
            ? family.Compose(basic.LocalMatrix) : family;
        var transforms = prepared is { ClusterTransforms.IsEmpty: false }
            ? prepared.ClusterTransforms.Where(item => item.Target.TokenId.Value == id
                && item.Target.BindingId.Value == scene.BindingId && item.Target.RubyId?.Value == ruby?.Id)
                .ToDictionary(item => item.Target.UnitIndex)
            : null;
        if (transforms is not { Count: > 0 } && opacities is not { Count: > 0 } && overrides is not { Count: > 0 })
        {
            yield return WithTransients(new(index, ruby, style, units, matrix));
            yield break;
        }
        var selected = units.IsDefault ? Enumerable.Range(0, ruby!.Shaped.DrawUnits.Length) : units.AsEnumerable();
        var run = ImmutableArray.CreateBuilder<int>();
        foreach (int unit in selected)
        {
            var cluster = transforms?.GetValueOrDefault(unit);
            double factor = opacities?.GetValueOrDefault(unit, 1) ?? 1;
            var local = overrides?.GetValueOrDefault(unit);
            if (cluster is null && factor == 1 && local is null) { run.Add(unit); continue; }
            if (run.Count > 0) { yield return WithTransients(new(index, ruby, style, run.ToImmutable(), matrix)); run.Clear(); }
            if (factor != 0)
                yield return WithTransients(new(index, ruby, local ?? style, [unit], cluster is null ? matrix : matrix.Compose(cluster.LocalMatrix),
                    OpacityFactor: factor));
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
            var target = run.WarpTarget!;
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
