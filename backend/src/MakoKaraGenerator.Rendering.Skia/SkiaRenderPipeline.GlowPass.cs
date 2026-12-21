using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaOverlayRenderer;
using static MakoKaraGenerator.Rendering.Skia.SkiaWipeRenderer;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private readonly record struct GlowMember(TextRun Run, StrokeLayers Outline, GlowContribution Light);

    private void DrawGlowPass(SKCanvas canvas, RenderRequest request, SceneLineSample scene, ShapedLine shaped,
        TextLayoutOptions options, LyricStyle lineStyle, float origin, float baseline, bool antialias,
        ImageSurfaceBudgetFrame? resources, CapturePaint capture, List<TextRun> runs)
    {
        if (capture.IsCoverage || !capture.Recipe.IncludeGlow || capture.MaterialFallback is not null) return;
        var members = runs.Where(run => run.Style.Opacity > 0 && capture.IncludesGlyph(run.Ruby is not null)
            && (SkiaSceneGeometry.HasGlow(run.Style) || !run.TransientGlows.IsDefaultOrEmpty)).ToArray();
        if (members.Length == 0) return;
        var sample = scene.Frame;
        if (!members.Any(Differs))
        {
            DrawState(false);
            return;
        }
        if (members[0].Ruby is null)
        {
            int? token = members[0].Token;
            if (members.Any(run => run.Token != token)) token = null;
            var scope = token is null ? sample : sample with { Tokens = [sample.Tokens.Single(item => item.Index == token)] };
            using var wipe = BuildWipe(scope, shaped, origin, canvas.LocalClipBounds, true,
                item => members.FirstOrDefault(run => run.Token == item.Index)?.Style.Wipe.FeatherRatio
                    ?? FeatherRatio(lineStyle, sample.Line!, item), options.FontSizePx, isolatedToken: token is not null);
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

        static bool Differs(TextRun run) => run.Style.GlowDiffersByState || run.OwnUnsungGlow != run.OwnSungGlow
            || TransientGlowsDifferByState(run.TransientGlows)
            || !run.TransientGlows.IsDefaultOrEmpty && !run.Style.Unsung.Strokes.SameOutline(run.Style.ResolveSung().Strokes);

        void DrawState(bool sung)
        {
            if (canvas.IsClipEmpty || capture.RequestedSungPass is { } side && side != sung) return;
            Dictionary<int, List<GlowMember>> inherited = [];
            List<GlowMember> additions = [];
            foreach (var run in members)
            {
                float scale = (float)(run.Ruby?.Scale ?? 1);
                var style = run.Style.ScaleDecorations(scale).ForState(sung);
                var writes = SelectState(run.TransientGlows, sung);
                var owner = (sung ? run.OwnSungGlow : run.OwnUnsungGlow) ? run.Token!.Value : -1;
                foreach (var light in GlowMix(style, writes, scale))
                {
                    if (!inherited.TryGetValue(owner, out var group)) inherited.Add(owner, group = []);
                    group.Add(new(run, style.Unsung.Strokes, light));
                }
                foreach (var item in writes)
                    if (!item.Write.CrossFade) additions.Add(new(run, style.Unsung.Strokes, new(Scaled(item.Spec, scale), item.Write.Weight, item)));
            }
            foreach (var family in inherited.Values)
            {
                var mix = family.GroupBy(member => member.Light.Source?.Order ?? -1).OrderBy(group => group.Key).ToArray();
                if (mix.Length == 1) { DrawSource(mix[0], SKBlendMode.SrcOver); continue; }
                using var reservation = capture.Layer("CaptureGlowCrossFade");
                int layer = canvas.SaveLinearLayer();
                try { foreach (var light in mix) DrawSource(light, SKBlendMode.Plus); }
                finally { canvas.RestoreToCount(layer); }
            }
            // 以槽第一次有效写入的位置合成共享光。匿名光及字族光按各自的写入序号隔离。
            foreach (var light in additions.OrderBy(member => member.Light.Source!.Order).GroupBy(member =>
            {
                var source = member.Light.Source!;
                return (source.InstanceId, source.Write.SlotId, source.Write.Scope == GlowScope.Shared ? -1 : source.Order);
            }))
            {
                if (light.First().Light.Source!.Write.Scope != GlowScope.PerCluster)
                {
                    DrawSource(light, SKBlendMode.SrcOver);
                    continue;
                }
                foreach (var member in light)
                {
                    var run = member.Run;
                    var units = run.Units.IsDefault ? Enumerable.Range(0, (run.Ruby?.Shaped ?? shaped).DrawUnits.Length)
                        : run.Units.AsEnumerable();
                    foreach (int unit in units)
                        DrawSource([member with { Run = run with { Units = [unit] } }], SKBlendMode.SrcOver);
                }
            }
        }

        void DrawSource(IEnumerable<GlowMember> source, SKBlendMode blend)
        {
            // 先确定光源成员。仅滤镜可以按参数复用，各成员始终共用同一个内部轮廓。
            var masks = source.GroupBy(member => (member.Light.Glow, member.Run.Style.Opacity, member.Light.Weight)).ToArray();
            double weight = masks.Length == 1 ? masks[0].Key.Weight : 1;
            DrawGlowExterior(canvas, weight, blend, capture, () =>
            {
                foreach (var mask in masks)
                    DrawGlowMask(canvas, mask.Key.Glow, mask.Key.Opacity, masks.Length == 1 ? 1 : mask.Key.Weight,
                        SKBlendMode.Plus, capture, () => Contours(mask, true, mask.Key.Glow.SpreadPx));
                Contours(source, false, 0);
            });
        }

        void Contours(IEnumerable<GlowMember> source, bool expanded, float spread)
        {
            foreach (var outline in source.GroupBy(member => (member.Outline.TotalWidthPx, member.Outline.OuterJoin, member.Outline.IsEnabled)))
                foreach (var run in MergeGlowContours(outline.Select(member => member.Run)))
                    DrawGlowContour(canvas, request, run, shaped, options, origin, baseline, antialias,
                        resources, capture, outline.First().Outline, expanded, spread);
        }
    }
}
