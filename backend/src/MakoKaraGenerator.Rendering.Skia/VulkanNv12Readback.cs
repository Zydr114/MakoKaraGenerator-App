using System.Buffers;
using System.Runtime.ExceptionServices;
using SharpVk;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Skia;

/// <summary>
/// 非零拷贝导出使用的 Vulkan NV12 读回。绘制与复制按同一 VkQueue 的屏障排序，
/// CPU 只在读取当前槽位前等其 fence。后一帧可在另一槽位上继续准备和提交。
/// </summary>
internal sealed class VulkanNv12Readback : IDisposable
{
    // 独立进程导出基准用前后差值区分双缓冲读回和能力不足时的同步回退。
    private static long _completedCopies;
    internal static long CompletedCopies => Interlocked.Read(ref _completedCopies);

    private const ImageUsageFlags Usage = ImageUsageFlags.ColorAttachment | ImageUsageFlags.TransferSource
        | ImageUsageFlags.TransferDestination | ImageUsageFlags.Sampled;
    private const Format PackedFormat = Format.R8G8B8A8UNorm;
    private readonly Device _device;
    private readonly SharpVk.Queue _queue;
    private readonly GRContext _context;
    private readonly Slot[] _slots = [new(), new()];
    private readonly Stack<Slot> _available = new(2);
    private readonly object _gate = new();
    private readonly int _length;
    private Image? _image;
    private DeviceMemory? _imageMemory;
    private CommandPool? _pool;
    private GRBackendRenderTarget? _target;
    private SKSurface? _surface;
    private bool _disposed;
    private bool _failed;

    private VulkanNv12Readback(Device device, SharpVk.Queue queue, GRContext context, RenderTarget target)
    {
        _device = device;
        _queue = queue;
        _context = context;
        Target = target;
        _length = checked(target.PixelWidth * target.PixelHeight * 3 / 2);
    }

    internal RenderTarget Target { get; }

    internal static VulkanNv12Readback? TryCreate(Device device, PhysicalDevice physical,
        SharpVk.Queue queue, uint family, GRContext context, RenderTarget target)
    {
        if (target.PixelWidth <= 0 || target.PixelHeight <= 0 || (target.PixelWidth & 3) != 0 || (target.PixelHeight & 1) != 0)
            return null;
        var owner = new VulkanNv12Readback(device, queue, context, target);
        try
        {
            owner.Initialize(physical.GetMemoryProperties().MemoryTypes, family);
            return owner;
        }
        catch (Exception error) when (error is NotSupportedException or FormatNotSupportedException
            or OutOfDeviceMemoryException or MemoryMapFailedException)
        {
            // 没有可缓存、一致的 CPU 映射内存时保留 Skia 同步读回。设备丢失和绘制错误仍上报。
            owner.Dispose();
            return null;
        }
        catch (Exception error)
        {
            SkiaNativeResourceCleanup.Run(error, owner.Dispose);
            throw;
        }
    }

    private void Initialize(MemoryType[] memoryTypes, uint family)
    {
        var extent = new Extent3D
        {
            Width = checked((uint)(Target.PixelWidth / 4)),
            Height = checked((uint)(Target.PixelHeight * 3 / 2)),
            Depth = 1,
        };
        _image = _device.CreateImage(ImageType.Image2d, PackedFormat, extent, 1, 1, SampleCountFlags.SampleCount1,
            ImageTiling.Optimal, Usage, SharingMode.Exclusive, null, ImageLayout.Undefined);
        var imageRequirements = _image.GetMemoryRequirements();
        _imageMemory = Allocate(imageRequirements, MemoryPropertyFlags.DeviceLocal);
        _image.BindMemory(_imageMemory, 0);
        _pool = _device.CreateCommandPool(family);
        var commands = _device.AllocateCommandBuffers(_pool, CommandBufferLevel.Primary, checked((uint)_slots.Length));

        for (int i = 0; i < _slots.Length; i++)
        {
            Slot slot = _slots[i];
            slot.Buffer = _device.CreateBuffer((ulong)_length, BufferUsageFlags.TransferDestination, SharingMode.Exclusive, null);
            slot.Memory = Allocate(slot.Buffer.GetMemoryRequirements(),
                MemoryPropertyFlags.HostVisible | MemoryPropertyFlags.HostCoherent | MemoryPropertyFlags.HostCached);
            slot.Buffer.BindMemory(slot.Memory, 0);
            slot.Mapped = slot.Memory.Map(0, (ulong)_length);
            if (slot.Mapped == IntPtr.Zero) throw new NotSupportedException("无法映射 Vulkan NV12 读回缓冲区。");
            slot.Fences = [_device.CreateFence()];
            RecordCopy(commands[i], _image, slot.Buffer, extent, (ulong)_length);
            slot.Submits = [new SubmitInfo { CommandBuffers = [commands[i]] }];
            _available.Push(slot);
        }

        var info = new GRVkImageInfo
        {
            Image = _image.RawHandle.ToUInt64(),
            Alloc = new GRVkAlloc { Memory = _imageMemory.RawHandle.ToUInt64(), Size = imageRequirements.Size },
            ImageTiling = (uint)ImageTiling.Optimal,
            ImageLayout = (uint)ImageLayout.Undefined,
            Format = (uint)PackedFormat,
            ImageUsageFlags = (uint)Usage,
            SampleCount = 1, LevelCount = 1, CurrentQueueFamily = family,
        };
        _target = new GRBackendRenderTarget((int)extent.Width, (int)extent.Height, info);
        _surface = SKSurface.Create(_context, _target, GRSurfaceOrigin.TopLeft, SKColorType.Rgba8888)
            ?? throw new NotSupportedException("Vulkan 不支持将外部 NV12 打包图像绑定为 Skia 表面。");

        DeviceMemory Allocate(MemoryRequirements requirements, MemoryPropertyFlags flags)
        {
            for (int i = 0; i < memoryTypes.Length; i++)
                if ((requirements.MemoryTypeBits & (1u << i)) != 0 && (memoryTypes[i].PropertyFlags & flags) == flags)
                    return _device.AllocateMemory(requirements.Size, (uint)i);
            throw new NotSupportedException("Vulkan 无可用的 NV12 读回内存类型。");
        }
    }

    private static void RecordCopy(CommandBuffer command, Image image, SharpVk.Buffer buffer, Extent3D extent, ulong length)
    {
        var barrier = new ImageMemoryBarrier
        {
            Image = image,
            SourceQueueFamilyIndex = uint.MaxValue, DestinationQueueFamilyIndex = uint.MaxValue,
            SubresourceRange = new ImageSubresourceRange { AspectMask = ImageAspectFlags.Color, LevelCount = 1, LayerCount = 1 },
            SourceAccessMask = AccessFlags.ColorAttachmentWrite | AccessFlags.MemoryWrite,
            DestinationAccessMask = AccessFlags.TransferRead,
            OldLayout = ImageLayout.ColorAttachmentOptimal, NewLayout = ImageLayout.TransferSourceOptimal,
        };
        command.Begin();
        command.PipelineBarrier(PipelineStageFlags.AllCommands, PipelineStageFlags.Transfer, null, null, new[] { barrier });
        var region = new BufferImageCopy
        {
            ImageSubresource = new ImageSubresourceLayers { AspectMask = ImageAspectFlags.Color, LayerCount = 1 },
            ImageExtent = extent,
        };
        command.CopyImageToBuffer(image, ImageLayout.TransferSourceOptimal, buffer, new[] { region });
        barrier.SourceAccessMask = AccessFlags.TransferRead;
        barrier.DestinationAccessMask = AccessFlags.ColorAttachmentWrite | AccessFlags.ColorAttachmentRead;
        barrier.OldLayout = ImageLayout.TransferSourceOptimal;
        barrier.NewLayout = ImageLayout.ColorAttachmentOptimal;
        var host = new BufferMemoryBarrier
        {
            Buffer = buffer, Size = length,
            SourceQueueFamilyIndex = uint.MaxValue, DestinationQueueFamilyIndex = uint.MaxValue,
            SourceAccessMask = AccessFlags.TransferWrite, DestinationAccessMask = AccessFlags.HostRead,
        };
        command.PipelineBarrier(PipelineStageFlags.Transfer, PipelineStageFlags.AllCommands | PipelineStageFlags.Host,
            null, new[] { host }, new[] { barrier });
        command.End();
    }

    // 由绘制通道独占进入。提交完毕立即归还通道，仅持有当前请求专属的读回槽位。
    internal RenderFrame Render(SkiaRenderPipeline pipeline, RenderRequest request, object deviceGate, Action submitted)
    {
        Slot? slot = null;
        GpuZeroCopyFrameResult? result = null;
        try
        {
            lock (deviceGate)
            {
                ObjectDisposedException.ThrowIf(_disposed, this);
                lock (_gate)
                {
                    while (true)
                    {
                        request.CancellationToken.ThrowIfCancellationRequested();
                        if (_failed) throw new InvalidOperationException("Vulkan NV12 读回通道已失效。");
                        if (_available.TryPop(out slot)) break;
                        Monitor.Wait(_gate, 50);
                    }
                }
                result = pipeline.RenderToPackedNv12Target(request, _surface!, capturePreviewBgra: false);
                using (PerformanceTelemetry.Measure(PerformancePhase.GpuSubmit))
                {
                    try
                    {
                        _surface!.Flush();
                        _context.Flush();
                        _context.Submit(false);
                        _queue.Submit(slot.Submits, slot.Fences[0]);
                    }
                    catch
                    {
                        lock (_gate) _failed = true;
                        throw;
                    }
                }
            }

            using (PerformanceTelemetry.Measure(PerformancePhase.Readback))
            {
                // 即使取消也要等待 GPU 停止写入，避免复用未完成的槽位。
                try { submitted(); }
                finally { WaitForCopy(slot); }
                request.CancellationToken.ThrowIfCancellationRequested();
                PerformanceTelemetry.RecordReadback(false, _length);
                byte[] bytes = ArrayPool<byte>.Shared.Rent(_length);
                try
                {
                    unsafe { new ReadOnlySpan<byte>((void*)slot.Mapped, _length).CopyTo(bytes); }
                    Interlocked.Increment(ref _completedCopies);
                    return new RenderFrame(bytes, Target, PixelFormat.Nv12, request.TimeUs, pooledBuffer: true)
                    {
                        ImageEffectDiagnostics = result.ImageEffectDiagnostics, MaterialDiagnostics = result.MaterialDiagnostics,
                        DiagnosticSnapshot = result.DiagnosticSnapshot,
                    };
                }
                catch { ArrayPool<byte>.Shared.Return(bytes); throw; }
            }
        }
        finally
        {
            result?.Dispose();
            if (slot is not null)
            {
                lock (_gate)
                {
                    _available.Push(slot);
                    Monitor.PulseAll(_gate);
                }
            }
        }
    }

    private void WaitForCopy(Slot slot)
    {
        try
        {
            if (_device.WaitForFences(slot.Fences, true, ulong.MaxValue) != Result.Success)
                throw new InvalidOperationException("Vulkan NV12 读回等待失败。");
            _device.ResetFences(slot.Fences);
        }
        catch
        {
            // 失败的 fence 不得重新提交，销毁前尝试整队排空。
            lock (_gate) _failed = true;
            throw;
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_surface is not null)
        {
            lock (_gate)
                while (_available.Count < _slots.Length) Monitor.Wait(_gate);
        }
        Exception? error = SkiaNativeResourceCleanup.Run(null,
            () => { if (_failed) _device.WaitIdle(); },
            () => { if (_surface is not null) { _context.Flush(); _context.Submit(true); } },
            () => _surface?.Dispose(), () => _target?.Dispose(), () => _pool?.Dispose(),
            _slots[0].Release, _slots[1].Release,
            () => _image?.Dispose(), () => _imageMemory?.Free());
        if (error is not null) ExceptionDispatchInfo.Capture(error).Throw();
    }

    private sealed class Slot
    {
        internal SharpVk.Buffer? Buffer;
        internal DeviceMemory? Memory;
        internal IntPtr Mapped;
        internal Fence[] Fences = [];
        internal SubmitInfo[] Submits = [];

        internal void Release()
        {
            Exception? error = SkiaNativeResourceCleanup.Run(null,
                () => { if (Fences.Length > 0) Fences[0].Dispose(); },
                () => { if (Mapped != IntPtr.Zero) Memory!.Unmap(); },
                () => Buffer?.Dispose(), () => Memory?.Free());
            if (error is not null) ExceptionDispatchInfo.Capture(error).Throw();
        }
    }
}
