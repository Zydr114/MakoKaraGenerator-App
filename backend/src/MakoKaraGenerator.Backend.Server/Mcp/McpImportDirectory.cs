using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace MakoKaraGenerator.Backend.Server;

/// <summary>
/// A delegation pins a directory identity, not the contents at a given pathname. Resolve each
/// import relative to a verified native directory handle, and read only from the opened file.
/// Never return a server path or a platform exception to the caller.
/// </summary>
internal sealed partial class McpImportDirectory
{
    private readonly record struct Identity(ulong Device, ulong Id, ulong Created, uint Subsecond = 0, ulong Mount = 0);
    private static readonly UTF8Encoding StrictUtf8 = new(false, true);
    private readonly string _path;
    private readonly Identity _identity;

    private McpImportDirectory(string path, Identity identity) => (_path, _identity) = (path, identity);

    internal static McpImportDirectory Bind(string absoluteDirectory)
    {
        if (RuntimeInformation.ProcessArchitecture != Architecture.X64
            || !(OperatingSystem.IsWindows() || OperatingSystem.IsLinux())
            || string.IsNullOrWhiteSpace(absoluteDirectory) || !Path.IsPathFullyQualified(absoluteDirectory))
            throw Denied();

        // Neither filesystem roots nor a UNC / device namespace are valid grants.
        string path = Path.TrimEndingDirectorySeparator(absoluteDirectory);
        string root = Path.GetPathRoot(path)!;
        if (OperatingSystem.IsWindows() && (root.Length != 3 || !char.IsAsciiLetter(root[0]) || root[1] != ':'))
            throw Denied();
        ValidateRelative(path[root.Length..]);
        using var handle = OpenRoot(path, out var identity);
        return new(path, identity);
    }

    internal Stream OpenRead(string relativePath)
    {
        ValidateRelative(relativePath);
        using var root = OpenRoot(_path, out var identity);
        if (identity != _identity) throw Denied();
        var file = OperatingSystem.IsLinux() ? Linux.OpenFile(root, relativePath) : Windows.OpenFile(root, relativePath);
        try { return new FileStream(file, FileAccess.Read); }
        catch
        {
            file.Dispose();
            throw;
        }
    }

    private static SafeFileHandle OpenRoot(string path, out Identity identity) => OperatingSystem.IsLinux()
        ? Linux.OpenRoot(path, out identity) : Windows.OpenRoot(path, out identity);

    private static IOException Denied() => new("本地导入目录或文件不可用，请检查授权、路径、链接和文件类型。");

    private static void ValidateRelative(string relative)
    {
        // Apply the same grammar on both platforms. Reject alternate data streams, device
        // aliases and lossy UTF-16 conversion before passing the name to the OS.
        if (string.IsNullOrWhiteSpace(relative) || relative.Length > 4096 || relative.Any(char.IsControl)
            || relative.IndexOfAny([':', '"', '<', '>', '|', '*', '?']) >= 0)
            throw Denied();
        try { StrictUtf8.GetByteCount(relative); }
        catch (EncoderFallbackException) { throw Denied(); }
        foreach (string part in relative.Split(['/', '\\']))
        {
            if (part.Length is 0 or > 255 || part[^1] is '.' or ' ') throw Denied();
            string name = part.Split('.', 2)[0].TrimEnd().ToUpperInvariant();
            if (name is "AUX" or "PRN" or "NUL" or "CON" or "CONIN$" or "CONOUT$"
                || name.Length == 4 && name[..3] is "LPT" or "COM" && "0123456789¹²³".Contains(name[3]))
                throw Denied();
        }
    }
}
