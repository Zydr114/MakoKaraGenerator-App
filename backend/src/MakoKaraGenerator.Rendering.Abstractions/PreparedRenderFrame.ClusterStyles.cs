using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>字簇覆盖的两个外观状态与最终绘制种子。底字继承 Base，注音直接继承字族。</summary>
public sealed record PreparedClusterStyle(TextClusterTarget Target, StyleUpdate Update, StyleView Appearance, LyricStyle Drawing);

/// <summary>字簇自己安装的包材质。未写部位继续使用所属字族或 Base 的材质与来源。</summary>
public sealed record PreparedClusterMaterialBinding(PreparedMaterialOwner Owner, TextClusterTarget Target,
    PreparedMaterialSlot Slot, MaterialValue.PackageMaterial Material);

public sealed partial class PreparedRenderFrame
{
    /// <summary>逐个真实字簇的最终覆盖，未写入的字簇不在此表。</summary>
    public ImmutableDictionary<TextClusterTarget, PreparedClusterStyle> ClusterStyles { get; private init; }
        = ImmutableDictionary<TextClusterTarget, PreparedClusterStyle>.Empty;
    /// <summary>独立字簇显式写入的包材质及其最终归属。</summary>
    public ImmutableArray<PreparedClusterMaterialBinding> ClusterMaterials { get; private init; } = [];
    private ImmutableDictionary<BaseTokenTarget, ImmutableArray<PreparedClusterStyle>> StyledTokens { get; init; }
        = ImmutableDictionary<BaseTokenTarget, ImmutableArray<PreparedClusterStyle>>.Empty;

    /// <summary>按原装载与所属源词元索引，用于绘制分区，无写入时返回空集。</summary>
    public ImmutableArray<PreparedClusterStyle> GetClusterStyles(BaseTokenTarget token)
        => StyledTokens.TryGetValue(token, out var values) ? values : [];

    // 只允许宿主通过已计费和校验的写入建立。先确定字族与 Base 的完整外观，再合成叶节点。
    internal PreparedRenderFrame WithClusterStyles(Dictionary<TextClusterTarget, StyleUpdate> styles,
        Dictionary<(TextClusterTarget, MaterialSlot), PreparedMaterialOwner> owners)
    {
        var geometry = FinalGeometry.SelectMany(static token => token.Clusters)
            .DistinctBy(static item => item.Target).ToDictionary(static item => item.Target);
        var resolved = ImmutableDictionary.CreateBuilder<TextClusterTarget, PreparedClusterStyle>();
        var materials = ImmutableArray.CreateBuilder<PreparedClusterMaterialBinding>();
        foreach (var (target, update) in styles)
        {
            var leaf = new TextTarget.Cluster(target);
            TokenFamilyTarget family = new(target.TokenId, target.BindingId);
            if (!geometry.TryGetValue(target, out var cluster) || cluster.Typography is null ||
                !LoadedSourceStyles.TryGetValue(family, out var source))
                throw PartitionError("InvalidPreparedClusterTarget", "字簇外观需要真实整形单元。", leaf);
            Independent(cluster.Geometry, leaf);
            var parent = target.RubyId is null && BaseAppearances.TryGetValue(new(target.TokenId, target.BindingId), out var basic)
                ? basic : GetEffectiveTokenAppearance(family);
            try
            {
                var appearance = update.Apply(parent);
                var drawing = StaticStyleProjection.DrawingAppearance(source, appearance, SourceMaterials);
                resolved.Add(target, new(target, update, appearance, drawing));
                foreach (var slot in update.MaterialEdits.OfType<MaterialEdit.ReplaceMaterial>().Select(edit => edit.Slot).Distinct())
                {
                    if (appearance.Material(slot) is not MaterialValue.PackageMaterial material) continue;
                    if (!owners.TryGetValue((target, slot), out var owner) || !owner.IsValid)
                        throw PartitionError("InvalidPreparedClusterMaterial", "字簇材质需要有效脚本来源。", leaf);
                    materials.Add(new(owner, target, PreparedMaterialSlots.From(slot), material));
                }
            }
            catch (EffectOutputException error) { throw PartitionError(error.Code, error.Message, leaf); }
            catch (PreparedFrameException error) { throw PartitionError(error.Code, error.Message, error.TextTarget ?? leaf); }
        }
        return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget)
        {
            ClusterStyles = resolved.ToImmutable(), ClusterMaterials = materials.ToImmutable(),
            StyledTokens = resolved.Values.GroupBy(style => new BaseTokenTarget(style.Target.TokenId, style.Target.BindingId))
                .ToImmutableDictionary(group => group.Key, group => group.OrderBy(style => style.Target.UnitIndex).ToImmutableArray()),
        };
    }
}
