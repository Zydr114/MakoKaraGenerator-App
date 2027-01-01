using System.Collections.Frozen;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace MakoKaraGenerator.MkfxCli.Runtime;

/// <summary>最低 API 与写入权限独立。新类型的全部成员属于该修订，既有类型按新增成员区分。</summary>
internal static class SdkApiRevision
{
    // 对照 App 的 sdk-v2-public-surface.additions.txt。该批次没有为既有成员增加同名重载。
    internal static readonly FrozenSet<string> R1 = new[]
    {
        "GeometryFollow", "GlyphAnchor", "GlyphColorMode", "GlyphStrokeCap", "SweepRegion",
        "ITokenTypographyEffect", "FontHandle", "BeatClock", "ClusterTypography", "GlyphFace", "GlyphLayer",
        "GlyphSet", "GlyphSetEntry", "GlyphShape", "SectionMap<T>", "TextWrite.FontFamily", "TextWrite.Glyph",
        "TypographyContext", "TypographyOutput", "GlyphStroke", "SingingEnvelope", "GlyphSetLayer", "LineAnimationWindow",
        "ResourceCatalog.GetFont", "ResourceCatalog.GetGlyphSet", "TextGeometryIndex.GetClusterText",
        "TextOutput.SetClusterFill", "TextOutput.SetClusterStrokes", "TextOutput.SetFont", "TextOutput.SetFontFamily",
        "TextOutput.SetGlyphFace", "TextOutput.SetGlyphShape",
        "VisualOutput.DrawAttachedAtlasSprite", "VisualOutput.DrawAttachedMesh2D", "VisualOutput.DrawAttachedPath",
        "VisualOutput.DrawAttachedSprite", "VisualOutput.DrawAttachedVector",
        "VisualOutput.DrawSweptAtlasSprite", "VisualOutput.DrawSweptMesh2D", "VisualOutput.DrawSweptPath",
        "VisualOutput.DrawSweptSprite", "VisualOutput.DrawSweptVector",
        "CapabilityNames.Api210R1", "CapabilityNames.ClusterFont", "CapabilityNames.ClusterGlyph",
        "CapabilityNames.ClusterGlyphLayers", "CapabilityNames.ClusterStyle", "CapabilityNames.FontHandle",
        "CapabilityNames.GlyphSet", "CapabilityNames.SweepMask", "CapabilityNames.TokenTypography",
        "CapabilityNames.TypographyRead", "CapabilityNames.VisualsAttachment",
        "SweepField.ProjectTo", "SweepField.RegionCoverage", "TextFrame.GetTypography",
        "VisualFrame.TryGetDrawnOutline", "VisualFrame.Sweep",
    }.ToFrozenSet(StringComparer.Ordinal);

    private static readonly FrozenSet<string> Candidates = R1.Select(name =>
        name[(name.LastIndexOf('.') + 1)..].Split('<')[0]).ToFrozenSet(StringComparer.Ordinal);

    internal static string? Requirement(string owner, string member) =>
        R1.Contains(owner) || R1.Contains(owner + "." + member) ? CapabilityNames.Api210R1 : null;

    // 即使编译产物命中缓存，顶层 requires 也可能已经变化。检查固定源码还可覆盖被内联的常量和 nameof。
    internal static ScriptCompileDiagnostic? FindMissingRequirement(IEnumerable<ScriptSource> sources, CancellationToken token)
    {
        var parse = new CSharpParseOptions(LanguageVersion.CSharp14);
        var trees = sources.Select(s => CSharpSyntaxTree.ParseText(s.Text, parse, s.Path, cancellationToken: token)).ToArray();
        CSharpCompilation? compilation = null;
        foreach (var tree in trees)
        {
            SemanticModel? model = null;
            foreach (var name in tree.GetRoot(token).DescendantNodes().OfType<SimpleNameSyntax>())
            {
                token.ThrowIfCancellationRequested();
                if (!Candidates.Contains(name.Identifier.ValueText)) continue;
                // 老包通常没有候选标识符，无需再做语义绑定。只解析 SDK 引用，包内同名类型和成员不计。
                compilation ??= SdkApiIndex.References.AddSyntaxTrees(trees);
                model ??= compilation.GetSemanticModel(tree);
                var info = model.GetSymbolInfo(name, token);
                // nameof 引用整个方法组，无选中的调用重载。
                var symbol = info.Symbol ?? (info.CandidateReason == CandidateReason.MemberGroup
                    ? info.CandidateSymbols.FirstOrDefault() : null);
                if (symbol is null || !SymbolEqualityComparer.Default.Equals(symbol.ContainingAssembly, SdkApiIndex.Sdk)) continue;
                var type = symbol as INamedTypeSymbol ?? symbol.ContainingType;
                if (type is null) continue;
                string owner = type.OriginalDefinition.ToDisplayString(SdkApiIndex.ShortType);
                if (Requirement(owner, symbol.Name) is not { } required) continue;
                var position = name.GetLocation().GetLineSpan().StartLinePosition;
                string api = symbol is INamedTypeSymbol ? owner : owner + "." + symbol.Name;
                return new("MKFX2101", $"使用了 {api}，请在 manifest.json 顶层 requires 中加入 \"{required}\"，以便旧宿主提前识别。该标记不授予写入权限。",
                    false, tree.FilePath, position.Line + 1, position.Character + 1);
            }
        }
        return null;
    }
}
