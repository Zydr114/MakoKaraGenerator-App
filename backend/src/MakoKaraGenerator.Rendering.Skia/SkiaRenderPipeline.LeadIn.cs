using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;
using V2 = MakoKaraGenerator.Scripting.V2;
using static MakoKaraGenerator.Rendering.Skia.SkiaSceneGeometry;
using static MakoKaraGenerator.Rendering.Skia.SkiaColors;
using static MakoKaraGenerator.Rendering.Skia.SkiaTextWarpRenderer;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private void DrawLeadIn(SKCanvas canvas, RenderRequest request, SceneLineSample scene, CapturePaint? capture, double lineOpacity,
        Dictionary<string, Fx.TokenFamilyTransform>? transforms = null,
        Dictionary<string, Fx.TokenFamilyStyle>? styles = null,
        Dictionary<string, Fx.TokenGeometrySample>? warps = null, ImageSurfaceBudgetFrame? resources = null)
    {
        if (scene.LeadIn is not { Geometry: { } geometry, ResolvedStyle: { } appearance } lead
            || capture?.IncludesGlyph(false) == false
            || capture?.Budget?.CapturingReplacement == true && !lead.Style.Effects.ParticipateInTextEffects) return;
        bool flatten = capture?.IsCoverage == true || capture?.MaterialFallback is not null;
        if (lead.GroupBlinkOpacity <= .0001 && capture?.IsCoverage != true) return;
        var prepared = request.PreparedFrame;
        bool Visible(SceneLeadInUnitSample unit) => unit.UnitOpacity > .0001
            && (capture?.Part is not { } part || capture.Budget?.ReplacedUnits?.HidesLeadIn(unit.SyntheticTokenId, part) != true)
            && capture?.ExcludedTokens?.Contains(unit.SyntheticTokenId) != true
            && (capture?.TokenId is not { } selected || selected == unit.SyntheticTokenId);
        bool Changed(SceneLeadInUnitSample unit) => capture?.TokenId == unit.SyntheticTokenId
            || transforms?.ContainsKey(unit.SyntheticTokenId) == true || styles?.ContainsKey(unit.SyntheticTokenId) == true
            || warps?.ContainsKey(unit.SyntheticTokenId) == true || HasTextPartitions(prepared, scene.BindingId!, unit.SyntheticTokenId);

        var unitsByChange = lead.Units.Where(Visible).ToLookup(Changed);
        if (unitsByChange.Contains(false)) DrawGroup(unitsByChange[false]);
        foreach (var unit in unitsByChange[true]) DrawGroup([unit]);

        void DrawGroup(IEnumerable<SceneLeadInUnitSample> units)
        {
            int saved = canvas.SaveCount;
            using var blink = SaveOpacity(canvas, flatten ? 1 : lead.GroupBlinkOpacity, capture, "CaptureLeadInBlinkLayer");
            try
            {
                foreach (var unit in units) DrawUnit(unit);
            }
            finally { canvas.RestoreToCount(saved); }
        }

        void DrawUnit(SceneLeadInUnitSample unit)
        {
            string id = unit.SyntheticTokenId;
            Fx.BaseTokenTarget target = new(new(id), new(scene.BindingId!));
            var style = prepared?.BaseStyles.Any(s => s.Target == target) == true ? prepared.GetBaseDrawingStyle(target)
                : styles?.GetValueOrDefault(id) is { } output ? prepared!.GetTokenDrawingStyle(output.Target) : appearance;
            var changed = flatten && !capture!.WeightClusters ? null
                : prepared?.GetOpacityPartitions(target.BindingId)?[target.TokenId].SingleOrDefault();
            double factor = lineOpacity * (changed is null ? 1 : prepared!.GetClusterOpacity(changed));
            double opacity = (flatten ? 1 : Math.Clamp(unit.UnitOpacity * style.Opacity, 0, 1)) * factor;
            if (opacity <= .0001) return;
            var rect = geometry.UnitRects[unit.Index];
            int depth = canvas.Save();
            try
            {
                using var alpha = SaveOpacity(canvas, opacity, capture, "CaptureLeadInUnitLayer");
                if (warps?.GetValueOrDefault(id) is { } warped)
                {
                    var cluster = warped.Clusters[0];
                    Fx.Rect2 source = new(rect.Left + unit.OffsetXPx, rect.Top + unit.OffsetYPx,
                        rect.Right + unit.OffsetXPx, rect.Bottom + unit.OffsetYPx);
                    _textWarp.DrawWarpedTextLayer(_device, _surfaceBudget, canvas, request, new V2.TextTarget.Cluster(cluster.Target),
                        WithoutWorld(cluster.Geometry.Mapping!), prepared!.WarpDecoratedBounds(source, style, target),
                        resources ?? capture?.Budget, capture, Draw);
                }
                else
                {
                    Concat(transforms?.GetValueOrDefault(id)?.LocalMatrix);
                    Concat(prepared?.BaseTransforms.FirstOrDefault(t => t.Target == target)?.LocalMatrix);
                    Concat(prepared?.ClusterTransforms.FirstOrDefault(t => t.Target.TokenId == target.TokenId
                        && t.Target.BindingId == target.BindingId && t.Target.RubyId is null)?.LocalMatrix);
                    Draw(canvas, capture);
                }
            }
            finally { canvas.RestoreToCount(depth); }

            void Draw(SKCanvas source, CapturePaint? sourceCapture)
            {
                source.Translate((float)unit.OffsetXPx, (float)unit.OffsetYPx);
                DrawLeadInUnit(source, request, lead, unit, rect, style with { Opacity = 1 }, sourceCapture,
                    prepared?.GetTransientGlows(target) ?? [], prepared?.GetTransientShadows(target) ?? []);
            }
        }

        void Concat(Fx.Affine2? affine)
        {
            if (affine is { } m) canvas.Concat(new SKMatrix((float)m.A, (float)m.C, (float)m.Tx,
                (float)m.B, (float)m.D, (float)m.Ty, 0, 0, 1));
        }
    }

    private static ImageSurfaceReservation? SaveOpacity(SKCanvas canvas, double opacity, CapturePaint? capture, string reason)
    {
        if (opacity >= .9999) return null;
        var reservation = capture?.Layer(reason);
        using var paint = new SKPaint { Color = SKColors.White.WithAlpha(ToOpacityByte((float)opacity)) };
        canvas.SaveLinearLayer(paint);
        return reservation;
    }

    private void DrawLeadInUnit(SKCanvas canvas, RenderRequest request, SceneLineLeadIn lead, SceneLeadInUnitSample unit,
        LeadInUnitRect rect, LyricStyle style, CapturePaint? capture,
        ImmutableArray<PreparedTransientGlow> glows, ImmutableArray<PreparedTransientShadow> shadows)
    {
        var animation = lead.Style.Animation;
        bool erase = animation.Mode == LeadInAnimationMode.BlinkThenErase;
        bool wipe = animation.Mode == LeadInAnimationMode.BlinkThenWipeFill;
        double p = Math.Clamp(unit.WipeProgress, 0, 1);
        if (erase && p >= .9999) return;
        if ((!wipe && !erase) || p <= .0001 || p >= .9999)
        {
            bool sung = wipe ? p >= .9999 : animation.Mode is LeadInAnimationMode.DiscreteSteps or LeadInAnimationMode.BlinkThenStepFill && unit.IsElapsed;
            if (Includes(sung)) State(sung);
            return;
        }
        float pad = Math.Max(LayoutDecorationExtent(style), LayoutDecorationExtent(style.ForState(true)));
        float extraPad = pad + 8f;
        SKRect unitBounds = new((float)rect.Left - extraPad, (float)rect.Top - extraPad, (float)rect.Right + extraPad, (float)rect.Bottom + extraPad);
        float left = (float)rect.Left - pad, right = (float)rect.Right + pad;
        bool ltr = animation.Direction == LeadInDirection.LeftToRight;
        float split = left + (float)(ltr ? p : 1 - p) * (right - left);
        float feather = (float)animation.FeatherRatio * (right - left);
        if (capture?.RequestedSungPass.HasValue == true && feather > 0 && capture.WipeBand is { } band) band.Seen = true;
        if (wipe && feather > 0 && Includes(true) && Includes(false))
        {
            // Add the two complementary premultiplied colors before compositing the unit.
            // SrcOver between the masked passes would make an opaque unit translucent at the split.
            using var layer = capture?.Layer("CaptureLeadInWipeBlend");
            int depth = canvas.SaveLinearLayer(unitBounds);
            try
            {
                Masked(false, !ltr);
                using var add = new SKPaint { BlendMode = SKBlendMode.Plus };
                Masked(true, ltr, add);
            }
            finally { canvas.RestoreToCount(depth); }
            return;
        }
        if (wipe && Includes(true)) Masked(true, ltr);
        if (Includes(false)) Masked(false, !ltr);

        bool Includes(bool sung) => (capture?.RequestedSungPass is not { } side || side == sung) && (sung || capture?.SungOnly != true);
        void Masked(bool sung, bool keepLeft, SKPaint? blend = null)
        {
            if (feather <= 0)
            {
                int depth = canvas.Save();
                var clip = canvas.LocalClipBounds;
                if (keepLeft) clip.Right = split; else clip.Left = split;
                canvas.ClipRect(clip);
                State(sung);
                canvas.RestoreToCount(depth);
                return;
            }
            using var reservation = capture?.Layer("CaptureLeadInWipeLayer");
            int layer = canvas.SaveLinearLayer(unitBounds, blend);
            State(sung);
            using var shader = SKShader.CreateLinearGradient(new(split - feather / 2, 0), new(split + feather / 2, 0),
                keepLeft ? [SKColors.White, SKColors.Transparent] : [SKColors.Transparent, SKColors.White], [0f, 1f], SKShaderTileMode.Clamp);
            using var mask = new SKPaint { Shader = shader, BlendMode = SKBlendMode.DstIn };
            canvas.DrawPaint(mask);
            canvas.RestoreToCount(layer);
        }
        void State(bool sung)
        {
            var lights = SkiaOverlayRenderer.SelectState(glows, sung);
            if (lead.Style.Shape.Kind != LeadInShapeKind.Text)
            {
                DrawLeadInShapeState(canvas, request, lead, rect, style, sung, capture, lights, shadows);
                return;
            }
            var state = style.ForState(sung) with { FontSizePx = (float)lead.Geometry!.UnitSizePx };
            var options = LayoutOptionsFor(state);
            var shaped = _geometry.GetLayout(unit.Text ?? "", options);
            float x = (float)rect.CenterX - (shaped.InkBounds is { } b ? (b.Left + b.Right) / 2 : shaped.Width / 2);
            float y = (float)rect.CenterY - (shaped.InkBounds is { } h ? (h.Top + h.Bottom) / 2 : -state.FontSizePx * .35f);
            bool antialias = request.Quality != RenderQuality.Draft;
            var outline = state.Unsung.Strokes;
            SkiaOverlayRenderer.DrawGlowLayers(canvas, state, lights, capture, (surface, expanded, spread) =>
                _geometry.LayoutEngine.DrawOutline(surface, shaped, options, x, y,
                    (outline.IsEnabled ? outline.TotalWidthPx : 0) + spread,
                    spread > 0 ? SKStrokeJoin.Round : SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin),
                    SKColors.White, antialias, default, expanded ? SKBlendMode.SrcOver : SKBlendMode.DstOut),
                ComputeTextLayerBounds(shaped, x, y, default,
                    (outline.IsEnabled ? outline.TotalWidthPx : 0) * 4.5f + LayoutDecorationExtent(state) + 8f));
            var fill = sung ? state.SungFill : state.UnsungFill;
            var g = lead.Geometry;
            float start = (float)(g.SharedHorizontalGradientLeft ?? g.GroupLeft);
            var span = new SkiaGradientFactory.LineSpan(start, (float)(g.SharedHorizontalGradientRight ?? g.GroupRight) - start)
            {
                GroupBox = new(g.GroupLeft, g.GroupTop, g.GroupRight, g.GroupBottom), GlyphBox = rect,
            };
            DrawStyledLine(canvas, shaped, options, x, y, fill.Color, fill.Gradient, state, request.Project.Composition,
                antialias, capture: capture, sungPass: sung, lineSpan: span, transientShadows: shadows);
        }
    }
}
