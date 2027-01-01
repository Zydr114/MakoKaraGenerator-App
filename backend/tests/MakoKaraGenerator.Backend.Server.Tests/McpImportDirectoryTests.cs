using System.Runtime.InteropServices;
using System.Text;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class McpImportDirectoryTests
{
    [Fact]
    public void BoundFolderCanReadNewFilesAndTheSameNamesCanBeRebuilt()
    {
        using TemporaryDirectory root = new();
        var folder = McpImportDirectory.Bind(root.Path + Path.DirectorySeparatorChar);
        Directory.CreateDirectory(root.FilePath("dist"));
        string name = root.FilePath("dist/试样 01.mkfx");
        File.WriteAllBytes(name, [1, 2, 3]);
        using (var input = folder.OpenRead("dist/试样 01.mkfx"))
        {
            Assert.True(input.CanSeek);
            Assert.False(input.CanWrite);
            Assert.Equal(3, input.Length);
            input.Position = 1;
            Assert.Equal(2, input.ReadByte());
        }
        File.WriteAllBytes(name, [4, 5]);
        using var rebuilt = folder.OpenRead(@"dist\试样 01.mkfx");
        Assert.Equal(2, rebuilt.Length);
        Assert.Equal(4, rebuilt.ReadByte());
    }

    [Fact]
    public void RejectsUnboundPathsDirectoriesAndDeviceAliasesWithoutLeakingPaths()
    {
        using TemporaryDirectory root = new();
        var folder = McpImportDirectory.Bind(root.Path);
        Directory.CreateDirectory(root.FilePath("dist"));
        File.WriteAllText(root.FilePath("file.mkfx"), "test");
        foreach (string path in new[]
        {
            "", " ", ".", "..", "../file.mkfx", "dist/../file.mkfx", @"dist\..\file.mkfx", "./file.mkfx",
            "dist//name", "dist/", @"\\server\share\name", "/tmp/item", @"C:\folder\name", "c:name",
            "file.mkfx:stream", "dist", "missing", "file.mkfx\u0000.bin", "file.mkfx ", "file.mkfx.",
            root.FilePath("file.mkfx"), "bad\ud800name", new string('a', 256), "nul.txt", @"dist\COM1.bin",
            "con .png", "lpt².mp4", "CONOUT$", @"\\?\C:\temp\name",
        })
        {
            var failure = Assert.Throws<IOException>(() => folder.OpenRead(path));
            Assert.DoesNotContain(root.Path, failure.Message, StringComparison.Ordinal);
        }
        Assert.Throws<IOException>(() => McpImportDirectory.Bind(Path.GetPathRoot(root.Path)!));
        Assert.Throws<IOException>(() => McpImportDirectory.Bind("relative"));
        Assert.Throws<IOException>(() => McpImportDirectory.Bind(root.FilePath("file.mkfx")));
    }

    [Fact]
    public void ReplacingTheGrantedDirectoryDoesNotTransferAuthorization()
    {
        using TemporaryDirectory root = new();
        string original = root.FilePath("inbox");
        Directory.CreateDirectory(original);
        var folder = McpImportDirectory.Bind(original);
        Directory.Move(original, root.FilePath("moved"));
        Directory.CreateDirectory(original);
        File.WriteAllText(Path.Combine(original, "song.lrc"), "replacement");
        Assert.Throws<IOException>(() => folder.OpenRead("song.lrc"));
    }

    [Fact]
    public void NeitherRootNorChildNorLeafCanBeASymbolicLink()
    {
        using TemporaryDirectory root = new();
        var inbox = Directory.CreateDirectory(root.FilePath("inbox"));
        var target = Directory.CreateDirectory(root.FilePath("other/dist"));
        string file = Path.Combine(target.FullName, "file.mkfx");
        File.WriteAllText(file, "not shared");
        var folder = McpImportDirectory.Bind(inbox.FullName);
        string link = root.FilePath("inbox/link");
        try
        {
            Directory.CreateSymbolicLink(link, root.FilePath("other"));
            File.CreateSymbolicLink(root.FilePath("inbox/file.mkfx"), file);
        }
        catch (UnauthorizedAccessException) when (OperatingSystem.IsWindows()) { return; }
        catch (IOException) when (OperatingSystem.IsWindows()) { return; }
        Assert.Throws<IOException>(() => McpImportDirectory.Bind(link));
        Assert.Throws<IOException>(() => McpImportDirectory.Bind(Path.Combine(link, "dist")));
        Assert.Throws<IOException>(() => folder.OpenRead("link/dist/file.mkfx"));
        Assert.Throws<IOException>(() => folder.OpenRead("file.mkfx"));
    }

    [Fact]
    public void RejectsHardLinksToFilesOutsideTheGrant()
    {
        using TemporaryDirectory root = new();
        string original = root.FilePath("song.lrc");
        string other = root.FilePath("inbox/lyrics.lrc");
        File.WriteAllText(original, "private");
        var folder = McpImportDirectory.Bind(Directory.CreateDirectory(root.FilePath("inbox")).FullName);
        if (OperatingSystem.IsWindows()) Assert.True(CreateHardLink(other, original, 0));
        else Assert.Equal(0, Link(Encoding.UTF8.GetBytes(original + '\0'), Encoding.UTF8.GetBytes(other + '\0')));
        Assert.Throws<IOException>(() => folder.OpenRead("lyrics.lrc"));
    }

    [Fact]
    public void LinuxRejectsFifoBeforeOpeningForReadingAndKeepsTheOpenedInode()
    {
        if (!OperatingSystem.IsLinux()) return;
        using TemporaryDirectory root = new();
        var folder = McpImportDirectory.Bind(root.Path);
        Assert.Equal(0, MakeFifo(Encoding.UTF8.GetBytes(root.FilePath("pipe") + '\0'), 0x180));
        Assert.Throws<IOException>(() => folder.OpenRead("pipe"));

        string file = root.FilePath("clip.wav");
        File.WriteAllBytes(file, [1]);
        using var input = folder.OpenRead("clip.wav");
        File.Move(file, root.FilePath("old.wav"));
        File.WriteAllBytes(file, [2]);
        Assert.Equal(1, input.ReadByte());
    }

    [DllImport("kernel32.dll", EntryPoint = "CreateHardLinkW", ExactSpelling = true, CharSet = CharSet.Unicode)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool CreateHardLink(string path, string original, nint security);

    [DllImport("libc", EntryPoint = "link")]
    private static extern int Link(byte[] original, byte[] path);

    [DllImport("libc", EntryPoint = "mkfifo")]
    private static extern int MakeFifo(byte[] path, uint mode);
}
