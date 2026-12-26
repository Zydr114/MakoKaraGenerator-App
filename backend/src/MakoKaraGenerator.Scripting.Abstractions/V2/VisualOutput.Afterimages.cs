using System.Collections.Immutable;

namespace MakoKaraGenerator.Scripting.V2;

public sealed partial class VisualOutput
{
    /// <summary>把当前文字着色结果投到同一装载的历史位置。最旧的副本先画，最近的副本乘一次衰减。</summary>
    public void DrawAfterimages(OutputId id, TextSurface surface, int count = 6, long intervalUs = 24_000, double decay = .75)
    {
        RequireOpen();
        if (!_capabilities.Contains(CapabilityNames.VisualsAfterimages) || History is not { } history)
            throw new EffectOutputException("UndeclaredCapability", "残影需要 visuals.afterimages 与 geometry.history。");
        ColorRgba.Unit(decay);
        GeometryHistory.ValidateRange(count, intervalUs);
        var source = surface.Resolve(_owner, Scope);
        if (decay == 0 || source.Bounds.Width == 0 || source.Bounds.Height == 0) return;
        var now = history.At(source.TimeUs, source.Target);
        if (now is null) return;
        var samples = history.SampleHistory(source.Target, count, intervalUs);
        if (samples.IsEmpty) return;

        if (now.Mapping is null && samples.All(static s => s.Mapping is null))
        {
            if (!now.BaseWorldMatrix.TryInverse(out var inverse)) return;
            var transforms = ImmutableArray.CreateBuilder<Affine2>(samples.Length);
            var opacities = ImmutableArray.CreateBuilder<double>(samples.Length);
            for (int i = samples.Length - 1; i >= 0; i--)
            {
                var relative = samples[i].BaseWorldMatrix.Compose(inverse);
                if (!relative.TryInverse(out _)) continue;
                transforms.Add(relative);
                opacities.Add(Math.Pow(decay, i + 1));
            }
            if (transforms.Count > 0) DrawMappedTextInstances(id, surface, transforms.ToImmutable(), opacities.ToImmutable());
            return;
        }

        // 在两个时刻使用相同的源点。不能从画布框反推被变形的笔画和孔洞。
        var domain = now.InkBounds ?? now.AdvanceBounds;
        if (domain.Width <= 0 || domain.Height <= 0) return;
        var grid = Mesh.Grid(domain, 16, 8);
        var uv = grid.Vertices.Select(vertex =>
        {
            Point2 p = now.MapPoint(new(vertex.Position.X, vertex.Position.Y));
            return new Vector2((p.X - source.Bounds.Left) / source.Bounds.Width, (p.Y - source.Bounds.Top) / source.Bounds.Height);
        }).ToArray();
        var meshes = ImmutableArray.CreateBuilder<Mesh2D>(samples.Length);
        for (int i = samples.Length - 1; i >= 0; i--)
        {
            _token.ThrowIfCancellationRequested();
            var vertices = ImmutableArray.CreateBuilder<Vertex2>(uv.Length);
            ColorRgba tint = new(1, 1, 1, Math.Pow(decay, i + 1));
            for (int j = 0; j < uv.Length; j++)
            {
                Vector2 local = grid.Vertices[j].Position;
                Point2 p = samples[i].MapPoint(new(local.X, local.Y));
                vertices.Add(new(new(p.X, p.Y), uv[j], tint));
            }
            meshes.Add(new(vertices.MoveToImmutable(), grid.Indices));
        }
        DrawMappedTextMeshes(id, surface, meshes.MoveToImmutable());
    }
}
