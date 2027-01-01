using MakoKaraGenerator.MkfxCli.Runtime;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace MakoKaraGenerator.Scripting.Compilation;

internal sealed partial class SdkApiIndex
{
    // 独立 CLI 在单文件模式下解包参考集，Server 则使用已部署的 script-refs。
    private static readonly Lazy<CSharpCompilation> ReferenceCompilation = new(() =>
        CreateReferences(EmbeddedResources.EnsureScriptRefsDirectory()));

    internal static CSharpCompilation References => ReferenceCompilation.Value;
    internal static IAssemblySymbol Sdk => SdkAssembly(References);

    internal SdkApiIndex() : this(References) { }
}
