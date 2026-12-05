using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Application.Tests;

public sealed class ProjectArchiveWorkspaceTests
{
    [Fact]
    public void 单文件工程的写租约冲突且关闭工作区后释放()
    {
        using TemporaryDirectory directory = new();
        string path = directory.FilePath("song.mkgproj");
        ProjectStore.SaveArchive(Project.Create("原工程"), path);

        using (ProjectWorkspace workspace = ProjectWorkspace.CreateNew("待打开"))
        {
            workspace.EnableWriteLeaseOwnership();
            Assert.True(workspace.Open(path).Loaded);
            Assert.Throws<ProjectWriteLeaseConflictException>(() => ProjectWriteLease.Acquire(path));
        }

        using ProjectWriteLease lease = ProjectWriteLease.Acquire(path);
    }

    [Fact]
    public void 单文件工程打开编辑后仍保存为归档且关闭时清理解包目录()
    {
        using TemporaryDirectory directory = new();
        string path = directory.FilePath("song.mkgproj");
        string source = directory.FilePath("source.wav");
        byte[] audio = [1, 2, 3, 4];
        File.WriteAllBytes(source, audio);
        ProjectStore.SaveArchive(Project.Create("原工程", audioPath: source), path);
        File.Delete(source);

        string temporaryDirectory;
        using (ProjectWorkspace workspace = ProjectWorkspace.CreateNew("待打开"))
        {
            ProjectLoadResult opened = workspace.Open(path);
            Assert.True(opened.Loaded, opened.Report.ToSummary());
            Assert.Equal(ProjectStorageKind.Archive, workspace.StorageKind);
            Assert.Equal("原工程", workspace.Project.Name);
            string unpackedAudio = Assert.IsType<string>(workspace.Project.AudioPath);
            Assert.Equal(audio, File.ReadAllBytes(unpackedAudio));
            // 由解包后的 project/data/media 下的音频定位本工作区的临时目录。
            temporaryDirectory = Directory.GetParent(unpackedAudio)!.Parent!.Parent!.Parent!.FullName;

            workspace.Replace(workspace.Project with { Name = "改过的工程" });
            workspace.Save();

            Assert.False(workspace.IsDirty);
            Assert.Equal(ProjectStorageKind.Archive, workspace.StorageKind);
            Assert.True(File.Exists(path));
        }

        Assert.False(Directory.Exists(temporaryDirectory));
        using ProjectWorkspace reopened = ProjectWorkspace.CreateNew("待重开");
        Assert.True(reopened.Open(path).Loaded);
        Assert.Equal("改过的工程", reopened.Project.Name);
        Assert.Equal(audio, File.ReadAllBytes(reopened.Project.AudioPath!));
    }

    [Fact]
    public void 旧目录工程打开编辑后仍保存为目录()
    {
        using TemporaryDirectory directory = new();
        string path = directory.FilePath("legacy.mkgproj");
        ProjectStore.Save(Project.Create("原工程"), path);
        File.Delete(Path.Combine(path, ProjectManifest.ManifestFileName));

        using ProjectWorkspace workspace = ProjectWorkspace.CreateNew("待打开");
        ProjectLoadResult opened = workspace.Open(path);
        Assert.True(opened.Loaded, opened.Report.ToSummary());
        Assert.Equal(ProjectStorageKind.Directory, workspace.StorageKind);
        Assert.Equal("原工程", workspace.Project.Name);

        workspace.Replace(workspace.Project with { Name = "改过的工程" });
        workspace.Save();

        Assert.Equal(ProjectStorageKind.Directory, workspace.StorageKind);
        Assert.True(Directory.Exists(path));
        Assert.Equal("改过的工程", ProjectStore.Load(path).Project?.Name);
    }

    [Fact]
    public void 自动保存仅在备份比单文件工程新时报告可恢复现场()
    {
        using TemporaryDirectory directory = new();
        string path = directory.FilePath("song.mkgproj");
        using ProjectWorkspace workspace = ProjectWorkspace.CreateNew("原工程");
        workspace.SaveAs(path);
        workspace.Replace(workspace.Project with { Name = "未保存的改动" });

        ProjectAutoSave autoSave = new(directory.FilePath("state"));
        string backup = Assert.IsType<string>(autoSave.Save(workspace, DateTimeOffset.UtcNow));
        DateTime backupTime = File.GetLastWriteTimeUtc(Path.Combine(backup, ProjectJson.ProjectFileName));
        File.SetLastWriteTimeUtc(path, backupTime.AddMinutes(-1));

        AutoSaveRecovery recovery = Assert.IsType<AutoSaveRecovery>(autoSave.FindRecovery());
        Assert.Equal(path, recovery.Session.ProjectDirectoryPath);
        Assert.Equal(backup, recovery.Session.BackupDirectoryPath);
        Assert.Equal("未保存的改动", recovery.Project.Name);

        File.SetLastWriteTimeUtc(path, backupTime.AddMinutes(1));
        Assert.Null(autoSave.FindRecovery());
    }
}
