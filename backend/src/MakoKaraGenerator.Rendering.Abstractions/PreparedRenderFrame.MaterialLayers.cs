using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering;

/// <summary>按实例及首次追加次序固定的一层临时材质。</summary>
public sealed record PreparedMaterialLayer
{
    /// <summary>保留脚本归属并在帧准备阶段校验普通材质。</summary>
    public PreparedMaterialLayer(PreparedMaterialOwner.Script owner, TextWrite.MaterialLayer write)
    {
        ArgumentNullException.ThrowIfNull(owner); ArgumentNullException.ThrowIfNull(write);
        Owner = owner; Write = write;
        Target = write.Target switch
        {
            TextTarget.Family family => new ImageEffectTarget.Token(family.Value),
            TextTarget.Base basic => new ImageEffectTarget.Token(new(basic.Value.TokenId, basic.Value.BindingId)),
            TextTarget.Mark mark => new ImageEffectTarget.Mark(mark.Value),
            _ => throw new PreparedFrameException("InvalidMaterialRegionTarget", "材质层只支持字族、基础字和标记。"),
        };
        if (write.Material is MaterialValue.PackageMaterial) return;
        var fill = StaticStyleProjection.Fill(write.Material);
        Appearance = fill.Gradient is { } gradient ? new EffectMaterialFallback.Gradient(gradient) : new EffectMaterialFallback.Solid(fill.Color);
    }

    /// <summary>真实作者及修订。</summary>
    public PreparedMaterialOwner.Script Owner { get; }
    /// <summary>该层最终内容。</summary>
    public TextWrite.MaterialLayer Write { get; }
    /// <summary>参与图合成的对象；基础字与字族在同一对象内按部件区分。</summary>
    public ImageEffectTarget Target { get; }
    /// <summary>已验证的纯色或渐变；包材质通过自己的程序执行。</summary>
    public EffectMaterialFallback? Appearance { get; }
}

public sealed partial class PreparedRenderFrame
{
    /// <summary>按工程实例及每实例追加顺序固定的临时材质层。</summary>
    public ImmutableArray<PreparedMaterialLayer> MaterialLayers { get; private init; } = [];

    /// <summary>安装一次完整的临时材质层序列。</summary>
    public PreparedRenderFrame WithMaterialLayers(ImmutableArray<PreparedMaterialLayer> layers)
    {
        if (layers.IsDefault) throw new PreparedFrameException("InvalidMaterialLayer", "材质层序列必须初始化。");
        if (layers.Length > GraphBindingBudget.MaximumMaterialLayers)
            throw new PreparedFrameException("GraphOutputBudgetExceeded",
                $"准备帧临时材质层数超限，本次申请 {layers.Length}，上限 {GraphBindingBudget.MaximumMaterialLayers}。");
        if (layers.IsEmpty && MaterialLayers.IsEmpty) return this;
        HashSet<(EffectInstanceId, int)> seen = [];
        foreach (var layer in layers)
        {
            if (layer is null || !layer.Owner.InstanceId.IsValid || string.IsNullOrWhiteSpace(layer.Owner.ArtifactHash)
                || !seen.Add((layer.Owner.InstanceId, layer.Write.Id)))
                throw new PreparedFrameException("InvalidMaterialLayer", "材质层必须有明确作者与实例内唯一序号。");
            bool exists = layer.Write.Target switch
            {
                TextTarget.Family family => HierarchyScene.TokenGeometries.Any(item => item.WithRuby == family.Value),
                TextTarget.Base basic => HierarchyScene.TokenGeometries.Any(item => item.BaseOnly == basic.Value),
                TextTarget.Mark mark => HierarchyScene.MarkGeometries.Any(item => item.Target == mark.Value),
                _ => false,
            };
            if (!exists) throw new PreparedFrameException("InvalidMaterialRegionTarget", "材质层目标不属于本帧。");
        }
        return new PreparedRenderFrame(this, OverlayBatches, DiagnosticSnapshot, VisualBudget) { MaterialLayers = layers };
    }
}
