using System.Xml.Linq;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;

namespace MakoKaraGenerator.Scripting.Compilation;

/// <summary>使用与 check --compile 相同的 SDK 元数据，始终以部署程序集为签名来源。</summary>
internal sealed partial class SdkApiIndex
{
    private static SymbolDisplayFormat TypeFormat(SymbolDisplayTypeQualificationStyle qualification) => new(
        typeQualificationStyle: qualification,
        propertyStyle: SymbolDisplayPropertyStyle.ShowReadWriteDescriptor,
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.UseSpecialTypes
            | SymbolDisplayMiscellaneousOptions.IncludeNullableReferenceTypeModifier
            | SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);

    internal static readonly SymbolDisplayFormat ShortType = TypeFormat(SymbolDisplayTypeQualificationStyle.NameAndContainingTypes);
    private static readonly SymbolDisplayFormat FullType = TypeFormat(SymbolDisplayTypeQualificationStyle.NameAndContainingTypesAndNamespaces);

    private static readonly SymbolDisplayFormat Signature = ShortType
        .WithMemberOptions(SymbolDisplayMemberOptions.IncludeType | SymbolDisplayMemberOptions.IncludeContainingType
            | SymbolDisplayMemberOptions.IncludeParameters | SymbolDisplayMemberOptions.IncludeAccessibility
            | SymbolDisplayMemberOptions.IncludeModifiers | SymbolDisplayMemberOptions.IncludeConstantValue
            | SymbolDisplayMemberOptions.IncludeRef)
        .WithParameterOptions(SymbolDisplayParameterOptions.IncludeModifiers | SymbolDisplayParameterOptions.IncludeName
            | SymbolDisplayParameterOptions.IncludeType | SymbolDisplayParameterOptions.IncludeDefaultValue)
        .WithGenericsOptions(SymbolDisplayGenericsOptions.IncludeTypeParameters | SymbolDisplayGenericsOptions.IncludeTypeConstraints);

    private readonly Dictionary<string, XElement> _comments;
    private readonly List<Entry> _entries = [];

    internal sealed record Entry(INamedTypeSymbol Owner, ISymbol Symbol, string TypeName, string Namespace)
    {
        internal bool IsType => Symbol is INamedTypeSymbol;
        internal string Name => Symbol is IMethodSymbol { MethodKind: MethodKind.Constructor } ? Owner.Name : Symbol.Name;
        internal string Path => IsType ? TypeName : $"{TypeName}.{Name}";
    }

    internal static CSharpCompilation CreateReferences(string directory)
    {
        var paths = ScriptReferenceIdentity.EnumeratePaths(directory);
        return CSharpCompilation.Create("MkfxApi", references: paths.Select(path => MetadataReference.CreateFromFile(path)),
            options: new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, nullableContextOptions: NullableContextOptions.Enable));
    }

    internal static IAssemblySymbol SdkAssembly(CSharpCompilation references) =>
        (IAssemblySymbol)references.GetAssemblyOrModuleSymbol(references.References.Last())!;

    internal SdkApiIndex(CSharpCompilation references)
    {
        // 速查表仅用于区分作者类型和同一 DLL 内的宿主类型，不解析其中的文本签名。
        using var reader = new StreamReader(Resource("api-index.md"));
        var published = reader.ReadToEnd().Split('\n').Where(line => line.StartsWith("#### ", StringComparison.Ordinal))
            .Select(line => line[5..].Trim().Trim('`')).ToHashSet(StringComparer.Ordinal);
        using var xml = Resource("sdk.xml");
        _comments = XDocument.Load(xml).Descendants("member").ToDictionary(x => (string)x.Attribute("name")!);

        foreach (var type in PublicTypes(SdkAssembly(references).GlobalNamespace))
        {
            string typeName = type.ToDisplayString(ShortType);
            string ns = type.ContainingNamespace.ToDisplayString();
            // 与 SDK 公开面快照相同，V2 命名空间中所有公开类型均属于作者接口。
            // 兼容增量可由部署程序集直接发现，旧命名空间继续排除宿主专用类型。
            if (ns != "MakoKaraGenerator.Scripting.V2" && !published.Contains(typeName) && !Supplementary(type)) continue;
            _entries.Add(new(type, type, typeName, ns));
            foreach (var member in type.GetMembers().Where(IsAuthorMember))
                _entries.Add(new(type, member, typeName, ns));
        }
    }

    private static Stream Resource(string name) => typeof(SdkApiIndex).Assembly.GetManifestResourceStream("MakoKara.SdkApi." + name)
        ?? throw new InvalidOperationException($"缺少 SDK 查询资源 {name}。");

    // 参考表 §20.10 的曲线、事件及订阅为合并段落，没有独立类型标题。
    private static bool Supplementary(INamedTypeSymbol type)
    {
        if ((type.ContainingType ?? type).Name is "Curves" or "SceneElementIdentity" or "LeadInEventTarget" or "SourceSubscription" or "FontHandle")
            return true;
        for (var parent = type.BaseType; parent != null; parent = parent.BaseType)
            if (parent.Name == "TimelineEvent") return true;
        return false;
    }

    private static IEnumerable<INamedTypeSymbol> PublicTypes(INamespaceOrTypeSymbol scope)
    {
        foreach (var member in scope.GetMembers())
        {
            if (member is INamedTypeSymbol { DeclaredAccessibility: Accessibility.Public } type)
                yield return type;
            else if (member is not INamespaceSymbol) continue;
            foreach (var child in PublicTypes((INamespaceOrTypeSymbol)member)) yield return child;
        }
    }

    private static bool IsAuthorMember(ISymbol member) =>
        member.DeclaredAccessibility == Accessibility.Public && !member.IsImplicitlyDeclared && member switch
        {
            IPropertySymbol => true,
            IFieldSymbol => member.Name != "value__",
            IMethodSymbol method => method.MethodKind is MethodKind.Constructor or MethodKind.Conversion
                or MethodKind.Ordinary or MethodKind.UserDefinedOperator
                && method.Name is not ("Equals" or "GetHashCode" or "ToString" or "Deconstruct"
                    or "op_Equality" or "op_Inequality" or "<Clone>$"),
            _ => false,
        };

    internal (string Match, Entry[] Results) Search(string query, bool exact)
    {
        const StringComparison comparison = StringComparison.OrdinalIgnoreCase;
        var hits = _entries.Where(entry =>
            entry.Path.Equals(query, comparison) || $"{entry.Namespace}.{entry.Path}".Equals(query, comparison)
            || entry.Name.Equals(query, comparison)
            || (entry.Symbol is IFieldSymbol { ConstantValue: string value } && value.Equals(query, comparison))).ToArray();
        var types = hits.Where(x => x.IsType).Select(x => x.Owner).ToHashSet(SymbolEqualityComparer.Default);
        if (types.Count > 0)
        {
            // 展开直接成员和嵌套类型，避免类型查询只得到一条类型声明。
            hits = [.. hits.Union(_entries.Where(x => types.Contains(x.Symbol.ContainingType)))];
        }
        string match = "exact";
        if (hits.Length == 0 && !exact)
        {
            hits = [.. _entries.Where(x => x.Path.Contains(query, comparison)
                || x.Symbol is IFieldSymbol { ConstantValue: string value } && value.Contains(query, comparison))];
            match = "substring";
        }
        return (hits.Length == 0 ? "none" : match, [.. hits.OrderBy(x => x.Path, StringComparer.Ordinal)
            .ThenBy(x => x.Symbol.ToDisplayString(Signature), StringComparer.Ordinal)]);
    }

    internal sealed record Parameter(string Name, string Type, string FullType, string Signature, string? DefaultValue);
    internal sealed record Description(string Kind, string Name, string DeclaringType, string Namespace, string Signature,
        string? ReturnType, Parameter[]? Parameters, string? Summary, string? Remarks, string? ApiRequirement, ApiContract? Contract);

    internal Description Describe(Entry entry)
    {
        var symbol = entry.Symbol;
        XElement? docs = symbol.GetDocumentationCommentId() is { } id ? _comments.GetValueOrDefault(id) : null;
        var (kind, resultType, parameters) = symbol switch
        {
            IMethodSymbol m when m.MethodKind == MethodKind.Constructor => ("constructor", null, Parameters(m.Parameters)),
            IMethodSymbol m => ("method", m.ReturnType, Parameters(m.Parameters)),
            IPropertySymbol p => ("property", p.Type, p.IsIndexer ? Parameters(p.Parameters) : null),
            IFieldSymbol f => ("field", f.Type, null),
            _ => ("type", null, null),
        };
        string signature = entry.IsType
            ? symbol.ToDisplayString(Signature.WithKindOptions(SymbolDisplayKindOptions.IncludeTypeKeyword))
            : symbol.ToDisplayString(Signature);
        return new(kind, entry.Name, entry.TypeName, entry.Namespace, signature, resultType?.ToDisplayString(ShortType),
            parameters, Comment(docs?.Element("summary")), Comment(docs?.Element("remarks")),
            SdkApiRevision.Requirement(entry.TypeName, entry.Name), ApiContracts.Lookup(entry.TypeName, entry.Name, signature));
    }

    private static Parameter[] Parameters(IEnumerable<IParameterSymbol> parameters) =>
        [.. parameters.Select(p =>
        {
            string display = p.ToDisplayString(Signature);
            int separator = display.IndexOf(" = ", StringComparison.Ordinal);
            return new Parameter(p.Name, p.Type.ToDisplayString(ShortType), p.Type.ToDisplayString(FullType), display,
                separator < 0 ? null : display[(separator + 3)..]);
        })];

    private static string? Comment(XElement? node)
    {
        if (node == null) return null;
        // MCP 并发查询共用同一索引。只改注释副本，不能改写共享 XML。
        node = new XElement(node);
        foreach (var reference in node.Descendants().Where(e => e.IsEmpty).ToList())
        {
            string? value = (string?)reference.Attribute("cref") ?? (string?)reference.Attribute("name")
                ?? (string?)reference.Attribute("langword");
            // XML 文档中的方法引用还带有完整形参列表，取最后一个点前需先去掉参数。
            if (value != null) reference.ReplaceWith(value.Split('(')[0].Split('.').Last().Split('`')[0]);
        }
        return string.Join(" ", node.Value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
    }
}
