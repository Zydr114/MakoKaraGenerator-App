using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>位图字形的上色规则。覆盖率始终来自原图的 Alpha。</summary>
public enum GlyphColorMode
{
    /// <summary>只取 Alpha，颜色由当前填充或图层色提供。</summary>
    Mask,
    /// <summary>保留原始明暗并与当前颜色相乘。</summary>
    Multiply,
    /// <summary>保留原色，仍使用当前透明度。</summary>
    Original,
}

public sealed partial class GlyphShape
{
    /// <summary>固定包修订的图像。矢量字形为空。</summary>
    public ImageHandle? Image { get; private init; }
    /// <summary>图集中的归一化裁片。</summary>
    public Rect2 Source { get; private init; }
    /// <summary>裁片在字身中的绘制框，可包含外扩留白。</summary>
    public Rect2 DesignBounds { get; private init; }
    /// <summary>填充时如何使用位图颜色。</summary>
    public GlyphColorMode ColorMode { get; private init; }

    /// <summary>保留字形集指定的基线、四边留白、缩放、偏移和图集裁片。</summary>
    public static GlyphShape FromGlyphSet(GlyphSetEntry entry, string layer = "body",
        GlyphColorMode colorMode = GlyphColorMode.Mask)
    {
        ArgumentNullException.ThrowIfNull(entry);
        var tile = entry.GetLayer(layer);
        double p = entry.Padding, end = entry.UnitsPerEm + p;
        return FromMask(tile.Image, tile.Source, entry.UnitsPerEm, entry.Baseline, entry.OffsetX,
            entry.OffsetY, entry.Scale, new(-p, -p, end, end), colorMode);
    }

    /// <summary>用图像裁片的透明度作为形状。缺省绘制框为一 em 正方形，留白可在 designBounds 中显式给定。</summary>
    public static GlyphShape FromMask(ImageHandle image, Rect2? source = null, double unitsPerEm = 1, double? baseline = null,
        double offsetX = 0, double offsetY = 0, double scale = 1, Rect2? designBounds = null,
        GlyphColorMode colorMode = GlyphColorMode.Mask)
    {
        ArgumentNullException.ThrowIfNull(image);
        if (!Enum.IsDefined(colorMode)) throw new ArgumentOutOfRangeException(nameof(colorMode));
        var crop = new Sprite(image, Affine2.Identity, ColorRgba.White, source).Source;
        if ((float)crop.Left == (float)crop.Right || (float)crop.Top == (float)crop.Bottom)
            throw new ArgumentException("字形裁片低于后端精度。", nameof(source));
        var box = designBounds ?? new(0, 0, unitsPerEm, unitsPerEm);
        if (box.Width <= 0 || box.Height <= 0) throw new ArgumentOutOfRangeException(nameof(designBounds));
        var shape = new GlyphShape(unitsPerEm, baseline, offsetX, offsetY, scale)
        {
            Image = image, Source = crop, DesignBounds = box, ColorMode = colorMode, Cost = 64,
        };
        shape.Check(new(box.Left, box.Top));
        shape.Check(new(box.Right, box.Bottom));
        return shape;
    }
}

/// <summary>艺术字主体之后或之前的独立图层，图层按数组顺序叠放。</summary>
public sealed class GlyphLayer
{
    private GlyphLayer(GlyphShape shape, bool above, ColorRgba? tint, SweepRegion coverage, double widthPx)
    {
        ArgumentNullException.ThrowIfNull(shape);
        if (!Enum.IsDefined(coverage)) throw new ArgumentOutOfRangeException(nameof(coverage));
        if (!(widthPx > 0) || !float.IsFinite((float)widthPx)) throw new ArgumentOutOfRangeException(nameof(widthPx));
        Shape = shape; IsAbove = above; Tint = tint ?? ColorRgba.White; Coverage = coverage; WidthPx = widthPx;
    }

    /// <summary>位图或矢量字形，允许独立设置字身偏移与大小。</summary>
    public GlyphShape Shape { get; }
    /// <summary>为真时叠放在主体填充之上。</summary>
    public bool IsAbove { get; }
    /// <summary>图层颜色和不透明度。</summary>
    public ColorRgba Tint { get; }
    /// <summary>相对标准演唱前沿的区域。</summary>
    public SweepRegion Coverage { get; }
    /// <summary>前沿、前方或后方窄带宽度，单位为逻辑像素。</summary>
    public double WidthPx { get; }

    /// <summary>创建底壳、底纹等后层。</summary>
    public static GlyphLayer Behind(GlyphShape shape, ColorRgba? tint = null, SweepRegion coverage = SweepRegion.Full,
        double widthPx = 2) => new(shape, false, tint, coverage, widthPx);
    /// <summary>创建高光、网点等前层。</summary>
    public static GlyphLayer Above(GlyphShape shape, ColorRgba? tint = null, SweepRegion coverage = SweepRegion.Full,
        double widthPx = 2) => new(shape, true, tint, coverage, widthPx);
}

public sealed partial class GlyphFace
{
    /// <summary>用可着色主体和最多八个装饰图层构造字面。所有图层共享原字位和基线。</summary>
    public GlyphFace(GlyphShape body, ImmutableArray<GlyphLayer> layers) : this(body)
    {
        if (layers.IsDefault || layers.Length > 8 || layers.Any(l => l is null))
            throw new ArgumentException("字面最多支持八个有效图层。", nameof(layers));
        Layers = layers;
    }

    /// <summary>装饰按原数组顺序在各自的前后层内合成。</summary>
    public ImmutableArray<GlyphLayer> Layers { get; } = [];

    internal IEnumerable<ImageHandle> Images()
    {
        if (Body.Image is { } image) yield return image;
        foreach (var layer in Layers)
            if (layer.Shape.Image is { } item) yield return item;
    }
}

public sealed partial class TextOutput
{
    /// <summary>替换字面。含装饰层时需要额外声明 cluster.glyphLayers。</summary>
    public void SetGlyphFace(TextClusterTarget target, GlyphFace face) => WriteFace(target, null, face);
}
