using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Persistence;

namespace MakoKaraGenerator.Backend.Hosting;

internal sealed class ProjectSessionSaveStorage(string stateRoot) : IProjectSaveStorage
{
    // 会话同一时间只接受一次手工保存。旧目录句柄的新路径仍保存为目录。
    internal ProjectStorageKind PreferredKind { get; set; } = ProjectStorageKind.Archive;

    /// <summary>将工程保存为目标路径已有的形式，或为新路径使用指定形式。</summary>
    public IReadOnlyList<ProjectIssue> WriteProject(ProjectSaveSnapshot snapshot, string path)
    {
        ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
        List<ProjectIssue> issues = [];
        ProjectStore.SaveContainer(snapshot.Project, path, PreferredKind, issues);
        return issues;
    }

    /// <summary>为当前工程写入独立备份。</summary>
    public string WriteBackup(ProjectSaveSnapshot snapshot) => AutoSaveStore.Save(snapshot.Project,
        AutoSaveStore.ResolveRoot(Directory.Exists(snapshot.DirectoryPath) ? snapshot.DirectoryPath : null, stateRoot),
        snapshot.CapturedAtUtc);

    /// <summary>记录最新的可恢复备份。</summary>
    public void PublishRecovery(AutoSaveSession session) => AutoSaveSession.Write(stateRoot, session);

    /// <summary>清除当前保存协调器发布的恢复记录。</summary>
    public void ClearRecovery(AutoSaveSession expected)
    {
        if (AutoSaveSession.Read(stateRoot) == expected) AutoSaveSession.Clear(stateRoot);
    }
}
