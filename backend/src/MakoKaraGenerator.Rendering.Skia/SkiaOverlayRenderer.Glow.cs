using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;
using static MakoKaraGenerator.Rendering.Skia.SkiaColors;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaOverlayRenderer
{
    // 前奏文字和图形已经按本单元的动画阶段裁好两态，使用同一套光晕混合规则。
    internal static void DrawGlowLayers(SKCanvas canvas, LyricStyle style, ImmutableArray<PreparedTransientGlow> transientGlows,
        CapturePaint? capture, Action<SKCanvas, bool, float> drawContours, SKRect? bounds = null)
    {
        if (capture is { IsCoverage: true } or { Recipe.IncludeGlow: false } or { MaterialFallback: not null }
            or { Part: not null, GlowOnly: false }) return;
        var mix = GlowMix(style, transientGlows, 1);
        if (mix.Count == 1) Draw(mix[0].Glow, mix[0].Weight, SKBlendMode.SrcOver);
        else if (mix.Count > 1)
        {
            using var reservation = capture?.Layer("CaptureGlowCrossFade");
            int layer = canvas.SaveLinearLayer(bounds);
            try
            {
                for (int i = mix.Count - 1; i >= 0; --i) Draw(mix[i].Glow, mix[i].Weight, SKBlendMode.Plus);
            }
            finally { canvas.RestoreToCount(layer); }
        }
        foreach (var item in transientGlows)
            if (!item.Write.CrossFade) Draw(item.Spec, item.Write.Weight, SKBlendMode.SrcOver);

        void Draw(GlowSpec spec, double weight, SKBlendMode blend)
            => DrawGlowSource(canvas, spec, style.Opacity, weight, blend, capture, drawContours, bounds);
    }

    internal readonly record struct GlowContribution(GlowSpec Glow, double Weight, PreparedTransientGlow? Source);

    internal static List<GlowContribution> GlowMix(LyricStyle style, ImmutableArray<PreparedTransientGlow> transientGlows, float scale)
    {
        // 从最后一次 CrossFade 向前求每个独立光晕的系数。透明新光也会衰减旧光。
        double remaining = 1;
        List<GlowContribution> mix = [];
        foreach (var item in transientGlows.Reverse())
        {
            if (!item.Write.CrossFade) continue;
            if (item.Spec.IsEnabled && remaining > 0) mix.Add(new(Scaled(item.Spec, scale), item.Write.Weight * remaining, item));
            remaining *= 1 - item.Write.Weight;
        }
        if (style.Glow is { IsEnabled: true } basis && remaining > 0) mix.Add(new(basis, remaining, null));
        return mix;
    }

    internal static GlowSpec Scaled(GlowSpec spec, float scale) => scale == 1 ? spec : spec with
        { BlurRadiusPx = spec.BlurRadiusPx * scale, SpreadPx = spec.SpreadPx * scale };

    // 每个光源先扣除自己的内部，再用浮点权重合成，避免 DstOut 擦掉其他来源。
    internal static void DrawGlowSource(SKCanvas canvas, GlowSpec glow, float opacity, double weight,
        SKBlendMode blend, CapturePaint? capture, Action<SKCanvas, bool, float> drawContours, SKRect? bounds = null)
    {
        if (weight <= 0 || opacity <= 0 || !glow.IsEnabled) return;
        DrawGlowExterior(canvas, weight, blend, capture, () =>
        {
            DrawGlowMask(canvas, glow, opacity, 1, SKBlendMode.SrcOver, capture, () => drawContours(canvas, true, glow.SpreadPx), bounds);
            drawContours(canvas, false, 0);
        }, bounds);
    }

    internal static void DrawGlowExterior(SKCanvas canvas, double weight, SKBlendMode blend, CapturePaint? capture, Action draw, SKRect? bounds = null)
    {
        using var reservation = capture?.Layer("CaptureGlowExteriorLayer");
        using var output = weight == 1 && blend == SKBlendMode.SrcOver ? null
            : new SKPaint { ColorF = new(1, 1, 1, (float)weight), BlendMode = blend };
        capture?.MarkDrawn(canvas);
        int exterior = canvas.SaveLinearLayer(bounds, output);
        try { draw(); }
        finally { canvas.RestoreToCount(exterior); }
    }

    internal static void DrawGlowMask(SKCanvas canvas, GlowSpec glow, float opacity, double weight, SKBlendMode blend,
        CapturePaint? capture, Action draw, SKRect? bounds = null)
    {
        ValidateGlow(glow);
        using var maskReservation = capture?.Layer("CaptureGlowMaskLayer");
        using var blur = glow.BlurRadiusPx > 0 ? SKImageFilter.CreateBlur(glow.BlurRadiusPx, glow.BlurRadiusPx) : null;
        if (glow.BlurRadiusPx > 0 && blur is null)
            throw new PreparedFrameException("GlowFilterUnavailable", "无法创建外发光 Gaussian 滤镜，不能丢弃装饰。");
        using var tint = SKColorFilter.CreateBlendMode(ToSkColorWithOpacity(glow.Color, glow.Opacity * opacity), SKBlendMode.SrcIn);
        using var paint = new SKPaint { ImageFilter = blur, ColorFilter = tint, BlendMode = blend,
            ColorF = new(1, 1, 1, (float)weight) };
        int mask = canvas.SaveLinearLayer(bounds, paint);
        try { draw(); }
        finally { canvas.RestoreToCount(mask); }
    }

    internal static bool TransientGlowsDifferByState(ImmutableArray<PreparedTransientGlow> values)
    {
        if (values.IsDefaultOrEmpty) return false;
        var unsung = values.Where(static item => item.Write.State == TextState.Unsung).ToArray();
        var sung = values.Where(static item => item.Write.State == TextState.Sung).ToArray();
        return unsung.Length != sung.Length || unsung.Where((item, index) => index < sung.Length && !Same(item, sung[index])).Any();
        static bool Same(PreparedTransientGlow first, PreparedTransientGlow second)
            => first.InstanceId == second.InstanceId && first.Write.Target == second.Write.Target && first.Write.Value == second.Write.Value
                && first.Write.Weight == second.Write.Weight && first.Write.CrossFade == second.Write.CrossFade && first.Write.SlotId == second.Write.SlotId;
    }

    internal static ImmutableArray<PreparedTransientGlow> SelectState(ImmutableArray<PreparedTransientGlow> values, bool sung)
        => values.IsDefaultOrEmpty ? [] : [.. values.Where(item => item.Write.State == (sung ? TextState.Sung : TextState.Unsung))];
}
