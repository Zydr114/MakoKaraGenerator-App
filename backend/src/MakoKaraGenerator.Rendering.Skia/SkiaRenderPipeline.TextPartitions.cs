using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Text;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;
using static MakoKaraGenerator.Rendering.Skia.SkiaWipeRenderer;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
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
        return false;
        bool Matches(Fx.TokenId source, Fx.BindingId load) => load.Value == binding && (token is null || source.Value == token);
    }

    private static bool HasOnlyRubyPartitions(PreparedRenderFrame? prepared, string binding, string token)
    {
        if (prepared is null || prepared.BaseTransforms.Any(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token)
            || prepared.BaseStyles.Any(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token)) return false;
        var clusters = prepared.ClusterTransforms.Where(item => item.Target.BindingId.Value == binding && item.Target.TokenId.Value == token).ToArray();
        return clusters.Length > 0 && clusters.All(static item => item.Target.RubyId is not null);
    }

    private bool DrawTextPartitions(SKCanvas canvas, PreparedRenderFrame? prepared, SceneLineSample scene,
        ShapedLine shaped, TextLayoutOptions options, IReadOnlyList<RubyLayout> ruby, LyricFrameSample tokenSample,
        int tokenIndex, LyricStyle familyStyle, LyricStyle lineStyle, Composition composition,
        float origin, float baseline, bool antialias, ImmutableArray<int> units, CapturePaint? capture, bool rubyOnly = false)
    {
        string tokenId = scene.Frame.Line!.Tokens[tokenIndex].Id;
        if (!HasTextPartitions(prepared, scene.BindingId!, tokenId)) return false;
        Fx.BaseTokenTarget target = new(new(tokenId), new(scene.BindingId!));
        var basic = prepared!.BaseTransforms.FirstOrDefault(item => item.Target == target)?.LocalMatrix ?? Fx.Affine2.Identity;
        var style = prepared.BaseStyles.Any(item => item.Target == target) ? prepared.GetBaseDrawingStyle(target) : familyStyle;
        var transforms = prepared.ClusterTransforms.Where(item => item.Target.TokenId.Value == tokenId && item.Target.BindingId.Value == scene.BindingId).ToArray();
        var baseClusters = transforms.Where(static item => item.Target.RubyId is null).ToDictionary(static item => item.Target.UnitIndex);
        if (!rubyOnly)
        {
            canvas.Save(); Concat(basic);
            DrawBase([.. units.Where(index => !baseClusters.ContainsKey(index))]);
            foreach (int index in units.Where(baseClusters.ContainsKey))
            {
                canvas.Save(); Concat(baseClusters[index].LocalMatrix); DrawBase([index]); canvas.Restore();
            }
            canvas.Restore();
        }
        foreach (var annotation in ruby.Where(item => item.TokenIndex == tokenIndex))
        {
            var selected = transforms.Where(item => item.Target.RubyId?.Value == annotation.Id).ToDictionary(static item => item.Target.UnitIndex);
            DrawRuby(canvas, [annotation], scene.Frame, scene.Frame.Line!, lineStyle, composition, origin, baseline, antialias,
                familyStyle, capture, [.. Enumerable.Range(0, annotation.Shaped.DrawUnits.Length).Where(index => !selected.ContainsKey(index))], SharedGradientSpan(scene));
            foreach (var (index, transform) in selected.OrderBy(static item => item.Key))
            {
                canvas.Save(); Concat(transform.LocalMatrix);
                DrawRuby(canvas, [annotation], scene.Frame, scene.Frame.Line!, lineStyle, composition, origin, baseline, antialias,
                    familyStyle, capture, [index], SharedGradientSpan(scene));
                canvas.Restore();
            }
        }
        return true;

        void DrawBase(ImmutableArray<int> indices)
        {
            if (indices.IsEmpty) return;
            _overlays.DrawLineGlow(canvas, shaped, options, origin, baseline, style, antialias, indices, capture);
            using WipePartition wipe = BuildWipe(tokenSample, shaped, origin, canvas.LocalClipBounds, WipeEdges(style, capture),
                item => item.Index == tokenIndex ? style.Wipe.FeatherRatio : FeatherRatio(lineStyle, scene.Frame.Line!, item), options.FontSizePx, isolatedToken: true);
            _wipe.DrawWiped(canvas, wipe, () => WipeStatesDiffer(style, capture), capture, sung =>
            {
                _overlays.DrawLineGlow(canvas, shaped, options, origin, baseline, style, antialias, indices, capture, state: sung);
                DrawStyledLine(canvas, shaped, options, origin, baseline,
                    sung ? style.SungColor : style.UnsungColor, sung ? style.SungFill.Gradient : style.UnsungFill.Gradient,
                    style, composition, antialias, indices, capture, sung, lineSpan: SharedGradientSpan(scene));
            });
        }
        void Concat(Fx.Affine2 matrix) => canvas.Concat(new SKMatrix((float)matrix.A, (float)matrix.C, (float)matrix.Tx,
            (float)matrix.B, (float)matrix.D, (float)matrix.Ty, 0, 0, 1));
    }

    // 此入口的画布只含原有 world 矩阵；叶到族的所有局部变换来自同一准备映射。
    // 相同映射的单元一起光栅化，演唱裁切、阴影、辉光均发生在源坐标内。
    private void DrawWarpedPartitions(SKCanvas canvas, RenderRequest request, SceneLineSample scene,
        ShapedLine shaped, TextLayoutOptions options, IReadOnlyList<RubyLayout> ruby, LyricFrameSample tokenSample,
        int tokenIndex, LyricStyle familyStyle, LyricStyle lineStyle, Composition composition,
        float origin, float baseline, bool antialias, CapturePaint? capture, TokenGeometrySample geometry,
        ImageSurfaceBudgetFrame? resources, bool rubyOnly)
    {
        var prepared = request.PreparedFrame!;
        var style = prepared.BaseStyles.Any(item => item.Target == geometry.BaseOnly)
            ? prepared.GetBaseDrawingStyle(geometry.BaseOnly) : familyStyle;
        if (!rubyOnly) foreach (var group in MappingRuns(geometry.Clusters.Where(static cluster => cluster.Target.RubyId is null)))
        {
            var indices = group.Select(static cluster => cluster.Target.UnitIndex).ToImmutableArray();
            var bounds = PreparedRenderFrame.WarpDecoratedBounds(TextSourceBounds(shaped, origin, baseline, indices), style);
            _textWarp.DrawWarpedTextLayer(_device, _surfaceBudget, canvas, request, new TextTarget.Cluster(group.First().Target), WithoutWorld(group[0].Geometry.Mapping!),
                bounds, resources ?? capture?.Budget, capture, (source, sourceCapture) =>
                {
                    _overlays.DrawLineGlow(source, shaped, options, origin, baseline, style, antialias, indices, sourceCapture);
                    using var wipe = BuildWipe(tokenSample, shaped, origin, source.LocalClipBounds, WipeEdges(style, sourceCapture),
                        item => item.Index == tokenIndex ? style.Wipe.FeatherRatio : FeatherRatio(lineStyle, scene.Frame.Line!, item), options.FontSizePx, isolatedToken: true);
                    _wipe.DrawWiped(source, wipe, () => WipeStatesDiffer(style, sourceCapture), sourceCapture, sung =>
                    {
                        _overlays.DrawLineGlow(source, shaped, options, origin, baseline, style, antialias, indices, sourceCapture, state: sung);
                        DrawStyledLine(source, shaped, options, origin, baseline,
                            sung ? style.SungColor : style.UnsungColor,
                            sung ? style.SungFill.Gradient : style.UnsungFill.Gradient,
                            style, composition, antialias, indices, sourceCapture, sung, lineSpan: SharedGradientSpan(scene));
                    });
                });
        }
        foreach (var annotation in ruby.Where(item => item.TokenIndex == tokenIndex))
        foreach (var group in MappingRuns(geometry.Clusters.Where(cluster => cluster.Target.RubyId?.Value == annotation.Id)))
        {
            var indices = group.Select(static cluster => cluster.Target.UnitIndex).ToImmutableArray();
            var bounds = PreparedRenderFrame.WarpDecoratedBounds(TextSourceBounds(annotation.Shaped,
                origin + annotation.X, baseline + annotation.Baseline, indices), familyStyle.ScaleDecorations(annotation.Scale));
            _textWarp.DrawWarpedTextLayer(_device, _surfaceBudget, canvas, request, new TextTarget.Cluster(group.First().Target), WithoutWorld(group[0].Geometry.Mapping!),
                bounds, resources ?? capture?.Budget, capture, (source, sourceCapture) =>
                    DrawRuby(source, [annotation], scene.Frame, scene.Frame.Line!, lineStyle, composition, origin, baseline,
                        antialias, familyStyle, sourceCapture, indices, SharedGradientSpan(scene)));
        }
    }
}
