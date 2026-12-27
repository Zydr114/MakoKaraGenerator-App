using System.Collections.Immutable;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace MakoKaraGenerator.Core.Effects;

/// <summary>在固定包源码上展开受限的内建 SkSL 模块和按需宿主输入。不会打开任何外部文件。</summary>
public static partial class MakoShaderPreprocessor
{
    private const int MaxBytes = 1024 * 1024;
    private const int MaxLines = 65536;
    private const int MaxIncludes = 32;
    private const int MaxReferences = 4096;
    internal const int MaximumSweepSegments = 16;

    [GeneratedRegex(@"^\s*#\s*include\s*<mako/([a-z]+)>\s*$", RegexOptions.NonBacktracking)]
    private static partial Regex Include();

    [GeneratedRegex(@"\bmako\s*\.\s*([A-Za-z_]\w*)\b|\b(sample(?:Coverage|Glyph(?:Distance|Gradient|Normal)))\b|\bmkg\w*\b|\bmain\b", RegexOptions.NonBacktracking)]
    private static partial Regex Tokens();

    /// <summary>保留作者声明，给固定的原生编译单元附加独立宿主绑定。未使用扩展时复用原程序。</summary>
    public static ShaderProgramDefinition Expand(ShaderProgramDefinition definition, IReadOnlyCollection<string> capabilities,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(definition);
        ArgumentNullException.ThrowIfNull(capabilities);
        cancellationToken.ThrowIfCancellationRequested();
        if (definition.Expansion is not null) return definition;
        bool glyph = capabilities.Contains("material.glyphSdf", StringComparer.Ordinal);
        if ((!glyph || !definition.Source.Contains("sample", StringComparison.Ordinal))
            && !definition.Source.Contains('#', StringComparison.Ordinal)
            && !definition.Source.Contains("mako", StringComparison.Ordinal)) return definition;
        string path = definition.SourcePath;
        var source = definition.Source;
        if (source.Length > MaxBytes || Encoding.UTF8.GetByteCount(source) > MaxBytes)
            throw Budget(path);
        var bodies = new List<(string Name, string Source)>();
        HashSet<string> included = new(StringComparer.Ordinal);
        var inputs = new AutomaticInputs();
        int includeCount = 0, referenceCount = 0, line = 0;
        bool block = false;
        int reservedLine = 0;
        var user = new StringBuilder();
        using var reader = new StringReader(source);
        while (reader.ReadLine() is { } raw)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (++line > MaxLines) throw Budget(path);
            string code = StripComments(raw, ref block);
            if (code.AsSpan().TrimStart().StartsWith("#", StringComparison.Ordinal))
            {
                Require(MakoShaderModules.Version);
                if (++includeCount > MaxIncludes) throw Budget(path);
                var match = Include().Match(code);
                string name = match.Groups[1].Value;
                if (!match.Success || MakoShaderModules.Source(name) is not { } body)
                    throw Error("PackageShaderIncludeInvalid", "只允许内建模块 #include <mako/模块名>。");
                // 固定叶模块没有第二级指令，因此无法递归引用。相同模块只展开一次。
                if (included.Add(name)) bodies.Add(("mako/" + name, body));
                user.Append('\n');
                continue;
            }
            user.Append(Tokens().Replace(code, match =>
            {
                if (match.Value == "main") return "mkgMain";
                if (match.Groups[2].Success)
                {
                    // 旧包可能自定义了同名函数，只有显式启用材料距离场时才替换。
                    if (!glyph) return match.Value;
                    if (++referenceCount > MaxReferences) throw Budget(path);
                    return inputs.Sampler(match.Value);
                }
                if (!match.Groups[1].Success)
                {
                    if (reservedLine == 0) reservedLine = line;
                    return match.Value;
                }
                if (++referenceCount > MaxReferences) throw Budget(path);
                string field = match.Groups[1].Value;
                if (field.StartsWith("sweep", StringComparison.Ordinal)) Require("sweep.ink");
                else if (field is "glyphDistance" or "glyphGradient" or "glyphNormal") Require("material.glyphSdf");
                else if (AutomaticInputs.LocalField(field))
                {
                    if (!capabilities.Contains("graph.space.local", StringComparer.Ordinal)
                        && !capabilities.Contains("material.localUV", StringComparer.Ordinal))
                        throw Error("PackageCapabilityMissing", "局部坐标需要 graph.space.local 或 material.localUV。");
                }
                else Require(MakoShaderModules.Version);
                return inputs.Use(field) is { } expression ? "(" + expression + ")"
                    : throw Error("PackageShaderInputUnknown", "未知的自动输入 mako." + field);
            })).Append('\n');
            if (user.Length > MaxBytes) throw Budget(path);
        }
        if (block) throw Error("PackageShaderCommentInvalid", "多行注释未关闭。");
        if (includeCount == 0 && referenceCount == 0) return definition;
        if (reservedLine > 0)
            throw new EffectPackageException("PackageShaderReservedName", path,
                FormattableString.Invariant($"{path}:{reservedLine}: mkg 前缀供内建模块与自动绑定使用。"));
        var expanded = new StringBuilder();
        var sections = ImmutableArray.CreateBuilder<ShaderSourceSection>();
        foreach (var (name, body) in bodies) Append(name, body);
        if (inputs.Fields.Count != 0) Append("mako/inputs", inputs.Preamble());
        Append(path, user.ToString());
        Append("mako/entry", "half4 main(float2 p) { " + (inputs.NeedsPosition ? "mkgCanvas=p; " : "") + "return mkgMain(p); }");
        string text = expanded.ToString();
        if (expanded.Length > MaxBytes || Encoding.UTF8.GetByteCount(text) > MaxBytes) throw Budget(path);
        return new(path, text, definition.Profile, definition.Uniforms, definition.Children)
        {
            Expansion = new([.. sections], [.. inputs.Fields], [.. inputs.Uniforms.Values], [.. inputs.Children.Values],
                inputs.Coverage.ToImmutableDictionary(StringComparer.Ordinal), inputs.NeedsLocal),
        };

        void Append(string name, string body)
        {
            int first = sections.Count == 0 ? 1 : sections[^1].LastLine + 1;
            string normalized = body.ReplaceLineEndings("\n").TrimEnd('\n');
            int last = first + normalized.AsSpan().Count('\n');
            if (last > MaxLines) throw Budget(path);
            sections.Add(new(name, first, last));
            expanded.Append(normalized).Append('\n');
        }
        void Require(string capability)
        {
            if (!capabilities.Contains(capability, StringComparer.Ordinal))
                throw Error("PackageCapabilityMissing", "缺少能力 " + capability + "。");
        }
        EffectPackageException Error(string code, string detail)
            => new(code, path, FormattableString.Invariant($"{path}:{line}: {detail}"));
    }

    private static EffectPackageException Budget(string path)
        => new("PackageShaderExpansionBudgetExceeded", path, "源码或展开结果超过 1 MiB、65536 行、32 次引用模块或 4096 次自动输入。");

    // SkSL 没有字符串字面量。按原长度抹掉注释，避免把两个标识符拼接起来。
    private static string StripComments(string line, ref bool block)
    {
        if (!block && !line.Contains('/', StringComparison.Ordinal)) return line;
        var chars = line.ToCharArray();
        for (int i = 0; i < chars.Length; ++i)
        {
            if (block)
            {
                if (chars[i] == '*' && i+1 < chars.Length && chars[i+1] == '/')
                { chars[i++] = ' '; block = false; }
                chars[i] = ' ';
            }
            else if (chars[i] == '/' && i+1 < chars.Length)
            {
                if (chars[i+1] == '/') return new(chars, 0, i);
                if (chars[i+1] == '*') { chars[i++] = ' '; chars[i] = ' '; block = true; }
            }
        }
        return new(chars);
    }
}

internal readonly record struct ShaderSourceSection(string Path, int FirstLine, int LastLine);
internal sealed partial record MakoShaderExpansion(ImmutableArray<ShaderSourceSection> Sections,
    ImmutableArray<string> Fields, ImmutableArray<ShaderUniformDeclaration> Uniforms, ImmutableArray<ShaderChildDeclaration> Children,
    ImmutableDictionary<string, GraphInputSource> Coverage, bool NeedsLocal)
{
    [GeneratedRegex(@"(?m)^(error|warning): (\d+):", RegexOptions.NonBacktracking)]
    private static partial Regex Diagnostic();

    internal string Map(string message) => Diagnostic().Replace(message, match =>
    {
        if (int.TryParse(match.Groups[2].Value, CultureInfo.InvariantCulture, out int line))
            foreach (var section in Sections)
                if (line >= section.FirstLine && line <= section.LastLine)
                    return FormattableString.Invariant($"{match.Groups[1].Value}: {section.Path}:{line-section.FirstLine+1}:");
        return match.Value;
    });
}
