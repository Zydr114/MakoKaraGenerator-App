namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>从工程文件或目录读取的基本信息和格式兼容性。</summary>
/// <param name="Exists">工程路径是否存在。</param>
/// <param name="StorageKind">存储形式，取值为 archive、directory 或 unknown。</param>
/// <param name="Name">工程名称。</param>
/// <param name="ProjectSchemaVersion">工程记录的格式版本。</param>
/// <param name="LyricsSchemaVersion">歌词记录的格式版本。</param>
/// <param name="ApplicationVersion">保存工程时使用的程序版本。</param>
/// <param name="SavedAtUtc">工程中记录的保存时间。</param>
/// <param name="RequiredProjectSchemaVersion">当前程序支持的工程格式版本。</param>
/// <param name="RequiredLyricsSchemaVersion">当前程序支持的歌词格式版本。</param>
/// <param name="Compatibility">格式兼容性，取值为 compatible、tooOld、tooNew、missingVersion 或 invalidFormat。</param>
/// <param name="Message">显示给用户的兼容性说明。</param>
public sealed record ProjectContainerPeekDto(bool Exists, string StorageKind, string? Name,
    int? ProjectSchemaVersion, int? LyricsSchemaVersion, string? ApplicationVersion, DateTimeOffset? SavedAtUtc,
    int RequiredProjectSchemaVersion, int RequiredLyricsSchemaVersion, string Compatibility, string Message);

/// <summary>最近打开或保存过的工程。</summary>
/// <param name="EntryId">最近工程条目的稳定标识。</param>
/// <param name="Name">上次打开或保存时的工程名称。</param>
/// <param name="DisplayPath">显示给用户的工程文件或目录路径。</param>
/// <param name="LastOpenedAtUtc">上次打开或保存工程的时间。</param>
/// <param name="Peek">工程当前的基本信息和格式兼容性。</param>
public sealed record RecentProjectEntryDto(string EntryId, string Name, string DisplayPath, DateTimeOffset LastOpenedAtUtc,
    ProjectContainerPeekDto Peek);

/// <summary>最近工程列表和当前程序支持的格式版本。</summary>
/// <param name="RequiredProjectSchemaVersion">当前程序支持的工程格式版本。</param>
/// <param name="RequiredLyricsSchemaVersion">当前程序支持的歌词格式版本。</param>
/// <param name="CurrentApplicationVersion">当前程序版本。</param>
/// <param name="Entries">按最近打开或保存的时间倒序排列的工程。</param>
/// <param name="ProtocolVersion">后端协议版本。</param>
public sealed record RecentProjectsResponse(int RequiredProjectSchemaVersion, int RequiredLyricsSchemaVersion,
    string CurrentApplicationVersion, RecentProjectEntryDto[] Entries, string ProtocolVersion = BackendProtocol.Version);

/// <summary>为最近工程申请路径句柄。</summary>
/// <param name="Access">访问模式，取值为 read 或 readWrite。</param>
/// <param name="Metadata">可选的请求回执信息。</param>
public sealed record RecentProjectOpenGrantRequest(string Access = "readWrite", RequestMetadataDto? Metadata = null);

/// <summary>工程路径句柄和该路径当前的工程信息。</summary>
/// <param name="HandleId">用于打开或保存工程的句柄。</param>
/// <param name="CanWrite">此句柄是否允许保存工程。</param>
/// <param name="DisplayPath">显示给用户的工程文件或目录路径。</param>
/// <param name="Peek">工程当前的基本信息和格式兼容性。</param>
/// <param name="ProtocolVersion">后端协议版本。</param>
public sealed record ProjectPathGrantResponse(string HandleId, bool CanWrite, string DisplayPath, ProjectContainerPeekDto Peek,
    string ProtocolVersion = BackendProtocol.Version);
