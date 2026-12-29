using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaOverlayRenderer;
using static MakoKaraGenerator.Rendering.Skia.SkiaTextWarpRenderer;
using static MakoKaraGenerator.Rendering.Skia.SkiaWipeRenderer;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private readonly record struct GlowMember(TextRun Run, StrokeLayers Outline, GlowContribution Light);
    private readonly record struct GlowCutout(TextRun Run, StrokeLayers Outline);
    private readonly record struct GlowOwner(int? Token, string? Source);

    // 部分覆写也可能只写某个分量。即便它与父级的当前数值相同，声明仍然决定光源归属。
    private static string? LocalGlowSource(PresetStyleResolution? source, PresetStyleResolution? basis, bool sung)
    {
        if (source is null || basis is null || ReferenceEquals(source, basis)) return null;
        var properties = sung && !source.Style.Sung.Glow.FollowsUnsung
            ? LyricStylePropertyExtensions.SungGlowProperties : LyricStylePropertyExtensions.UnsungGlowProperties;
        foreach (var property in properties)
        {
            var path = source.Sources[property];
            if (path != basis.Sources[property]) return path;
        }
        return null;
    }

    internal bool DisableGlowBoundsForTesting { get; set; }

    private void DrawGlowPass(SKCanvas canvas, RenderRequest request, SceneLineSample scene, ShapedLine shaped, ShapedLine basis,
        TextLayoutOptions options, LyricStyle lineStyle, float origin, float baseline, bool antialias,
        ImageSurfaceBudgetFrame? resources, CapturePaint capture, List<TextRun> runs)
    {
        if (capture.IsCoverage || !capture.Recipe.IncludeGlow || capture.MaterialFallback is not null) return;
        var visible = runs.Where(run => run.Style.Opacity > 0 && capture.IncludesGlyph(run.Ruby is not null)).ToArray();
        var members = visible.Where(run => SkiaSceneGeometry.HasGlow(run.Style) || !run.TransientGlows.IsDefaultOrEmpty).ToArray();
        if (members.Length == 0) return;
        var sample = scene.Frame;
        bool hasSharedCutout = members.Any(run => !run.OwnUnsungGlow || !run.OwnSungGlow
            || !run.TransientGlows.IsDefaultOrEmpty && run.TransientGlows.Any(item => item.Write.Scope == GlowScope.Shared));
        if (scene.Content.Lyric is null || !members.Any(Differs) && (!hasSharedCutout || !visible.Any(OutlineDiffers)))
        {
            DrawState(false);
            return;
        }
        if (members[0].Ruby is null)
        {
            int? token = members[0].Token;
            if (members.Any(run => run.Token != token)) token = null;
            var scope = token is null ? sample : sample with { Tokens = [sample.Tokens.Single(item => item.Index == token)] };
            using var wipe = BuildWipe(scope, basis, origin, canvas.LocalClipBounds, true,
                item => members.FirstOrDefault(run => run.Token == item.Index)?.Style.Wipe.FeatherRatio
                    ?? FeatherRatio(lineStyle, scene.Content, item), lineStyle.FontSizePx, isolatedToken: token is not null);
            _wipe.DrawWiped(canvas, wipe, () => true, capture, DrawState);
            return;
        }

        // 注音按原来的分段时刻切换，相邻注音共用的光晕在两者之间只合成一次。
        var annotations = members.DistinctBy(run => run.Ruby!.Id).OrderBy(run => run.Ruby!.X).ToArray();
        var bounds = canvas.LocalClipBounds;
        float right = bounds.Right;
        for (int i = 0; i < annotations.Length; ++i)
        {
            var entry = annotations[i].Ruby!;
            bounds.Right = i + 1 == annotations.Length ? right
                : origin + (entry.X + entry.Shaped.Width + annotations[i + 1].Ruby!.X) / 2;
            DrawRubyWipe(canvas, entry, sample, annotations[i].Style, origin + entry.X, bounds, true, true, capture, DrawState);
            bounds.Left = bounds.Right;
        }

        static bool OutlineDiffers(TextRun run)
            => !run.Style.Unsung.Strokes.SameOutline(run.Style.ResolveSung().Strokes);

        bool Differs(TextRun run) => run.Style.GlowDiffersByState || Owner(run, false) != Owner(run, true)
            || TransientGlowsDifferByState(run.TransientGlows)
            || !run.TransientGlows.IsDefaultOrEmpty && OutlineDiffers(run);

        // 替换辉光的单元独立发光。继承的行光由本行共享，局部光按声明来源聚合，
        // 同一来源被变换或字簇分批切开时仍然只过滤一次。
        GlowOwner Owner(TextRun run, bool sung) => (sung ? run.OwnSungGlow : run.OwnUnsungGlow)
            ? new(run.Token, null) : new(null, LocalGlowSource(run.Resolution, scene.Content.Resolution, sung));

        void DrawState(bool sung)
        {
            if (canvas.IsClipEmpty || capture.RequestedSungPass is { } side && side != sung) return;
            Dictionary<GlowOwner, List<GlowMember>> inherited = [];
            Dictionary<GlowOwner, List<GlowCutout>> inheritedCutouts = [];
            List<GlowCutout> sharedCutouts = new(visible.Length);
            List<GlowMember> additions = [];
            foreach (var run in visible)
            {
                float scale = (float)(run.Ruby?.Scale ?? 1);
                var style = run.Style.ScaleDecorations(scale).ForState(sung);
                var cutout = new GlowCutout(run, style.Unsung.Strokes);
                sharedCutouts.Add(cutout);
                var owner = Owner(run, sung);
                if (!inheritedCutouts.TryGetValue(owner, out var ownerCutouts)) inheritedCutouts.Add(owner, ownerCutouts = []);
                ownerCutouts.Add(cutout);
                if (!SkiaSceneGeometry.HasGlow(run.Style) && run.TransientGlows.IsDefaultOrEmpty) continue;
                var writes = SelectState(run.TransientGlows, sung);
                foreach (var light in GlowMix(style, writes, scale))
                {
                    if (!inherited.TryGetValue(owner, out var group)) inherited.Add(owner, group = []);
                    group.Add(new(run, style.Unsung.Strokes, light));
                }
                foreach (var item in writes)
                    if (!item.Write.CrossFade) additions.Add(new(run, style.Unsung.Strokes, new(Scaled(item.Spec, scale), item.Write.Weight, item)));
            }
            foreach (var (owner, family) in inherited)
            {
                var cutouts = inheritedCutouts[owner];
                var mix = family.GroupBy(member => member.Light.Source?.Order ?? -1).OrderBy(group => group.Key).ToArray();
                if (mix.Length == 1) { DrawSource(mix[0], cutouts, SKBlendMode.SrcOver); continue; }
                using var reservation = capture.Layer("CaptureGlowCrossFade");
                SKRect? crossFadeBounds = ComputeGlowBounds(family, cutouts);
                int layer = canvas.SaveLinearLayer(crossFadeBounds);
                try { foreach (var light in mix) DrawSource(light, cutouts, SKBlendMode.Plus); }
                finally { canvas.RestoreToCount(layer); }
            }
            // 以槽第一次有效写入的位置合成共享光。匿名光及字族光按各自的写入序号隔离。
            foreach (var light in additions.OrderBy(member => member.Light.Source!.Order).GroupBy(member =>
            {
                var source = member.Light.Source!;
                return (source.InstanceId, source.Write.SlotId, source.Write.Scope == GlowScope.Shared ? -1 : source.Order);
            }))
            {
                var scope = light.First().Light.Source!.Write.Scope;
                if (scope != GlowScope.PerCluster)
                {
                    // 共享光槽按整行可见轮廓统一扣除内部，与各词元当前权重是否为零解耦，避免端点处跳变。
                    IEnumerable<GlowCutout> cutouts = scope == GlowScope.Shared
                        ? sharedCutouts
                        : light.Select(member => new GlowCutout(member.Run, member.Outline));
                    DrawSource(light, cutouts, SKBlendMode.SrcOver);
                    continue;
                }
                foreach (var member in light)
                {
                    var run = member.Run;
                    var units = run.Units.IsDefault ? Enumerable.Range(0, (run.Ruby?.Shaped ?? shaped).DrawUnits.Length)
                        : run.Units.AsEnumerable();
                    foreach (int unit in units)
                    {
                        var single = member with { Run = run with { Units = [unit] } };
                        DrawSource([single], [new(single.Run, single.Outline)], SKBlendMode.SrcOver);
                    }
                }
            }
        }

        void DrawSource(IEnumerable<GlowMember> source, IEnumerable<GlowCutout> cutouts, SKBlendMode blend)
        {
            // 先确定光源成员。滤镜可按参数复用，内部扣除由归属域轮廓统一决定，不因成员权重归零而突变。
            // 权重统一在各遮罩层施加，避免单成员与多成员在外部合成层之间切换造成 1~2/255 的量化跳变。
            var sourceList = source as IReadOnlyList<GlowMember> ?? source.ToArray();
            var cutoutList = cutouts as IReadOnlyList<GlowCutout> ?? cutouts.ToArray();
            var masks = sourceList.GroupBy(member => (member.Light.Glow, member.Run.Style.Opacity, member.Light.Weight)).ToArray();
            SKRect? exteriorBounds = ComputeGlowBounds(sourceList, cutoutList);
            DrawGlowExterior(canvas, 1, blend, capture, () =>
            {
                foreach (var mask in masks)
                {
                    var maskMembers = mask.ToArray();
                    SKRect? maskBounds = ComputeGlowBounds(maskMembers, []);
                    DrawGlowMask(canvas, mask.Key.Glow, mask.Key.Opacity, mask.Key.Weight,
                        SKBlendMode.Plus, capture, () => Contours(maskMembers.Select(member => new GlowCutout(member.Run, member.Outline)), true, mask.Key.Glow.SpreadPx),
                        maskBounds);
                }
                if (!capture.GlowEmissionOnly) Contours(cutoutList, false, 0);
            }, exteriorBounds);
        }

        SKRect? ComputeGlowBounds(IEnumerable<GlowMember> glowMembers, IEnumerable<GlowCutout> glowCutouts)
        {
            if (DisableGlowBoundsForTesting) return null;
            SKRect acc = SKRect.Empty;
            foreach (var member in glowMembers)
            {
                if (!AccumulateRun(ref acc, member.Run, member.Outline, member.Light.Glow.SpreadPx, member.Light.Glow.BlurRadiusPx))
                    return null;
            }
            foreach (var cutout in glowCutouts)
            {
                if (!AccumulateRun(ref acc, cutout.Run, cutout.Outline, 0f, 0f))
                    return null;
            }
            return acc.IsEmpty ? null : acc;

            bool AccumulateRun(ref SKRect total, TextRun run, StrokeLayers outline, float spread, float blurRadius)
            {
                if (HasEffectiveWarp(run.Mapping)) return false;
                var runShaped = run.Ruby?.Shaped ?? shaped;
                float ox = origin + (run.Ruby?.X ?? 0f);
                float by = baseline + (run.Ruby?.Baseline ?? 0f);
                float reach = outline.IsEnabled ? outline.TotalWidthPx : 0f;
                var join = spread > 0f ? SKStrokeJoin.Round : SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin);
                float contourExpand = (reach + spread) * StrokeMiterFactor(join) + 4f;
                SKRect? rect = ComputeTextLayerBounds(runShaped, ox, by, run.Units, contourExpand);
                if (rect is null) return false;
                SKRect mapped = rect.Value;
                if (run.Matrix is { } matrix)
                {
                    var skMatrix = new SKMatrix((float)matrix.A, (float)matrix.C, (float)matrix.Tx,
                        (float)matrix.B, (float)matrix.D, (float)matrix.Ty, 0f, 0f, 1f);
                    mapped = skMatrix.MapRect(mapped);
                }
                // 外发光 Gaussian 模糊挂在外层 SaveLinearLayer（run.Matrix 之外的画布空间），
                // 必须在 MapRect 之后按画布像素施加 blurRadius 扩展，避免缩小变换错误压缩模糊边距导致光晕裁切。
                float blurPad = blurRadius > 0f ? MathF.Ceiling(3.5f * blurRadius) + 4f : 4f;
                mapped.Inflate(blurPad, blurPad);
                total = total.IsEmpty ? mapped : SKRect.Union(total, mapped);
                return true;
            }
        }

        void Contours(IEnumerable<GlowCutout> source, bool expanded, float spread)
        {
            foreach (var outline in source.GroupBy(member => (member.Outline.TotalWidthPx, member.Outline.OuterJoin, member.Outline.IsEnabled)))
                foreach (var run in MergeGlowContours(outline.Select(member => member.Run)))
                    DrawGlowContour(canvas, request, run, shaped, options, origin, baseline, antialias,
                        resources, capture, outline.First().Outline, expanded, spread);
        }
    }
}
