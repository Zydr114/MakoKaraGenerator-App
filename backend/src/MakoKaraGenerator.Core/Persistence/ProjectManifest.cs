using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Core.Persistence;

/// <summary>工程在磁盘上的存储形态。</summary>
public enum ProjectStorageKind
{
    /// <summary>路径不存在或无法识别。</summary>
    Unknown,

    /// <summary>文件夹形态工程。</summary>
    Directory,

    /// <summary>单文件 ZIP 压缩包形态工程。</summary>
    Archive,
}

/// <summary>工程格式版本与当前程序的兼容性判定。</summary>
public enum ProjectSchemaCompatibility
{
    /// <summary>格式版本匹配，可以直接打开。</summary>
    Compatible,

    /// <summary>格式版本过旧。</summary>
    TooOld,

    /// <summary>格式版本过新，需要升级程序。</summary>
    TooNew,

    /// <summary>缺少格式版本标记。</summary>
    MissingVersion,

    /// <summary>路径不存在、文件损坏或不是合法工程。</summary>
    InvalidFormat,
}

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
internal sealed record ProjectManifestDto(
    string? Format,
    int ContainerVersion,
    int? ProjectSchemaVersion,
    int? LyricsSchemaVersion,
    string? ApplicationVersion,
    string? Name,
    DateTimeOffset? SavedAtUtc);

/// <summary>不解压大媒体即可读出的工程轻量元数据与兼容性结果。</summary>
/// <param name="Exists">目标路径是否存在。</param>
/// <param name="StorageKind">存储形态（压缩包、目录或未知）。</param>
/// <param name="Name">工程名称。</param>
/// <param name="ProjectSchemaVersion">工程格式版本号。</param>
/// <param name="LyricsSchemaVersion">歌词格式版本号。</param>
/// <param name="ApplicationVersion">保存该工程时的程序版本。</param>
/// <param name="SavedAtUtc">最后保存时间（UTC）。</param>
/// <param name="RequiredProjectSchemaVersion">当前程序要求的工程格式版本号。</param>
/// <param name="RequiredLyricsSchemaVersion">当前程序要求的歌词格式版本号。</param>
/// <param name="Compatibility">与当前程序的兼容性结论。</param>
/// <param name="Message">面向用户的中文说明。</param>
public sealed record ProjectContainerPeekResult(
    bool Exists,
    ProjectStorageKind StorageKind,
    string? Name,
    int? ProjectSchemaVersion,
    int? LyricsSchemaVersion,
    string? ApplicationVersion,
    DateTimeOffset? SavedAtUtc,
    int RequiredProjectSchemaVersion,
    int RequiredLyricsSchemaVersion,
    ProjectSchemaCompatibility Compatibility,
    string Message);

/// <summary>工程容器清单常量与版本注释格式化辅助。</summary>
public static class ProjectManifest
{
    /// <summary>清单文件名（固定位于 ZIP 首位）。</summary>
    public const string ManifestFileName = "manifest.json";

    /// <summary>清单格式标识。</summary>
    public const string FormatId = "makokara-project";

    /// <summary>当前容器清单版本号。</summary>
    public const int CurrentContainerVersion = 1;

    /// <summary>生成写入 ZIP 注释头的显式版本标注。</summary>
    public static string FormatArchiveComment(int projectSchema, int lyricsSchema, string appVersion) =>
        FormattableString.Invariant($"MakoKaraGenerator Project | projectSchema={projectSchema} | lyricsSchema={lyricsSchema} | app={appVersion}");
}
