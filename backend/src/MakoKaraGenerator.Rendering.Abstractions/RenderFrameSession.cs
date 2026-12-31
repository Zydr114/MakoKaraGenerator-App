namespace MakoKaraGenerator.Rendering;

/// <summary>组合根提供的独立像素会话工厂，固定资源与作者对象不由绘制控件创建。</summary>
public interface IRenderFrameSessionFactory
{
    /// <summary>为不可变快照建立独立资源／准备／绘制会话；失败不能使用旧输入代替。</summary>
    ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default);
}

/// <summary>先准备后绘制的像素会话，调用方拥有每份返回帧。</summary>
public interface IRenderFrameSession : IAsyncDisposable
{
    /// <summary>求值和绘制同一快照／时刻／密度／输出模式，不在UI线程调用作者。</summary>
    ValueTask<RenderFrame> RenderAsync(RenderRequest request, CancellationToken cancellationToken = default);
}

/// <summary>像素会话实际使用的渲染设备和绘制通道。</summary>
public interface IRenderSessionDiagnostics
{
    /// <summary>渲染设备名称；后端未提供时为 null。</summary>
    string? RenderDeviceName { get; }

    /// <summary>实际绘制设备的 PCI 厂商 ID。CPU 或设备身份未知时不提供。</summary>
    uint? RenderVendorId => null;

    /// <summary>会话已建立的绘制通道数。</summary>
    int RenderLaneCount { get; }
}

/// <summary>为固定快照建立具有独立绘制通道的像素会话。</summary>
public interface IParallelRenderFrameSessionFactory : IRenderFrameSessionFactory
{
    /// <summary>请求最多 <paramref name="maxConcurrency"/> 个绘制通道，工厂可按后端能力降低并行度。</summary>
    ValueTask<IRenderFrameSession> CreateParallelAsync(ProjectSnapshot snapshot, int maxConcurrency, CancellationToken cancellationToken = default);
}

/// <summary>按提交顺序准备帧，允许已准备的帧在独立通道中并行绘制。</summary>
public interface IConcurrentRenderFrameSession : IRenderFrameSession
{
    /// <summary>此会话可同时绘制的最大帧数。</summary>
    int MaxConcurrency { get; }

    /// <summary>等待空闲通道并完成本帧准备，返回绘制任务。调用方拥有任务返回的帧。</summary>
    ValueTask<Task<RenderFrame>> BeginRenderAsync(RenderRequest request, CancellationToken cancellationToken = default);
}
