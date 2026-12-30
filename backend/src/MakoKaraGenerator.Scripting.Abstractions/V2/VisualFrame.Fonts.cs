using System.Diagnostics.CodeAnalysis;

namespace MakoKaraGenerator.Scripting.V2;

public readonly partial struct VisualFrame
{

    /// <summary>读取文字阶段合成后的实际绘制轮廓。沿用基础逻辑坐标，尚未应用逐字或整行变换。需要 geometry.outline。</summary>
    public bool TryGetDrawnOutline(TextClusterTarget target, [NotNullWhen(true)] out GlyphOutline? outline)
    {
        ArgumentNullException.ThrowIfNull(target);
        Particles.RequireOpen();
        if (!Source.HasCapability(CapabilityNames.GeometryOutline))
            throw new EffectOutputException("UndeclaredCapability", "包未声明 geometry.outline。");
        var token = FinalGeometry.Tokens.FirstOrDefault(item => item.WithRuby.BindingId == target.BindingId
            && item.WithRuby.TokenId == target.TokenId);
        var cluster = token?.Clusters.FirstOrDefault(item => item.Target == target);
        outline = cluster is not null && Particles.GlyphFaces?.TryGetValue(target, out var face) == true
            ? face.Body.Outline(cluster) : cluster?.FontShapeSource is { } shape && Particles.ClusterFonts?.TryGetValue(target, out var family) == true
            ? shape(target.UnitIndex, family).Outline : cluster?.ShapeSource?.Invoke(target.UnitIndex).Outline;
        return outline is not null;
    }
}
