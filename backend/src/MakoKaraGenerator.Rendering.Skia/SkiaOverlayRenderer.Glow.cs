using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Text;
using SkiaSharp;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;
using static MakoKaraGenerator.Rendering.Skia.SkiaColors;

namespace MakoKaraGenerator.Rendering.Skia;

internal sealed partial class SkiaOverlayRenderer
{
    // Draw transformed glyph runs into one contour mask before expansion, blur and
    // interior subtraction. The callbacks may apply different affine or mesh mappings.
    internal static void DrawLineGlowContours(SKCanvas canvas, LyricStyle sourceStyle, bool antialias, CapturePaint? capture,
        ImmutableArray<PreparedTransientGlow> transientGlows, Action<SKCanvas, bool, float> drawContours, float transientScale = 1)
    {
        if (capture is { Part: not null, GlowOnly: false } || capture?.RequestedSungPass is not null) return;
        var style = capture?.Style(sourceStyle) ?? sourceStyle;
        if (style.Opacity == 0 || style.GlowDiffersByState || TransientGlowsDifferByState(transientGlows)) return;
        var selected = SelectState(transientGlows, sung: false);
        DrawGlowLayers(canvas, style, selected, capture, drawContours, transientScale);
    }

    // 外发光先聚合整体轮廓（字形加本态全部描边），再过滤一次；与填充、材质 alpha 和唱词切分无关。
    // 遮罩是轮廓再外扩扩张量，最后减去轮廓本身：辉光从描边外缘起算，半透明描边下也不透出辉光。
    internal void DrawLineGlow(SKCanvas canvas, ShapedLine shaped, TextLayoutOptions options,
        float origin, float baseline, LyricStyle style, bool antialias,
        ImmutableArray<int> units = default, CapturePaint? capture = null, bool ruby = false, bool? state = null,
        ImmutableArray<PreparedTransientGlow> transientGlows = default, bool includeBaseGlow = true, float transientScale = 1)
    {
        if (capture?.IncludesGlyph(ruby) == false || capture is { IsCoverage: true } or { Recipe.IncludeGlow: false }
            or { MaterialFallback: not null } or { Part: not null, GlowOnly: false }
            || capture?.RequestedSungPass == true) return;
        bool transientDiffers = TransientGlowsDifferByState(transientGlows);
        bool differs = style.GlowDiffersByState || transientDiffers;
        if ((state is null) == differs) return;
        if (state is { } sung) style = style.ForState(sung);
        StrokeLayers outline = style.Unsung.Strokes;
        if (capture is not null) style = capture.Style(style);
        if (style.Opacity == 0 || units is { IsDefault: false, IsEmpty: true }) return;
        var selected = SelectState(transientGlows, state ?? false);
        if (!includeBaseGlow) style = style with { Unsung = style.Unsung with { Glow = null } };
        DrawGlowLayers(canvas, style, selected, capture, (target, expanded, spread) =>
        {
            target.Save();
            bool expand = expanded && spread > 0;
            float reach = outline.IsEnabled ? outline.TotalWidthPx : 0f;
            layoutEngine.DrawOutline(target, shaped, options, origin, baseline, reach + (expand ? spread : 0f),
                expand ? SKStrokeJoin.Round : SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin), SKColors.White, antialias, units,
                expanded ? SKBlendMode.SrcOver : SKBlendMode.DstOut);
            target.Restore();
        }, transientScale);
    }

    private static void DrawGlowLayers(SKCanvas canvas, LyricStyle style, ImmutableArray<PreparedTransientGlow> transientGlows,
        CapturePaint? capture, Action<SKCanvas, bool, float> drawContours, float transientScale)
    {
        List<(GlowSpec Glow, double Weight)> crossFade = [];
        if (style.Glow is { IsEnabled: true } baseGlow) crossFade.Add((baseGlow, 1));
        var additives = new List<(GlowSpec Glow, double Weight)>();
        foreach (var contribution in transientGlows)
        {
            if (contribution.Write.CrossFade)
            {
                double remainder = 1 - contribution.Write.Weight;
                for (int index = 0; index < crossFade.Count; index++)
                    crossFade[index] = (crossFade[index].Glow, crossFade[index].Weight * remainder);
                if (contribution.Write.Weight > 0) crossFade.Add((Scaled(contribution.Spec), contribution.Write.Weight));
            }
            else if (contribution.Write.Weight > 0) additives.Add((Scaled(contribution.Spec), contribution.Write.Weight));
        }
        crossFade.RemoveAll(static item => item.Weight <= 0);
        if (crossFade.Count == 0 && additives.Count == 0) return;
        using var outerReservation = capture?.Layer("CaptureGlowExteriorLayer");
        capture?.MarkDrawn(canvas);
        int exterior = canvas.SaveLinearLayer();
        try
        {
            if (crossFade.Count == 1) DrawOne(crossFade[0].Glow, crossFade[0].Weight, null);
            else if (crossFade.Count > 1)
            {
                using var plus = new SKPaint { BlendMode = SKBlendMode.Plus };
                int crossFadeLayer = canvas.SaveLinearLayer();
                try
                {
                    foreach (var (glow, weight) in crossFade)
                        if (weight > 0) DrawOne(glow, weight, plus);
                }
                finally { canvas.RestoreToCount(crossFadeLayer); }
            }
            foreach (var (glow, weight) in additives) DrawOne(glow, weight, null);
        }
        finally { canvas.RestoreToCount(exterior); }

        GlowSpec Scaled(GlowSpec spec) => transientScale == 1 ? spec : spec with
        { BlurRadiusPx = spec.BlurRadiusPx * transientScale, SpreadPx = spec.SpreadPx * transientScale };

        void DrawOne(GlowSpec glow, double weight, SKPaint? outputBlend)
        {
            _ = ValidateGlow(glow);
            using var layerReservation = capture?.Layer("CaptureGlowMaskLayer");
            if (outputBlend is not null)
            {
                using var outerBlend = new SKPaint { BlendMode = outputBlend.BlendMode };
                int layer = canvas.SaveLinearLayer(outerBlend);
                try { DrawMask(); }
                finally { canvas.RestoreToCount(layer); }
            }
            else DrawMask();

            void DrawMask()
            {
                using var blur = glow.BlurRadiusPx > 0 ? SKImageFilter.CreateBlur(glow.BlurRadiusPx, glow.BlurRadiusPx) : null;
                if (glow.BlurRadiusPx > 0 && blur is null)
                    throw new PreparedFrameException("GlowFilterUnavailable", "无法创建外发光 Gaussian 滤镜，不能丢弃装饰。");
                using var tint = SKColorFilter.CreateBlendMode(ToSkColorWithOpacity(glow.Color, (float)(glow.Opacity * style.Opacity * weight)), SKBlendMode.SrcIn);
                using var paint = new SKPaint { ImageFilter = blur, ColorFilter = tint };
                int mask = canvas.SaveLinearLayer(paint);
                drawContours(canvas, true, glow.SpreadPx);
                canvas.RestoreToCount(mask);
                drawContours(canvas, false, glow.SpreadPx);
            }
        }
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

    private static ImmutableArray<PreparedTransientGlow> SelectState(ImmutableArray<PreparedTransientGlow> values, bool sung)
        => values.IsDefaultOrEmpty ? [] : [.. values.Where(item => item.Write.State == (sung ? TextState.Sung : TextState.Unsung))];
}
