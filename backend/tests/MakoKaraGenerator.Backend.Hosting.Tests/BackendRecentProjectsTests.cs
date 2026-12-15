using System.IO.Compression;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class BackendRecentProjectsTests
{
    private const string ClientId = "client";

    [Fact]
    public async Task 桌面直授权可在允许根之外保存单文件工程并登记最近记录()
    {
        using Fixture fixture = new();
        string path = fixture.Directory.FilePath("selected.mkgproj");
        Assert.Empty(fixture.ReadRecent().Entries);

        JobResponse saved = await fixture.CreateAndSaveAsync(path);

        Assert.True(File.Exists(path));
        using ZipArchive zip = ZipFile.OpenRead(path);
        Assert.NotNull(zip.GetEntry(ProjectManifest.ManifestFileName));
        Assert.NotNull(zip.GetEntry(ProjectJson.ProjectFileName));
        Assert.Equal("archive", saved.Result!.StorageKind);
        Assert.Equal(path, saved.Result.DisplayPath);
        Assert.Equal(Project.CurrentSchemaVersion, saved.Result.SchemaVersion);

        RecentProjectsResponse recent = fixture.ReadRecent();
        Assert.Equal(Project.CurrentSchemaVersion, recent.RequiredProjectSchemaVersion);
        RecentProjectEntryDto entry = Assert.Single(recent.Entries);
        Assert.Equal("Recent project", entry.Name);
        Assert.Equal(path, entry.DisplayPath);
        Assert.Equal("archive", entry.Peek.StorageKind);
        Assert.Equal(Project.CurrentSchemaVersion, entry.Peek.ProjectSchemaVersion);
        Assert.Equal("compatible", entry.Peek.Compatibility);
    }

    [Theory]
    [InlineData("readWrite", false)]
    [InlineData("read", true)]
    public async Task 最近工程授权可重开归档并清理临时解包目录(string access, bool readOnly)
    {
        using Fixture fixture = new();
        string path = fixture.Directory.FilePath("reopen.mkgproj");
        JobResponse saved = await fixture.CreateAndSaveAsync(path);
        JobResponse closed = await fixture.WaitForJobAsync(fixture.Registry.StartCloseAsync(ClientId, saved.ProjectSessionId!,
            new("0", Metadata: fixture.Metadata())));
        Assert.Equal("succeeded", closed.State);
        RecentProjectEntryDto entry = Assert.Single(fixture.ReadRecent().Entries);

        BackendOperationResult<ProjectPathGrantResponse> granted = await fixture.Registry.CreateRecentProjectGrantAsync(
            ClientId, entry.EntryId, new(access, fixture.Metadata()));
        Assert.Null(granted.Error);
        ProjectPathGrantResponse grant = granted.Response!;
        Assert.Equal(!readOnly, grant.CanWrite);
        Assert.Equal(path, grant.DisplayPath);
        Assert.Equal("compatible", grant.Peek.Compatibility);
        JobResponse opened = await fixture.WaitForJobAsync(fixture.Registry.StartOpenAsync(ClientId,
            new(grant.HandleId, access, fixture.Metadata())));

        Assert.Equal("succeeded", opened.State);
        Assert.Equal(readOnly, opened.Result!.IsReadOnly);
        Assert.Equal("archive", opened.Result.StorageKind);
        Assert.Equal(path, opened.Result.DisplayPath);
        string sessionDirectory = Path.Combine(fixture.StateRoot, "sessions", opened.Result.ProjectSessionId);
        Assert.True(File.Exists(Path.Combine(sessionDirectory, "loaded-input", ProjectJson.ProjectFileName)));
        Assert.False(Path.Exists(Path.Combine(sessionDirectory, "unpacked")));
        Assert.Equal(entry.EntryId, Assert.Single(fixture.ReadRecent().Entries).EntryId);
    }

    [Fact]
    public async Task 桌面直授权打开旧目录后原位保存仍是目录()
    {
        using Fixture fixture = new();
        string path = fixture.CreateLegacyDirectory();
        ProjectPathGrantResponse grant = fixture.DirectGrant(path);
        JobResponse opened = await fixture.WaitForJobAsync(fixture.Registry.StartOpenAsync(ClientId,
            new(grant.HandleId, Metadata: fixture.Metadata())));
        Assert.Equal("succeeded", opened.State);
        Assert.Equal("directory", opened.Result!.StorageKind);

        RequestMetadataDto metadata = fixture.Metadata();
        string sessionId = opened.Result.ProjectSessionId;
        ProjectCommandExecutionResult renamed = await fixture.Registry.ExecuteCommandAsync(ClientId, sessionId,
            new("0", new RenameProjectCommandDto("Renamed directory"), metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc));
        Assert.True(renamed.Response!.Changed);
        JobResponse saved = await fixture.WaitForJobAsync(fixture.Registry.StartSaveAsync(ClientId, sessionId,
            new(renamed.Response.ProjectRevision, Metadata: fixture.Metadata())));

        Assert.Equal("succeeded", saved.State);
        Assert.Equal("directory", saved.Result!.StorageKind);
        Assert.Equal(path, saved.Result.DisplayPath);
        Assert.True(Directory.Exists(path));
        Assert.Equal("Renamed directory", ProjectStore.Load(path).Project!.Name);
    }

    [Theory]
    [InlineData(true, Project.CurrentSchemaVersion - 1, "tooOld", "太旧")]
    [InlineData(true, Project.CurrentSchemaVersion + 1, "tooNew", "太新")]
    [InlineData(false, Project.CurrentSchemaVersion - 1, "tooOld", "太旧")]
    [InlineData(false, Project.CurrentSchemaVersion + 1, "tooNew", "太新")]
    public async Task 最近记录实时读取格式版本且打开任务返回中文诊断(bool archive, int schemaVersion,
        string compatibility, string age)
    {
        using Fixture fixture = new();
        string path = archive ? fixture.Directory.FilePath("changed.mkgproj") : fixture.CreateLegacyDirectory();
        if (archive) ProjectStore.SaveArchive(ProjectWorkspace.CreateNew("Changed project").Project, path);
        ProjectPathGrantResponse grant = fixture.DirectGrant(path);
        JobResponse opened = await fixture.WaitForJobAsync(fixture.Registry.StartOpenAsync(ClientId,
            new(grant.HandleId, Metadata: fixture.Metadata())));
        Assert.Equal("succeeded", opened.State);
        JobResponse closed = await fixture.WaitForJobAsync(fixture.Registry.StartCloseAsync(ClientId, opened.ProjectSessionId!,
            new("0", Metadata: fixture.Metadata())));
        Assert.Equal("succeeded", closed.State);
        RecentProjectEntryDto original = Assert.Single(fixture.ReadRecent().Entries);
        Assert.Equal("compatible", original.Peek.Compatibility);

        if (archive)
        {
            using ZipArchive zip = ZipFile.Open(path, ZipArchiveMode.Update);
            using (Stream manifest = zip.GetEntry(ProjectManifest.ManifestFileName)!.Open())
                SetSchemaVersion(manifest, "projectSchemaVersion", schemaVersion);
            using (Stream project = zip.GetEntry(ProjectJson.ProjectFileName)!.Open())
                SetSchemaVersion(project, "schemaVersion", schemaVersion);
            // 解包会拒绝这个条目，因此版本诊断必须先于解包。
            zip.CreateEntry("data/media/unpack-sentinel").ExternalAttributes = unchecked((int)0xA0000000);
        }
        else
        {
            using FileStream project = File.Open(Path.Combine(path, ProjectJson.ProjectFileName), FileMode.Open);
            SetSchemaVersion(project, "schemaVersion", schemaVersion);
        }

        RecentProjectEntryDto changed = Assert.Single(fixture.ReadRecent().Entries);
        Assert.Equal(original.EntryId, changed.EntryId);
        Assert.Equal(schemaVersion, changed.Peek.ProjectSchemaVersion);
        Assert.Equal(compatibility, changed.Peek.Compatibility);
        Assert.Contains(age, changed.Peek.Message);
        Assert.Empty(Directory.EnumerateDirectories(fixture.StateRoot, "unpacked", SearchOption.AllDirectories));

        JobResponse rejected = await fixture.WaitForJobAsync(fixture.Registry.StartOpenAsync(ClientId,
            new(grant.HandleId, Metadata: fixture.Metadata())));
        Assert.Equal("failed", rejected.State);
        Assert.Equal(BackendErrorCode.ProjectLoadFailed, rejected.Error!.Code);
        BackendDiagnosticDto diagnostic = Assert.Single(rejected.Diagnostics!);
        Assert.Equal("UnsupportedSchemaVersion", diagnostic.Code);
        Assert.Equal(archive
            ? $"项目的格式版本是 {schemaVersion}，当前程序只支持版本 {Project.CurrentSchemaVersion}。"
            : $"文件格式{age}（版本 {schemaVersion}），当前程序只支持版本 {Project.CurrentSchemaVersion}。", diagnostic.Message);
        Assert.Equal(diagnostic.Message, rejected.Error.Message);
    }

    [Fact]
    public async Task 移除和清空最近工程记录在重启后仍生效()
    {
        using Fixture fixture = new();
        string firstPath = fixture.Directory.FilePath("first.mkgproj");
        string secondPath = fixture.Directory.FilePath("second.mkgproj");
        await fixture.CreateAndSaveAsync(firstPath);
        await fixture.CreateAndSaveAsync(secondPath);
        RecentProjectEntryDto[] entries = fixture.ReadRecent().Entries;
        Assert.Equal(2, entries.Length);
        RecentProjectEntryDto first = Assert.Single(entries, entry => entry.DisplayPath == firstPath);
        RecentProjectEntryDto second = Assert.Single(entries, entry => entry.DisplayPath == secondPath);

        Assert.Equal(second.EntryId, Assert.Single(fixture.Registry.RemoveRecentProject(ClientId, first.EntryId).Entries).EntryId);
        fixture.Restart();
        Assert.Equal(second.EntryId, Assert.Single(fixture.ReadRecent().Entries).EntryId);

        Assert.Empty(fixture.Registry.ClearRecentProjects(ClientId).Entries);
        fixture.Restart();
        Assert.Empty(fixture.ReadRecent().Entries);
        Assert.True(File.Exists(firstPath));
        Assert.True(File.Exists(secondPath));
    }

    private static void SetSchemaVersion(Stream stream, string property, int version)
    {
        JsonNode json = JsonNode.Parse(stream)!;
        json[property] = version;
        stream.Position = 0;
        stream.SetLength(0);
        using StreamWriter writer = new(stream, leaveOpen: true);
        writer.Write(json.ToJsonString());
    }

    private sealed class Fixture : IDisposable
    {
        internal TemporaryDirectory Directory { get; } = new();
        internal string StateRoot => Directory.FilePath("profile");
        internal ProjectSessionRegistry Registry { get; private set; }

        internal Fixture() => Registry = CreateRegistry();

        private ProjectSessionRegistry CreateRegistry()
        {
            string projects = Directory.FilePath("allowed-projects");
            System.IO.Directory.CreateDirectory(projects);
            ResourceStore resources = new(new() { ResourceRoot = Directory.FilePath("resources") });
            ProjectSessionRegistry registry = new(Guid.NewGuid().ToString("N"), resources, NewProjectPreparationService.CreateDefault());
            registry.ConfigurePersistence(new() { StateRoot = StateRoot, AllowedProjectRoots = new Dictionary<string, string> { ["projects"] = projects } });
            return registry;
        }

        internal RequestMetadataDto Metadata() => new(Guid.NewGuid().ToString("N"), Registry.HostInstanceId,
            DateTimeOffset.UtcNow.AddMinutes(1));

        internal RecentProjectsResponse ReadRecent() => Registry.ReadRecentProjects(ClientId);

        internal ProjectPathGrantResponse DirectGrant(string path)
        {
            BackendOperationResult<ProjectPathGrantResponse> granted = Registry.CreateDesktopProjectGrant(ClientId, path, "readWrite");
            Assert.Null(granted.Error);
            Assert.True(granted.Response!.CanWrite);
            return granted.Response;
        }

        internal string CreateLegacyDirectory()
        {
            string path = Directory.FilePath("legacy.mkgproj");
            ProjectStore.Save(ProjectWorkspace.CreateNew("Legacy project").Project, path);
            File.Delete(Path.Combine(path, ProjectManifest.ManifestFileName));
            return path;
        }

        internal async Task<JobResponse> CreateAndSaveAsync(string path)
        {
            ProjectSessionCreateResult created = await Registry.CreateAsync(ClientId, new("Recent project"));
            Assert.Null(created.Error);
            JobResponse saved = await WaitForJobAsync(Registry.StartSaveAsync(ClientId, created.Session!.ProjectSessionId,
                new("0", DirectGrant(path).HandleId, Metadata())));
            Assert.Equal("succeeded", saved.State);
            return saved;
        }

        internal async Task<JobResponse> WaitForJobAsync(Task<BackendOperationResult<JobResponse>> pending)
        {
            BackendOperationResult<JobResponse> accepted = await pending;
            Assert.Null(accepted.Error);
            string jobId = accepted.Response!.JobId;
            using CancellationTokenSource timeout = new(TimeSpan.FromSeconds(8));
            while (true)
            {
                JobResponse job = Registry.ReadJob(ClientId, jobId).Response!;
                if (job.State is "succeeded" or "failed" or "cancelled") return job;
                await Task.Delay(10, timeout.Token);
            }
        }

        internal void Restart()
        {
            Registry.Dispose();
            Registry = CreateRegistry();
        }

        public void Dispose()
        {
            Registry.Dispose();
            Directory.Dispose();
        }
    }
}
