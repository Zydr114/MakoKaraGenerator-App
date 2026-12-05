using System.Text.Json;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Diagnostics;
using static MakoKaraGenerator.Core.Diagnostics.DiagnosticList;

namespace MakoKaraGenerator.Core.Persistence;

/// <summary>读取并解析同一份固定工程文件字节；不迁移或修改源文件。</summary>
internal static class ProjectJsonReader
{
    internal static byte[]? ReadBytes(string path, List<ProjectIssue> issues)
    {
        try { return File.ReadAllBytes(path); }
        catch (IOException exception)
        {
            Add(issues, DiagnosticCode.MalformedJson, IssueSeverity.Error,
                $"无法读取 {path}：{exception.Message}", path);
        }
        catch (UnauthorizedAccessException exception)
        {
            Add(issues, DiagnosticCode.MalformedJson, IssueSeverity.Error,
                $"没有权限读取 {path}：{exception.Message}", path);
        }
        return null;
    }

    /// <summary>
    /// 读取当前 schema 的文档。断代版本不从旧 schema 自动迁移。
    /// </summary>
    /// <typeparam name="T">DTO 类型。</typeparam>
    /// <param name="bytes">本次固定读取的文件字节。</param>
    /// <param name="path">文件路径。</param>
    /// <param name="targetVersion">该文件当前支持的 schema 版本。</param>
    /// <param name="issues">诊断收集器。</param>
    /// <param name="storedSchemaVersion">文件记录的格式版本。</param>
    /// <param name="storedApplicationVersion">文件记录的程序版本。</param>
    /// <returns>DTO；结构或版本层面失败时为 <see langword="null"/>（失败原因已进 <paramref name="issues"/>）。</returns>
    /// <remarks>两份文件各有 schema 版本；不兼容时只报告，不改写源文件。</remarks>
    internal static T? Deserialize<T>(
        byte[] bytes,
        string path,
        int targetVersion,
        List<ProjectIssue> issues,
        out int? storedSchemaVersion,
        out string? storedApplicationVersion)
        where T : class
    {
        storedSchemaVersion = null;
        storedApplicationVersion = null;
        string displayName = Path.GetFileName(path);
        string location = $"{displayName}.schemaVersion";

        try
        {
            if (JsonNode.Parse(JsonBytes(bytes).Span, nodeOptions: null, DocumentOptions()) is not JsonObject document)
            {
                Add(
                    issues,
                    DiagnosticCode.MalformedJson,
                    IssueSeverity.Error,
                    $"{displayName} 的顶层不是一个 JSON 对象。",
                    displayName);

                return null;
            }

            if (document["applicationVersion"] is JsonValue applicationVersion)
            {
                applicationVersion.TryGetValue(out storedApplicationVersion);
            }

            if (!document.TryGetPropertyValue("schemaVersion", out JsonNode? schemaVersion))
            {
                Add(issues, DiagnosticCode.UnsupportedSchemaVersion, IssueSeverity.Error,
                    $"文件没有标明格式版本，当前程序需要版本 {targetVersion}。", location);
                return null;
            }

            if (schemaVersion is not JsonValue value || !value.TryGetValue(out int version))
            {
                Add(issues, DiagnosticCode.UnsupportedSchemaVersion, IssueSeverity.Error,
                    "文件的格式版本必须是整数。", location);
                return null;
            }

            storedSchemaVersion = version;
            if (version != targetVersion)
            {
                string age = version < targetVersion ? "太旧" : "太新";
                Add(issues, DiagnosticCode.UnsupportedSchemaVersion, IssueSeverity.Error,
                    $"文件格式{age}（版本 {version}），当前程序只支持版本 {targetVersion}。", location);
                return null;
            }

            return document.Deserialize<T>(ProjectJson.Options);
        }
        catch (JsonException exception)
        {
            Add(
                issues,
                DiagnosticCode.MalformedJson,
                IssueSeverity.Error,
                $"{displayName} 不是合法的 JSON：{exception.Message}",
                displayName);

            return null;
        }
    }

    /// <summary>与 <see cref="ProjectJson.Options"/> 一致的手工编辑容忍度（注释与尾随逗号）。</summary>
    private static JsonDocumentOptions DocumentOptions() => new()
    {
        CommentHandling = JsonCommentHandling.Skip,
        AllowTrailingCommas = true,
    };

    // UTF-8 BOM 是编码标记，内容hash仍包含它；解析时沿用原ReadAllText的容忍度。
    private static ReadOnlyMemory<byte> JsonBytes(byte[] bytes) =>
        bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF
            ? bytes.AsMemory(3) : bytes;

}
