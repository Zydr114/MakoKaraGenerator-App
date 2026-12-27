using System.Collections.Immutable;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering;

/// <summary>真实实例拥有的图请求；原生后端失败可保留作者输入代次。</summary>
/// <param name="InstanceId">固定效果实例。</param><param name="ArtifactHash">编译输入代次。</param>
/// <param name="Binding">已固定的图绑定。</param>
public sealed record PreparedImageEffectBinding(EffectInstanceId InstanceId, string ArtifactHash, ImageEffectBinding Binding)
{
    /// <summary>发出绑定的真实控制器来源，独立源码接缝为 null。</summary>
    public EffectPackageIdentity? PackageIdentity { get; init; }
}

public sealed partial class PreparedRenderFrame
{
    /// <summary>按工程实例顺序固定的图请求；同实例同目标按阶段区分。</summary>
    public ImmutableArray<PreparedImageEffectBinding> ImageEffects { get; private init; } = [];
    /// <summary>给固定文字帧附加真实目标图描述；不加载资源或求值作者代码。</summary>
    public PreparedRenderFrame WithImageEffects(ImmutableArray<PreparedImageEffectBinding> bindings)
    {
        if (bindings.IsDefault) throw new PreparedFrameException("InvalidPreparedImageEffect", "图绑定不能是 default。");
        if (bindings.IsEmpty && ImageEffects.IsEmpty) return this;
        HashSet<(EffectInstanceId, ImageEffectTarget, int)> seen = new(bindings.Length);
        HashSet<TokenFamilyTarget>? independentTokens = null;
        HashSet<LineTarget>? lineTargets = null;
        HashSet<TextMarkTarget>? markTargets = null;
        HashSet<GroupTarget>? sourceGroupTargets = null;
        foreach (var output in bindings)
        {
            if (output is null || !output.InstanceId.IsValid || string.IsNullOrWhiteSpace(output.ArtifactHash) || output.Binding is not { } binding
                || binding.Graph is null || binding.Parameters is null || binding.Uniforms is null || binding.Transforms is null || binding.Target is null
                || binding.Stage < 0 || !double.IsFinite(binding.Weight) || binding.Weight is < 0 or > 1
                || !seen.Add((output.InstanceId, binding.Target, binding.Stage)))
                throw new PreparedFrameException("InvalidPreparedImageEffect", "图绑定身份、参数或重复目标无效。");
            bool present = binding.Target switch
            {
                ImageEffectTarget.Token token => (independentTokens ??= [.. FinalGeometry.Where(static item => item.BaseGeometry.CanTransformIndependently).Select(static item => item.WithRuby)]).Contains(token.Target),
                ImageEffectTarget.Line line => (lineTargets ??= [.. FinalLineGeometry.Select(static item => item.Target)]).Contains(line.Target),
                ImageEffectTarget.Mark mark => (markTargets ??= [.. FinalMarkGeometry.Select(static item => item.Target)]).Contains(mark.Target),
                ImageEffectTarget.Group group => (sourceGroupTargets ??= BuildSourceGroups()).Contains(group.Target),
                _ => false,
            };
            if (!present) throw new PreparedFrameException("InvalidPreparedImageEffectTarget", "图绑定必须是本准备帧的真实装载，元素族须独立。");
        }
        // 先检查全部写入；零权重不触发捕获、分区、组隔离或图执行。
        if (bindings.Any(item => item.Binding.Weight == 0)) bindings = [.. bindings.Where(item => item.Binding.Weight != 0)];
        if (bindings.SequenceEqual(ImageEffects)) return this;
        return new(this, OverlayBatches, DiagnosticSnapshot, VisualBudget) { ImageEffects = bindings };

        HashSet<GroupTarget> BuildSourceGroups()
        {
            HashSet<string> sourceIds = new(StringComparer.Ordinal);
            foreach (var item in HierarchyScene.Elements)
                if (item.Kind == SceneElementKind.Group && item.SourceNodeId is null) sourceIds.Add(item.Id);
            HashSet<GroupTarget> result = [];
            foreach (var group in FinalGroupGeometry)
                if (sourceIds.Contains(group.Target.NodeId.Value)) result.Add(group.Target);
            return result;
        }
    }
}
