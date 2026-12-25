using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>
/// 动态绑定 <c>libmako_gpu_export.so</c>（Linux Vulkan DMA-BUF → VAAPI 零拷贝编码桥接）。
/// 未安装或平台不支持时返回不可用，由调用方明确回退到 NV12 管道路径。
/// </summary>
internal static class GpuExportNative
{
    internal const uint Version = 1;

    internal enum Status
    {
        Ok = 0,
        Unsupported = 1,
        InvalidArgument = 2,
        DeviceLost = 3,
        IoError = 4,
        OutOfMemory = 5,
        InternalError = 6,
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    internal struct Error
    {
        internal uint Size, Version;
        internal int Status, NativeCode;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)]
        internal string Message;

        internal static Error Create() => new()
        {
            Size = (uint)Marshal.SizeOf<Error>(),
            Version = GpuExportNative.Version,
            Message = string.Empty,
        };
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Context
    {
        internal uint Size, Version;
        internal ulong Instance, PhysicalDevice, Device, Queue;
        internal uint QueueFamily, Reserved;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Config
    {
        internal uint Size, Version;
        internal uint Width, Height, FpsNum, FpsDen;
        internal int Qp;
        internal uint SlotCount;
        internal IntPtr VaapiDevicePath;
        internal IntPtr OutputPath;
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct TargetInfo
    {
        internal uint Size, Version;
        internal ulong VkImage, VkDeviceMemory, AllocationBytes;
        internal uint Width, Height, VkFormat, VkTiling, VkUsage, VkInitialLayout, QueueFamily, Reserved;

        internal static TargetInfo Create() => new()
        {
            Size = (uint)Marshal.SizeOf<TargetInfo>(),
            Version = GpuExportNative.Version,
        };
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct Stats
    {
        internal uint Size, Version;
        internal ulong FramesSubmitted, FramesRepeated, GpuCopies, CpuReadbacks, PacketsWritten, BytesWritten;

        internal static Stats Create() => new()
        {
            Size = (uint)Marshal.SizeOf<Stats>(),
            Version = GpuExportNative.Version,
        };
    }

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate uint AbiVersionDelegate();

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate Status CreateDelegate(in Context context, in Config config, out IntPtr session, ref TargetInfo target, ref Error error);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate Status SubmitFrameDelegate(IntPtr session, long pts, uint repeatPrevious, uint sourceLayout, ref Error error);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate Status FinishDelegate(IntPtr session, ref Stats stats, ref Error error);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void DestroyDelegate(IntPtr session);

    private sealed class NativeExports(
        IntPtr handle,
        AbiVersionDelegate abiVersion,
        CreateDelegate create,
        SubmitFrameDelegate submitFrame,
        FinishDelegate finish,
        DestroyDelegate destroy)
    {
        internal IntPtr Handle { get; } = handle;
        internal AbiVersionDelegate AbiVersion { get; } = abiVersion;
        internal CreateDelegate Create { get; } = create;
        internal SubmitFrameDelegate SubmitFrame { get; } = submitFrame;
        internal FinishDelegate Finish { get; } = finish;
        internal DestroyDelegate Destroy { get; } = destroy;
    }

    private static readonly Lazy<NativeExports?> Loaded = new(TryLoadExports);

    internal static bool IsAvailable => Loaded.Value is not null;

    internal static Status Create(in Context context, in Config config, out IntPtr session, ref TargetInfo target, ref Error error)
    {
        var exports = Loaded.Value;
        if (exports is null)
        {
            session = IntPtr.Zero;
            error.Message = "libmako_gpu_export.so 不可用。";
            return Status.Unsupported;
        }
        return exports.Create(in context, in config, out session, ref target, ref error);
    }

    internal static Status SubmitFrame(IntPtr session, long pts, uint repeatPrevious, uint sourceLayout, ref Error error)
    {
        var exports = Loaded.Value ?? throw new InvalidOperationException("libmako_gpu_export.so 尚未加载。");
        return exports.SubmitFrame(session, pts, repeatPrevious, sourceLayout, ref error);
    }

    internal static Status Finish(IntPtr session, ref Stats stats, ref Error error)
    {
        var exports = Loaded.Value ?? throw new InvalidOperationException("libmako_gpu_export.so 尚未加载。");
        return exports.Finish(session, ref stats, ref error);
    }

    internal static void Destroy(IntPtr session)
    {
        if (session == IntPtr.Zero) return;
        Loaded.Value?.Destroy(session);
    }

    private static NativeExports? TryLoadExports()
    {
        if (!OperatingSystem.IsLinux() || RuntimeInformation.ProcessArchitecture != Architecture.X64)
            return null;

        foreach (string candidate in CandidateLibraryPaths())
        {
            if (!NativeLibrary.TryLoad(candidate, out IntPtr handle))
                continue;
            if (TryBind(handle) is { } exports)
                return exports;
            NativeLibrary.Free(handle);
        }
        return null;
    }

    private static IEnumerable<string> CandidateLibraryPaths()
    {
        string? explicitPath = Environment.GetEnvironmentVariable("MAKO_GPU_EXPORT_LIB");
        if (!string.IsNullOrWhiteSpace(explicitPath))
            yield return explicitPath;

        string baseDir = AppContext.BaseDirectory;
        yield return Path.Combine(baseDir, "libmako_gpu_export.so");
        yield return "libmako_gpu_export.so";

        // 开发与测试环境下向上查找仓库内 native/gpu-export/build/libmako_gpu_export.so。
        DirectoryInfo? dir = new(baseDir);
        for (int depth = 0; depth < 8 && dir is not null; depth++, dir = dir.Parent)
        {
            string built = Path.Combine(dir.FullName, "native", "gpu-export", "build", "libmako_gpu_export.so");
            if (File.Exists(built))
            {
                yield return built;
                break;
            }
        }
    }

    private static NativeExports? TryBind(IntPtr handle)
    {
        if (!NativeLibrary.TryGetExport(handle, "mkg_gpu_export_abi_version", out IntPtr pAbi)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_create", out IntPtr pCreate)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_submit_frame", out IntPtr pSubmit)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_finish", out IntPtr pFinish)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_destroy", out IntPtr pDestroy))
            return null;

        var abi = Marshal.GetDelegateForFunctionPointer<AbiVersionDelegate>(pAbi);
        if (abi() != Version)
            return null;

        return new NativeExports(
            handle,
            abi,
            Marshal.GetDelegateForFunctionPointer<CreateDelegate>(pCreate),
            Marshal.GetDelegateForFunctionPointer<SubmitFrameDelegate>(pSubmit),
            Marshal.GetDelegateForFunctionPointer<FinishDelegate>(pFinish),
            Marshal.GetDelegateForFunctionPointer<DestroyDelegate>(pDestroy));
    }
}
