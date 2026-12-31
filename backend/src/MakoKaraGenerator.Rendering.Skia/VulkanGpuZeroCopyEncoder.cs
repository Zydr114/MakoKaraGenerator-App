using System.Diagnostics;
using System.Globalization;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>
/// 持有单次多路 Linux Vulkan DMA-BUF → 共享异步 VAAPI 编码会话及各路 SkiaSharp packed-NV12 GPU 渲染目标。
/// </summary>
internal sealed class VulkanGpuZeroCopyEncoder : IDisposable
{
    private const uint VkImageLayoutColorAttachmentOptimal = 2;

    private readonly VulkanSkiaRenderDevice[] _devices;
    private readonly GRBackendRenderTarget?[] _backendTargets;
    private readonly SKSurface?[] _packedNv12Surfaces;
    private readonly string _outputPath;
    private readonly bool _ownsOutputPath;
    private readonly long? _maximumOutputBytes;
    private readonly object _lifecycleGate = new();
    private readonly object _cancelGate = new();
    private IntPtr _session;
    private IntPtr _cancelSession;
    private bool _finishAttempted;
    private bool _finishSucceeded;
    private bool _disposed;
    private int _framesWritten;
    private long _nextSizeRead;
    private long _cachedOutputBytes;

    private VulkanGpuZeroCopyEncoder(
        VulkanSkiaRenderDevice[] devices,
        string outputPath,
        bool ownsOutputPath,
        long? maximumOutputBytes,
        IntPtr session,
        GRBackendRenderTarget?[] backendTargets,
        SKSurface?[] packedNv12Surfaces,
        string hardwareEncoderSettings)
    {
        _devices = devices;
        _outputPath = outputPath;
        _ownsOutputPath = ownsOutputPath;
        _maximumOutputBytes = maximumOutputBytes;
        _session = session;
        _cancelSession = session;
        _backendTargets = backendTargets;
        _packedNv12Surfaces = packedNv12Surfaces;
        HardwareEncoderSettings = hardwareEncoderSettings;
    }

    internal static string ActualVideoEncoder => "h264_vaapi";
    internal string HardwareEncoderSettings { get; }
    internal int LaneCount => _devices.Length;
    internal int FramesWritten => Volatile.Read(ref _framesWritten);

    internal SKSurface GetPackedNv12Surface(int laneIndex)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
        return _packedNv12Surfaces[laneIndex]
            ?? throw new ObjectDisposedException(nameof(VulkanGpuZeroCopyEncoder));
    }

    internal long CurrentOutputBytes
    {
        get
        {
            long now = Stopwatch.GetTimestamp();
            long next = Volatile.Read(ref _nextSizeRead);
            if (now >= next && Interlocked.CompareExchange(ref _nextSizeRead, now + Stopwatch.Frequency / 5, next) == next)
                Volatile.Write(ref _cachedOutputBytes, TryReadActualFileLength(_outputPath));
            return Volatile.Read(ref _cachedOutputBytes);
        }
    }

    internal static VulkanGpuZeroCopyEncoder? TryCreateMulti(
        IReadOnlyList<VulkanSkiaRenderDevice> devices,
        GpuZeroCopyExportConfig config)
    {
        ArgumentNullException.ThrowIfNull(devices);
        ArgumentNullException.ThrowIfNull(config);
        if (devices.Count == 0 || devices.Count > 8)
            return null;
        if (!OperatingSystem.IsLinux() || !GpuExportNative.IsAvailable)
            return null;
        if (config.Width < 256 || config.Height < 144 || config.Width % 4 != 0 || config.Height % 2 != 0)
            return null;
        for (int i = 0; i < devices.Count; i++)
        {
            if (!devices[i].SupportsDmaBufExport)
                return null;
        }

        VulkanSkiaRenderDevice[] deviceArray = [.. devices];
        var contexts = new GpuExportNative.Context[deviceArray.Length];
        var targets = new GpuExportNative.TargetInfo[deviceArray.Length];
        for (int i = 0; i < deviceArray.Length; i++)
        {
            lock (deviceArray[i].SynchronizationRoot)
                contexts[i] = deviceArray[i].CreateGpuExportContext();
            targets[i] = GpuExportNative.TargetInfo.Create();
        }

        bool existedBefore = File.Exists(config.OutputPath);
        IntPtr vaapiPtr = string.IsNullOrWhiteSpace(config.VaapiDevicePath)
            ? IntPtr.Zero
            : Marshal.StringToCoTaskMemUTF8(config.VaapiDevicePath);
        IntPtr outPtr = Marshal.StringToCoTaskMemUTF8(config.OutputPath);
        IntPtr session = IntPtr.Zero;
        var backendTargets = new GRBackendRenderTarget?[deviceArray.Length];
        var surfaces = new SKSurface?[deviceArray.Length];
        try
        {
            var nativeCfg = new GpuExportNative.Config
            {
                Size = (uint)Marshal.SizeOf<GpuExportNative.Config>(),
                Version = GpuExportNative.Version,
                Width = checked((uint)config.Width),
                Height = checked((uint)config.Height),
                FpsNum = checked((uint)config.FpsNumerator),
                FpsDen = checked((uint)config.FpsDenominator),
                Qp = config.Qp,
                SlotsPerLane = 2,
                VaapiDevicePath = vaapiPtr,
                OutputPath = outPtr,
            };
            var error = GpuExportNative.Error.Create();
            var status = GpuExportNative.CreateMulti(contexts, in nativeCfg, out session, targets, ref error);
            if (status != GpuExportNative.Status.Ok || session == IntPtr.Zero)
            {
                if (session != IntPtr.Zero) GpuExportNative.Destroy(session);
                if (!existedBefore) TryDeleteFileQuietly(config.OutputPath);
                return null;
            }

            for (int i = 0; i < deviceArray.Length; i++)
            {
                lock (deviceArray[i].SynchronizationRoot)
                {
                    var t = targets[i];
                    var vkInfo = new GRVkImageInfo
                    {
                        Image = t.VkImage,
                        Alloc = new GRVkAlloc
                        {
                            Memory = t.VkDeviceMemory,
                            Offset = 0,
                            Size = t.AllocationBytes,
                            Flags = 0,
                        },
                        ImageTiling = t.VkTiling,
                        ImageLayout = t.VkInitialLayout,
                        Format = t.VkFormat,
                        ImageUsageFlags = t.VkUsage,
                        SampleCount = 1,
                        LevelCount = 1,
                        CurrentQueueFamily = t.QueueFamily,
                        Protected = false,
                        SharingMode = 0,
                    };
                    backendTargets[i] = new GRBackendRenderTarget(checked((int)t.Width), checked((int)t.Height), vkInfo);
                    surfaces[i] = SKSurface.Create(
                        deviceArray[i].GrContext,
                        backendTargets[i],
                        GRSurfaceOrigin.TopLeft,
                        SKColorType.Rgba8888);
                    if (surfaces[i] is null)
                        throw new InvalidOperationException($"无法为 Vulkan lane {i} 创建 packed-NV12 渲染表面。");
                }
            }

            string settings = string.Create(
                CultureInfo.InvariantCulture,
                $"h264_vaapi (Vulkan DMA-BUF zero-copy, {deviceArray.Length} lanes) -qp {config.Qp}");
            var result = new VulkanGpuZeroCopyEncoder(
                deviceArray,
                config.OutputPath,
                ownsOutputPath: !existedBefore,
                config.MaximumOutputBytes,
                session,
                backendTargets,
                surfaces,
                settings);
            session = IntPtr.Zero;
            return result;
        }
        catch
        {
            for (int i = 0; i < deviceArray.Length; i++)
            {
                lock (deviceArray[i].SynchronizationRoot)
                {
                    surfaces[i]?.Dispose();
                    backendTargets[i]?.Dispose();
                }
            }
            if (session != IntPtr.Zero) GpuExportNative.Destroy(session);
            if (!existedBefore) TryDeleteFileQuietly(config.OutputPath);
            return null;
        }
        finally
        {
            if (vaapiPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(vaapiPtr);
            Marshal.FreeCoTaskMem(outPtr);
        }
    }

    internal void Cancel()
    {
        lock (_cancelGate)
        {
            if (_cancelSession != IntPtr.Zero)
                GpuExportNative.Cancel(_cancelSession);
        }
    }

    internal uint AcquireLaneSlot(int laneIndex, CancellationToken cancellationToken = default)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
        cancellationToken.ThrowIfCancellationRequested();
        using var registration = cancellationToken.CanBeCanceled
            ? cancellationToken.Register(static state => ((VulkanGpuZeroCopyEncoder)state!).Cancel(), this)
            : default;
        var error = GpuExportNative.Error.Create();
        var status = GpuExportNative.AcquireLaneSlot(_session, checked((uint)laneIndex), out uint slotIndex, ref error);
        if (status == GpuExportNative.Status.Cancelled)
            throw new OperationCanceledException(cancellationToken.IsCancellationRequested ? cancellationToken : CancellationToken.None);
        if (status != GpuExportNative.Status.Ok)
            throw new IOException($"Vulkan DMA-BUF 零拷贝获取槽位失败（{status}/{error.NativeCode}）：{error.Message}");
        return slotIndex;
    }

    internal void FlushAndCopyLaneSlot(int laneIndex, uint slotIndex)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
        VulkanSkiaRenderDevice device = _devices[laneIndex];
        lock (device.SynchronizationRoot)
        {
            ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
            _packedNv12Surfaces[laneIndex]!.Flush();
            device.GrContext.Flush();
            device.GrContext.Submit(false);
            var error = GpuExportNative.Error.Create();
            var status = GpuExportNative.CopyLaneSlot(
                _session,
                checked((uint)laneIndex),
                slotIndex,
                VkImageLayoutColorAttachmentOptimal,
                ref error);
            if (status == GpuExportNative.Status.Cancelled)
                throw new OperationCanceledException("Vulkan DMA-BUF 零拷贝导出已取消。");
            if (status != GpuExportNative.Status.Ok)
                throw new IOException($"Vulkan DMA-BUF 零拷贝显存复制失败（{status}/{error.NativeCode}）：{error.Message}");
        }
    }

    internal void EnqueueFrame(long pts, int laneIndex, uint slotIndex, bool repeatPrevious)
    {
        ObjectDisposedException.ThrowIf(Volatile.Read(ref _disposed), this);
        // 有序入队为单写者。必须在转交槽位前做可能失败的检查，否则调用方会把消费中的槽位误当成未提交而归还。
        int written = Volatile.Read(ref _framesWritten) + 1;
        if (_maximumOutputBytes is { } limit && (written & 7) == 0)
        {
            long actual = TryReadActualFileLength(_outputPath);
            Volatile.Write(ref _cachedOutputBytes, actual);
            if (actual > limit)
                throw new IOException($"零拷贝编码输出体积（{actual} 字节）超过允许上限（{limit} 字节）。");
        }

        var error = GpuExportNative.Error.Create();
        var status = GpuExportNative.EnqueueFrame(
            _session,
            pts,
            checked((uint)laneIndex),
            slotIndex,
            repeatPrevious ? 1u : 0u,
            ref error);
        if (status == GpuExportNative.Status.Cancelled)
            throw new OperationCanceledException("Vulkan DMA-BUF 零拷贝导出已取消。");
        if (status != GpuExportNative.Status.Ok)
            throw new IOException($"Vulkan DMA-BUF 零拷贝帧入队失败（{status}/{error.NativeCode}）：{error.Message}");

        Volatile.Write(ref _framesWritten, written);
    }

    internal void ReleaseLaneSlot(int laneIndex, uint slotIndex)
    {
        if (Volatile.Read(ref _disposed) || _session == IntPtr.Zero) return;
        GpuExportNative.ReleaseLaneSlot(_session, checked((uint)laneIndex), slotIndex);
    }

    internal GpuZeroCopyExportStats Finish()
    {
        lock (_lifecycleGate)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_finishAttempted)
                throw new InvalidOperationException("零拷贝编码会话已经完成或已尝试结束。");
            _finishAttempted = true;
            var stats = GpuExportNative.Stats.Create();
            var error = GpuExportNative.Error.Create();
            var status = GpuExportNative.Finish(_session, ref stats, ref error);
            if (status != GpuExportNative.Status.Ok)
                throw new IOException($"Vulkan DMA-BUF 零拷贝编码完成封装失败（{status}/{error.NativeCode}）：{error.Message}");

            long fileSize = TryReadActualFileLength(_outputPath);
            Volatile.Write(ref _cachedOutputBytes, fileSize);
            if (_maximumOutputBytes is { } limit && fileSize > limit)
                throw new IOException($"零拷贝编码最终输出体积（{fileSize} 字节）超过允许上限（{limit} 字节）。");
            _finishSucceeded = true;
            return new GpuZeroCopyExportStats(
                checked((int)stats.FramesSubmitted),
                fileSize,
                checked((long)stats.GpuCopies),
                checked((long)stats.FramesRepeated),
                checked((long)stats.CpuReadbacks));
        }
    }

    public void Dispose()
    {
        lock (_lifecycleGate)
        {
            if (_disposed) return;
            _disposed = true;
            lock (_cancelGate)
            {
                if (_cancelSession != IntPtr.Zero)
                {
                    GpuExportNative.Cancel(_cancelSession);
                    _cancelSession = IntPtr.Zero;
                }
            }
            // 成功结束时编码线程已等过所有复制 fence。异常时 Skia 可能已提交绘制，
            // 但原生复制在提交 fence 前就被取消。先排空每个绘制队列，再归还外部图像。
            Exception? failure = null;
            for (int i = 0; i < _devices.Length; i++)
            {
                var device = _devices[i];
                lock (device.SynchronizationRoot)
                {
                    var surface = _packedNv12Surfaces[i];
                    var target = _backendTargets[i];
                    failure = SkiaNativeResourceCleanup.Run(failure,
                        () => { if (!_finishSucceeded && surface is not null) device.FlushAndSubmit(surface); },
                        () => surface?.Dispose(),
                        () => target?.Dispose());
                    _packedNv12Surfaces[i] = null;
                    _backendTargets[i] = null;
                }
            }
            // 原生会话拥有 staging_image，必须活到所有 Skia 包装表面释放以后。
            if (_session != IntPtr.Zero)
            {
                failure = SkiaNativeResourceCleanup.Run(failure, () => GpuExportNative.Destroy(_session));
                _session = IntPtr.Zero;
            }
            if (!_finishSucceeded && _ownsOutputPath)
                TryDeleteFileQuietly(_outputPath);
            if (failure is not null) ExceptionDispatchInfo.Capture(failure).Throw();
        }
    }

    private static long TryReadActualFileLength(string path)
    {
        try
        {
            using FileStream stream = new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            return stream.Length;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or IOException or UnauthorizedAccessException)
        {
            return 0L;
        }
    }

    private static void TryDeleteFileQuietly(string path)
    {
        try
        {
            if (File.Exists(path)) File.Delete(path);
        }
        catch { }
    }
}
