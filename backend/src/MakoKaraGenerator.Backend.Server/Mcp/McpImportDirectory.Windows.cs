using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpImportDirectory
{
    private static class Windows
    {
        private const uint ReadAttributes = 0x80, Synchronize = 0x100000, Traverse = 0x20, ReadData = 1;
        private const uint DirectoryFile = 1, NonDirectoryFile = 0x40, Synchronous = 0x20, OpenReparsePoint = 0x200000;
        private const uint OpenExisting = 3, BackupSemantics = 0x02000000;
        private const uint CaseInsensitive = 0x40, DontReparse = 0x1000;
        private const uint Disk = 1;

        internal static SafeFileHandle OpenRoot(string path, out Identity identity)
        {
            string drive = Path.GetPathRoot(path)!;
            if (GetDriveType(drive) is not (2 or 3)) throw Denied(); // removable or fixed local drive
            using var volume = CreateFile(drive, ReadAttributes | Traverse, FileShare.ReadWrite | FileShare.Delete,
                0, OpenExisting, BackupSemantics | OpenReparsePoint, 0);
            if (volume.IsInvalid || GetFileType(volume) != Disk) throw Denied();
            return Resolve(volume, path[drive.Length..], directory: true, out identity);
        }

        internal static SafeFileHandle OpenFile(SafeFileHandle parent, string path) =>
            Resolve(parent, path, directory: false, out _);

        // Use the NT relative open so even parent replacements cannot redirect a later path
        // lookup. OBJ_DONT_REPARSE covers intermediate components. Also reject a reparse leaf
        // from the handle metadata before returning it to managed code.
        private static SafeFileHandle Resolve(SafeFileHandle parent, string path, bool directory, out Identity identity)
        {
            using var name = new ObjectName(path.Replace('/', '\\'));
            ObjectAttributes attributes = new()
            {
                Length = 48,
                RootDirectory = parent.DangerousGetHandle(),
                ObjectName = name.Pointer,
                Attributes = CaseInsensitive | DontReparse,
            };
            int status = NtOpenFile(out var file, ReadAttributes | Synchronize | (directory ? Traverse : ReadData),
                in attributes, out _, directory ? FileShare.ReadWrite : FileShare.Read,
                OpenReparsePoint | Synchronous | (directory ? DirectoryFile : NonDirectoryFile));
            GC.KeepAlive(parent);
            if (status < 0 || file.IsInvalid || GetFileType(file) != Disk || !GetFileInformation(file, out var info)
                || (info.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Device)) != 0
                || !directory && info.Links != 1)
            {
                file.Dispose();
                throw Denied();
            }
            identity = new(info.Volume, info.FileIndex, info.Created);
            return file;
        }

        // NT's OBJECT_ATTRIBUTES refers to a UNICODE_STRING, which in turn points at UTF-16.
        private sealed class ObjectName : IDisposable
        {
            private GCHandle _text;
            private GCHandle _name;
            internal nint Pointer => _name.AddrOfPinnedObject();

            internal ObjectName(string value)
            {
                _text = GCHandle.Alloc(value, GCHandleType.Pinned);
                try
                {
                    ushort size = checked((ushort)(value.Length * 2));
                    UnicodeString name = new() { Length = size, MaximumLength = size, Buffer = _text.AddrOfPinnedObject() };
                    _name = GCHandle.Alloc(name, GCHandleType.Pinned);
                }
                catch
                {
                    _text.Free();
                    throw;
                }
            }

            public void Dispose()
            {
                if (_name.IsAllocated) _name.Free();
                if (_text.IsAllocated) _text.Free();
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct UnicodeString
        {
            internal ushort Length, MaximumLength;
            internal nint Buffer;
        }

        [StructLayout(LayoutKind.Explicit, Size = 48)]
        private struct ObjectAttributes
        {
            [FieldOffset(0)] internal uint Length;
            [FieldOffset(8)] internal nint RootDirectory;
            [FieldOffset(16)] internal nint ObjectName;
            [FieldOffset(24)] internal uint Attributes;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct IoStatusBlock
        {
            internal nint Status, Information;
        }

        [StructLayout(LayoutKind.Explicit, Size = 52)]
        private struct FileInformation
        {
            [FieldOffset(0)] internal FileAttributes Attributes;
            [FieldOffset(4)] internal ulong Created;
            [FieldOffset(28)] internal uint Volume;
            [FieldOffset(40)] internal uint Links;
            [FieldOffset(44)] internal ulong FileIndex;
        }

        [DllImport("kernel32.dll", EntryPoint = "GetDriveTypeW", ExactSpelling = true, CharSet = CharSet.Unicode)]
        private static extern uint GetDriveType(string path);

        [DllImport("kernel32.dll", EntryPoint = "CreateFileW", ExactSpelling = true, CharSet = CharSet.Unicode)]
        private static extern SafeFileHandle CreateFile(string path, uint access, FileShare share, nint security,
            uint disposition, uint flags, nint template);

        [DllImport("ntdll.dll", ExactSpelling = true)]
        private static extern int NtOpenFile(out SafeFileHandle file, uint access, in ObjectAttributes attributes,
            out IoStatusBlock ioStatusBlock, FileShare share, uint options);

        [DllImport("kernel32.dll", ExactSpelling = true)]
        private static extern uint GetFileType(SafeFileHandle file);

        [DllImport("kernel32.dll", EntryPoint = "GetFileInformationByHandle", ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetFileInformation(SafeFileHandle file, out FileInformation information);
    }
}
