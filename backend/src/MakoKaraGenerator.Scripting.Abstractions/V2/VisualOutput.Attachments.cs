using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

/// <summary>附着图元 (0,0) 的变形前局部原点。</summary>
public enum GlyphAnchor
{
    /// <summary>使用排版坐标，(0,0) 不移动。</summary>
    Layout,
    /// <summary>排版框中心。</summary>
    AdvanceCenter,
    /// <summary>墨迹框中心，空白字回退到排版框中心。</summary>
    InkCenter,
    /// <summary>基线起点。</summary>
    Baseline,
}

/// <summary>将附着图元从局部空间变换到画布时要继承的几何。</summary>
public enum GeometryFollow
{
    /// <summary>只移动锚点。</summary>
    Position,
    /// <summary>移动锚点，并以局部横轴方向旋转，保持原大小。</summary>
    PositionRotation,
    /// <summary>应用锚点处的仿射映射，含缩放、反射与斜切。</summary>
    Affine,
    /// <summary>使用完整映射，含 Warp、变形器和 2.5D 裁剪投影。</summary>
    Full,
}

// 不把查询句柄或回调存入准备帧。GeometrySample 仅持有已冻结的映射和数值。
internal sealed record VisualAttachment(long TimeUs, TextTarget Target, GeometrySample Geometry, SweepMask Mask,
    Point2 Origin, GeometryFollow Follow, bool InheritOpacity, Rect2? Clip);
internal sealed record AttachedItem(OverlayBatch Source, VisualAttachment Attachment)
{
    internal long Cost => checked(OverlayMemoryCost.Estimate(Source) + 288);
}
internal sealed record AttachedBatch(EffectInstanceId Owner, OutputId Output, OverlayLayer CanvasLayer, ImmutableArray<AttachedItem> Items)
    : OverlayBatch(Owner, Output, CanvasLayer)
{
    public override long ItemCount => Items.Sum(static item => item.Source.ItemCount);
    public override bool IsValid => !Items.IsDefaultOrEmpty && Items.All(item => item.Source is
        (SpriteBatch or AtlasSpriteBatch or PathBatch or DynamicVisualBatch) && item.Source.IsValid
        && item.Source.InstanceId == InstanceId && item.Source.Id == Id);
}

public sealed partial class VisualOutput
{
    private Dictionary<OutputId, AttachmentBuffer>? _attachments;
    private sealed class AttachmentBuffer(OverlayLayer layer)
    {
        internal OverlayLayer Layer { get; } = layer;
        internal ImmutableArray<AttachedItem>.Builder Items { get; } = ImmutableArray.CreateBuilder<AttachedItem>();
        internal long Count { get; set; }
    }

    internal TextGeometryIndex? AttachmentGeometry { get; set; }
    internal Func<OutputId, string, bool>? AcceptsAttachment { get; set; }

    /// <summary>在扫字目标的排版坐标内绘制图片，区域裁切在所有文字变形之前进行。同名调用按顺序追加。</summary>
    public void DrawSweptSprite(OutputId id, Sprite sprite, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0)
        => DrawLocal(id, sprite, Swept(id, sweep, region, widthPx, featherPx));

    /// <summary>按标准扫字场裁切 SVG 图集。</summary>
    public void DrawSweptAtlasSprite(OutputId id, AtlasSprite sprite, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0)
        => DrawLocal(id, sprite, Swept(id, sweep, region, widthPx, featherPx));

    /// <summary>按标准扫字场裁切 SVG 矢量。</summary>
    public void DrawSweptVector(OutputId id, VectorVisual vector, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0)
        => DrawLocal(id, vector, Swept(id, sweep, region, widthPx, featherPx));

    /// <summary>按标准扫字场裁切局部闭合路径。</summary>
    public void DrawSweptPath(OutputId id, Path2 path, ColorRgba color, SweepField sweep, SweepRegion region,
        double widthPx = 2, double featherPx = 0, PathFillRule fillRule = PathFillRule.NonZero)
        => DrawLocal(id, path, color, fillRule, Swept(id, sweep, region, widthPx, featherPx));

    /// <summary>按标准扫字场裁切局部网格，贴图取自批次声明。</summary>
    public void DrawSweptMesh2D(OutputId id, Mesh2D mesh, SweepField sweep, SweepRegion region, double widthPx = 2, double featherPx = 0)
        => DrawLocal(id, mesh, Swept(id, sweep, region, widthPx, featherPx));

    /// <summary>在目标局部锚点绘制图片。clip 使用相对锚点的坐标，默认只受画布及投影裁剪。</summary>
    public void DrawAttachedSprite(OutputId id, TextTarget target, Sprite sprite, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter,
        GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null)
        => DrawLocal(id, sprite, Attached(id, target, anchor, follow, inheritOpacity, clip));

    /// <summary>在目标局部锚点绘制 SVG 图集。</summary>
    public void DrawAttachedAtlasSprite(OutputId id, TextTarget target, AtlasSprite sprite, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter,
        GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null)
        => DrawLocal(id, sprite, Attached(id, target, anchor, follow, inheritOpacity, clip));

    /// <summary>在目标局部锚点绘制 SVG 矢量。</summary>
    public void DrawAttachedVector(OutputId id, TextTarget target, VectorVisual vector, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter,
        GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null)
        => DrawLocal(id, vector, Attached(id, target, anchor, follow, inheritOpacity, clip));

    /// <summary>在目标局部锚点填充闭合路径。</summary>
    public void DrawAttachedPath(OutputId id, TextTarget target, Path2 path, ColorRgba color,
        GlyphAnchor anchor = GlyphAnchor.AdvanceCenter, GeometryFollow follow = GeometryFollow.Full,
        bool inheritOpacity = true, Rect2? clip = null, PathFillRule fillRule = PathFillRule.NonZero)
        => DrawLocal(id, path, color, fillRule, Attached(id, target, anchor, follow, inheritOpacity, clip));

    /// <summary>在目标局部锚点绘制网格，贴图取自批次声明。</summary>
    public void DrawAttachedMesh2D(OutputId id, TextTarget target, Mesh2D mesh, GlyphAnchor anchor = GlyphAnchor.AdvanceCenter,
        GeometryFollow follow = GeometryFollow.Full, bool inheritOpacity = true, Rect2? clip = null)
        => DrawLocal(id, mesh, Attached(id, target, anchor, follow, inheritOpacity, clip));

    private void DrawLocal(OutputId id, Sprite sprite, VisualAttachment attachment)
        => Draw(new SpriteBatch(_owner, id, _declarations[id].Layer, [sprite]), VisualPrimitiveKind.Sprites, CapabilityNames.VisualsSprites,
            attachment: attachment);
    private void DrawLocal(OutputId id, AtlasSprite sprite, VisualAttachment attachment)
        => Draw(new AtlasSpriteBatch(_owner, id, _declarations[id].Layer, [sprite]), VisualPrimitiveKind.Sprites, CapabilityNames.VisualsSprites,
            VisualResourceKind.SvgAtlas, attachment);
    private void DrawLocal(OutputId id, VectorVisual vector, VisualAttachment attachment)
        => Draw(new PathBatch(_owner, id, _declarations[id].Layer, [vector]), VisualPrimitiveKind.Paths, CapabilityNames.VisualsPaths,
            VisualResourceKind.SvgVector, attachment);
    private void DrawLocal(OutputId id, Path2 path, ColorRgba color, PathFillRule rule, VisualAttachment attachment)
    {
        ArgumentNullException.ThrowIfNull(path);
        WriteDynamic(id, VisualPrimitiveKind.DynamicPath, null, path: path, color: color, fillRule: rule, attachment: attachment);
    }
    private void DrawLocal(OutputId id, Mesh2D mesh, VisualAttachment attachment)
    {
        ArgumentNullException.ThrowIfNull(mesh);
        if (mesh.Vertices.IsEmpty) throw new EffectOutputException("InvalidOverlay", "附着网格不能为空。");
        WriteDynamic(id, VisualPrimitiveKind.Mesh2D, null, mesh, [Affine2.Identity], attachment: attachment);
    }

    private TextGeometryIndex RequireAttachment(OutputId id, string capability)
    {
        RequireOpen();
        if (!_capabilities.Contains(capability))
            throw new EffectOutputException("UndeclaredCapability", "包未声明能力：" + capability);
        if (!_declarations.TryGetValue(id, out var declaration) || declaration.IsExtended
            || AcceptsAttachment?.Invoke(id, capability) != true)
            throw new EffectOutputException("UndeclaredPackageOutput", "需要声明对应能力的画布文字前后层输出。");
        return AttachmentGeometry ?? throw new EffectOutputException("InvalidVisualTarget", "缺少本次调用的真实文字几何。");
    }

    private VisualAttachment Swept(OutputId id, SweepField field, SweepRegion region, double width, double feather)
    {
        var index = RequireAttachment(id, CapabilityNames.SweepMask);
        var (target, sample) = field.Resolve(index);
        return new(Scope!.TimeUs, target, Geometry(index, target), SweepMask.Create(sample, region, width, feather),
            default, GeometryFollow.Full, true, null);
    }

    private VisualAttachment Attached(OutputId id, TextTarget target, GlyphAnchor anchor, GeometryFollow follow, bool inheritOpacity, Rect2? clip)
    {
        var geometry = Geometry(RequireAttachment(id, CapabilityNames.VisualsAttachment), target);
        if (!Enum.IsDefined(follow)) throw new ArgumentOutOfRangeException(nameof(follow));
        var origin = anchor switch
        {
            GlyphAnchor.Layout => new Point2(),
            GlyphAnchor.AdvanceCenter => geometry.AdvanceBounds.Center,
            GlyphAnchor.InkCenter => (geometry.InkBounds ?? geometry.AdvanceBounds).Center,
            GlyphAnchor.Baseline => geometry.Baseline,
            _ => throw new ArgumentOutOfRangeException(nameof(anchor)),
        };
        return new(Scope!.TimeUs, target, geometry, SweepMask.Full, origin, follow, inheritOpacity, clip);
    }

    private static GeometrySample Geometry(TextGeometryIndex index, TextTarget target)
    {
        ArgumentNullException.ThrowIfNull(target);
        return index.Get(target) ?? throw new EffectOutputException("InvalidVisualTarget", "附着目标必须在本次晚期绑定中。");
    }
}
