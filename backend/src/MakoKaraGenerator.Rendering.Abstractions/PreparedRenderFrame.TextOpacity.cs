using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

public sealed partial class PreparedRenderFrame
{
    private ImmutableDictionary<LineTarget, double> LineOpacities { get; init; } = ImmutableDictionary<LineTarget, double>.Empty;
    private ImmutableDictionary<TextClusterTarget, double> ClusterOpacities { get; init; } = ImmutableDictionary<TextClusterTarget, double>.Empty;
    private ImmutableDictionary<BindingId, ILookup<TokenId, TextClusterTarget>> OpacityPartitions { get; init; }
        = ImmutableDictionary<BindingId, ILookup<TokenId, TextClusterTarget>>.Empty;

    /// <summary>仅本次行装载的累乘因子；不包含组隔离或子级外观。</summary>
    public double GetLineOpacity(LineTarget target) => LineOpacities.GetValueOrDefault(target, 1);

    /// <summary>仅本字簇的累乘因子；不包含行、字族或基础字外观。</summary>
    public double GetClusterOpacity(TextClusterTarget target) => ClusterOpacities.GetValueOrDefault(target, 1);

    /// <summary>按装载与源词元查找需要单独绘制的非恒等字簇。</summary>
    public ILookup<TokenId, TextClusterTarget>? GetOpacityPartitions(BindingId binding) => OpacityPartitions.GetValueOrDefault(binding);

    /// <summary>冻结当前帧按实例与调用顺序写入的行／字簇乘数。保留源几何，不拆分共享连字。</summary>
    public PreparedRenderFrame WithTextOpacities(ImmutableArray<(TextTarget Target, double Factor)> outputs)
    {
        if (outputs.IsDefault) throw new PreparedFrameException("InvalidPreparedTextOpacity", "文字透明度集合不能是 default。");
        if (outputs.IsEmpty && LineOpacities.IsEmpty && ClusterOpacities.IsEmpty) return this;
        var lines = ImmutableDictionary.CreateBuilder<LineTarget, double>();
        var clusters = ImmutableDictionary.CreateBuilder<TextClusterTarget, double>();
        Dictionary<TextClusterTarget, TextClusterGeometrySample>? geometry = null;
        foreach (var (target, factor) in outputs)
        {
            if (!double.IsFinite(factor) || factor is < 0 or > 1)
                throw PartitionError("InvalidStyleOpacity", "文字透明度因子必须有限且位于 [0,1]。", target);
            switch (target)
            {
                case TextTarget.Line { Value: { } line } when FinalLineGeometry.Any(item => item.Target == line):
                    if (factor != 1) lines[line] = lines.GetValueOrDefault(line, 1) * factor;
                    break;
                case TextTarget.Cluster { Value: { } cluster }:
                    geometry ??= FinalGeometry.SelectMany(static token => token.Clusters)
                        .DistinctBy(static item => item.Target).ToDictionary(static item => item.Target);
                    if (!geometry.TryGetValue(cluster, out var sample))
                        throw PartitionError("InvalidPreparedClusterTarget", "字簇透明度需要真实整形单元。", target);
                    Independent(sample.Geometry, target);
                    if (factor != 1) clusters[cluster] = clusters.GetValueOrDefault(cluster, 1) * factor;
                    break;
                default:
                    throw PartitionError("InvalidPreparedTextOpacity", "透明度需要真实行装载或字簇。", target);
            }
        }
        if (lines.Count == 0 && clusters.Count == 0 && LineOpacities.IsEmpty && ClusterOpacities.IsEmpty) return this;
        return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget)
        {
            LineOpacities = lines.ToImmutable(), ClusterOpacities = clusters.ToImmutable(),
            OpacityPartitions = clusters.Keys.GroupBy(static item => item.BindingId)
                .ToImmutableDictionary(static group => group.Key, static group => group.ToLookup(static item => item.TokenId)),
        };
    }
}
