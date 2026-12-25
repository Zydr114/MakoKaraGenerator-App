using System.Runtime.InteropServices;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>
/// 动态绑定 <c>libmako_gpu_export.so</c>（ABI v2：多路 Linux Vulkan DMA-BUF → 共享异步 VAAPI 编码线程）。
/// 未安装或平台不支持时返回不可用，由调用方明确回退到 NV12 管道路径。
/// </summary>
internal static class GpuExportNative
{
    internal const uint Version = 3;

    internal enum Status
    {
        Ok = 0,
        Unsupported = 1,
        InvalidArgument = 2,
        DeviceLost = 3,
        IoError = 4,
        OutOfMemory = 5,
        InternalError = 6,
        Cancelled = 7,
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
        internal uint SlotsPerLane;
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
    private unsafe delegate Status CreateMultiDelegate(
        Context* contexts,
        uint laneCount,
        in Config config,
        out IntPtr session,
        TargetInfo* outTargets,
        ref Error error);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate Status AcquireLaneSlotDelegate(IntPtr session, uint laneIndex, out uint slotIndex, ref Error error);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate Status CopyLaneSlotDelegate(IntPtr session, uint laneIndex, uint slotIndex, uint sourceLayout, ref Error error);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate Status EnqueueFrameDelegate(IntPtr session, long pts, uint laneIndex, uint slotIndex, uint repeatPrevious, ref Error error);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void ReleaseLaneSlotDelegate(IntPtr session, uint laneIndex, uint slotIndex);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void CancelDelegate(IntPtr session);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate Status FinishDelegate(IntPtr session, ref Stats stats, ref Error error);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void DestroyDelegate(IntPtr session);

    private sealed class NativeExports(
        IntPtr handle,
        AbiVersionDelegate abiVersion,
        CreateMultiDelegate createMulti,
        AcquireLaneSlotDelegate acquireLaneSlot,
        CopyLaneSlotDelegate copyLaneSlot,
        EnqueueFrameDelegate enqueueFrame,
        ReleaseLaneSlotDelegate releaseLaneSlot,
        CancelDelegate cancel,
        FinishDelegate finish,
        DestroyDelegate destroy)
    {
        internal IntPtr Handle { get; } = handle;
        internal AbiVersionDelegate AbiVersion { get; } = abiVersion;
        internal CreateMultiDelegate CreateMulti { get; } = createMulti;
        internal AcquireLaneSlotDelegate AcquireLaneSlot { get; } = acquireLaneSlot;
        internal CopyLaneSlotDelegate CopyLaneSlot { get; } = copyLaneSlot;
        internal EnqueueFrameDelegate EnqueueFrame { get; } = enqueueFrame;
        internal ReleaseLaneSlotDelegate ReleaseLaneSlot { get; } = releaseLaneSlot;
        internal CancelDelegate Cancel { get; } = cancel;
        internal FinishDelegate Finish { get; } = finish;
        internal DestroyDelegate Destroy { get; } = destroy;
    }

    private static readonly Lazy<NativeExports?> Loaded = new(TryLoadExports);

    internal static bool IsAvailable => Loaded.Value is not null;

    internal static unsafe Status CreateMulti(
        ReadOnlySpan<Context> contexts,
        in Config config,
        out IntPtr session,
        Span<TargetInfo> outTargets,
        ref Error error)
    {
        var exports = Loaded.Value;
        if (exports is null)
        {
            session = IntPtr.Zero;
            error.Message = "libmako_gpu_export.so 不可用。";
            return Status.Unsupported;
        }
        fixed (Context* ctxPtr = contexts)
        fixed (TargetInfo* targetPtr = outTargets)
        {
            return exports.CreateMulti(ctxPtr, checked((uint)contexts.Length), in config, out session, targetPtr, ref error);
        }
    }

    internal static Status AcquireLaneSlot(IntPtr session, uint laneIndex, out uint slotIndex, ref Error error)
    {
        var exports = Loaded.Value ?? throw new InvalidOperationException("libmako_gpu_export.so 尚未加载。");
        return exports.AcquireLaneSlot(session, laneIndex, out slotIndex, ref error);
    }

    internal static Status CopyLaneSlot(IntPtr session, uint laneIndex, uint slotIndex, uint sourceLayout, ref Error error)
    {
        var exports = Loaded.Value ?? throw new InvalidOperationException("libmako_gpu_export.so 尚未加载。");
        return exports.CopyLaneSlot(session, laneIndex, slotIndex, sourceLayout, ref error);
    }

    internal static Status EnqueueFrame(IntPtr session, long pts, uint laneIndex, uint slotIndex, uint repeatPrevious, ref Error error)
    {
        var exports = Loaded.Value ?? throw new InvalidOperationException("libmako_gpu_export.so 尚未加载。");
        return exports.EnqueueFrame(session, pts, laneIndex, slotIndex, repeatPrevious, ref error);
    }

    internal static void ReleaseLaneSlot(IntPtr session, uint laneIndex, uint slotIndex)
    {
        if (session == IntPtr.Zero) return;
        Loaded.Value?.ReleaseLaneSlot(session, laneIndex, slotIndex);
    }

    internal static void Cancel(IntPtr session)
    {
        if (session == IntPtr.Zero) return;
        Loaded.Value?.Cancel(session);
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
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_create_multi", out IntPtr pCreate)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_acquire_lane_slot", out IntPtr pAcquire)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_copy_lane_slot", out IntPtr pCopy)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_enqueue_frame", out IntPtr pEnqueue)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_release_lane_slot", out IntPtr pRelease)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_cancel", out IntPtr pCancel)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_finish", out IntPtr pFinish)
            || !NativeLibrary.TryGetExport(handle, "mkg_gpu_export_destroy", out IntPtr pDestroy))
            return null;

        var abi = Marshal.GetDelegateForFunctionPointer<AbiVersionDelegate>(pAbi);
        if (abi() != Version)
            return null;

        return new NativeExports(
            handle,
            abi,
            Marshal.GetDelegateForFunctionPointer<CreateMultiDelegate>(pCreate),
            Marshal.GetDelegateForFunctionPointer<AcquireLaneSlotDelegate>(pAcquire),
            Marshal.GetDelegateForFunctionPointer<CopyLaneSlotDelegate>(pCopy),
            Marshal.GetDelegateForFunctionPointer<EnqueueFrameDelegate>(pEnqueue),
            Marshal.GetDelegateForFunctionPointer<ReleaseLaneSlotDelegate>(pRelease),
            Marshal.GetDelegateForFunctionPointer<CancelDelegate>(pCancel),
            Marshal.GetDelegateForFunctionPointer<FinishDelegate>(pFinish),
            Marshal.GetDelegateForFunctionPointer<DestroyDelegate>(pDestroy));
    }
}
