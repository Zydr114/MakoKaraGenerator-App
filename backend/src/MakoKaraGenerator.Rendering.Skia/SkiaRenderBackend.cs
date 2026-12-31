using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using SharpVk;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>Skia 后端的显式设备选择。默认值保持既有 CPU 光栅行为。</summary>
internal enum SkiaRenderBackend
{
    Cpu,
    Vulkan,
}

internal sealed record SkiaRenderBackendOptions(
    SkiaRenderBackend Backend = SkiaRenderBackend.Cpu,
    bool EnableGpuPreview = false,
    PreviewTransportKind? PreviewTransport = null,
    int ConcurrentDeviceCount = 1,
    long AutoExportPixels = 0)
{
    public static SkiaRenderBackendOptions FromEnvironment() =>
        Parse(Environment.GetEnvironmentVariable("MAKO_RENDER_BACKEND"));

    internal static SkiaRenderBackendOptions Parse(string? value)
    {
        if (string.IsNullOrWhiteSpace(value) || value.Equals("cpu", StringComparison.OrdinalIgnoreCase))
            return new(SkiaRenderBackend.Cpu);
        if (value.Equals("vulkan", StringComparison.OrdinalIgnoreCase))
            return new(SkiaRenderBackend.Vulkan);
        throw new InvalidOperationException($"未知渲染后端 '{value}'；允许值为 cpu 或 vulkan。");
    }
}

internal sealed record SkiaRenderDeviceInfo(string Backend, string? Vendor, string? Device, string? Driver, string? ApiVersion)
{
    public override string ToString() => string.Join(", ", new[]
    {
        $"backend={Backend}", Vendor is null ? null : $"vendor={Vendor}", Device is null ? null : $"device={Device}",
        Driver is null ? null : $"driver={Driver}", ApiVersion is null ? null : $"api={ApiVersion}",
    }.Where(value => value is not null));
}

/// <summary>共享给主画布和所有图中间表面的 Skia 设备。</summary>
internal interface ISkiaRenderDevice : IDisposable
{
    object SynchronizationRoot { get; }
    SkiaRenderDeviceInfo Info { get; }
    PreviewDeviceIdentity PreviewIdentity => new(Info.Backend, Info.Device ?? Info.Backend);
    SKSurface CreateSurface(SKImageInfo imageInfo);
    void FlushAndSubmit(SKSurface surface);
    /// <summary>准备同设备后续快照采样；Vulkan 由 Ganesh 跟踪绘制依赖，直至读回或交付时提交。</summary>
    /// <remarks>未覆盖的实现（如测试包装）保守地退回 <see cref="FlushAndSubmit"/>。</remarks>
    void SubmitWithoutWait(SKSurface surface) => FlushAndSubmit(surface);
    SKImage? RasterizeImage(SKImage image);
    SKImage? CreateTextureImage(SKImage image, bool mipmapped)
        => throw new NotSupportedException("当前设备不支持真实纹理及 mip 上传。");
    bool ReadPixels(SKSurface surface, SKImageInfo imageInfo, IntPtr destination, int rowBytes);
    bool ReadPixels(SKImage image, SKImageInfo imageInfo, IntPtr destination, int rowBytes);
    // Caller must own the snapshot and know that this device created it.
    bool ReadOwnedImagePixels(SKImage image, SKImageInfo imageInfo, IntPtr destination, int rowBytes)
        => ReadPixels(image, imageInfo, destination, rowBytes);
}

internal static class SkiaReadbackTelemetry
{
    internal static void Record(bool image, SKImageInfo info)
    {
        if (!PerformanceTelemetry.HasFrame) return;
        long pixels = (long)Math.Max(0, info.Width) * Math.Max(0, info.Height);
        int bytesPerPixel = Math.Max(0, info.BytesPerPixel);
        long bytes = bytesPerPixel == 0 ? 0 : pixels > long.MaxValue / bytesPerPixel ? long.MaxValue : pixels * bytesPerPixel;
        PerformanceTelemetry.RecordReadback(image, bytes);
    }
}

internal static class SkiaRenderDeviceFactory
{
    public static ISkiaRenderDevice Create(SkiaRenderBackendOptions? options = null)
    {
        options ??= SkiaRenderBackendOptions.FromEnvironment();
        return options.Backend switch
        {
            SkiaRenderBackend.Cpu => new CpuSkiaRenderDevice(),
            SkiaRenderBackend.Vulkan => VulkanSkiaRenderDevice.Create(options.EnableGpuPreview, options.PreviewTransport,
                options.ConcurrentDeviceCount, options.AutoExportPixels),
            _ => throw new InvalidOperationException($"不支持的 Skia 渲染后端：{options.Backend}。"),
        };
    }
}

internal sealed class CpuSkiaRenderDevice : ISkiaRenderDevice
{
    private bool _disposed;
    public object SynchronizationRoot { get; } = new();

    public SkiaRenderDeviceInfo Info { get; } = new("cpu", null, "Skia raster", null, null);
    public PreviewDeviceIdentity PreviewIdentity { get; } = new(PreviewWireConventions.ApiCpu, "Skia raster");

    public SKSurface CreateSurface(SKImageInfo imageInfo)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        return SKSurface.Create(imageInfo) ?? throw new InvalidOperationException("无法创建 CPU Skia 表面。");
    }

    public void FlushAndSubmit(SKSurface surface)
    {
        ArgumentNullException.ThrowIfNull(surface);
        ObjectDisposedException.ThrowIf(_disposed, this);
        surface.Flush();
    }

    public SKImage? RasterizeImage(SKImage image)
    {
        ArgumentNullException.ThrowIfNull(image);
        ObjectDisposedException.ThrowIf(_disposed, this);
        return image.ToRasterImage(true);
    }

    public bool ReadPixels(SKSurface surface, SKImageInfo imageInfo, IntPtr destination, int rowBytes)
    {
        ArgumentNullException.ThrowIfNull(surface);
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Readback);
        SkiaReadbackTelemetry.Record(false, imageInfo);
        return surface.ReadPixels(imageInfo, destination, rowBytes, 0, 0);
    }

    public bool ReadPixels(SKImage image, SKImageInfo imageInfo, IntPtr destination, int rowBytes)
    {
        ArgumentNullException.ThrowIfNull(image);
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Readback);
        SkiaReadbackTelemetry.Record(true, imageInfo);
        return image.ReadPixels(imageInfo, destination, rowBytes, 0, 0);
    }

    public void Dispose() => _disposed = true;
}

/// <summary>Skia Ganesh Vulkan device backed by one SharpVk instance/device/queue.</summary>
internal sealed class VulkanSkiaRenderDevice : ISkiaRenderDevice
{
    private static int _deviceInitializations, _contextInitializations;
    private readonly string _initializationId = Guid.NewGuid().ToString("N");
    internal string InitializationId => _initializationId;
    internal static int DeviceInitializations => Volatile.Read(ref _deviceInitializations);
    internal static int ContextInitializations => Volatile.Read(ref _contextInitializations);
    private readonly Instance _instance;
    private readonly PhysicalDevice _physicalDevice;
    private readonly Device _device;
    private readonly Queue _queue;
    private readonly GRVkExtensions _extensions;
    private readonly GRSharpVkBackendContext _backendContext;
    private readonly GRContext _context;
    private readonly IntPtr _vulkanLibrary;
    private readonly GRVkGetProcedureAddressDelegate _nativeProcedure;
    private readonly GRSharpVkGetProcedureAddressDelegate _sharpProcedure;
    private bool _disposed;
    private readonly bool _gpuPreviewEnabled;
    private readonly bool _dmaBufExportEnabled;
    private bool _gpuPreviewFailed;
    private readonly uint _queueFamily;
    private readonly uint _vendorId;
    private readonly uint _deviceId;
    public object SynchronizationRoot { get; } = new();
    internal bool SupportsGpuFrames => _gpuPreviewEnabled && !_gpuPreviewFailed && !_disposed;
    internal bool SupportsDmaBufExport => _dmaBufExportEnabled && !_gpuPreviewFailed && !_disposed;
    internal GRContext GrContext => _context;
    internal uint QueueFamilyIndex => _queueFamily;
    internal int ConcurrentDeviceCount { get; private init; }
    public PreviewDeviceIdentity PreviewIdentity => new(PreviewWireConventions.ApiVulkan, Info.Device ?? "Vulkan GPU", _vendorId, _deviceId);

    private VulkanSkiaRenderDevice(Instance instance, PhysicalDevice physicalDevice, Device device, Queue queue,
        GRVkExtensions extensions, GRSharpVkBackendContext backendContext, GRContext context, IntPtr vulkanLibrary,
        GRVkGetProcedureAddressDelegate nativeProcedure, GRSharpVkGetProcedureAddressDelegate sharpProcedure,
        SkiaRenderDeviceInfo info, uint queueFamily, uint vendorId, uint deviceId, bool gpuPreviewEnabled, bool dmaBufExportEnabled)
    {
        _instance = instance;
        _physicalDevice = physicalDevice;
        _device = device;
        _queue = queue;
        _extensions = extensions;
        _backendContext = backendContext;
        _context = context;
        _vulkanLibrary = vulkanLibrary;
        _nativeProcedure = nativeProcedure;
        _sharpProcedure = sharpProcedure;
        Info = info;
        _queueFamily = queueFamily;
        _vendorId = vendorId;
        _deviceId = deviceId;
        _gpuPreviewEnabled = gpuPreviewEnabled;
        _dmaBufExportEnabled = dmaBufExportEnabled;
    }

    public SkiaRenderDeviceInfo Info { get; }

    public static VulkanSkiaRenderDevice Create(bool enableGpuPreview = false, PreviewTransportKind? previewTransport = null,
        int concurrentDeviceCount = 1, long autoExportPixels = 0)
    {
        SharpVkNativeLoader.EnsureInstalled();
        bool requireDmaBufExport = enableGpuPreview &&
            PreviewTransportSelector.Resolve(PreviewWireConventions.ApiVulkan, previewTransport) == PreviewTransportKind.DmaBuf;
        bool probeOptionalDmaBufExport = !requireDmaBufExport
            && OperatingSystem.IsLinux()
            && RuntimeInformation.ProcessArchitecture == Architecture.X64;
        bool enableDmaBufExport = requireDmaBufExport;
        Instance? instance = null;
        Device? device = null;
        GRVkExtensions? extensions = null;
        GRSharpVkBackendContext? backendContext = null;
        GRContext? context = null;
        IntPtr vulkanLibrary = IntPtr.Zero;
        try
        {
            instance = Instance.Create(null, null, null,
                new ApplicationInfo { ApplicationName = "MakoKaraGenerator", ApplicationVersion = new SharpVk.Version(1, 0, 0),
                    EngineName = "MakoKaraGenerator", EngineVersion = new SharpVk.Version(1, 0, 0), ApiVersion = new SharpVk.Version(1, (requireDmaBufExport || probeOptionalDmaBufExport) ? 2 : 0, 0) },
                null, null, null);
            PhysicalDevice[] physicalDevices = instance.EnumeratePhysicalDevices();
            var candidates = physicalDevices.Select(value =>
            {
                PhysicalDeviceProperties properties = value.GetProperties();
                int graphicsQueueFamily = Array.FindIndex(value.GetQueueFamilyProperties(),
                    family => family.QueueCount > 0 && family.QueueFlags.HasFlag(QueueFlags.Graphics));
                return new DeviceCandidate(properties.DeviceName, properties.DeviceType, graphicsQueueFamily);
            }).ToArray();
            int selectedIndex = SelectGpuIndex(candidates);
            PhysicalDevice physical = physicalDevices[selectedIndex];
            int family = candidates[selectedIndex].GraphicsQueueFamily;
            string[] deviceExtensions = [];
            string[] dmaBufExtensions = ["VK_KHR_external_memory_fd", "VK_EXT_external_memory_dma_buf", "VK_EXT_image_drm_format_modifier", "VK_EXT_queue_family_foreign", "VK_EXT_physical_device_drm"];
            if (requireDmaBufExport)
            {
                if (!OperatingSystem.IsLinux() || RuntimeInformation.ProcessArchitecture != Architecture.X64)
                    throw new GpuPreviewException("GpuPreviewUnsupportedPlatform", "GPU shared DMA-BUF preview requires Linux x64.");
                if ((uint)physical.GetProperties().ApiVersion < 0x00402000)
                    throw new GpuPreviewException("GpuPreviewUnsupportedVulkanVersion", "GPU shared DMA-BUF preview requires Vulkan 1.2.");
                deviceExtensions = dmaBufExtensions;
                var available = physical.EnumerateDeviceExtensionProperties(null).Select(value => value.ExtensionName).ToHashSet(StringComparer.Ordinal);
                if (deviceExtensions.Any(name => !available.Contains(name)))
                    throw new GpuPreviewException("GpuPreviewMissingExtensions", "Vulkan shared preview extensions are unavailable on the selected physical device.");
                if (GpuPreviewNative.AbiVersion() != GpuPreviewNative.Version)
                    throw new GpuPreviewException("GpuPreviewNativeAbiMismatch", "GPU preview native ABI does not match this renderer.");
                _ = SkiaGpuBridge.FlushSurface(IntPtr.Zero, IntPtr.Zero, 0, 0);
                _ = SkiaGpuBridge.GetImageInfo(IntPtr.Zero, out _);
            }
            else if (probeOptionalDmaBufExport && (uint)physical.GetProperties().ApiVersion >= 0x00402000)
            {
                // Linux x64 导出/常规 Vulkan 会话按能力开启 DMA-BUF 扩展以支持零拷贝 VAAPI 硬件编码；不可用时静默保持关闭。
                var available = physical.EnumerateDeviceExtensionProperties(null).Select(value => value.ExtensionName).ToHashSet(StringComparer.Ordinal);
                if (dmaBufExtensions.All(available.Contains))
                {
                    deviceExtensions = dmaBufExtensions;
                    enableDmaBufExport = true;
                }
            }
            DeviceQueueCreateInfo[] queues = [new() { QueueFamilyIndex = (uint)family, QueuePriorities = [1f] }];
            device = physical.CreateDevice(queues,
                null, deviceExtensions.Length == 0 ? null : deviceExtensions, null, null, null, null, null);
            Interlocked.Increment(ref _deviceInitializations);
            Queue queue = device.GetQueue((uint)family, 0);
            Instance stableInstance = instance;
            Device stableDevice = device;
            vulkanLibrary = NativeLibrary.Load(GetVulkanLibraryName());
            var globalGetInstanceProcAddress = Marshal.GetDelegateForFunctionPointer<VkGetInstanceProcAddrDelegate>(
                NativeLibrary.GetExport(vulkanLibrary, "vkGetInstanceProcAddr"));
            GRVkGetProcedureAddressDelegate getRawProc = new((name, vkInstance, vkDevice) =>
                vkDevice != IntPtr.Zero ? stableDevice.GetProcedureAddress(name)
                : vkInstance != IntPtr.Zero ? stableInstance.GetProcedureAddress(name)
                : GlobalProcedure(globalGetInstanceProcAddress, name));
            GRSharpVkGetProcedureAddressDelegate getSharpProc = new((name, vkInstance, vkDevice) =>
            {
                IntPtr rawInstance = vkInstance is null ? IntPtr.Zero : checked((IntPtr)(long)vkInstance.RawHandle.ToUInt64());
                IntPtr rawDevice = vkDevice is null ? IntPtr.Zero : checked((IntPtr)(long)vkDevice.RawHandle.ToUInt64());
                return getRawProc(name, rawInstance, rawDevice);
            });
            extensions = GRVkExtensions.Create(
                getRawProc,
                (IntPtr)instance.RawHandle.ToUInt64(), (IntPtr)physical.RawHandle.ToUInt64(), Array.Empty<string>(), deviceExtensions);
            var properties = physical.GetProperties();
            backendContext = new GRSharpVkBackendContext
            {
                VkInstance = instance,
                VkPhysicalDevice = physical,
                VkDevice = device,
                VkQueue = queue,
                GraphicsQueueIndex = (uint)family,
                MaxAPIVersion = enableDmaBufExport ? 0x00402000u : 0x00400000u,
                Extensions = extensions,
                GetProcedureAddress = getSharpProc,
            };
            context = GRContext.CreateVulkan(backendContext)
                ?? throw new InvalidOperationException("Skia Ganesh 无法基于 Vulkan device 创建 GRContext。");
            // 按设备显存容量与并发设备数动态分配 Ganesh GPU 资源缓存预算，避免多路并行时累计显存膨胀。
            long deviceLocalBytes = QueryDeviceLocalMemoryBytes(physical);
            if (autoExportPixels > 0)
                concurrentDeviceCount = Math.Min(concurrentDeviceCount, ComputeExportLaneLimit(deviceLocalBytes,
                    properties.DeviceType == PhysicalDeviceType.DiscreteGpu, autoExportPixels));
            long resourceCacheLimitBytes = ComputeVulkanResourceCacheLimitBytes(deviceLocalBytes, concurrentDeviceCount);
            context.SetResourceCacheLimit(resourceCacheLimitBytes);
            Interlocked.Increment(ref _contextInitializations);
            var info = new SkiaRenderDeviceInfo("vulkan", $"0x{properties.VendorID:X8}", properties.DeviceName,
                FormatDriverVersion(properties.DriverVersion), FormatApiVersion(properties.ApiVersion));
            var result = new VulkanSkiaRenderDevice(instance, physical, device, queue, extensions, backendContext, context,
                vulkanLibrary, getRawProc, getSharpProc, info, (uint)family, properties.VendorID, properties.DeviceID,
                enableGpuPreview, enableDmaBufExport) { ConcurrentDeviceCount = concurrentDeviceCount };
            instance = null; device = null; extensions = null; context = null;
            backendContext = null; vulkanLibrary = IntPtr.Zero;
            return result;

            static IntPtr GlobalProcedure(VkGetInstanceProcAddrDelegate global, string name)
            {
                IntPtr utf8 = Marshal.StringToCoTaskMemUTF8(name);
                try { return global(IntPtr.Zero, utf8); }
                finally { Marshal.FreeCoTaskMem(utf8); }
            }
        }
        catch (Exception error)
        {
            SkiaNativeResourceCleanup.Run(error,
                () => device?.WaitIdle(),
                () => context?.Dispose(),
                () => backendContext?.Dispose(),
                () => extensions?.Dispose(),
                () => device?.Dispose(),
                () => instance?.Dispose(),
                () => { if (vulkanLibrary != IntPtr.Zero) NativeLibrary.Free(vulkanLibrary); });
            throw new InvalidOperationException($"Vulkan Skia 渲染设备初始化失败；已拒绝回落 CPU：{error.Message}", error);
        }
    }

    internal static int ComputeExportLaneLimit(long deviceLocalMemoryBytes, bool discrete, long pixels)
    {
        const long MiB = 1024 * 1024;
        // 仅给固定输出、临时表面和每设备的最低缓存预留总显存的 1/5，其余留给用户效果和其他进程。
        int maximum = discrete && deviceLocalMemoryBytes >= 6144 * MiB ? 6 : 4;
        if (deviceLocalMemoryBytes <= 0) return maximum;
        long perLane = 96 * MiB + Math.Clamp(pixels, 1, int.MaxValue) * 32;
        return (int)Math.Clamp(deviceLocalMemoryBytes / 5 / perLane, 1, maximum);
    }

    internal static long ComputeVulkanResourceCacheLimitBytes(long deviceLocalMemoryBytes, int concurrentDeviceCount)
    {
        const long minPerDevice = 96L * 1024 * 1024;
        const long maxPerDevice = 512L * 1024 * 1024;
        const long minTotalPool = 128L * 1024 * 1024;
        const long maxTotalPool = 768L * 1024 * 1024;
        const long fallbackTotalPool = 512L * 1024 * 1024;

        int lanes = Math.Max(1, concurrentDeviceCount);
        long totalBudget = deviceLocalMemoryBytes > 0
            ? Math.Clamp(deviceLocalMemoryBytes / 8, minTotalPool, maxTotalPool)
            : fallbackTotalPool;
        return Math.Clamp(totalBudget / lanes, minPerDevice, maxPerDevice);
    }

    private static long QueryDeviceLocalMemoryBytes(PhysicalDevice physical)
    {
        try
        {
            var memProps = physical.GetMemoryProperties();
            if (memProps.MemoryHeaps is null || memProps.MemoryHeaps.Length == 0) return 0;
            long total = 0;
            foreach (var heap in memProps.MemoryHeaps)
            {
                if (heap.Flags.HasFlag(MemoryHeapFlags.DeviceLocal))
                    total = checked(total + (long)(ulong)heap.Size);
            }
            return total;
        }
        catch
        {
            return 0;
        }
    }

    internal static string GetVulkanLibraryName() =>
        OperatingSystem.IsWindows() ? "vulkan-1.dll"
        : OperatingSystem.IsMacOS() ? "libvulkan.1.dylib"
        : "libvulkan.so.1";

    internal readonly record struct DeviceCandidate(string Name, PhysicalDeviceType Type, int GraphicsQueueFamily);

    public SKImage? CreateTextureImage(SKImage image, bool mipmapped)
    {
        ArgumentNullException.ThrowIfNull(image);
        lock (SynchronizationRoot)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            var texture = image.ToTextureImage(_context, mipmapped, true);
            if (texture is null || texture.IsTextureBacked) return texture;
            if (!ReferenceEquals(texture, image)) texture.Dispose();
            throw new InvalidOperationException("Vulkan 上传未返回真实纹理。");
        }
    }

    internal static int SelectGpuIndex(IReadOnlyList<DeviceCandidate> candidates)
    {
        int selected = -1;
        int selectedPriority = 0;
        for (int index = 0; index < candidates.Count; index++)
        {
            DeviceCandidate candidate = candidates[index];
            int priority = candidate.Type switch
            {
                PhysicalDeviceType.DiscreteGpu => 3,
                PhysicalDeviceType.IntegratedGpu => 2,
                PhysicalDeviceType.VirtualGpu => 1,
                _ => 0,
            };
            if (candidate.GraphicsQueueFamily < 0 || priority <= selectedPriority) continue;
            selected = index;
            selectedPriority = priority;
        }
        if (selected >= 0) return selected;

        string available = candidates.Count == 0 ? "无 physical device" : string.Join("；",
            candidates.Select(value => $"{value.Name} ({value.Type}, graphicsQueueFamily={value.GraphicsQueueFamily})"));
        throw new InvalidOperationException(
            $"Vulkan 没有带 graphics queue 的集成、独立或虚拟 GPU；CPU/软件设备不支持显式 GPU 渲染。已枚举：{available}。");
    }

    // Vulkan driverVersion has vendor-defined encoding. Preserve the exact bits rather
    // than presenting SharpVk.Version's generic decode as a vendor's semantic version.
    internal static string FormatDriverVersion(SharpVk.Version version) => $"raw:0x{(uint)version:X8}";

    internal static string FormatApiVersion(SharpVk.Version version)
    {
        uint raw = (uint)version;
        uint variant = raw >> 29;
        string value = $"{(raw >> 22) & 0x7f}.{(raw >> 12) & 0x3ff}.{raw & 0xfff}";
        return variant == 0 ? value : $"{value} (variant {variant})";
    }

    internal VulkanNv12Readback? TryCreateNv12Readback(RenderTarget target)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        return VulkanNv12Readback.TryCreate(_device, _physicalDevice, _queue, _queueFamily, _context, target);
    }

    internal GpuExportNative.Context CreateGpuExportContext()
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        return new GpuExportNative.Context
        {
            Size = (uint)Marshal.SizeOf<GpuExportNative.Context>(),
            Version = GpuExportNative.Version,
            Instance = _instance.RawHandle.ToUInt64(),
            PhysicalDevice = _physicalDevice.RawHandle.ToUInt64(),
            Device = _device.RawHandle.ToUInt64(),
            Queue = _queue.RawHandle.ToUInt64(),
            QueueFamily = _queueFamily,
            Reserved = 0,
        };
    }

    public SKSurface CreateSurface(SKImageInfo imageInfo)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        return SKSurface.Create(_context, true, imageInfo)
            ?? throw new InvalidOperationException($"Vulkan Skia 无法创建 GPU 表面（{imageInfo.Width}×{imageInfo.Height}）。");
    }

    public void FlushAndSubmit(SKSurface surface)
    {
        ArgumentNullException.ThrowIfNull(surface);
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var submission = PerformanceTelemetry.Measure(PerformancePhase.GpuSubmit);
        surface.Flush();
        _context.Flush();
        _context.Submit(true);
    }

    public void SubmitWithoutWait(SKSurface surface)
    {
        ArgumentNullException.ThrowIfNull(surface);
        ObjectDisposedException.ThrowIf(_disposed, this);
    }

    public SKImage? RasterizeImage(SKImage image)
    {
        ArgumentNullException.ThrowIfNull(image);
        ObjectDisposedException.ThrowIf(_disposed, this);
        using (PerformanceTelemetry.Measure(PerformancePhase.GpuSubmit))
        {
            _context.Flush();
            _context.Submit(true);
        }
        return image.ToRasterImage(true);
    }

    public bool ReadPixels(SKSurface surface, SKImageInfo imageInfo, IntPtr destination, int rowBytes)
    {
        ArgumentNullException.ThrowIfNull(surface);
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Readback);
        SkiaReadbackTelemetry.Record(false, imageInfo);
        return surface.ReadPixels(imageInfo, destination, rowBytes, 0, 0);
    }

    public bool ReadPixels(SKImage image, SKImageInfo imageInfo, IntPtr destination, int rowBytes)
    {
        ArgumentNullException.ThrowIfNull(image);
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Readback);
        SkiaReadbackTelemetry.Record(true, imageInfo);
        using (PerformanceTelemetry.Measure(PerformancePhase.GpuSubmit))
        {
            _context.Flush();
            _context.Submit(true);
        }
        SKImage? raster = image.ToRasterImage(true);
        if (raster is null) return false;
        try { return raster.ReadPixels(imageInfo, destination, rowBytes, 0, 0); }
        finally { if (!ReferenceEquals(raster, image)) raster.Dispose(); }
    }

    public bool ReadOwnedImagePixels(SKImage image, SKImageInfo imageInfo, IntPtr destination, int rowBytes)
    {
        ArgumentNullException.ThrowIfNull(image);
        ObjectDisposedException.ThrowIf(_disposed, this);
        using var colorSpace = image.ColorSpace;
        bool sameFormat = image.Width == imageInfo.Width && image.Height == imageInfo.Height
            && image.AlphaType == imageInfo.AlphaType
            && ((image.ColorType == SKColorType.Bgra8888 && imageInfo.ColorType == SKColorType.Bgra8888 && colorSpace?.IsSrgb == true && imageInfo.ColorSpace is null)
                || (image.ColorType == SKColorType.RgbaF16 && imageInfo.ColorType == SKColorType.RgbaF16
                    && (imageInfo.ColorSpace is null || ReferenceEquals(imageInfo.ColorSpace, colorSpace) || (colorSpace?.IsSrgb == false && imageInfo.ColorSpace.IsSrgb == false))));
        if (!sameFormat)
            return ReadPixels(image, imageInfo, destination, rowBytes);

        using var performance = PerformanceTelemetry.Measure(PerformancePhase.Readback);
        SkiaReadbackTelemetry.Record(true, imageInfo);
        // 同设备、同格式的快照由 Ganesh 同步读回，读到目标内存后才返回。
        // 提前同步整个上下文会在每个中间产物读回前额外阻塞一次。
        // Skia treats a null destination color space as the image's color space.
        // Explicitly matching it avoids the expensive raster intermediate without
        // changing the requested pixel encoding.
        var readInfo = imageInfo.ColorSpace is null && colorSpace is not null
            ? imageInfo.WithColorSpace(colorSpace) : imageInfo;
        return image.ReadPixels(readInfo, destination, rowBytes, 0, 0);
    }

    public void Dispose()
    {
        lock (SynchronizationRoot) DisposeCore();
    }

    private void DisposeCore()
    {
        if (_disposed) return;
        _disposed = true;
        Exception? error = SkiaNativeResourceCleanup.Run(null,
            _device.WaitIdle,
            _context.Dispose,
            _backendContext.Dispose,
            _extensions.Dispose,
            _device.Dispose,
            _instance.Dispose,
            () => NativeLibrary.Free(_vulkanLibrary));
        if (error is not null) ExceptionDispatchInfo.Capture(error).Throw();
    }

    internal VulkanGpuFramePool CreateBorrowedDmaBufPool(RenderTarget target, ulong producerEpoch, ulong generation,
        ulong maximumAllocationBytes, Action failStream)
    {
        lock (SynchronizationRoot)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (!SupportsDmaBufExport)
                throw new GpuPreviewException("GpuPreviewUnavailable", "This Vulkan device did not enable DMA-BUF shared export.");
            GpuPreviewNative.Context context = new()
            {
                Size = (uint)Marshal.SizeOf<GpuPreviewNative.Context>(), Version = 1,
                Instance = _instance.RawHandle.ToUInt64(), PhysicalDevice = _physicalDevice.RawHandle.ToUInt64(),
                Device = _device.RawHandle.ToUInt64(), Queue = _queue.RawHandle.ToUInt64(),
                QueueFamily = _queueFamily, EnabledExtensions = GpuPreviewNative.RequiredExtensions,
            };
            return new VulkanGpuFramePool(SynchronizationRoot, context, target, producerEpoch, generation, maximumAllocationBytes, () =>
            {
                _gpuPreviewFailed = true;
                failStream();
            });
        }
    }

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    private delegate IntPtr VkGetInstanceProcAddrDelegate(IntPtr instance, IntPtr name);
}

internal static class SharpVkNativeLoader
{
    private static readonly Lazy<bool> Installation = new(InstallResolver, LazyThreadSafetyMode.ExecutionAndPublication);

    public static void EnsureInstalled() => _ = Installation.Value;

    private static bool InstallResolver()
    {
        if (!OperatingSystem.IsLinux())
            return true;
        try
        {
            NativeLibrary.SetDllImportResolver(typeof(Instance).Assembly, static (name, assembly, searchPath) =>
                name == "libdl.so" ? NativeLibrary.Load("libdl.so.2") : IntPtr.Zero);
        }
        catch (InvalidOperationException)
        {
            // A host may have installed an equivalent resolver before this backend is loaded.
        }
        return true;
    }
}

internal static class SkiaNativeResourceCleanup
{
    internal const string SecondaryFailuresKey = "VulkanCleanupFailures";

    // All native owners must be released even after WaitIdle/device loss or a failed
    // partial initialization. Retain the original failure and its stack for callers.
    internal static Exception? Run(Exception? primaryFailure, params Action[] release)
    {
        List<Exception>? secondaryFailures = null;
        foreach (Action step in release)
        {
            try { step(); }
            catch (Exception error)
            {
                if (primaryFailure is null) primaryFailure = error;
                else (secondaryFailures ??= []).Add(error);
            }
        }
        if (secondaryFailures is not null)
            primaryFailure!.Data[SecondaryFailuresKey] = secondaryFailures.ToArray();
        return primaryFailure;
    }
}
