using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Rendering.Skia;

// 描边、阴影与外发光画到字框之外的范围：排版留白、元素互补裁剪与中间表面区域都由这里得出。
public sealed partial class SkiaSceneGeometry
{
    /// <summary>按元素覆盖解析出的样式。</summary>
    internal static LyricStyle ResolveElementStyle(LyricStyle lineStyle, LyricStyleOverride overlay) =>
        StaticStyleProjection.DrawingSeed(LyricStyleResolver.Resolve(lineStyle, preset: null, lineOverride: null, tokenOverride: overlay).Style);

    /// <summary>元素区域要连同装饰一起占用的外扩量（描边外半宽、阴影偏移与模糊）。</summary>
    /// <param name="lineStyle">整行样式。</param>
    /// <param name="overlay">元素覆盖。</param>
    /// <returns>像素数。</returns>
    /// <remarks>
    /// 描边与阴影会画到字框之外：只按字框排除时，整行那一遍仍会把元素的描边外沿画出来，
    /// 元素即使明确关闭了描边也擦不掉它（实测表现为字框边界上一列基线颜色）。
    /// 这里取"整行样式"与"元素样式"两者外扩量的较大者，因为整行那一遍画的是整行样式，
    /// 而元素那一遍要能覆盖同一片区域。
    /// </remarks>
    internal static float ElementPadding(LyricStyle lineStyle, LyricStyleOverride overlay) =>
        MathF.Max(DecorationExtent(lineStyle), DecorationExtent(ResolveElementStyle(lineStyle, overlay)));

    /// <summary>排版留白用的元素外扩：与 <see cref="ElementPadding"/> 相同，只是辉光项不加描边宽度（P3 设计 §10.6 第 3 条）。</summary>
    internal static float LayoutElementPadding(LyricStyle lineStyle, LyricStyleOverride overlay) =>
        MathF.Max(LayoutDecorationExtent(lineStyle), LayoutDecorationExtent(ResolveElementStyle(lineStyle, overlay)));

    /// <summary>一个样式会画到字框之外的像素数；两态装饰不同时取较大者（P3 设计 §4）。</summary>
    internal static float DecorationExtent(LyricStyle style) => MaxOverStates(style, static state => StateDecorationExtent(state, layout: false));

    /// <summary>排版留白用的装饰外扩：辉光项保持 P3 之前的扩张 + 3σ + 2，已有工程的行距不变（P3 设计 §10.6 第 3 条）。</summary>
    internal static float LayoutDecorationExtent(LyricStyle style) => MaxOverStates(style, static state => StateDecorationExtent(state, layout: true));

    /// <summary>捕获真实像素时保留斜接尖角、整体轮廓上的阴影和辉光。排版用的有限留白不能代替此范围。</summary>
    internal static double CaptureDecorationExtent(TextAppearance appearance, double reach = 0, bool glowOnly = false)
    {
        if (appearance.Glow is { IsEnabled: true } halo) reach = Math.Max(reach, ValidateGlow(halo));
        if (!glowOnly && appearance.Shadow is { IsEnabled: true } shade)
            reach = Math.Max(reach, Math.Max(Math.Abs(shade.OffsetXPx), Math.Abs(shade.OffsetYPx)) + 3d * shade.BlurRadiusPx + shade.SpreadPx);
        if (glowOnly && reach == 0) return 0;
        if (!appearance.Strokes.IsEnabled) return reach;
        // 描边按两倍宽度绘制，尖角最远可达 Skia 默认斜接上限乘以该层累计宽度。
        const double miterLimit = 4;
        double outline = 0, width = 0;
        foreach (var layer in appearance.Strokes)
        {
            width += layer.WidthPx;
            outline = Math.Max(outline, width * (layer.Join == StrokeJoin.Miter ? miterLimit : 1));
        }
        return outline + reach;
    }

    /// <summary>两态中任一态满足条件；已唱装饰全部跟随时只看一次。</summary>
    /// <param name="style">可含两态装饰的样式。</param>
    /// <param name="predicate">按未唱一侧访问器读取的单态条件。</param>
    internal static bool EitherState(LyricStyle style, Func<LyricStyle, bool> predicate)
    {
        var sung = style.ForState(true);
        return predicate(style) || !ReferenceEquals(sung, style) && predicate(sung);
    }

    /// <summary>两态各自取值后的较大者；已唱装饰全部跟随时只算一次。</summary>
    /// <param name="style">可含两态装饰的样式。</param>
    /// <param name="value">按未唱一侧访问器读取的单态取值。</param>
    internal static float MaxOverStates(LyricStyle style, Func<LyricStyle, float> value)
    {
        var sung = style.ForState(true);
        float unsung = value(style);
        return ReferenceEquals(sung, style) ? unsung : MathF.Max(unsung, value(sung));
    }

    /// <summary>任一态启用了辉光。</summary>
    internal static bool HasGlow(LyricStyle style) => style.Glow is { IsEnabled: true }
        || style.GlowDiffersByState && style.ResolveSung().Glow is { IsEnabled: true };

    /// <summary>任一态启用了阴影。</summary>
    internal static bool HasShadow(LyricStyle style) => style.Shadow is { IsEnabled: true }
        || !style.Sung.Shadow.FollowsUnsung && style.Sung.Shadow.Value is { IsEnabled: true };

    /// <summary>任一态启用了描边。</summary>
    internal static bool HasStroke(LyricStyle style) => style.Unsung.Strokes.IsEnabled
        || !style.Sung.Strokes.FollowsUnsung && style.Sung.Strokes.Value is { IsEnabled: true };

    /// <summary>单态外扩：旧式部分 min(S + 阴影 + 2, 64)，S 为累计描边宽度；辉光从整体轮廓起算（D-P3-9），排版留白除外。</summary>
    private static float StateDecorationExtent(LyricStyle style, bool layout)
    {
        StrokeLayers strokes = style.Unsung.Strokes;
        ShadowSpec? shadowSpec = EffectiveShadow(style);
        float stroke = strokes.IsEnabled ? MathF.Max(strokes.TotalWidthPx, 0f) : 0f;
        float shadow = shadowSpec is { IsEnabled: true }
            ? MathF.Max(MathF.Abs(shadowSpec.OffsetXPx), MathF.Abs(shadowSpec.OffsetYPx))
                + MathF.Max(shadowSpec.BlurRadiusPx, 0f) + MathF.Max(shadowSpec.SpreadPx, 0f) : 0f;
        float legacy = MathF.Min(stroke + shadow + 2f, 64f);
        return style.Glow is { IsEnabled: true } glow
            ? Math.Max(legacy, (float)(ValidateGlow(glow) + 2 + (layout ? 0d : stroke))) : legacy;
    }

    /// <summary>取得样式实际使用的阴影描述。</summary>
    internal static ShadowSpec? EffectiveShadow(LyricStyle style)
    {
        return style.Shadow;
    }

    /// <summary>外发光的外扩量（扩张加三倍模糊半径）；数值超出后端有限像素范围时拒绝。</summary>
    internal static double ValidateGlow(GlowSpec glow)
    {
        double extent = (double)glow.SpreadPx + 3d * glow.BlurRadiusPx;
        // Skia 的滤镜和描边最终使用整数像素边界；不允许 float 转换或内部边界溢出。
        if (!glow.IsValid || !float.IsFinite((float)extent) || extent > int.MaxValue / 4d
            || !float.IsFinite(glow.SpreadPx * 2))
            throw new PreparedFrameException("UnsupportedNativeStyleValues", "外发光扩张或 Gaussian 范围超出后端有限像素范围，不能夹值。");
        return extent;
    }
}
