using System.Collections.Immutable;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

public sealed partial class PreparedRenderFrame
{
    /// <summary>每字簇的最终字面。只改变绘制和实际墨迹，原始布局仍作为扫字基准。</summary>
    public ImmutableDictionary<TextClusterTarget, GlyphFace> GlyphFaces { get; private init; }
        = ImmutableDictionary<TextClusterTarget, GlyphFace>.Empty;

    /// <summary>验证并冻结本帧所有自定义字形。</summary>
    public PreparedRenderFrame WithGlyphFaces(ImmutableDictionary<TextClusterTarget, GlyphFace> faces)
    {
        ArgumentNullException.ThrowIfNull(faces);
        if (faces.IsEmpty && GlyphFaces.IsEmpty) return this;
        var available = FinalGeometry.SelectMany(static t => t.Clusters)
            .DistinctBy(static c => c.Target).ToDictionary(static c => c.Target);
        int cost = 0;
        foreach (var (target, face) in faces)
        {
            var cluster = new TextTarget.Cluster(target);
            if (face is null || target.RubyId is not null || !available.TryGetValue(target, out var sample)
                || sample.Typography is null || sample.OwnerTokens.Length != 1)
                throw PartitionError("InvalidPreparedClusterTarget", "自定义字形必须绑定到独立底字字簇。", cluster);
            Independent(sample.Geometry, cluster);
            if ((cost += face.Cost + 1) > GlyphFace.MaxFrameCost)
                throw PartitionError("GlyphBudgetExceeded", "合成字形超出帧预算。", cluster);
        }
        return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget) { GlyphFaces = faces };
    }
}
