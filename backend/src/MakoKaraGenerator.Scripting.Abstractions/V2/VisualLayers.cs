namespace MakoKaraGenerator.Scripting.V2;

/// <summary>动态绘制的插入点。组、行、填充层使用当前帧的实际装载目标，其余层为全局画布。</summary>
public enum VisualLayer
{
    /// <summary>组内首个对象之前。</summary>
    BehindGroup,
    /// <summary>整行绘制之前。</summary>
    BehindLine,
    /// <summary>背景之后、全场文字之前。</summary>
    BehindText,
    /// <summary>该行描边之上、填充之下。</summary>
    BetweenStrokeAndFill,
    /// <summary>全场文字之后。</summary>
    AboveText,
    /// <summary>整行绘制之后。</summary>
    AboveLine,
    /// <summary>组内末个对象之后。</summary>
    AboveGroup,
    /// <summary>所有普通画布输出之后。</summary>
    Foreground,
}

public sealed partial record VisualOutputDeclaration
{
    /// <summary>声明动态批次。顶点限额按所有实例合计，纹理仅用于网格、丝带或实例。</summary>
    public VisualOutputDeclaration(OutputId id, VisualPrimitiveKind primitive, VisualLayer layer, int maxVertices, ImageHandle? texture = null)
        : this(id, primitive, LegacyLayer(layer))
    {
        Placement = layer; MaxVertices = maxVertices; Texture = texture;
    }

    /// <summary>动态批次的精确插入点。旧版批次为空。</summary>
    public VisualLayer? Placement { get; }
    /// <summary>动态批次的顶点总上限。</summary>
    public int MaxVertices { get; }
    /// <summary>绑定的固定包图片，UV 采用归一化左上原点。</summary>
    public ImageHandle? Texture { get; }

    internal static OverlayLayer LegacyLayer(VisualLayer layer) =>
        layer is VisualLayer.BehindGroup or VisualLayer.BehindLine or VisualLayer.BehindText
            ? OverlayLayer.BehindText : OverlayLayer.AboveText;

    internal bool IsExtended => Placement is not (null or VisualLayer.AboveText or VisualLayer.BehindText);
    internal bool ValidPlacement => Primitive < VisualPrimitiveKind.DynamicPath
        ? Placement is null
        : Placement is { } layer && Enum.IsDefined(layer) && LegacyLayer(layer) == Layer && MaxVertices > 0
            && (Texture is null || Primitive is VisualPrimitiveKind.Mesh2D or VisualPrimitiveKind.Ribbon or VisualPrimitiveKind.Instances);
}
