using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Application;

/// <summary>在内存中生成 SDK v2 包。目录写入、试样配置和上传由调用方负责。</summary>
public static partial class EffectPackageScaffold
{
    private static readonly JsonSerializerOptions ManifestOptions = new()
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    /// <summary>name 是生成导出 ID 和类型名的逻辑名称，不解析为本地路径。</summary>
    public static EffectPackageContents Create(string template, string name, string? packageId = null, string? displayName = null)
        => CreateSource(template, name, packageId, displayName).Contents;

    /// <summary>同时返回保留作者字段顺序的可编辑清单。包内的规范化清单用于传输和修订计算。</summary>
    public static (string ExportId, string Manifest, EffectPackageContents Contents) CreateSource(
        string template, string name, string? packageId = null, string? displayName = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(template);
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        template = template.ToLowerInvariant();
        string slug = ToKebabSlug(name);
        string typeName = ToPascalIdentifier(name);
        packageId ??= $"author.{slug}";
        displayName ??= name;

        Dictionary<string, string> files = template switch
        {
            "controller" => BuildControllerTemplate(packageId, slug, typeName, displayName),
            "visual" => BuildVisualTemplate(packageId, slug, typeName, displayName),
            "graph" => BuildGraphTemplate(packageId, slug, displayName),
            "material" => BuildMaterialTemplate(packageId, slug, displayName),
            "hybrid" => BuildHybridTemplate(packageId, slug, typeName, displayName),
            _ => throw new ArgumentException($"不支持的模板类型：{template}（支持 controller / visual / graph / material / hybrid）。", nameof(template)),
        };

        var manifest = JsonNode.Parse(files["manifest.json"])!.AsObject();
        files.Remove("manifest.json");
        var contents = files.ToDictionary(pair => pair.Key, pair => (ReadOnlyMemory<byte>)Encoding.UTF8.GetBytes(pair.Value),
            StringComparer.Ordinal);
        foreach (var file in manifest["files"]!.AsArray())
        {
            var path = file!["path"]!.GetValue<string>();
            file["sha256"] = Convert.ToHexStringLower(SHA256.HashData(contents[path].Span));
        }

        string text = manifest.ToJsonString(ManifestOptions) + "\n";
        var package = EffectPackageContents.Create(Encoding.UTF8.GetBytes(text), contents, EffectPackageProfiles.V2);
        return (slug, text, package);
    }

    private static string ToKebabSlug(string raw)
    {
        string spaced = Regex.Replace(raw, "([a-z0-9])([A-Z])", "$1-$2");
        string cleaned = Regex.Replace(spaced.ToLowerInvariant(), "[^a-z0-9]+", "-").Trim('-');
        return string.IsNullOrEmpty(cleaned) ? "custom-effect" : cleaned;
    }

    private static string ToPascalIdentifier(string raw)
    {
        string[] parts = Regex.Split(raw, "[^A-Za-z0-9]+")
            .Where(p => p.Length > 0)
            .ToArray();
        if (parts.Length == 0) return "CustomEffect";
        StringBuilder sb = new();
        foreach (string part in parts)
        {
            sb.Append(char.ToUpperInvariant(part[0]));
            if (part.Length > 1) sb.Append(part[1..]);
        }
        string result = sb.ToString();
        if (!char.IsLetter(result[0])) result = "Effect" + result;
        return result;
    }
}
