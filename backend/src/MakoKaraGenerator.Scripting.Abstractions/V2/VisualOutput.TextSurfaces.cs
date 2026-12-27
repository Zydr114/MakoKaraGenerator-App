using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class VisualOutput
{
    /// <summary>按画布到画布的相对变换绘制上游文字副本，不抑制原字。</summary>
    public void DrawTextSurface(OutputId id, TextSurface surface, Affine2 transform, double opacity = 1)
        => DrawMappedTextInstances(id, surface, [transform], [opacity]);

    /// <summary>依次绘制同一文字表面的多个仿射副本，捕获一次，按每个实例四个顶点计费。</summary>
    public void DrawTextInstances(OutputId id, TextSurface surface, ImmutableArray<Affine2> transforms)
        => DrawMappedTextInstances(id, surface, transforms, []);

    /// <summary>将当前文字作为网格纹理，UV 以表面 Bounds 归一化。框外可采样真实装饰。</summary>
    public void DrawMesh2D(OutputId id, Mesh2D mesh, TextSurface surface)
    {
        ArgumentNullException.ThrowIfNull(mesh);
        DrawMappedTextMeshes(id, surface, [mesh]);
    }

    internal void DrawMappedTextInstances(OutputId id, TextSurface surface, ImmutableArray<Affine2> transforms,
        ImmutableArray<double> opacities)
        => DrawTextBatch(id, surface, transforms, opacities, []);

    internal void DrawMappedTextMeshes(OutputId id, TextSurface surface, ImmutableArray<Mesh2D> meshes)
        => DrawTextBatch(id, surface, [], [], meshes);

    private void DrawTextBatch(OutputId id, TextSurface surface, ImmutableArray<Affine2> transforms,
        ImmutableArray<double> opacities, ImmutableArray<Mesh2D> meshes)
    {
        RequireOpen();
        if (!_declarations.TryGetValue(id, out var declaration) || declaration.Primitive != VisualPrimitiveKind.TextSurface)
            throw new EffectOutputException("UndeclaredPackageOutput", "本次输出必须声明 TextSurface 批次。");
        Draw(new TextSurfaceBatch(_owner, id, declaration.Layer, surface.Resolve(_owner, Scope), transforms, opacities, meshes),
            VisualPrimitiveKind.TextSurface, CapabilityNames.VisualsTextSurface);
    }
}

internal sealed record TextSurfaceBatch(EffectInstanceId Owner, OutputId Output, OverlayLayer CanvasLayer,
    TextSurfaceSource Source, ImmutableArray<Affine2> Transforms, ImmutableArray<double> Opacities, ImmutableArray<Mesh2D> Meshes)
    : OverlayBatch(Owner, Output, CanvasLayer)
{
    public override long ItemCount => 4L * Transforms.Length + Meshes.Sum(static mesh => (long)mesh.Vertices.Length);
    internal long EstimatedBytes => checked(256 + Transforms.Length * 80L
        + Meshes.Sum(static mesh => 64L + mesh.Vertices.Length * 64L + mesh.Indices.Length * 8L));

    public override bool IsValid => InstanceId.IsValid && Id.IsValid && Source.TimeUs >= 0 && Enum.IsDefined(Source.Parts)
        && !Transforms.IsDefault && !Opacities.IsDefault && !Meshes.IsDefault
        && (Transforms.IsEmpty || Meshes.IsEmpty)
        && (Opacities.IsEmpty || Opacities.Length == Transforms.Length)
        && Opacities.All(static value => double.IsFinite(value) && value is >= 0 and <= 1)
        && Transforms.All(static matrix => matrix.TryInverse(out _))
        && Meshes.All(static mesh => mesh is not null && (!mesh.Vertices.IsEmpty || mesh.Indices.IsEmpty));
}
