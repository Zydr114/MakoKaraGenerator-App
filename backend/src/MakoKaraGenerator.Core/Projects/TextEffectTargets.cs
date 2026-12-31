using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Core.Projects;

/// <summary>确定节点内可以执行的效果绑定。输出声明只约束写入，不能决定可读取哪些文字。</summary>
public static class TextEffectTargets
{
    /// <summary>只选择导出实际支持的字幕内范围。工程保存节点身份，运行时才解析展示行或文字单元。</summary>
    public static ProjectEffectBindingKind? EffectBindingKind(EffectExportDefinition export)
    {
        var kinds = Bindings(export);
        if (!WritesText(export) && !HasNonTextOutput(export)) return null;
        // 旧控制器可能按 Binding.Node 识别所属组。节点本身已拥有直接字幕行，优先保持原来的绑定语义。
        if (kinds.Contains("node")) return ProjectEffectBindingKind.Node;
        if (export.Outputs.Any(output => output.Target == "group")) return null;
        if (kinds.Contains("lines")) return ProjectEffectBindingKind.Lines;
        if (kinds.Contains("tokens") && !export.Outputs.Any(output => output.Target == "line"))
            return ProjectEffectBindingKind.Tokens;
        return null;
    }

    /// <summary>组和画布输出即使没有可寻址文字也可执行，由脚本按可见性决定是否输出。</summary>
    public static bool HasNonTextOutput(EffectExportDefinition export)
        => export.Outputs.Any(output => output.Target == "group" || output.Kind == "Overlay");

    private static bool WritesText(EffectExportDefinition export)
        => export.Outputs.Any(output => output.Target is "line" or "tokenFamily" or "cluster"
            || output.Target == "baseToken" && (!output.DeclaresTokenTypography || CanStyleBaseToken(export)));

    // 静态排版只接受真实歌词。底字的逐帧写入按控制器获准的能力校验，可与排版共用同一个输出声明。
    private static bool CanStyleBaseToken(EffectExportDefinition export)
        => export is EffectControllerDefinition controller && controller.Capabilities.Any(static capability => capability is
            "token.opacity" or "style.fill" or "style.stroke" or "style.shadow" or "style.glow" or "style.glow.transient"
            or "style.shadow.transient" or "material.uniform" or "material.layer.transient");

    private static ImmutableArray<string> Bindings(EffectExportDefinition export) => export switch
    {
        EffectControllerDefinition controller => controller.BindingKinds,
        EffectGraphDefinition graph => graph.BindingKinds,
        _ => [],
    };
}
