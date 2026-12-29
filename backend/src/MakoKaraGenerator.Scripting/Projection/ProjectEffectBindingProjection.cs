using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Execution;

namespace MakoKaraGenerator.Scripting.Projection;

/// <summary>持久工程绑定到宿主与工作区共用的只读 SDK 身份投影。</summary>
public static class ProjectEffectBindingProjection
{
    /// <summary>保持六类绑定、集合顺序和节点后代策略；不扩大输出权限。</summary>
    public static EffectBinding ToBinding(ProjectEffectBinding value)
    {
        ArgumentNullException.ThrowIfNull(value);
        return value.Kind switch
        {
            ProjectEffectBindingKind.Project => new EffectBinding.Project(),
            ProjectEffectBindingKind.Branch => new EffectBinding.Branch(new(value.Id!)),
            ProjectEffectBindingKind.Lines => new EffectBinding.Lines([.. value.Ids.Select(id => new LineId(id))]),
            ProjectEffectBindingKind.Tokens => new EffectBinding.Tokens([.. value.Ids.Select(id => new TokenId(id))]),
            ProjectEffectBindingKind.Clips => new EffectBinding.Clips([.. value.Ids.Select(id => new ClipId(id))]),
            ProjectEffectBindingKind.Node => new EffectBinding.Node(new(value.Id!), value.IncludeDescendants),
            _ => throw new InvalidOperationException("绑定类型无效。"),
        };
    }

    // 编译阶段按真实导出校验写入类别。编译代次仍保留工程节点，只有会话持有固定的行集合。
    internal static EffectBinding ForExport(ProjectSnapshot? snapshot, EffectBinding binding, EffectExportDefinition export)
    {
        if (snapshot is null || binding is not EffectBinding.Node node
            || snapshot.LyricPresentation.FindNode(node.Id.Value)?.TextBlock is null)
            return binding;

        var rows = TextPresentationCatalog.For(snapshot).Rows.Where(row => row.Block.NodeId == node.Id.Value);
        return TextBlockStyleSupport.EffectBindingKind(export) switch
        {
            ProjectEffectBindingKind.Lines => new EffectBinding.Lines([.. rows.Select(row => new LineId(row.Line.Id))]),
            ProjectEffectBindingKind.Tokens => new EffectBinding.Tokens([.. rows.SelectMany(row => row.Line.Tokens)
                .Select(token => new TokenId(token.Id))]),
            ProjectEffectBindingKind.Node => binding,
            _ => throw new EffectPackageException("PackageBindingNotAllowed", "effects.instances", "此效果没有可用于文本块的绑定。"),
        };
    }

    // 编译结果可能跨编辑复用。每次按会话快照重新解析，字段为空或字幕关闭时不创建文字执行实例。
    internal static ImmutableArray<CompiledFrameEffect> ResolvePresentations(ProjectSnapshot snapshot, ImmutableArray<CompiledFrameEffect> definitions)
    {
        if (!definitions.Any(effect => effect.Binding is EffectBinding.Node)) return definitions;
        var active = ImmutableArray.CreateBuilder<CompiledFrameEffect>(definitions.Length);
        foreach (var effect in definitions)
        {
            if (effect.Binding is not EffectBinding.Node node || effect.PackageDeclaration is not { } export
                || snapshot.LyricPresentation.FindNode(node.Id.Value)?.TextBlock is null || !TextBlockStyleSupport.RequiresTextLines(export))
            {
                active.Add(effect);
                continue;
            }
            var binding = ForExport(snapshot, node, export);
            if (binding is EffectBinding.Lines { Ids.IsEmpty: true } or EffectBinding.Tokens { Ids.IsEmpty: true }
                || binding is EffectBinding.Node && !TextBlockStyleSupport.HasNonTextOutput(export)
                    && !TextPresentationCatalog.For(snapshot).Rows.Any(row => row.Block.NodeId == node.Id.Value))
                continue;
            active.Add(effect with { Binding = binding });
        }
        return active.DrainToImmutable();
    }
}
