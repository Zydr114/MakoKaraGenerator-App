using System.IO.Compression;
using System.Text.Json;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Core.Tests.Persistence;

public sealed class ProjectArchiveStoreTests : IDisposable
{
    private readonly TemporaryDirectory _directory = new();
    private string ArchivePath => _directory.FilePath("song.mkgproj");
    private string UnpackPath => _directory.FilePath("unpacked");

    public void Dispose() => _directory.Dispose();

    [Fact]
    public void 单文件保存包含清单和版本注释并能恢复歌词与媒体()
    {
        string audioPath = _directory.FilePath("原曲.wav");
        byte[] audio = new byte[4096];
        File.WriteAllBytes(audioPath, audio);
        var lyrics = LyricsDocument.Create([LyricLine.Create("line", "夜空中最亮的星", new(0, 1_000_000), TimingStatus.Edited)]);
        var source = Project.Create("星空", lyrics: lyrics, audioPath: audioPath);

        ProjectStore.SaveArchive(source, ArchivePath);
        File.Delete(audioPath);

        using (ZipArchive zip = ZipFile.OpenRead(ArchivePath))
        {
            Assert.Equal(ProjectManifest.ManifestFileName, zip.Entries[0].FullName);
            Assert.Equal(zip.Entries.Skip(1).Select(entry => entry.FullName).Order(StringComparer.Ordinal),
                zip.Entries.Skip(1).Select(entry => entry.FullName));
            Assert.Equal($"MakoKaraGenerator Project | projectSchema=36 | lyricsSchema=21 | app={ProductVersion.Current}", zip.Comment);
            ZipArchiveEntry media = Assert.Single(zip.Entries, entry => entry.FullName.StartsWith("data/media/", StringComparison.Ordinal));
            Assert.Equal(audio.LongLength, media.Length);
            Assert.Equal(media.Length, media.CompressedLength);
            ZipArchiveEntry project = zip.GetEntry(ProjectJson.ProjectFileName)!;
            Assert.True(project.CompressedLength < project.Length);
        }

        var peek = ProjectStore.Peek(ArchivePath);
        Assert.Equal(ProjectSchemaCompatibility.Compatible, peek.Compatibility);
        Assert.Equal("星空", peek.Name);
        Assert.Equal(ProductVersion.Current, peek.ApplicationVersion);
        Assert.Equal(36, peek.ProjectSchemaVersion);
        Assert.Equal(21, peek.LyricsSchemaVersion);
        Assert.Equal(36, peek.RequiredProjectSchemaVersion);
        Assert.Equal(21, peek.RequiredLyricsSchemaVersion);
        Assert.Equal(TimeSpan.Zero, peek.SavedAtUtc!.Value.Offset);
        Assert.False(Directory.Exists(UnpackPath));

        Directory.CreateDirectory(UnpackPath);
        ProjectLoadResult result = ProjectStore.LoadArchive(ArchivePath, UnpackPath);
        Assert.True(result.Loaded, result.Report.ToSummary());
        File.Move(ArchivePath, _directory.FilePath("renamed.mkgproj"));
        Assert.Equal(source.Lyrics, result.Project!.Lyrics);
        Assert.Equal(audio, File.ReadAllBytes(result.Project.AudioPath!));
    }

    [Fact]
    public void 容器保存和打开按已有路径类型分派()
    {
        string folder = _directory.FilePath("directory.mkgproj");
        var project = Project.Create("初稿");
        var renamed = project with { Name = "改名" };

        ProjectStore.SaveContainer(project, ArchivePath);
        ProjectStore.SaveContainer(project, folder, ProjectStorageKind.Directory);
        ProjectStore.SaveContainer(renamed, ArchivePath, ProjectStorageKind.Directory);
        ProjectStore.SaveContainer(renamed, folder);

        Assert.True(File.Exists(ArchivePath));
        Assert.True(Directory.Exists(folder));
        Assert.True(File.Exists(Path.Combine(folder, ProjectManifest.ManifestFileName)));
        Assert.Equal(renamed, ProjectStore.LoadContainer(folder, UnpackPath).Project);
        Assert.False(Directory.Exists(UnpackPath));
        Assert.Equal(renamed, ProjectStore.LoadContainer(ArchivePath, UnpackPath).Project);
        Assert.True(ProjectStore.LoadContainer(_directory.FilePath("missing"), UnpackPath).Report.Contains(DiagnosticCode.MissingProjectFile));
    }

    [Fact]
    public void 保存拒绝错误的版本和目标目录且失败后保留原文件()
    {
        var project = Project.Create("原工程");
        ProjectStore.SaveArchive(project, ArchivePath);
        byte[] original = File.ReadAllBytes(ArchivePath);

        Assert.Throws<EffectPackageException>(() => ProjectStore.SaveArchive(project with { SchemaVersion = 35 }, ArchivePath));
        Assert.Throws<IOException>(() => ProjectStore.SaveArchive(project, _directory.Path));
        var unreadable = project with { AudioPath = _directory.FilePath("missing.wav") };
        Assert.ThrowsAny<IOException>(() => ProjectStore.SaveArchive(unreadable, ArchivePath));

        Assert.Equal(original, File.ReadAllBytes(ArchivePath));
        Assert.Equal(ArchivePath, Assert.Single(Directory.EnumerateFileSystemEntries(_directory.Path)));
    }

    [Theory]
    [InlineData(36, 21, ProjectSchemaCompatibility.Compatible)]
    [InlineData(35, 21, ProjectSchemaCompatibility.TooOld)]
    [InlineData(37, 21, ProjectSchemaCompatibility.TooNew)]
    [InlineData(36, 20, ProjectSchemaCompatibility.TooOld)]
    [InlineData(36, 22, ProjectSchemaCompatibility.TooNew)]
    [InlineData(null, 21, ProjectSchemaCompatibility.MissingVersion)]
    [InlineData(36, null, ProjectSchemaCompatibility.MissingVersion)]
    public void 清单提供目录和文件的版本信息(int? projectSchema, int? lyricsSchema, ProjectSchemaCompatibility compatibility)
    {
        string manifest = Manifest(projectSchema, lyricsSchema);
        _directory.WriteFile(ProjectManifest.ManifestFileName, manifest);
        _directory.WriteFile(ProjectJson.ProjectFileName, "invalid json");
        using (ZipArchive zip = ZipFile.Open(ArchivePath, ZipArchiveMode.Create))
        {
            WriteEntry(zip, ProjectManifest.ManifestFileName, manifest);
            WriteEntry(zip, ProjectJson.ProjectFileName, "invalid json");
            WriteEntry(zip, "data/media/不可解压", "").ExternalAttributes = unchecked((int)0xA0000000);
        }

        ProjectContainerPeekResult folder = ProjectStore.Peek(_directory.Path);
        var archive = ProjectStore.Peek(ArchivePath);
        Assert.Equal(ProjectStorageKind.Directory, folder.StorageKind);
        Assert.Equal(ProjectStorageKind.Archive, archive.StorageKind);
        Assert.Equal(folder, archive with { StorageKind = ProjectStorageKind.Directory });
        Assert.True(archive.Exists);
        Assert.Equal(compatibility, archive.Compatibility);
        Assert.Equal("星空", archive.Name);
        Assert.Equal(projectSchema, archive.ProjectSchemaVersion);
        Assert.Equal(lyricsSchema, archive.LyricsSchemaVersion);
        Assert.False(Directory.Exists(UnpackPath));
    }

    [Theory]
    [InlineData("36", ProjectSchemaCompatibility.Compatible)]
    [InlineData("35", ProjectSchemaCompatibility.TooOld)]
    [InlineData("37", ProjectSchemaCompatibility.TooNew)]
    [InlineData(null, ProjectSchemaCompatibility.MissingVersion)]
    [InlineData("\"36\"", ProjectSchemaCompatibility.InvalidFormat)]
    public void 没有清单时使用项目文件中的版本(string? schema, ProjectSchemaCompatibility compatibility)
    {
        string versionField = schema is null ? "" : $"\"schemaVersion\": {schema}, ";
        string header = $"{{{versionField}\"name\": \"旧目录\", \"applicationVersion\": \"0.1.0\"}}";
        _directory.WriteFile(ProjectJson.ProjectFileName, header);
        using (ZipArchive zip = ZipFile.Open(ArchivePath, ZipArchiveMode.Create))
            WriteEntry(zip, ProjectJson.ProjectFileName, header);

        var folder = ProjectStore.Peek(_directory.Path);
        var archive = ProjectStore.Peek(ArchivePath);
        Assert.Equal(folder, archive with { StorageKind = ProjectStorageKind.Directory });
        Assert.Equal(compatibility, archive.Compatibility);
        Assert.Null(archive.LyricsSchemaVersion);
        if (compatibility != ProjectSchemaCompatibility.InvalidFormat)
        {
            Assert.Equal("旧目录", archive.Name);
            Assert.Equal("0.1.0", archive.ApplicationVersion);
        }
    }

    [Fact]
    public void 预览区分损坏文件与不存在的路径()
    {
        var missing = ProjectStore.Peek(ArchivePath);
        Assert.False(missing.Exists);
        Assert.Equal(ProjectStorageKind.Unknown, missing.StorageKind);
        Assert.Equal(ProjectSchemaCompatibility.InvalidFormat, missing.Compatibility);

        File.WriteAllText(ArchivePath, "not a zip");
        var corrupt = ProjectStore.Peek(ArchivePath);
        Assert.True(corrupt.Exists);
        Assert.Equal(ProjectStorageKind.Archive, corrupt.StorageKind);
        Assert.Equal(ProjectSchemaCompatibility.InvalidFormat, corrupt.Compatibility);
        Assert.True(ProjectStore.LoadArchive(ArchivePath, UnpackPath).Report.Contains(DiagnosticCode.MalformedJson));
        Assert.False(Directory.Exists(UnpackPath));
    }

    [Theory]
    [InlineData("../evil", false)]
    [InlineData("/evil", false)]
    [InlineData("data\\evil", false)]
    [InlineData("data/C:evil", false)]
    [InlineData("data/CON.txt", false)]
    [InlineData("data/link", true)]
    public void 解包拒绝越界路径和符号链接(string name, bool symlink)
    {
        using (ZipArchive zip = ZipFile.Open(ArchivePath, ZipArchiveMode.Create))
        {
            ZipArchiveEntry entry = WriteEntry(zip, name, "evil");
            if (symlink) entry.ExternalAttributes = unchecked((int)0xA0000000);
        }

        ProjectLoadResult result = ProjectStore.LoadArchive(ArchivePath, UnpackPath);

        Assert.True(result.Report.Contains(DiagnosticCode.MalformedJson));
        Assert.False(File.Exists(_directory.FilePath("evil")));
        Assert.False(Directory.Exists(UnpackPath));
        Assert.Equal(ArchivePath, Assert.Single(Directory.EnumerateFileSystemEntries(_directory.Path)));
    }

    [Theory]
    [InlineData(35, 21, 36, 35)]
    [InlineData(36, 22, 36, 36)]
    [InlineData(36, 21, 35, 35)]
    public void 版本不符时在解包前返回错误(int manifestSchema, int lyricsSchema, int projectSchema, int storedSchema)
    {
        using (ZipArchive zip = ZipFile.Open(ArchivePath, ZipArchiveMode.Create))
        {
            WriteEntry(zip, "data/media/损坏媒体", "").ExternalAttributes = unchecked((int)0xA0000000);
            WriteEntry(zip, ProjectManifest.ManifestFileName, Manifest(manifestSchema, lyricsSchema));
            WriteEntry(zip, ProjectJson.ProjectFileName, $"{{\"schemaVersion\": {projectSchema}}}");
        }

        ProjectLoadResult result = ProjectStore.LoadArchive(ArchivePath, UnpackPath);

        Assert.False(result.Loaded);
        Assert.Equal(DiagnosticCode.UnsupportedSchemaVersion, Assert.Single(result.Report.Issues).Code);
        Assert.Equal(storedSchema, result.StoredSchemaVersion);
        Assert.Equal("0.1.0", result.StoredApplicationVersion);
        Assert.False(Directory.Exists(UnpackPath));
    }

    [Fact]
    public void 解包限制媒体总大小且保留非空目标目录()
    {
        using (ZipArchive zip = ZipFile.Open(ArchivePath, ZipArchiveMode.Create))
        {
            WriteEntry(zip, "data/media/a.wav", "123");
            WriteEntry(zip, "data/media/b.wav", "456");
        }

        ProjectLoadResult oversized = ProjectStore.LoadArchive(ArchivePath, UnpackPath, new() { MaximumMediaBytes = 5 });
        Assert.Contains("媒体超过", Assert.Single(oversized.Report.Issues).Message, StringComparison.Ordinal);
        Assert.False(Directory.Exists(UnpackPath));

        Directory.CreateDirectory(UnpackPath);
        string existing = Path.Combine(UnpackPath, "keep");
        File.WriteAllText(existing, "原有文件");
        ProjectLoadResult occupied = ProjectStore.LoadArchive(ArchivePath, UnpackPath);
        Assert.Contains("空目录", Assert.Single(occupied.Report.Issues).Message, StringComparison.Ordinal);
        Assert.Equal("原有文件", File.ReadAllText(existing));
    }

    private static string Manifest(int? projectSchema, int? lyricsSchema) => JsonSerializer.Serialize(new
    {
        format = "makokara-project",
        containerVersion = 1,
        projectSchemaVersion = projectSchema,
        lyricsSchemaVersion = lyricsSchema,
        applicationVersion = "0.1.0",
        name = "星空",
        savedAtUtc = "2026-12-06T00:00:00Z",
    });

    private static ZipArchiveEntry WriteEntry(ZipArchive zip, string name, string content)
    {
        ZipArchiveEntry entry = zip.CreateEntry(name);
        using StreamWriter writer = new(entry.Open());
        writer.Write(content);
        return entry;
    }
}
