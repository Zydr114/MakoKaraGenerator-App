using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia.Effects.Svg;
using SkiaSharp;

using static MakoKaraGenerator.Rendering.Skia.SkiaColors;

namespace MakoKaraGenerator.Rendering.Skia;

public sealed partial class SkiaRenderPipeline
{
    private const int MaxInlineSvgCacheEntries = 64;
    private static readonly object InlineSvgCacheLock = new();
    private static readonly Dictionary<string, CachedInlineSvg> InlineSvgCache = new(StringComparer.Ordinal);
    private static readonly Queue<string> InlineSvgCacheOrder = new();

    internal sealed class CachedInlineSvg(SKPicture unitPicture, SKPath silhouettePath, float aspectRatio)
    {
        private int _refCount = 1;

        internal SKPicture UnitPicture { get; } = unitPicture;
        internal SKPath SilhouettePath { get; } = silhouettePath;
        internal float AspectRatio { get; } = aspectRatio;
        internal bool IsDisposed => Volatile.Read(ref _refCount) == 0;

        internal bool TryAddRef()
        {
            while (true)
            {
                int current = Volatile.Read(ref _refCount);
                if (current <= 0) return false;
                if (Interlocked.CompareExchange(ref _refCount, current + 1, current) == current) return true;
            }
        }

        internal void Release()
        {
            int remaining = Interlocked.Decrement(ref _refCount);
            if (remaining == 0)
            {
                Exception? error = SkiaNativeResourceCleanup.Run(null, UnitPicture.Dispose, SilhouettePath.Dispose);
                if (error is not null) System.Runtime.ExceptionServices.ExceptionDispatchInfo.Capture(error).Throw();
            }
            else if (remaining < 0)
            {
                throw new InvalidOperationException("CachedInlineSvg 引用计数下溢。");
            }
        }
    }

    internal sealed class InlineSvgLease : IDisposable
    {
        private CachedInlineSvg? _entry;

        internal InlineSvgLease(CachedInlineSvg entry) => _entry = entry;

        internal CachedInlineSvg Entry => _entry ?? throw new ObjectDisposedException(nameof(InlineSvgLease));

        public void Dispose() => Interlocked.Exchange(ref _entry, null)?.Release();
    }

    internal static InlineSvgLease ResolveInlineSvg(string svgXml)
    {
        lock (InlineSvgCacheLock)
        {
            if (InlineSvgCache.TryGetValue(svgXml, out var cached) && cached.TryAddRef())
                return new InlineSvgLease(cached);
        }

        var budget = SvgResourceBudget.Default;
        var (safeXml, vw, vh) = SvgStaticCompiler.CompileInline(svgXml, budget, CancellationToken.None);
        using var nativeCompiler = new SvgNativePictureCompiler(safeXml, vw, vh, "inline-countdown.svg", budget, CancellationToken.None);
        var (unitPicture, silhouettePath, aspectRatio) = nativeCompiler.CompileInline();
        var compiled = new CachedInlineSvg(unitPicture, silhouettePath, aspectRatio);

        CachedInlineSvg? discarded = null;
        CachedInlineSvg? evicted = null;
        InlineSvgLease lease;
        lock (InlineSvgCacheLock)
        {
            if (InlineSvgCache.TryGetValue(svgXml, out var existing) && existing.TryAddRef())
            {
                discarded = compiled;
                lease = new InlineSvgLease(existing);
            }
            else
            {
                if (InlineSvgCache.Count >= MaxInlineSvgCacheEntries && InlineSvgCacheOrder.TryDequeue(out string? evictedKey)
                    && InlineSvgCache.Remove(evictedKey, out var evictedEntry))
                {
                    evicted = evictedEntry;
                }

                // 缓存持有初始 1 份引用；调用方在入表前通过 TryAddRef 取得独立绘制租约。
                if (!compiled.TryAddRef())
                    throw new InvalidOperationException("新建 CachedInlineSvg 引用计数无效。");
                InlineSvgCache[svgXml] = compiled;
                InlineSvgCacheOrder.Enqueue(svgXml);
                lease = new InlineSvgLease(compiled);
            }
        }

        discarded?.Release();
        evicted?.Release();
        return lease;
    }

    private static void DrawLeadInShapeState(SKCanvas canvas, RenderRequest request,
        SceneLineLeadIn lead, LeadInUnitRect rect, LyricStyle effectiveStyle, bool sungPass, CapturePaint? capture,
        ImmutableArray<PreparedTransientGlow> lights, ImmutableArray<PreparedTransientShadow> shadows)
    {
        var shape = lead.Style.Shape;
        if (capture?.IncludesGlyph(false) == false) return;
        float left = (float)rect.Left;
        float top = (float)rect.Top;
        float right = (float)rect.Right;
        float bottom = (float)rect.Bottom;
        bool antialias = request.Quality != RenderQuality.Draft;

        LyricStyle style = effectiveStyle.ForState(sungPass) with { Opacity = 1 };
        var outline = style.Unsung.Strokes;
        if (capture is not null) style = capture.Style(style);
        FillSpec fill = sungPass ? style.SungFill : style.UnsungFill;
        StrokeLayers strokes = style.Unsung.Strokes;
        float outlineReach = outline.TotalWidthPx;

        using InlineSvgLease? svgLease = shape.Kind == LeadInShapeKind.CustomSvg && !string.IsNullOrWhiteSpace(shape.SvgXml)
            ? ResolveInlineSvg(shape.SvgXml)
            : null;
        CachedInlineSvg? svg = svgLease?.Entry;

        (float Left, float Top, float Width, float Height) svgBox = default;
        if (svg is not null)
        {
            float boxW = Math.Max(1f, right - left);
            float boxH = Math.Max(1f, bottom - top);
            float aspect = Math.Clamp(svg.AspectRatio, 0.05f, 20f);
            float drawW = boxW / boxH > aspect ? boxH * aspect : boxW;
            float drawH = boxW / boxH > aspect ? boxH : boxW / aspect;
            svgBox = (left + (boxW - drawW) * 0.5f, top + (boxH - drawH) * 0.5f, drawW, drawH);
        }

        using SKPath path = BuildLeadInShapePath(shape, left, top, right, bottom, svg, svgBox);
        if (path.IsEmpty && (svg is null || shape.SvgColorMode != LeadInSvgColorMode.OriginalColor))
            return;

        if (!path.IsEmpty)
            SkiaOverlayRenderer.DrawGlowLayers(canvas, style, lights, capture, (surface, expanded, spread) =>
                DrawOutlinePath(surface, path, outlineReach + spread, spread > 0 ? SKStrokeJoin.Round
                    : SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin), SKColors.White, antialias,
                    expanded ? SKBlendMode.SrcOver : SKBlendMode.DstOut));
        if (capture?.GlowOnly == true) return;

        SKMatrix device = canvas.TotalMatrix;
        (float, float, float, float) GradientBox(GradientSpec gradient)
        {
            var g = lead.Geometry!;
            double start = g.SharedHorizontalGradientLeft ?? g.GroupLeft, end = g.SharedHorizontalGradientRight ?? g.GroupRight;
            return gradient.CoordinateSpace switch
            {
                GradientCoordinateSpace.Canvas => (0, 0, request.Project.Composition.CanvasWidth, request.Project.Composition.CanvasHeight),
                GradientCoordinateSpace.Line => ((float)start, (float)g.GroupTop, (float)Math.Max(1, end - start), (float)Math.Max(1, g.GroupBottom - g.GroupTop)),
                _ => (left, top, Math.Max(1, right - left), Math.Max(1, bottom - top)),
            };
        }

        if (!path.IsEmpty && (capture is null || capture is { IsCoverage: false, Recipe.IncludeShadow: true, MaterialFallback: null })
            && (capture?.ShadowOnly == true || capture?.Part is null))
        {
            if (style.Shadow is { IsEnabled: true } shadow) DrawShadow(shadow);
            foreach (var item in shadows)
                if (item.Write.State == (sungPass ? TextState.Sung : TextState.Unsung))
                    DrawShadow(item.Spec with { Opacity = item.Spec.Opacity * (float)item.Write.Weight });
        }
        void DrawShadow(ShadowSpec shadowSpec)
        {
            bool customShadow = shadowSpec.Gradient is not null || shadowSpec.SpreadPx > 0f || shadowSpec.BlurRadiusPx == 0f;
            capture?.MarkDrawn(canvas);
            if (!customShadow)
            {
                using var shadowFilter = CreateTextShadow(shadowSpec, 1f, shadowOnly: true)
                    ?? throw new PreparedFrameException("CaptureShadowFilterUnavailable", "无法创建真实 shadow-only 滤镜，不能当作没有阴影。");
                DrawOutlinePath(canvas, path, outlineReach, SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin), SKColors.White, antialias, SKBlendMode.SrcOver, shadowFilter);
            }
            else
            {
                bool spread = shadowSpec.SpreadPx > 0f;
                float radius = outlineReach + (spread ? shadowSpec.SpreadPx : 0f);
                SKStrokeJoin join = spread ? SKStrokeJoin.Round : SkiaTextLayoutEngine.ToSkStrokeJoin(outline.OuterJoin);
                SKRect shadowBounds = path.Bounds;
                shadowBounds.Offset(shadowSpec.OffsetXPx, shadowSpec.OffsetYPx);
                float shadowPad = radius * (join == SKStrokeJoin.Miter ? 4.5f : 1.5f) + MathF.Ceiling(3.5f * shadowSpec.BlurRadiusPx) + 4f;
                shadowBounds.Inflate(shadowPad, shadowPad);
                using var blur = shadowSpec.BlurRadiusPx > 0f ? SKImageFilter.CreateBlur(shadowSpec.BlurRadiusPx, shadowSpec.BlurRadiusPx) : null;
                if (shadowSpec.BlurRadiusPx > 0f && blur is null)
                    throw new PreparedFrameException("CaptureShadowFilterUnavailable", "无法创建阴影模糊滤镜，不能当作没有阴影。");
                capture?.MarkDrawn(canvas);
                if (shadowSpec.Gradient is { } shadowGradient)
                {
                    if (!GradientSupport.IsSupported(shadowGradient))
                        throw new PreparedFrameException("UnsupportedEffectGradient", "阴影渐变尚未接入后端：" + GradientSupport.UnsupportedReason(shadowGradient));
                    byte alphaByte = ToOpacityByte(shadowSpec.Opacity);
                    bool needsLayer = blur is not null || alphaByte < 255;
                    using SKShader? shader = SkiaGradientFactory.CreateGradientShader(shadowGradient, GradientBox(shadowGradient), needsLayer ? 1f : shadowSpec.Opacity, device);
                    if (shader is null)
                        throw new PreparedFrameException("GradientShaderUnavailable", "无法创建实际阴影渐变，不能改用纯色或隐藏阴影。");
                    if (needsLayer)
                    {
                        using var layerReservation = capture?.Layer("CaptureShadowLayer");
                        using var layerPaint = new SKPaint { ImageFilter = blur, Color = SKColors.White.WithAlpha(alphaByte) };
                        int layer = canvas.SaveLinearLayer(shadowBounds, layerPaint);
                        canvas.Translate(shadowSpec.OffsetXPx, shadowSpec.OffsetYPx);
                        DrawOutlinePath(canvas, path, radius, join, SKColors.White, antialias, SKBlendMode.SrcOver, shader: shader);
                        canvas.RestoreToCount(layer);
                    }
                    else
                    {
                        int saved = canvas.Save();
                        canvas.Translate(shadowSpec.OffsetXPx, shadowSpec.OffsetYPx);
                        DrawOutlinePath(canvas, path, radius, join, SKColors.White, antialias, SKBlendMode.SrcOver, shader: shader);
                        canvas.RestoreToCount(saved);
                    }
                }
                else
                {
                    SKColor solidColor = ToSkColorWithOpacity(shadowSpec.Color, shadowSpec.Opacity);
                    if (solidColor.Alpha > 0)
                    {
                        if (blur is not null || solidColor.Alpha < 255)
                        {
                            using var layerReservation = capture?.Layer("CaptureShadowLayer");
                            using var tint = SKColorFilter.CreateBlendMode(solidColor, SKBlendMode.SrcIn);
                            using var layerPaint = new SKPaint { ImageFilter = blur, ColorFilter = tint };
                            int layer = canvas.SaveLinearLayer(shadowBounds, layerPaint);
                            canvas.Translate(shadowSpec.OffsetXPx, shadowSpec.OffsetYPx);
                            DrawOutlinePath(canvas, path, radius, join, SKColors.White, antialias, SKBlendMode.SrcOver);
                            canvas.RestoreToCount(layer);
                        }
                        else
                        {
                            int saved = canvas.Save();
                            canvas.Translate(shadowSpec.OffsetXPx, shadowSpec.OffsetYPx);
                            DrawOutlinePath(canvas, path, radius, join, solidColor, antialias, SKBlendMode.SrcOver);
                            canvas.RestoreToCount(saved);
                        }
                    }
                }
            }
        }
        if (capture?.ShadowOnly == true) return;

        if (svg is not null && shape.SvgColorMode == LeadInSvgColorMode.OriginalColor && capture?.IsCoverage != true && capture?.MaterialFallback is null)
        {
            if (capture?.StrokeOnly == true || capture?.OuterStrokeOnly == true || capture?.IncludesGlyph(false) == false) return;
            capture?.MarkDrawn(canvas);
            byte alpha = ToOpacityByte(sungPass ? 1f : 0.38f);
            canvas.Save();
            int opacityLayer = -1;
            if (alpha < 255)
            {
                using var layerPaint = new SKPaint { Color = SKColors.White.WithAlpha(alpha) };
                SKRect svgBounds = SKRect.Create(svgBox.Left, svgBox.Top, svgBox.Width, svgBox.Height);
                svgBounds.Inflate(2f, 2f);
                opacityLayer = canvas.SaveLinearLayer(svgBounds, layerPaint);
            }
            canvas.Translate(svgBox.Left, svgBox.Top);
            canvas.Scale(svgBox.Width, svgBox.Height);
            canvas.DrawPicture(svg.UnitPicture);
            if (opacityLayer >= 0) canvas.RestoreToCount(opacityLayer);
            canvas.Restore();
            return;
        }

        if (strokes.IsEnabled)
        {
            int first = capture?.FirstStroke ?? 0;
            int last = capture?.LastStroke(strokes.Count) ?? strokes.Count - 1;
            if (last >= first)
            {
                var reach = new float[strokes.Count];
                for (int i = 0; i < strokes.Count; i++)
                    reach[i] = (i == 0 ? 0f : reach[i - 1]) + strokes[i].WidthPx;

                using var strokeReservation = capture?.Layer("CaptureStrokeLayer");
                capture?.MarkDrawn(canvas);
                bool hasMiter = false;
                for (int i = first; i <= last; i++) if (strokes[i].Join == StrokeJoin.Miter) { hasMiter = true; break; }
                SKRect strokeBounds = path.Bounds;
                float strokePad = reach[last] * (hasMiter ? 4.5f : 1.5f) + 4f;
                strokeBounds.Inflate(strokePad, strokePad);
                int strokeLayer = canvas.SaveLinearLayer(strokeBounds);
                for (int i = last; i >= first; i--)
                {
                    var stroke = strokes[i];
                    using SKShader? shader = stroke.Gradient is { } sg
                        ? SkiaGradientFactory.CreateGradientShader(sg, GradientBox(sg), style.Opacity, device)
                        : null;
                    using var strokePaint = new SKPaint
                    {
                        Style = SKPaintStyle.Stroke,
                        StrokeWidth = reach[i] * 2f,
                        StrokeJoin = SkiaTextLayoutEngine.ToSkStrokeJoin(stroke.Join),
                        IsAntialias = antialias,
                        BlendMode = i == last ? SKBlendMode.SrcOver : SKBlendMode.Src,
                        Shader = shader,
                        Color = shader is null ? ToSkColorWithOpacity(stroke.Color ?? RgbaColor.Transparent, style.Opacity) : SKColors.White,
                    };
                    canvas.DrawPath(path, strokePaint);
                }

                if (first == 0)
                    DrawOutlinePath(canvas, path, 0f, SKStrokeJoin.Round, SKColors.White, antialias, SKBlendMode.DstOut);
                else
                    DrawOutlinePath(canvas, path, reach[first - 1], SkiaTextLayoutEngine.ToSkStrokeJoin(strokes[first - 1].Join), SKColors.White, antialias, SKBlendMode.DstOut);

                canvas.RestoreToCount(strokeLayer);
            }
        }
        if (capture?.StrokeOnly == true || capture?.IncludesGlyph(false) == false) return;

        capture?.MarkDrawn(canvas);
        using SKShader? fillShader = fill.Gradient is { } fg
            ? SkiaGradientFactory.CreateGradientShader(fg, GradientBox(fg), style.Opacity, device)
            : null;
        using var fillPaint = new SKPaint
        {
            Style = SKPaintStyle.Fill,
            IsAntialias = antialias,
            Shader = fillShader,
            Color = fillShader is null ? ToSkColorWithOpacity(fill.Color, style.Opacity) : SKColors.White,
        };
        canvas.DrawPath(path, fillPaint);
    }

    private static SKPath BuildLeadInShapePath(LeadInShapeSpec shape, float left, float top, float right, float bottom,
        CachedInlineSvg? svg, (float Left, float Top, float Width, float Height) svgBox)
    {
        var path = new SKPath();
        float width = Math.Max(1f, right - left);
        float height = Math.Max(1f, bottom - top);
        float cx = (left + right) * 0.5f;
        float cy = (top + bottom) * 0.5f;
        switch (shape.Kind)
        {
            case LeadInShapeKind.Circle:
                path.AddOval(SKRect.Create(left, top, width, height));
                break;
            case LeadInShapeKind.VolumeBars:
            case LeadInShapeKind.RoundedRect:
            case LeadInShapeKind.Capsule:
                float radius = shape.Kind == LeadInShapeKind.Capsule
                    ? Math.Min(width, height) * 0.5f
                    : Math.Min(width, height) * Math.Clamp((float)shape.CornerRadiusRatio, 0, .5f);
                path.AddRoundRect(SKRect.Create(left, top, width, height), radius, radius);
                break;
            case LeadInShapeKind.Diamond:
                path.MoveTo(cx, top);
                path.LineTo(right, cy);
                path.LineTo(cx, bottom);
                path.LineTo(left, cy);
                path.Close();
                break;
            case LeadInShapeKind.Star:
                float outerR = Math.Min(width, height) * 0.5f;
                float innerR = outerR * 0.42f;
                for (int i = 0; i < 10; i++)
                {
                    float r = (i & 1) == 0 ? outerR : innerR;
                    float angle = -MathF.PI * 0.5f + i * (MathF.PI / 5f);
                    float px = cx + MathF.Cos(angle) * r;
                    float py = cy + MathF.Sin(angle) * r;
                    if (i == 0) path.MoveTo(px, py);
                    else path.LineTo(px, py);
                }
                path.Close();
                break;
            case LeadInShapeKind.MusicNote:
                using (var head = new SKPath())
                {
                    head.AddOval(SKRect.Create(left + width * .10f, top + height * .61f, width * .48f, height * .34f));
                    head.Transform(SKMatrix.CreateRotationDegrees(-24, left + width * .34f, top + height * .78f));
                    float stem = left + width * .54f;
                    float stemWidth = Math.Min(width * .2f, Math.Max(1.5f, width * .11f));
                    path.MoveTo(stem - stemWidth, top + height * .75f);
                    path.LineTo(stem - stemWidth, top + height * .1f);
                    path.LineTo(stem, top + height * .1f);
                    path.CubicTo(stem + width * .04f, top + height * .29f, right, top + height * .25f,
                        left + width * .92f, top + height * .56f);
                    path.QuadTo(left + width * .79f, top + height * .39f, stem, top + height * .34f);
                    path.LineTo(stem, top + height * .75f);
                    path.Close();
                    using var united = path.Op(head, SKPathOp.Union);
                    if (united is not null) { path.Reset(); path.AddPath(united); }
                }
                break;
            case LeadInShapeKind.CustomSvg when svg is not null && !svg.SilhouettePath.IsEmpty:
                path.AddPath(svg.SilhouettePath, SKMatrix.CreateScaleTranslation(svgBox.Width, svgBox.Height, svgBox.Left, svgBox.Top));
                path.FillType = svg.SilhouettePath.FillType;
                break;
        }
        return path;
    }

    private static void DrawOutlinePath(SKCanvas canvas, SKPath path, float radius, SKStrokeJoin join, SKColor color,
        bool antialias, SKBlendMode blendMode, SKImageFilter? imageFilter = null, SKShader? shader = null)
    {
        using var paint = new SKPaint
        {
            Style = radius > 0f ? SKPaintStyle.StrokeAndFill : SKPaintStyle.Fill,
            StrokeWidth = radius * 2f,
            StrokeJoin = join,
            Color = color,
            Shader = shader,
            IsAntialias = antialias,
            BlendMode = blendMode,
            ImageFilter = imageFilter,
        };
        canvas.DrawPath(path, paint);
    }
}
