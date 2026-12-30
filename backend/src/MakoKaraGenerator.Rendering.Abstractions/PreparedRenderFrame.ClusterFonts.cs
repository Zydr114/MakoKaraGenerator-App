using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

public sealed partial class PreparedRenderFrame
{
    /// <summary>当前装载每个独立底字的最终字体族。写入仅影响绘制，不修改基础或最终布局。</summary>
    public ImmutableDictionary<TextClusterTarget, string> ClusterFonts { get; private init; }
        = ImmutableDictionary<TextClusterTarget, string>.Empty;

    /// <summary>按真实整形身份验证本帧字体替换，冻结后与其他文字输出一同传递。</summary>
    public PreparedRenderFrame WithClusterFonts(ImmutableDictionary<TextClusterTarget, string> fonts)
    {
        ArgumentNullException.ThrowIfNull(fonts);
        if (fonts.IsEmpty && ClusterFonts.IsEmpty) return this;
        var available = FinalGeometry.SelectMany(static token => token.Clusters)
            .DistinctBy(static item => item.Target).ToDictionary(static item => item.Target);
        foreach (var (target, family) in fonts)
        {
            var cluster = new TextTarget.Cluster(target);
            if (target.RubyId is not null || !available.TryGetValue(target, out var sample) || sample.Typography is null)
                throw PartitionError("InvalidPreparedClusterTarget", "换字体需要真实的底字整形单元。", cluster);
            Independent(sample.Geometry, cluster);
            if (!FontHandle.IsKey(family)) TypographyOutput.ValidateFamily(family);
        }
        return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget) { ClusterFonts = fonts };
    }
}
