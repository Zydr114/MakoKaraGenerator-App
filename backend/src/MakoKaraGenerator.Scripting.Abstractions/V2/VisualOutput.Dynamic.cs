using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class VisualOutput
{
    internal FinalSceneGeometry? Scope { get; set; }

    /// <summary>绘制一张固定图片，与单项 DrawSprites 共享能力和预算。</summary>
    public void DrawSprite(OutputId id, Sprite sprite, OverlayLayer layer) => DrawSprites(id, [sprite], layer);

    /// <summary>填充闭合轮廓。顶点计数包含每条闭合边的终点。</summary>
    public void DrawPath(OutputId id, Path2 path, ColorRgba color, PathFillRule fillRule = PathFillRule.NonZero, TextTarget? target = null)
    {
        ArgumentNullException.ThrowIfNull(path);
        WriteDynamic(id, VisualPrimitiveKind.DynamicPath, target, path: path, color: color, fillRule: fillRule);
    }

    /// <summary>绘制索引三角网格；纹理由声明绑定。</summary>
    public void DrawMesh2D(OutputId id, Mesh2D mesh, TextTarget? target = null)
    {
        ArgumentNullException.ThrowIfNull(mesh);
        WriteDynamic(id, VisualPrimitiveKind.Mesh2D, target, mesh, [Affine2.Identity]);
    }

    /// <summary>绘制按弧长映射 UV 的平端丝带。连接和急转弯行为同 Mesh.Ribbon。</summary>
    public void DrawRibbon(OutputId id, ImmutableArray<Point2> points, double width, ColorRgba color, TextTarget? target = null)
        => WriteDynamic(id, VisualPrimitiveKind.Ribbon, target, Mesh.Ribbon(points, width, color), [Affine2.Identity]);

    /// <summary>绘制平端、圆角连接的连续折线。</summary>
    public void DrawPolyline(OutputId id, ImmutableArray<Point2> points, double width, ColorRgba color, TextTarget? target = null)
    {
        if (points.IsDefault || points.Length < 2 || !float.IsFinite((float)width) || (float)width <= 0)
            throw new ArgumentException("折线需要至少两个点、正且有限的线宽。");
        var builder = new Path2Builder().MoveTo(points[0]);
        for (int i = 1; i < points.Length; i++) builder.LineTo(points[i]);
        WriteDynamic(id, VisualPrimitiveKind.Polyline, target, path: builder.Build(), color: color, width: width);
    }

    /// <summary>按给定顺序绘制同一网格的多个仿射实例。按所有实例的顶点和索引计费。</summary>
    public void DrawInstances(OutputId id, Mesh2D mesh, ImmutableArray<Affine2> transforms, TextTarget? target = null)
    {
        ArgumentNullException.ThrowIfNull(mesh);
        WriteDynamic(id, VisualPrimitiveKind.Instances, target, mesh, transforms);
    }

    private void WriteDynamic(OutputId id, VisualPrimitiveKind kind, TextTarget? target, Mesh2D? mesh = null,
        ImmutableArray<Affine2> transforms = default, Path2? path = null, ColorRgba color = default,
        PathFillRule fillRule = PathFillRule.NonZero, double width = 0, VisualAttachment? attachment = null)
    {
        RequireOpen();
        if (!_declarations.TryGetValue(id, out var declaration) || declaration.Primitive != kind || declaration.Placement is not { } placement)
            throw new EffectOutputException("UndeclaredPackageOutput", "动态绘制的名字、类型必须与声明一致。");
        if (declaration.IsExtended && !_capabilities.Contains(CapabilityNames.VisualsLayersExtended))
            throw new EffectOutputException("UndeclaredCapability", "扩展绘制层需要声明 visuals.layers.extended。");
        if (declaration.Texture is { } texture && !_resources.Contains(texture))
            throw new EffectOutputException("InvalidSpriteResource", "网格贴图不属于本实例固定包修订。");
        bool inScope = placement switch
        {
            VisualLayer.BehindLine or VisualLayer.AboveLine or VisualLayer.BetweenStrokeAndFill =>
                target is TextTarget.Line line && Scope?.Lines.Any(item => item.Target == line.Value) == true,
            VisualLayer.BehindGroup or VisualLayer.AboveGroup =>
                target is TextTarget.Group group && Scope?.Groups.Any(item => item.Target == group.Value) == true,
            _ => target is null,
        };
        if (!inScope) throw new EffectOutputException("InvalidVisualTarget", "组层和行层需要当前帧对应的真实目标，画布层不能携带目标。");
        Draw(new DynamicVisualBatch(_owner, id, declaration.Layer)
        {
            Placement = placement, Target = target, Mesh = mesh, Transforms = transforms, Texture = declaration.Texture,
            Path = path, Color = color, FillRule = fillRule, StrokeWidth = width,
        }, kind, PreparedEffectDeclaration.VisualCapability(kind), attachment: attachment);
    }

    internal static OverlayBatch OverrideLayer(OverlayBatch batch, OverlayLayer layer)
        => batch is DynamicVisualBatch dynamicBatch
            ? dynamicBatch with { Layer = layer, Target = null,
                Placement = layer == OverlayLayer.AboveText ? VisualLayer.AboveText : VisualLayer.BehindText }
            : batch with { Layer = layer };
}

internal sealed record DynamicVisualBatch(EffectInstanceId Owner, OutputId Output, OverlayLayer CanvasLayer)
    : OverlayBatch(Owner, Output, CanvasLayer)
{
    internal required VisualLayer Placement { get; init; }
    internal TextTarget? Target { get; init; }
    internal Mesh2D? Mesh { get; init; }
    internal ImmutableArray<Affine2> Transforms { get; init; }
    internal ImageHandle? Texture { get; init; }
    internal Path2? Path { get; init; }
    internal ColorRgba Color { get; init; }
    internal PathFillRule FillRule { get; init; }
    internal double StrokeWidth { get; init; }

    public override long ItemCount => Mesh is { } mesh ? (long)mesh.Vertices.Length * Transforms.Length
        : Path!.Contours.Sum(static c => (long)c.Points.Length);
    internal long EstimatedBytes => checked(Mesh is { } mesh
        ? ((long)mesh.Vertices.Length * 64 + (long)mesh.Indices.Length * 8 + 64) * Math.Max(1, Transforms.Length)
        : ItemCount * 128 + (long)Path!.Contours.Length * 128);

    public override bool IsValid => InstanceId.IsValid && Id.IsValid && Enum.IsDefined(Placement)
        && Layer == VisualOutputDeclaration.LegacyLayer(Placement) && (Mesh is { } mesh
            ? !Transforms.IsDefault && (!mesh.Vertices.IsEmpty || Transforms.Length <= 1)
                && Transforms.All(static t => t.TryInverse(out _))
            : Path is { Length: > 0 } path && Enum.IsDefined(FillRule)
                && path.Contours.All(c => StrokeWidth > 0 ? c.Points.Length >= 2 : c.IsClosed && c.Points.Length >= 4));
}
