using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using MakoKaraGenerator.MkfxCli.Cli;

namespace MakoKaraGenerator.MkfxCli.Runtime;

internal sealed record ResolvedTarget(
    string InputPath,
    string PackageDir,
    string? ScenarioPath,
    string DisplayName);

internal static class PackagePathResolver
{
    /// <summary>
    /// 兼容两种目录约定：
    /// 1) effect-name/{package/manifest.json, verify.json}（隔离包闭包与验收元数据）
    /// 2) direct-package-dir/manifest.json（直接传入展开包目录）
    /// </summary>
    internal static ResolvedTarget ResolvePackageDirectory(string inputPath, string? explicitScenario = null)
    {
        if (string.IsNullOrWhiteSpace(inputPath))
            throw new CliUsageException("请指定效果包目录路径。");

        string full = Path.GetFullPath(inputPath);
        if (!Directory.Exists(full))
            throw new CliUsageException($"找不到目录：{full}");

        string packageDir;
        string? autoScenario = null;
        string displayName = Path.GetFileName(full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));

        string nestedPackage = Path.Combine(full, "package");
        if (File.Exists(Path.Combine(nestedPackage, "manifest.json")))
        {
            packageDir = nestedPackage;
            string candidate = Path.Combine(full, "verify.json");
            if (File.Exists(candidate))
                autoScenario = candidate;
        }
        else if (File.Exists(Path.Combine(full, "manifest.json")))
        {
            packageDir = full;
            if (string.Equals(displayName, "package", StringComparison.OrdinalIgnoreCase))
            {
                string? parent = Path.GetDirectoryName(full);
                if (!string.IsNullOrWhiteSpace(parent))
                {
                    displayName = Path.GetFileName(parent.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
                    string candidate = Path.Combine(parent, "verify.json");
                    if (File.Exists(candidate))
                        autoScenario = candidate;
                }
            }
        }
        else
        {
            throw new CliUsageException($"目录中未找到 manifest.json 或 package/manifest.json：{full}");
        }

        string? scenarioPath = null;
        if (!string.IsNullOrWhiteSpace(explicitScenario))
        {
            scenarioPath = Path.GetFullPath(explicitScenario);
            if (!File.Exists(scenarioPath))
                throw new CliUsageException($"找不到指定的验收配置文件：{scenarioPath}");
        }
        else
        {
            scenarioPath = autoScenario;
        }

        return new ResolvedTarget(full, packageDir, scenarioPath, string.IsNullOrWhiteSpace(displayName) ? "package" : displayName);
    }
}

internal sealed record RefreshReport(
    string PackageDir,
    int TotalFiles,
    IReadOnlyList<string> UpdatedFiles,
    bool ManifestChanged,
    IReadOnlyList<string> Problems);

internal static class ManifestHelper
{
    private static readonly JsonSerializerOptions WriteOptions = new()
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    private static readonly UTF8Encoding Utf8NoBom = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    internal static RefreshReport Refresh(string packageDir, bool writeChanges)
    {
        List<string> problems = [];
        List<string> updated = [];
        string manifestPath = Path.Combine(packageDir, "manifest.json");
        if (!File.Exists(manifestPath))
        {
            problems.Add("找不到 manifest.json");
            return new(packageDir, 0, updated, false, problems);
        }

        byte[] originalBytes = File.ReadAllBytes(manifestPath);
        string rawText;
        try
        {
            rawText = Utf8NoBom.GetString(originalBytes);
            if (rawText.Length > 0 && rawText[0] == '\uFEFF')
                rawText = rawText[1..];
        }
        catch (DecoderFallbackException ex)
        {
            problems.Add("manifest.json 不是有效的 UTF-8：" + ex.Message);
            return new(packageDir, 0, updated, false, problems);
        }

        try
        {
            ValidateNoDuplicateKeys(rawText);
        }
        catch (Exception ex)
        {
            problems.Add(ex.Message);
            return new(packageDir, 0, updated, false, problems);
        }

        JsonObject root;
        try
        {
            root = JsonNode.Parse(rawText)?.AsObject()
                ?? throw new InvalidDataException("manifest.json 根节点必须为 JSON 对象。");
        }
        catch (Exception ex)
        {
            problems.Add("manifest.json 解析失败：" + ex.Message);
            return new(packageDir, 0, updated, false, problems);
        }

        if (root["files"] is not JsonArray filesArray)
        {
            problems.Add("manifest.json 缺少 files 数组。");
            return new(packageDir, 0, updated, false, problems);
        }

        HashSet<string> diskFiles = new(StringComparer.Ordinal);
        foreach (string entry in Directory.EnumerateFileSystemEntries(packageDir, "*", SearchOption.AllDirectories))
        {
            if ((File.GetAttributes(entry) & FileAttributes.ReparsePoint) != 0)
            {
                problems.Add($"包内禁止符号链接：{Path.GetRelativePath(packageDir, entry)}");
                continue;
            }
            if (File.Exists(entry))
            {
                string rel = Path.GetRelativePath(packageDir, entry).Replace('\\', '/');
                if (rel != "manifest.json")
                    diskFiles.Add(rel);
            }
        }

        HashSet<string> declared = new(StringComparer.Ordinal);
        foreach (JsonNode? item in filesArray)
        {
            if (item is not JsonObject obj || obj["path"]?.GetValue<string>() is not { } path)
            {
                problems.Add("files 中存在缺少 path 的条目。");
                continue;
            }
            if (!declared.Add(path))
                problems.Add($"files 中存在重复路径：{path}");
        }

        foreach (string missing in declared.Except(diskFiles).Order(StringComparer.Ordinal))
            problems.Add($"清单已声明但磁盘缺失：{missing}");
        foreach (string extra in diskFiles.Except(declared).Order(StringComparer.Ordinal))
            problems.Add($"磁盘存在但清单未声明：{extra}");

        if (problems.Count > 0)
            return new(packageDir, declared.Count, updated, false, problems);

        foreach (JsonNode? item in filesArray)
        {
            JsonObject obj = item!.AsObject();
            string path = obj["path"]!.GetValue<string>();
            string fullPath = Path.Combine(packageDir, path.Replace('/', Path.DirectorySeparatorChar));
            string digest = Convert.ToHexStringLower(SHA256.HashData(File.ReadAllBytes(fullPath)));
            string? previous = obj["sha256"]?.GetValue<string>();
            if (!string.Equals(previous, digest, StringComparison.Ordinal))
            {
                obj["sha256"] = digest;
                updated.Add(path);
            }
        }

        string formatted = root.ToJsonString(WriteOptions) + "\n";
        byte[] formattedBytes = Utf8NoBom.GetBytes(formatted);
        bool changed = !originalBytes.AsSpan().SequenceEqual(formattedBytes);
        if (writeChanges && changed)
            File.WriteAllBytes(manifestPath, formattedBytes);

        return new(packageDir, declared.Count, updated, changed, problems);
    }

    internal static void ValidateNoDuplicateKeys(string jsonText)
    {
        byte[] utf8 = Utf8NoBom.GetBytes(jsonText);
        var reader = new Utf8JsonReader(utf8, new JsonReaderOptions { CommentHandling = JsonCommentHandling.Disallow, AllowTrailingCommas = false });
        Stack<HashSet<string>?> scopes = new();
        while (reader.Read())
        {
            switch (reader.TokenType)
            {
                case JsonTokenType.StartObject:
                    scopes.Push(new HashSet<string>(StringComparer.Ordinal));
                    break;
                case JsonTokenType.EndObject:
                    scopes.Pop();
                    break;
                case JsonTokenType.StartArray:
                    scopes.Push(null);
                    break;
                case JsonTokenType.EndArray:
                    scopes.Pop();
                    break;
                case JsonTokenType.PropertyName:
                    string key = reader.GetString()!;
                    if (scopes.Count > 0 && scopes.Peek() is { } set && !set.Add(key))
                        throw new InvalidDataException($"manifest.json 存在重复键：{key}");
                    break;
            }
        }
    }
}
