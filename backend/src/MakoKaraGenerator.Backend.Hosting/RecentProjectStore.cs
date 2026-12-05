using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Hosting;

internal sealed class RecentProjectStore
{
    private const int MaxEntries = 20;
    private sealed record Entry(string Path, string Name, DateTimeOffset LastOpenedAtUtc);
    private readonly object _gate = new();
    private readonly string _file;
    private Entry[] _entries = [];

    internal RecentProjectStore(string stateRoot)
    {
        _file = Path.Combine(stateRoot, "recent-projects.json");
        try
        {
            if (!File.Exists(_file)) return;
            if (new FileInfo(_file).LinkTarget is not null) throw new IOException("最近工程列表不能是链接。");
            _entries = (JsonSerializer.Deserialize<Entry[]>(File.ReadAllBytes(_file)) ?? [])
                .Where(entry => entry is not null && Path.IsPathFullyQualified(entry.Path))
                .Select(entry => entry with { Path = ProjectDirectoryHandles.NormalizePath(entry.Path) })
                .OrderByDescending(entry => entry.LastOpenedAtUtc)
                .DistinctBy(entry => entry.Path, ProjectDirectoryHandles.PathComparer)
                .Take(MaxEntries).ToArray();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException or ArgumentException)
        {
            Trace.TraceWarning("无法读取最近工程列表：{0}", error.Message);
        }
    }

    internal void Record(string path, string name, DateTimeOffset now)
    {
        path = ProjectDirectoryHandles.NormalizePath(path);
        lock (_gate)
        {
            Write(_entries.Where(entry => !ProjectDirectoryHandles.PathComparer.Equals(entry.Path, path))
                .Prepend(new(path, name, now)).OrderByDescending(entry => entry.LastOpenedAtUtc)
                .Take(MaxEntries).ToArray());
        }
    }

    internal RecentProjectEntryDto[] List()
    {
        Entry[] entries;
        lock (_gate) entries = _entries;
        return [.. entries.Select(entry => new RecentProjectEntryDto(EntryId(entry.Path), entry.Name,
            entry.Path, entry.LastOpenedAtUtc, Peek(entry.Path)))];
    }

    internal string? TryGetPath(string entryId)
    {
        lock (_gate) return _entries.FirstOrDefault(entry => EntryId(entry.Path) == entryId)?.Path;
    }

    internal bool ContainsPath(string path)
    {
        lock (_gate) return _entries.Any(entry => ProjectDirectoryHandles.PathComparer.Equals(entry.Path, path));
    }

    internal void Remove(string entryId)
    {
        lock (_gate)
        {
            Entry[] remaining = [.. _entries.Where(entry => EntryId(entry.Path) != entryId)];
            if (remaining.Length != _entries.Length) Write(remaining);
        }
    }

    internal void Clear()
    {
        lock (_gate)
            if (_entries.Length != 0) Write([]);
    }

    internal static ProjectContainerPeekDto Peek(string path)
    {
        try
        {
            ProjectDirectoryHandles.EnsurePathHasNoLinks(path);
            if (Directory.Exists(path))
            {
                ProjectDirectoryHandles.EnsurePathHasNoLinks(Path.Combine(path, ProjectManifest.ManifestFileName));
                ProjectDirectoryHandles.EnsurePathHasNoLinks(Path.Combine(path, ProjectJson.ProjectFileName));
            }
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            return new(Path.Exists(path), "unknown", null, null, null, null, null,
                Project.CurrentSchemaVersion, LyricsDocument.CurrentSchemaVersion, "invalidFormat",
                "无法读取工程路径，请检查访问权限和路径中的链接。");
        }

        ProjectContainerPeekResult peek = ProjectStore.Peek(path);
        return new(peek.Exists, peek.StorageKind switch
        {
            ProjectStorageKind.Archive => "archive",
            ProjectStorageKind.Directory => "directory",
            _ => "unknown",
        }, peek.Name, peek.ProjectSchemaVersion, peek.LyricsSchemaVersion, peek.ApplicationVersion, peek.SavedAtUtc,
            peek.RequiredProjectSchemaVersion, peek.RequiredLyricsSchemaVersion, peek.Compatibility switch
            {
                ProjectSchemaCompatibility.Compatible => "compatible",
                ProjectSchemaCompatibility.TooOld => "tooOld",
                ProjectSchemaCompatibility.TooNew => "tooNew",
                ProjectSchemaCompatibility.MissingVersion => "missingVersion",
                _ => "invalidFormat",
            }, peek.Message);
    }

    private static string EntryId(string path)
    {
        string key = OperatingSystem.IsWindows() ? path.ToUpperInvariant() : path;
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(key)).AsSpan(0, 8));
    }

    private void Write(Entry[] entries)
    {
        string temporary = _file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (FileStream output = new(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(output, entries);
                output.Flush(flushToDisk: true);
            }
            File.Move(temporary, _file, overwrite: true);
            _entries = entries;
        }
        finally { File.Delete(temporary); }
    }
}
