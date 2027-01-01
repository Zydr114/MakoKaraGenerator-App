using System.Collections.Frozen;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

namespace MakoKaraGenerator.Scripting.Compilation;

internal static partial class SdkApiRevision
{
    private static readonly FrozenSet<string> Candidates;

    static SdkApiRevision() => Candidates = R1.Select(name =>
        name[(name.LastIndexOf('.') + 1)..].Split('<')[0]).ToFrozenSet(StringComparer.Ordinal);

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
