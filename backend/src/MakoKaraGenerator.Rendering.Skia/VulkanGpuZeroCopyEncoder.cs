using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>
/// 持有单次 Linux Vulkan DMA-BUF → VAAPI 零拷贝编码会话及 SkiaSharp 包装的 packed-NV12 GPU 渲染目标。
/// </summary>
internal sealed class VulkanGpuZeroCopyEncoder : IDisposable
{
    private const uint VkImageLayoutColorAttachmentOptimal = 2;

    private readonly VulkanSkiaRenderDevice _device;
    private readonly string _outputPath;
    private readonly long? _maximumOutputBytes;
    private IntPtr _session;
    private GRBackendRenderTarget? _backendTarget;
    private SKSurface? _packedNv12Surface;
    private bool _finished;
    private bool _disposed;
    private int _framesWritten;
    private long _nextSizeRead;
    private long _cachedOutputBytes;

    private VulkanGpuZeroCopyEncoder(
        VulkanSkiaRenderDevice device,
        string outputPath,
        long? maximumOutputBytes,
        IntPtr session,
        GRBackendRenderTarget backendTarget,
        SKSurface packedNv12Surface,
        string hardwareEncoderSettings)
    {
        _device = device;
        _outputPath = outputPath;
        _maximumOutputBytes = maximumOutputBytes;
        _session = session;
        _backendTarget = backendTarget;
        _packedNv12Surface = packedNv12Surface;
        HardwareEncoderSettings = hardwareEncoderSettings;
    }

    internal SKSurface PackedNv12Surface => _packedNv12Surface
        ?? throw new ObjectDisposedException(nameof(VulkanGpuZeroCopyEncoder));

    internal static string ActualVideoEncoder => "h264_vaapi";
    internal string HardwareEncoderSettings { get; }
    internal int FramesWritten => Volatile.Read(ref _framesWritten);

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

    internal static VulkanGpuZeroCopyEncoder? TryCreate(
        VulkanSkiaRenderDevice device,
        GpuZeroCopyExportConfig config)
    {
        ArgumentNullException.ThrowIfNull(device);
        ArgumentNullException.ThrowIfNull(config);
        if (!OperatingSystem.IsLinux() || !device.SupportsDmaBufExport || !GpuExportNative.IsAvailable)
            return null;
        if (config.Width < 256 || config.Height < 144 || config.Width % 4 != 0 || config.Height % 2 != 0)
            return null;

        lock (device.SynchronizationRoot)
        {
            IntPtr vaapiPtr = string.IsNullOrWhiteSpace(config.VaapiDevicePath)
                ? IntPtr.Zero
                : Marshal.StringToCoTaskMemUTF8(config.VaapiDevicePath);
            IntPtr outPtr = Marshal.StringToCoTaskMemUTF8(config.OutputPath);
            IntPtr session = IntPtr.Zero;
            GRBackendRenderTarget? backendTarget = null;
            SKSurface? surface = null;
            try
            {
                var ctx = device.CreateGpuExportContext();
                var nativeCfg = new GpuExportNative.Config
                {
                    Size = (uint)Marshal.SizeOf<GpuExportNative.Config>(),
                    Version = GpuExportNative.Version,
                    Width = checked((uint)config.Width),
                    Height = checked((uint)config.Height),
                    FpsNum = checked((uint)config.FpsNumerator),
                    FpsDen = checked((uint)config.FpsDenominator),
                    Qp = config.Qp,
                    SlotCount = 2,
                    VaapiDevicePath = vaapiPtr,
                    OutputPath = outPtr,
                };
                var target = GpuExportNative.TargetInfo.Create();
                var error = GpuExportNative.Error.Create();
                var status = GpuExportNative.Create(in ctx, in nativeCfg, out session, ref target, ref error);
                if (status != GpuExportNative.Status.Ok || session == IntPtr.Zero)
                    return null;

                var vkInfo = new GRVkImageInfo
                {
                    Image = target.VkImage,
                    Alloc = new GRVkAlloc
                    {
                        Memory = target.VkDeviceMemory,
                        Offset = 0,
                        Size = target.AllocationBytes,
                        Flags = 0,
                    },
                    ImageTiling = target.VkTiling,
                    ImageLayout = target.VkInitialLayout,
                    Format = target.VkFormat,
                    ImageUsageFlags = target.VkUsage,
                    SampleCount = 1,
                    LevelCount = 1,
                    CurrentQueueFamily = target.QueueFamily,
                    Protected = false,
                    SharingMode = 0,
                };
                backendTarget = new GRBackendRenderTarget(
                    checked((int)target.Width),
                    checked((int)target.Height),
                    vkInfo);
                surface = SKSurface.Create(
                    device.GrContext,
                    backendTarget,
                    GRSurfaceOrigin.TopLeft,
                    SKColorType.Rgba8888);
                if (surface is null)
                {
                    backendTarget.Dispose();
                    GpuExportNative.Destroy(session);
                    TryDeleteFileQuietly(config.OutputPath);
                    return null;
                }

                string settings = string.Create(
                    CultureInfo.InvariantCulture,
                    $"h264_vaapi (Vulkan DMA-BUF zero-copy) -qp {config.Qp}");
                var result = new VulkanGpuZeroCopyEncoder(
                    device,
                    config.OutputPath,
                    config.MaximumOutputBytes,
                    session,
                    backendTarget,
                    surface,
                    settings);
                session = IntPtr.Zero;
                backendTarget = null;
                surface = null;
                return result;
            }
            catch
            {
                surface?.Dispose();
                backendTarget?.Dispose();
                if (session != IntPtr.Zero) GpuExportNative.Destroy(session);
                TryDeleteFileQuietly(config.OutputPath);
                return null;
            }
            finally
            {
                if (vaapiPtr != IntPtr.Zero) Marshal.FreeCoTaskMem(vaapiPtr);
                Marshal.FreeCoTaskMem(outPtr);
            }
        }
    }

    internal void SubmitFrame(long pts, bool repeatPrevious)
    {
        lock (_device.SynchronizationRoot)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (!repeatPrevious)
            {
                _packedNv12Surface!.Flush();
                _device.GrContext.Flush();
                _device.GrContext.Submit(false);
            }
            var error = GpuExportNative.Error.Create();
            var status = GpuExportNative.SubmitFrame(
                _session,
                pts,
                repeatPrevious ? 1u : 0u,
                VkImageLayoutColorAttachmentOptimal,
                ref error);
            if (status != GpuExportNative.Status.Ok)
                throw new IOException($"Vulkan DMA-BUF 零拷贝编码提交帧失败（{status}/{error.NativeCode}）：{error.Message}");

            int written = Interlocked.Increment(ref _framesWritten);
            if (_maximumOutputBytes is { } limit && (written & 7) == 0)
            {
                long actual = TryReadActualFileLength(_outputPath);
                Volatile.Write(ref _cachedOutputBytes, actual);
                if (actual > limit)
                    throw new IOException($"零拷贝编码输出体积（{actual} 字节）超过允许上限（{limit} 字节）。");
            }
        }
    }

    internal GpuZeroCopyExportStats Finish()
    {
        lock (_device.SynchronizationRoot)
        {
            ObjectDisposedException.ThrowIf(_disposed, this);
            if (_finished)
                throw new InvalidOperationException("零拷贝编码会话已经完成。");
            _finished = true;
            var stats = GpuExportNative.Stats.Create();
            var error = GpuExportNative.Error.Create();
            var status = GpuExportNative.Finish(_session, ref stats, ref error);
            if (status != GpuExportNative.Status.Ok)
                throw new IOException($"Vulkan DMA-BUF 零拷贝编码完成封装失败（{status}/{error.NativeCode}）：{error.Message}");

            long fileSize = TryReadActualFileLength(_outputPath);
            Volatile.Write(ref _cachedOutputBytes, fileSize);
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
        lock (_device.SynchronizationRoot)
        {
            if (_disposed) return;
            _disposed = true;
            _packedNv12Surface?.Dispose();
            _packedNv12Surface = null;
            _backendTarget?.Dispose();
            _backendTarget = null;
            if (_session != IntPtr.Zero)
            {
                GpuExportNative.Destroy(_session);
                _session = IntPtr.Zero;
            }
            if (!_finished)
                TryDeleteFileQuietly(_outputPath);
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
