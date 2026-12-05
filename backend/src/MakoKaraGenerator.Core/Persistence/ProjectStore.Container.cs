using System.Buffers;
using System.IO.Compression;
using System.Text.Json;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Core.Persistence;

public static partial class ProjectStore
{
    private const int MaximumArchiveEntries = 10_000;
    private const long MaximumNonMediaBytes = 64L * 1024 * 1024;

    private static readonly SearchValues<char> InvalidArchiveChars = SearchValues.Create("\\:*?\"<>|");

    private static readonly HashSet<string> StoredExtensions = new(StringComparer.OrdinalIgnoreCase)
    {
        ".mkfx", ".mp3", ".m4a", ".aac", ".ogg", ".opus", ".flac", ".png", ".jpg",
        ".jpeg", ".webp", ".mp4", ".mkv", ".webm", ".mov", ".zip",
    };

    /// <summary>将项目保存为一个 ZIP 文件。</summary>
    public static void SaveArchive(
        Project project, string archivePath, List<ProjectIssue>? issues = null, ProjectStoreLimits? limits = null)
    {
        ArgumentNullException.ThrowIfNull(project);
        ArgumentException.ThrowIfNullOrWhiteSpace(archivePath);
        RequireCurrentProjectSchema(project);
        archivePath = Path.TrimEndingDirectorySeparator(Path.GetFullPath(archivePath));
        if (Directory.Exists(archivePath))
            throw new IOException($"目标是目录，无法保存为项目文件：{archivePath}");

        string parent = Path.GetDirectoryName(archivePath)!;
        Directory.CreateDirectory(parent);
        string stage = Path.Combine(parent, $".mkgproj-{Guid.NewGuid():N}");
        string tempZip = stage + ProjectJson.TemporaryFileSuffix;
        limits ??= new();

        try
        {
            Save(project, stage, issues, limits);
            string[] files = Directory.EnumerateFiles(stage, "*", SearchOption.AllDirectories)
                .Select(file => Path.GetRelativePath(stage, file).Replace(Path.DirectorySeparatorChar, '/'))
                .Order(StringComparer.Ordinal)
                .ToArray();
            CheckArchiveEntryCount(files.Length);

            using (FileStream stream = new(tempZip, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                using (ZipArchive zip = new(stream, ZipArchiveMode.Create, leaveOpen: true))
                {
                    long mediaRemaining = limits.MaximumMediaBytes;
                    long nonMediaRemaining = MaximumNonMediaBytes;

                    AddEntry(ProjectManifest.ManifestFileName);
                    foreach (string file in files)
                    {
                        if (file != ProjectManifest.ManifestFileName) AddEntry(file);
                    }

                    zip.Comment = ProjectManifest.FormatArchiveComment(
                        project.SchemaVersion, project.Lyrics.SchemaVersion, ProductVersion.Current);

                    void AddEntry(string name)
                    {
                        if (name.Split('/').Any(InvalidArchivePathSegment))
                            throw new InvalidDataException($"项目压缩包里的路径无效：{name}");
                        string file = Path.Combine(stage, name);
                        CheckArchiveSize(name, new FileInfo(file).Length, ref mediaRemaining, ref nonMediaRemaining);
                        CompressionLevel compression = IsMediaEntry(name) || StoredExtensions.Contains(Path.GetExtension(name))
                            ? CompressionLevel.NoCompression
                            : CompressionLevel.Optimal;
                        zip.CreateEntryFromFile(file, name, compression);
                    }
                }

                stream.Flush(flushToDisk: true);
            }

            MoveOverwrite(tempZip, archivePath);
        }
        finally
        {
            try { if (File.Exists(tempZip)) File.Delete(tempZip); }
            finally { if (Directory.Exists(stage)) Directory.Delete(stage, recursive: true); }
        }
    }

    /// <summary>保留现有路径的存储形式，新路径使用指定形式。</summary>
    public static void SaveContainer(
        Project project, string path, ProjectStorageKind preferredKind = ProjectStorageKind.Archive,
        List<ProjectIssue>? issues = null, ProjectStoreLimits? limits = null)
    {
        if (Directory.Exists(path) || (!File.Exists(path) && preferredKind == ProjectStorageKind.Directory))
            Save(project, path, issues, limits);
        else
            SaveArchive(project, path, issues, limits);
    }

    /// <summary>按路径打开项目目录或 ZIP 文件。</summary>
    public static ProjectLoadResult LoadContainer(string path, string unpackDirectory, ProjectStoreLimits? limits = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(path);
        if (Directory.Exists(path)) return Load(path, limits);
        if (File.Exists(path)) return LoadArchive(path, unpackDirectory, limits);
        return ContainerFailure(DiagnosticCode.MissingProjectFile, "找不到项目文件。", path);
    }

    /// <summary>打开 ZIP 项目。解包目录必须为空或尚未创建。</summary>
    public static ProjectLoadResult LoadArchive(string archivePath, string unpackDirectory, ProjectStoreLimits? limits = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(archivePath);
        ArgumentException.ThrowIfNullOrWhiteSpace(unpackDirectory);
        limits ??= new();
        if (!limits.IsValid) throw new ArgumentException("读写限额必须大于零。", nameof(limits));

        try
        {
            using ZipArchive zip = ZipFile.OpenRead(archivePath);
            CheckArchiveEntryCount(zip.Entries.Count);

            using JsonDocument? manifestJson = ReadArchiveJson(zip, ProjectManifest.ManifestFileName);
            if (manifestJson is not null)
            {
                ProjectManifestDto manifest = ReadManifest(manifestJson);
                if (manifest.ProjectSchemaVersion != Project.CurrentSchemaVersion)
                    return ContainerFailure(DiagnosticCode.UnsupportedSchemaVersion,
                        SchemaMessage("项目", manifest.ProjectSchemaVersion, Project.CurrentSchemaVersion),
                        ProjectManifest.ManifestFileName, manifest.ProjectSchemaVersion, manifest.ApplicationVersion);
                if (manifest.LyricsSchemaVersion != LyricsDocument.CurrentSchemaVersion)
                    return ContainerFailure(DiagnosticCode.UnsupportedSchemaVersion,
                        SchemaMessage("歌词", manifest.LyricsSchemaVersion, LyricsDocument.CurrentSchemaVersion),
                        ProjectManifest.ManifestFileName, manifest.ProjectSchemaVersion, manifest.ApplicationVersion);

                using JsonDocument? header = ReadArchiveJson(zip, ProjectJson.ProjectFileName);
                if (header is null)
                    return ContainerFailure(DiagnosticCode.MissingProjectFile, "压缩包里找不到 project.json。", archivePath);

                int? projectSchema = ReadHeaderValue<int?>(header, "schemaVersion");
                if (projectSchema != manifest.ProjectSchemaVersion)
                    return ContainerFailure(DiagnosticCode.UnsupportedSchemaVersion,
                        "project.json 的格式版本与项目清单里的版本不一致。",
                        ProjectJson.ProjectFileName, projectSchema, manifest.ApplicationVersion);
            }

            UnpackArchive(zip, unpackDirectory, limits);
        }
        catch (FileNotFoundException error) when (!File.Exists(archivePath))
        {
            return ContainerFailure(DiagnosticCode.MissingProjectFile, "找不到项目文件。", error.FileName);
        }
        catch (Exception error) when (ContainerReadError(error))
        {
            return ContainerFailure(DiagnosticCode.MalformedJson, $"无法读取或解压项目 ZIP 文件。{error.Message}", archivePath);
        }

        return Load(unpackDirectory, limits);
    }

    /// <summary>读取项目名称和版本信息。</summary>
    public static ProjectContainerPeekResult Peek(string path)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(path);
        ProjectStorageKind kind = Directory.Exists(path) ? ProjectStorageKind.Directory
            : File.Exists(path) ? ProjectStorageKind.Archive : ProjectStorageKind.Unknown;
        if (kind == ProjectStorageKind.Unknown)
            return Result(ProjectSchemaCompatibility.InvalidFormat, "找不到项目文件。");

        try
        {
            using ZipArchive? zip = kind == ProjectStorageKind.Archive ? ZipFile.OpenRead(path) : null;
            if (zip is not null) CheckArchiveEntryCount(zip.Entries.Count);

            using JsonDocument? manifestJson = ReadJson(ProjectManifest.ManifestFileName);
            if (manifestJson is not null)
            {
                ProjectManifestDto manifest = ReadManifest(manifestJson);
                return Result(CompatibilityOf(manifest.ProjectSchemaVersion, manifest.LyricsSchemaVersion, hasManifest: true),
                    name: manifest.Name, projectSchema: manifest.ProjectSchemaVersion, lyricsSchema: manifest.LyricsSchemaVersion,
                    application: manifest.ApplicationVersion, savedAt: manifest.SavedAtUtc);
            }

            using JsonDocument? header = ReadJson(ProjectJson.ProjectFileName);
            if (header is null)
                return Result(ProjectSchemaCompatibility.InvalidFormat, "找不到 manifest.json 或 project.json。");

            int? schema = ReadHeaderValue<int?>(header, "schemaVersion");
            return Result(CompatibilityOf(schema, null, hasManifest: false),
                name: ReadHeaderValue<string>(header, "name"), projectSchema: schema,
                application: ReadHeaderValue<string>(header, "applicationVersion"));

            JsonDocument? ReadJson(string fileName) => zip is null
                ? ReadDirectoryJson(Path.Combine(path, fileName))
                : ReadArchiveJson(zip, fileName);
        }
        catch (Exception error) when (ContainerReadError(error))
        {
            return Result(ProjectSchemaCompatibility.InvalidFormat, "无法读取项目的格式信息。");
        }

        ProjectContainerPeekResult Result(ProjectSchemaCompatibility compatibility, string? message = null,
            string? name = null, int? projectSchema = null, int? lyricsSchema = null,
            string? application = null, DateTimeOffset? savedAt = null) =>
            new(kind != ProjectStorageKind.Unknown, kind, name, projectSchema, lyricsSchema, application, savedAt,
                Project.CurrentSchemaVersion, LyricsDocument.CurrentSchemaVersion, compatibility, message ?? (compatibility switch
                {
                    ProjectSchemaCompatibility.Compatible => "当前程序支持此项目的格式版本。",
                    ProjectSchemaCompatibility.TooOld => "项目的格式版本太旧，当前程序打不开。",
                    ProjectSchemaCompatibility.TooNew => "项目的格式版本太新，请更新程序后再打开。",
                    ProjectSchemaCompatibility.MissingVersion => "项目没有标明格式版本。",
                    _ => "无法识别项目格式。",
                }));
    }

    private static ProjectSchemaCompatibility CompatibilityOf(int? project, int? lyrics, bool hasManifest)
    {
        if (project is null || (hasManifest && lyrics is null)) return ProjectSchemaCompatibility.MissingVersion;
        if (project > Project.CurrentSchemaVersion || lyrics > LyricsDocument.CurrentSchemaVersion)
            return ProjectSchemaCompatibility.TooNew;
        if (project < Project.CurrentSchemaVersion || lyrics < LyricsDocument.CurrentSchemaVersion)
            return ProjectSchemaCompatibility.TooOld;
        return ProjectSchemaCompatibility.Compatible;
    }

    private static string SchemaMessage(string name, int? stored, int required) => stored is null
        ? $"{name}没有标明格式版本。"
        : $"{name}的格式版本是 {stored}，当前程序只支持版本 {required}。";

    private static ProjectManifestDto ReadManifest(JsonDocument document)
    {
        ProjectManifestDto? manifest = document.Deserialize<ProjectManifestDto>(ProjectJson.Options);
        if (manifest is not { Format: ProjectManifest.FormatId, ContainerVersion: ProjectManifest.CurrentContainerVersion })
            throw new InvalidDataException("无法识别项目清单的格式。");
        return manifest;
    }

    private static T? ReadHeaderValue<T>(JsonDocument document, string name)
    {
        if (document.RootElement.ValueKind != JsonValueKind.Object)
            throw new InvalidDataException("project.json 的内容必须是一个 JSON 对象。");
        return document.RootElement.TryGetProperty(name, out JsonElement value) ? value.Deserialize<T>() : default;
    }

    private static JsonDocument? ReadDirectoryJson(string path)
    {
        if (!File.Exists(path)) return null;

        using FileStream stream = File.OpenRead(path);
        return ReadContainerJson(stream, stream.Length);
    }

    private static JsonDocument? ReadArchiveJson(ZipArchive zip, string name)
    {
        ZipArchiveEntry? entry = zip.GetEntry(name);
        if (entry is null) return null;

        using Stream stream = entry.Open();
        return ReadContainerJson(stream, entry.Length);
    }

    private static JsonDocument ReadContainerJson(Stream stream, long length)
    {
        if (length is < 0 or > MaximumNonMediaBytes) throw new InvalidDataException("项目格式信息文件太大。");
        byte[] bytes = new byte[(int)length];
        stream.ReadExactly(bytes);
        if (stream.ReadByte() != -1) throw new InvalidDataException("项目格式信息文件的大小与记录不符。");

        int offset = bytes.AsSpan().StartsWith("\uFEFF"u8) ? 3 : 0;
        return JsonDocument.Parse(bytes.AsMemory(offset), new JsonDocumentOptions
        {
            AllowTrailingCommas = ProjectJson.Options.AllowTrailingCommas,
            CommentHandling = ProjectJson.Options.ReadCommentHandling,
        });
    }

    private static void UnpackArchive(ZipArchive zip, string directory, ProjectStoreLimits limits)
    {
        directory = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
        ContentAddressFileStore.EnsureNoLinks(directory);
        bool replaceEmptyDirectory = Directory.Exists(directory);
        if (replaceEmptyDirectory && Directory.EnumerateFileSystemEntries(directory).Any())
            throw new IOException("请选择一个空目录来解压项目。");

        string parent = Path.GetDirectoryName(directory) ?? throw new IOException("请选择一个空目录来解压项目。");
        string stage = Path.Combine(parent, $".mkgproj-{Guid.NewGuid():N}");
        Directory.CreateDirectory(stage);

        try
        {
            long mediaRemaining = limits.MaximumMediaBytes;
            long nonMediaRemaining = MaximumNonMediaBytes;
            byte[] buffer = new byte[81920];
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                string name = entry.FullName;
                if (((entry.ExternalAttributes >> 16) & 0xF000) == 0xA000)
                    throw new InvalidDataException($"项目压缩包里不能包含符号链接：{name}");

                bool isDirectory = name.EndsWith('/');
                string relative = isDirectory ? name[..^1] : name;
                if (relative.Split('/').Any(InvalidArchivePathSegment))
                    throw new InvalidDataException($"项目压缩包里的路径无效：{name}");

                CheckArchiveSize(name, entry.Length, ref mediaRemaining, ref nonMediaRemaining);
                string target = Path.Combine(stage, relative);
                if (isDirectory)
                {
                    if (entry.Length != 0) throw new InvalidDataException($"项目压缩包里的目录带有文件内容：{name}");
                    Directory.CreateDirectory(target);
                }
                else
                {
                    Directory.CreateDirectory(Path.GetDirectoryName(target)!);
                    using FileStream output = new(target, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                    CopyArchiveEntry(entry, output, buffer);
                }
            }

            if (replaceEmptyDirectory) Directory.Delete(directory);
            Directory.Move(stage, directory);
        }
        finally
        {
            if (Directory.Exists(stage)) Directory.Delete(stage, recursive: true);
        }
    }

    private static bool InvalidArchivePathSegment(string segment)
    {
        if (segment.Length == 0 || segment.EndsWith('.') || segment.EndsWith(' ')
            || segment.AsSpan().IndexOfAny(InvalidArchiveChars) >= 0 || segment.Any(char.IsControl))
            return true;

        string stem = segment.Split('.', 2)[0].TrimEnd(' ').ToUpperInvariant();
        return stem is "CON" or "PRN" or "AUX" or "NUL" or "CONIN$" or "CONOUT$"
            || (stem.Length == 4 && (stem.StartsWith("COM", StringComparison.Ordinal) || stem.StartsWith("LPT", StringComparison.Ordinal))
                && "123456789¹²³".Contains(stem[3]));
    }

    private static void CopyArchiveEntry(ZipArchiveEntry entry, Stream output, byte[] buffer)
    {
        using Stream input = entry.Open();
        long remaining = entry.Length;
        int count;
        while ((count = input.Read(buffer)) != 0)
        {
            if (count > remaining) throw new InvalidDataException($"文件解压后的大小与记录不符：{entry.FullName}");
            output.Write(buffer, 0, count);
            remaining -= count;
        }

        if (remaining != 0) throw new InvalidDataException($"文件解压后的大小与记录不符：{entry.FullName}");
    }

    private static void CheckArchiveEntryCount(int count)
    {
        if (count > MaximumArchiveEntries) throw new InvalidDataException("项目压缩包最多能包含 10000 个文件和目录。");
    }

    private static bool IsMediaEntry(string name) =>
        name.StartsWith(ProjectAssetCollector.AssetsDirectoryName + "/", StringComparison.OrdinalIgnoreCase);

    private static void CheckArchiveSize(string name, long length, ref long mediaRemaining, ref long nonMediaRemaining)
    {
        if (length < 0) throw new InvalidDataException($"文件大小无效：{name}");
        if (IsMediaEntry(name))
        {
            mediaRemaining -= length;
            if (mediaRemaining < 0) throw new InvalidDataException("项目压缩包里的媒体超过了大小上限。");
        }
        else
        {
            nonMediaRemaining -= length;
            if (nonMediaRemaining < 0) throw new InvalidDataException("项目压缩包里的非媒体文件合计超过了 64 MiB。");
        }
    }

    private static bool ContainerReadError(Exception error) =>
        error is IOException or UnauthorizedAccessException or InvalidDataException or JsonException or ArgumentException or NotSupportedException;

    private static ProjectLoadResult ContainerFailure(DiagnosticCode code, string message,
        string? location, int? schemaVersion = null, string? applicationVersion = null) =>
        new()
        {
            Report = new ValidationReport
            {
                Issues = [new ProjectIssue { Code = code, Severity = IssueSeverity.Error, Message = message, Location = location }],
            },
            StoredSchemaVersion = schemaVersion,
            StoredApplicationVersion = applicationVersion,
        };
}
