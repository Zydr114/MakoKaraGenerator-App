using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.ML.OnnxRuntime;

namespace MakoKaraGenerator.Media;

internal enum GpuPhysicalKind
{
    Unknown = 0,
    Other = 1,
    Cpu = 2,
    Virtual = 3,
    Integrated = 4,
    Discrete = 5,
}

internal readonly record struct DirectMlAdapterCandidate(
    int AdapterIndex,
    string Description,
    uint VendorId,
    uint DeviceId,
    ulong DedicatedVideoMemory,
    bool IsSoftware,
    bool IsHighPerformancePreferred);

internal readonly record struct VulkanPhysicalDeviceSummary(
    uint VendorId,
    uint DeviceId,
    GpuPhysicalKind Kind,
    string Name);

internal readonly record struct WebGpuDeviceCandidate<T>(
    T Device,
    int EnumerationIndex,
    OrtHardwareDeviceType HardwareType,
    uint VendorId,
    uint DeviceId,
    bool IsVirtual,
    GpuPhysicalKind VulkanKind,
    string? VulkanName);

/// <summary>Enumerates and prioritizes high-performance GPUs for DirectML and WebGPU inference.</summary>
internal static class GpuDeviceSelection
{
    internal const string DirectMlDeviceOverrideEnvVar = "MAKO_DML_DEVICE_ID";
    internal const string WebGpuDeviceOverrideEnvVar = "MAKO_WEBGPU_DEVICE_INDEX";

    private const uint DxgiAdapterFlagSoftware = 2u;
    private const uint DxgiGpuPreferenceHighPerformance = 2u;
    private const int DxgiErrorNotFound = unchecked((int)0x887A0002);
    private const uint MesaSoftwareVendorId = 0x10005u;
    private const int MaxAdapterScanCount = 32;

    private static readonly Guid IidDxgiFactory1 = new("770aae78-f26f-4dba-a829-253c83d1b387");
    private static readonly Guid IidDxgiFactory6 = new("c1b6694f-ff09-44a9-b03c-77900a0a1d17");
    private static readonly Guid IidDxgiAdapter1 = new("29038f61-3839-4626-91fd-086879011a05");

    internal static int? ParseDeviceOverride(string? rawValue, string envName, Action<string>? log)
    {
        if (string.IsNullOrWhiteSpace(rawValue)) return null;
        string trimmed = rawValue.Trim();
        if (int.TryParse(trimmed, NumberStyles.None, CultureInfo.InvariantCulture, out int index))
            return index;
        log?.Invoke($"MDX_DEVICE_OVERRIDE_IGNORED env={envName} value={trimmed}");
        return null;
    }

    internal static IReadOnlyList<DirectMlAdapterCandidate> OrderDirectMlAdapters(
        IReadOnlyList<DirectMlAdapterCandidate> adapters, int? overrideDeviceId)
    {
        List<DirectMlAdapterCandidate> ordered = adapters
            .Where(adapter => !adapter.IsSoftware || adapter.AdapterIndex == overrideDeviceId)
            .OrderByDescending(adapter => adapter.AdapterIndex == overrideDeviceId ? 1 : 0)
            .ThenByDescending(adapter => adapter.IsHighPerformancePreferred ? 1 : 0)
            .ThenByDescending(adapter => adapter.DedicatedVideoMemory > 0 ? 1 : 0)
            .ThenByDescending(adapter => adapter.DedicatedVideoMemory)
            .ThenBy(adapter => adapter.AdapterIndex)
            .ToList();

        if (overrideDeviceId is { } explicitId && ordered.All(adapter => adapter.AdapterIndex != explicitId))
            ordered.Insert(0, new(explicitId, string.Empty, 0, 0, 0, false, false));

        if (ordered.Count == 0)
            ordered.Add(new(0, string.Empty, 0, 0, 0, false, false));

        return ordered;
    }

    internal static IReadOnlyList<WebGpuDeviceCandidate<T>> OrderWebGpuDevices<T>(
        IReadOnlyList<WebGpuDeviceCandidate<T>> devices, int? overrideIndex)
    {
        return devices
            .Where(candidate => candidate.EnumerationIndex == overrideIndex
                || (!candidate.IsVirtual
                    && candidate.VendorId != MesaSoftwareVendorId
                    && candidate.HardwareType == OrtHardwareDeviceType.GPU
                    && candidate.VulkanKind is not (GpuPhysicalKind.Cpu or GpuPhysicalKind.Other)))
            .OrderByDescending(candidate => candidate.EnumerationIndex == overrideIndex ? 1 : 0)
            .ThenByDescending(candidate => candidate.HardwareType == OrtHardwareDeviceType.GPU ? 1 : 0)
            .ThenByDescending(candidate => GetVulkanKindPriority(candidate.VulkanKind))
            .ThenBy(candidate => candidate.EnumerationIndex)
            .ToList();
    }

    internal static VulkanPhysicalDeviceSummary? MatchVulkanDevice(
        IReadOnlyList<VulkanPhysicalDeviceSummary> vulkanDevices, uint vendorId, uint deviceId)
    {
        if (vendorId == 0 && deviceId == 0) return null;
        VulkanPhysicalDeviceSummary? best = null;
        foreach (var candidate in vulkanDevices)
        {
            if (candidate.VendorId != vendorId || candidate.DeviceId != deviceId) continue;
            if (best is null || GetVulkanKindPriority(candidate.Kind) > GetVulkanKindPriority(best.Value.Kind))
                best = candidate;
        }
        return best;
    }

    internal static string FormatDirectMlDeviceName(DirectMlAdapterCandidate adapter)
        => string.IsNullOrWhiteSpace(adapter.Description)
            ? $"DirectML · GPU #{adapter.AdapterIndex}"
            : $"DirectML · {adapter.Description}";

    internal static IReadOnlyList<DirectMlAdapterCandidate> EnumerateDirectMlAdapters(Action<string>? log)
    {
        if (!OperatingSystem.IsWindows()) return [];
        nint dxgiLib = nint.Zero;
        nint factory1 = nint.Zero;
        nint descBuffer = nint.Zero;
        try
        {
            if (!NativeLibrary.TryLoad("dxgi.dll", typeof(GpuDeviceSelection).Assembly, DllImportSearchPath.System32, out dxgiLib))
                return [];

            var createFactory1 = Marshal.GetDelegateForFunctionPointer<CreateDxgiFactory1Delegate>(
                NativeLibrary.GetExport(dxgiLib, "CreateDXGIFactory1"));
            Guid iidFactory1 = IidDxgiFactory1;
            int hr = createFactory1(in iidFactory1, out factory1);
            if (hr < 0 || factory1 == nint.Zero) return [];

            descBuffer = Marshal.AllocHGlobal(512);
            long? preferredLuid = TryGetHighPerformanceAdapterLuid(factory1, descBuffer);
            var results = new List<DirectMlAdapterCandidate>();

            var enumAdapters1 = GetComMethod<EnumAdapters1Delegate>(factory1, 12);
            for (uint index = 0; index < MaxAdapterScanCount; index++)
            {
                hr = enumAdapters1(factory1, index, out nint adapter);
                if (hr == DxgiErrorNotFound || hr < 0 || adapter == nint.Zero) break;
                try
                {
                    if (!TryReadAdapterDesc1(adapter, descBuffer, out var desc)) continue;
                    results.Add(new(
                        checked((int)index),
                        desc.Description,
                        desc.VendorId,
                        desc.DeviceId,
                        desc.DedicatedVideoMemory,
                        desc.IsSoftware,
                        preferredLuid.HasValue && desc.AdapterLuid == preferredLuid.Value));
                }
                finally { ReleaseCom(adapter); }
            }
            return results;
        }
        catch (Exception error)
        {
            log?.Invoke($"MDX_DXGI_ENUM_FAILED reason={error.GetType().Name}");
            return [];
        }
        finally
        {
            if (descBuffer != nint.Zero) Marshal.FreeHGlobal(descBuffer);
            ReleaseCom(factory1);
            if (dxgiLib != nint.Zero) NativeLibrary.Free(dxgiLib);
        }
    }

    internal static IReadOnlyList<VulkanPhysicalDeviceSummary> ProbeLinuxVulkanDevices(Action<string>? log)
    {
        if (!OperatingSystem.IsLinux()) return [];
        nint vkLib = nint.Zero;
        nint instance = nint.Zero;
        nint appInfo = nint.Zero;
        nint createInfo = nint.Zero;
        nint props = nint.Zero;
        VkDestroyInstanceDelegate? vkDestroyInstance = null;
        try
        {
            if (!NativeLibrary.TryLoad("libvulkan.so.1", out vkLib)) return [];
            var vkCreateInstance = Marshal.GetDelegateForFunctionPointer<VkCreateInstanceDelegate>(
                NativeLibrary.GetExport(vkLib, "vkCreateInstance"));
            vkDestroyInstance = Marshal.GetDelegateForFunctionPointer<VkDestroyInstanceDelegate>(
                NativeLibrary.GetExport(vkLib, "vkDestroyInstance"));
            var vkEnumeratePhysicalDevices = Marshal.GetDelegateForFunctionPointer<VkEnumeratePhysicalDevicesDelegate>(
                NativeLibrary.GetExport(vkLib, "vkEnumeratePhysicalDevices"));
            var vkGetPhysicalDeviceProperties = Marshal.GetDelegateForFunctionPointer<VkGetPhysicalDevicePropertiesDelegate>(
                NativeLibrary.GetExport(vkLib, "vkGetPhysicalDeviceProperties"));

            appInfo = Marshal.AllocHGlobal(48);
            createInfo = Marshal.AllocHGlobal(64);
            props = Marshal.AllocHGlobal(1024);
            ZeroMemory(appInfo, 48);
            ZeroMemory(createInfo, 64);
            Marshal.WriteInt32(appInfo, 0, 0); // VK_STRUCTURE_TYPE_APPLICATION_INFO
            Marshal.WriteInt32(appInfo, 44, 1 << 22); // VK_API_VERSION_1_0
            Marshal.WriteInt32(createInfo, 0, 1); // VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO
            Marshal.WriteIntPtr(createInfo, 24, appInfo);

            if (vkCreateInstance(createInfo, nint.Zero, out instance) != 0 || instance == nint.Zero)
                return [];

            uint count = 0;
            if (vkEnumeratePhysicalDevices(instance, ref count, nint.Zero) != 0 || count == 0)
                return [];

            int boundedCount = (int)Math.Min(count, MaxAdapterScanCount);
            uint queriedCount = (uint)boundedCount;
            nint handles = Marshal.AllocHGlobal(boundedCount * nint.Size);
            try
            {
                int rc = vkEnumeratePhysicalDevices(instance, ref queriedCount, handles);
                // VK_SUCCESS (0) or VK_INCOMPLETE (5) when clamped to MaxAdapterScanCount.
                if (rc is not (0 or 5)) return [];

                int available = (int)Math.Min(queriedCount, (uint)boundedCount);
                var results = new List<VulkanPhysicalDeviceSummary>(available);
                byte[] nameBuffer = new byte[256];
                for (int i = 0; i < available; i++)
                {
                    nint physical = Marshal.ReadIntPtr(handles, i * nint.Size);
                    if (physical == nint.Zero) continue;
                    vkGetPhysicalDeviceProperties(physical, props);
                    uint vendorId = unchecked((uint)Marshal.ReadInt32(props, 8));
                    uint deviceId = unchecked((uint)Marshal.ReadInt32(props, 12));
                    uint rawType = unchecked((uint)Marshal.ReadInt32(props, 16));
                    Marshal.Copy(props + 20, nameBuffer, 0, nameBuffer.Length);
                    int nul = Array.IndexOf(nameBuffer, (byte)0);
                    string name = Encoding.UTF8.GetString(nameBuffer, 0, nul >= 0 ? nul : nameBuffer.Length).Trim();
                    results.Add(new(vendorId, deviceId, MapVulkanPhysicalType(rawType), name));
                }
                return results;
            }
            finally { Marshal.FreeHGlobal(handles); }
        }
        catch (Exception error)
        {
            log?.Invoke($"MDX_VULKAN_PROBE_FAILED reason={error.GetType().Name}");
            return [];
        }
        finally
        {
            if (instance != nint.Zero && vkDestroyInstance is not null)
                try { vkDestroyInstance(instance, nint.Zero); } catch { /* Best effort cleanup. */ }
            if (props != nint.Zero) Marshal.FreeHGlobal(props);
            if (createInfo != nint.Zero) Marshal.FreeHGlobal(createInfo);
            if (appInfo != nint.Zero) Marshal.FreeHGlobal(appInfo);
            if (vkLib != nint.Zero) NativeLibrary.Free(vkLib);
        }
    }

    private static int GetVulkanKindPriority(GpuPhysicalKind kind) => kind switch
    {
        GpuPhysicalKind.Discrete => 4,
        GpuPhysicalKind.Integrated => 3,
        GpuPhysicalKind.Unknown => 2,
        GpuPhysicalKind.Virtual => 1,
        _ => 0,
    };

    private static GpuPhysicalKind MapVulkanPhysicalType(uint rawType) => rawType switch
    {
        2 => GpuPhysicalKind.Discrete,
        1 => GpuPhysicalKind.Integrated,
        3 => GpuPhysicalKind.Virtual,
        4 => GpuPhysicalKind.Cpu,
        0 => GpuPhysicalKind.Other,
        _ => GpuPhysicalKind.Unknown,
    };

    private static long? TryGetHighPerformanceAdapterLuid(nint factory1, nint descBuffer)
    {
        Guid iidFactory6 = IidDxgiFactory6;
        if (Marshal.QueryInterface(factory1, in iidFactory6, out nint factory6) < 0 || factory6 == nint.Zero)
            return null;
        try
        {
            var enumByPref = GetComMethod<EnumAdapterByGpuPreferenceDelegate>(factory6, 29);
            Guid iidAdapter1 = IidDxgiAdapter1;
            for (uint i = 0; i < MaxAdapterScanCount; i++)
            {
                int hr = enumByPref(factory6, i, DxgiGpuPreferenceHighPerformance, in iidAdapter1, out nint adapter);
                if (hr == DxgiErrorNotFound || hr < 0 || adapter == nint.Zero) break;
                try
                {
                    if (TryReadAdapterDesc1(adapter, descBuffer, out var desc) && !desc.IsSoftware)
                        return desc.AdapterLuid;
                }
                finally { ReleaseCom(adapter); }
            }
            return null;
        }
        finally { ReleaseCom(factory6); }
    }

    private static bool TryReadAdapterDesc1(nint adapter, nint descBuffer, out DxgiAdapterSummary desc)
    {
        var getDesc1 = GetComMethod<GetDesc1Delegate>(adapter, 10);
        if (getDesc1(adapter, descBuffer) < 0)
        {
            desc = default;
            return false;
        }
        string rawName = Marshal.PtrToStringUni(descBuffer, 128);
        int nul = rawName.IndexOf('\0');
        string description = (nul >= 0 ? rawName[..nul] : rawName).Trim();
        uint vendorId = unchecked((uint)Marshal.ReadInt32(descBuffer, 256));
        uint deviceId = unchecked((uint)Marshal.ReadInt32(descBuffer, 260));
        int ptrSize = nint.Size;
        ulong dedicatedVram = unchecked((ulong)Marshal.ReadIntPtr(descBuffer, 272).ToInt64());
        long adapterLuid = Marshal.ReadInt64(descBuffer, 272 + 3 * ptrSize);
        uint flags = unchecked((uint)Marshal.ReadInt32(descBuffer, 280 + 3 * ptrSize));
        desc = new(description, vendorId, deviceId, dedicatedVram, adapterLuid, (flags & DxgiAdapterFlagSoftware) != 0);
        return true;
    }

    private static TDelegate GetComMethod<TDelegate>(nint comObject, int slot) where TDelegate : Delegate
    {
        nint vtable = Marshal.ReadIntPtr(comObject);
        nint functionPtr = Marshal.ReadIntPtr(vtable, slot * nint.Size);
        return Marshal.GetDelegateForFunctionPointer<TDelegate>(functionPtr);
    }

    private static void ReleaseCom(nint comObject)
    {
        if (comObject != nint.Zero) Marshal.Release(comObject);
    }

    private static void ZeroMemory(nint pointer, int byteCount)
    {
        for (int i = 0; i < byteCount; i++) Marshal.WriteByte(pointer, i, 0);
    }

    private readonly record struct DxgiAdapterSummary(
        string Description,
        uint VendorId,
        uint DeviceId,
        ulong DedicatedVideoMemory,
        long AdapterLuid,
        bool IsSoftware);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int CreateDxgiFactory1Delegate(in Guid riid, out nint ppFactory);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int EnumAdapters1Delegate(nint factory, uint adapter, out nint ppAdapter);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int EnumAdapterByGpuPreferenceDelegate(
        nint factory, uint adapter, uint gpuPreference, in Guid riid, out nint ppAdapter);

    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int GetDesc1Delegate(nint adapter, nint pDesc);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int VkCreateInstanceDelegate(nint pCreateInfo, nint pAllocator, out nint pInstance);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void VkDestroyInstanceDelegate(nint instance, nint pAllocator);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate int VkEnumeratePhysicalDevicesDelegate(nint instance, ref uint pPhysicalDeviceCount, nint pPhysicalDevices);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate void VkGetPhysicalDevicePropertiesDelegate(nint physicalDevice, nint pProperties);
}
