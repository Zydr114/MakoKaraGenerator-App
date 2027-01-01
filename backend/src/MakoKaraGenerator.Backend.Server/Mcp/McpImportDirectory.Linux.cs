using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace MakoKaraGenerator.Backend.Server;

internal sealed partial class McpImportDirectory
{
    private static class Linux
    {
        private const int AtCurrentDirectory = -100, AtEmptyPath = 0x1000;
        private const ulong NoXdev = 1, NoSymlinks = 4, Beneath = 8;
        private const ulong PathOnly = 0x200000, DirectoryOnly = 0x10000;
        private const int CloseOnExec = 0x80000;
        private const uint TypeLinksAndInode = 0x105, BirthTimeAndMount = 0x1800;
        private const int RegularFile = 0x8000, ModeType = 0xf000;

        internal static SafeFileHandle OpenRoot(string path, out Identity identity)
        {
            var handle = Resolve(AtCurrentDirectory, path, directory: true);
            try
            {
                identity = Query(handle).Identity;
                return handle;
            }
            catch
            {
                handle.Dispose();
                throw;
            }
        }

        internal static SafeFileHandle OpenFile(SafeFileHandle root, string path)
        {
            // O_PATH checks the type without activating a device or blocking on a FIFO.
            using var target = Resolve(root.DangerousGetHandle(), path.Replace('\\', '/'), directory: false);
            GC.KeepAlive(root);
            var metadata = Query(target);
            if ((metadata.Mode & ModeType) != RegularFile || metadata.Links != 1) throw Denied();

            // Reopen the pinned descriptor, never the supplied pathname. Check the opened
            // descriptor again so a missing procfs cannot silently degrade containment.
            string fd = FormattableString.Invariant($"/proc/self/fd/{target.DangerousGetHandle()}");
            var file = new SafeFileHandle(Open(StrictUtf8.GetBytes(fd + '\0'), CloseOnExec), ownsHandle: true);
            GC.KeepAlive(target);
            try
            {
                var actual = Query(file);
                if (actual.Identity != metadata.Identity || actual.Links != 1) throw Denied();
                return file;
            }
            catch
            {
                file.Dispose();
                throw;
            }
        }

        private static SafeFileHandle Resolve(nint parent, string path, bool directory)
        {
            // Linux x64 openat2(2). A kernel without these resolution guarantees fails closed.
            OpenHow how = new()
            {
                Flags = PathOnly | CloseOnExec | (directory ? DirectoryOnly : 0),
                ResolveFlags = NoSymlinks | (directory ? 0 : Beneath | NoXdev),
            };
            return new SafeFileHandle(OpenAt2(437, parent, StrictUtf8.GetBytes(path + '\0'), in how, 24), ownsHandle: true);
        }

        private static Statx Query(SafeFileHandle file)
        {
            if (file.IsInvalid || Stat(file, [0], AtEmptyPath, TypeLinksAndInode | BirthTimeAndMount, out var metadata) != 0
                || (metadata.Mask & TypeLinksAndInode) != TypeLinksAndInode) throw Denied();
            return metadata;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct OpenHow
        {
            internal ulong Flags;
            internal ulong Mode;
            internal ulong ResolveFlags;
        }

        // linux/stat.h statx ABI. Combine the two 32-bit device fields for identity checks.
        [StructLayout(LayoutKind.Explicit, Size = 256)]
        private struct Statx
        {
            [FieldOffset(0)] internal uint Mask;
            [FieldOffset(16)] internal uint Links;
            [FieldOffset(28)] internal ushort Mode;
            [FieldOffset(32)] private ulong _inode;
            [FieldOffset(80)] private ulong _birthSeconds;
            [FieldOffset(88)] private uint _birthNanoseconds;
            [FieldOffset(136)] private ulong _device;
            [FieldOffset(144)] private ulong _mount;

            internal readonly Identity Identity => new(_device, _inode, _birthSeconds, _birthNanoseconds, _mount);
        }

        [DllImport("libc", EntryPoint = "syscall")]
        private static extern nint OpenAt2(nint number, nint parent, byte[] path,
            in OpenHow how, nuint size);

        [DllImport("libc", EntryPoint = "statx")]
        private static extern int Stat(SafeFileHandle file, byte[] path,
            int flags, uint mask, out Statx result);

        [DllImport("libc", EntryPoint = "open")]
        private static extern int Open(byte[] path, int flags);
    }
}
