using System.Runtime.ExceptionServices;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>字身坐标中的自定义底字。横向字身中心对齐原字位中心，纵向按基线定位，正 Y 向下。</summary>
public sealed partial class GlyphShape
{
    private GlyphShape(double unitsPerEm, double? baseline, double offsetX, double offsetY, double scale)
    {
        if (!double.IsFinite(unitsPerEm) || unitsPerEm is < 0.0001 or > 1_000_000)
            throw new ArgumentOutOfRangeException(nameof(unitsPerEm));
        if (!double.IsFinite(scale) || scale is < .001 or > 16)
            throw new ArgumentOutOfRangeException(nameof(scale));
        UnitsPerEm = unitsPerEm;
        Baseline = baseline ?? .88 * unitsPerEm;
        OffsetX = offsetX;
        OffsetY = offsetY;
        Scale = scale;
        Check(new(offsetX, offsetY));
        Check(new(0, Baseline));
    }

    /// <summary>每个 em 的设计单位数。</summary>
    public double UnitsPerEm { get; }
    /// <summary>设计基线距字身顶端的距离。</summary>
    public double Baseline { get; }
    /// <summary>字身横向偏移。</summary>
    public double OffsetX { get; }
    /// <summary>字身纵向偏移。</summary>
    public double OffsetY { get; }
    /// <summary>绕基线和字身中心应用的缩放。</summary>
    public double Scale { get; }
    /// <summary>闭合矢量路径，位图为空。</summary>
    public Path2? Path { get; private init; }
    /// <summary>矢量路径填充规则。</summary>
    public PathFillRule FillRule { get; private init; }
    internal int Cost { get; private init; }

    private void Check(Point2 point)
    {
        if (Math.Max(Math.Abs(point.X), Math.Abs(point.Y)) > 16 * UnitsPerEm)
            throw new ArgumentOutOfRangeException(nameof(point), "字形坐标超出字身范围。");
    }

    /// <summary>使用非空闭合路径，保留填充规则和孔洞。偏移量以字身设计单位表示。</summary>
    public static GlyphShape FromPath(Path2 outline, double unitsPerEm = 1, double? baseline = null,
        double offsetX = 0, double offsetY = 0, double scale = 1, PathFillRule fillRule = PathFillRule.NonZero)
    {
        var validated = new GlyphOutline(outline, fillRule);
        var bounds = validated.Bounds;
        if (bounds.Width <= 0 || bounds.Height <= 0) throw new ArgumentException("字形没有有效面积。", nameof(outline));
        var shape = new GlyphShape(unitsPerEm, baseline, offsetX, offsetY, scale)
        {
            Path = outline, FillRule = fillRule, Cost = outline.Contours.Sum(c => c.Points.Length),
        };
        shape.Check(new(bounds.Left, bounds.Top));
        shape.Check(new(bounds.Right, bounds.Bottom));
        return shape;
    }

    internal Affine2 Placement(double centerX, double baselineY, double fontSize)
    {
        double ratio = fontSize / UnitsPerEm;
        double s = ratio * Scale;
        return new(s, 0, 0, s, centerX - .5 * UnitsPerEm * s + OffsetX * ratio,
            baselineY - Baseline * s + OffsetY * ratio);
    }

    internal GlyphOutline? Outline(TextClusterGeometrySample cluster) => Path is null ? null :
        new(Path.Transform(Placement(cluster.Geometry.AdvanceBounds.Center.X,
            cluster.Geometry.Baseline.Y, cluster.Typography!.FontSizePx)), FillRule);
}

/// <summary>本帧的艺术字面，主体沿用当前字位的样式。</summary>
public sealed partial class GlyphFace
{
    internal GlyphFace(GlyphShape body) => Body = body ?? throw new ArgumentNullException(nameof(body));
    /// <summary>参与原生扫字与材质的主体。</summary>
    public GlyphShape Body { get; }
    internal int Cost => Body.Cost + Layers.Sum(layer => 16 + layer.Shape.Cost);
    internal const int MaxFrameCost = Path2Builder.MaximumSegments * 4;
}

public sealed partial class TextOutput
{
    private readonly Dictionary<TextClusterTarget, int>? _glyphWrites;
    private int _glyphCost;

    /// <summary>按真实字簇替换本帧字形，保留原来的布局和演唱路径。</summary>
    public void SetGlyphShape(TextClusterTarget target, GlyphShape shape) => WriteFace(target, shape, null);

    private void WriteFace(TextClusterTarget target, GlyphShape? shape, GlyphFace? face)
    {
        RequireOpen();
        try
        {
            ArgumentNullException.ThrowIfNull(target);
            var cluster = new TextTarget.Cluster(target);
            Require(cluster, CapabilityNames.ClusterGlyph);
            RequireIndependentStyle(cluster);
            if (_glyphWrites is null || !_glyphWrites.TryGetValue(target, out int index))
                throw new EffectOutputException("PropertyTargetUnsupported", "字形替换仅支持真实的独立底字字簇。");
            face ??= new GlyphFace(shape!);
            if (!face.Layers.IsEmpty) Require(cluster, CapabilityNames.ClusterGlyphLayers);
            foreach (var image in face.Images())
                if (!_resources.Contains(image))
                    throw new EffectOutputException("InvalidGlyphResource", "字面图片不属于当前实例的固定包修订。");
            if ((_glyphCost += face.Cost + 1) > GlyphFace.MaxFrameCost)
                throw new EffectOutputException("GlyphBudgetExceeded", "字形写入超出帧预算。");
            var write = new TextWrite.Glyph(cluster, face);
            if (index >= 0) _writes[index] = write;
            else { _glyphWrites[target] = _writes.Count; _writes.Add(write); }
        }
        catch (Exception error) { _transientStyleFailure ??= ExceptionDispatchInfo.Capture(error); throw; }
    }
}

public abstract partial record TextWrite
{
    /// <summary>在本帧替换独立底字的字面。</summary>
    public sealed record Glyph : TextWrite
    {
        internal Glyph(TextTarget.Cluster target, GlyphFace face) : base(target) => Face = face;
        /// <summary>本次指定的字面。</summary>
        public GlyphFace Face { get; }
    }
}
