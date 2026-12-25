using System.Collections.Immutable;
using MakoKaraGenerator.Core.Diagnostics;

namespace MakoKaraGenerator.Rendering;

/// <summary>打开一次原生 GPU-to-GPU 零拷贝视频编码会话所需的参数（仅不透明 MP4）。</summary>
public sealed record GpuZeroCopyExportConfig(
    string OutputPath,
    int Width,
    int Height,
    int FpsNumerator,
    int FpsDenominator,
    int Qp,
    string? VaapiDevicePath,
    long? MaximumOutputBytes = null);

/// <summary>单帧零拷贝 GPU 渲染并提交硬件编码后的元数据结果（可选附带低频预览 BGRA 帧）。</summary>
public sealed class GpuZeroCopyFrameResult : IDisposable
{
    /// <summary>本帧时间戳（微秒）。</summary>
    public required long TimeUs { get; init; }

    /// <summary>是否复用了上一帧驻留显存的 NV12 表面（跳过渲染与 GPU 拷贝）。</summary>
    public required bool RepeatedPrevious { get; init; }

    /// <summary>本帧产生的材质诊断。</summary>
    public ImmutableArray<RenderMaterialDiagnostic> MaterialDiagnostics { get; init; } = [];

    /// <summary>本帧产生的图像效果诊断。</summary>
    public ImmutableArray<RenderImageEffectDiagnostic> ImageEffectDiagnostics { get; init; } = [];

    /// <summary>本帧脚本运行时诊断快照。</summary>
    public RuntimeDiagnosticSnapshot DiagnosticSnapshot { get; init; } = RuntimeDiagnosticSnapshot.Empty;

    /// <summary>仅当调用方请求低频导出预览采样时非空；调用方负责释放。</summary>
    public RenderFrame? PreviewFrame { get; init; }

    /// <inheritdoc/>
    public void Dispose() => PreviewFrame?.Dispose();
}

/// <summary>原生零拷贝编码完成后的统计信息。</summary>
public sealed record GpuZeroCopyExportStats(
    int FramesWritten,
    long BytesWritten,
    long GpuCopies,
    long FramesRepeated,
    long CpuReadbacks);

/// <summary>持有活跃原生零拷贝编码通道的 GPU 导出会话（生命周期与单次导出绑定）。</summary>
public interface IGpuZeroCopyExportChannel : IAsyncDisposable
{
    /// <summary>最大并行 CPU 准备窗口数。</summary>
    int MaxConcurrency { get; }

    /// <summary>实际使用的视频编码器名称（如 <c>h264_vaapi</c>）。</summary>
    string ActualVideoEncoder { get; }

    /// <summary>用于导出报告展示的硬件编码参数摘要。</summary>
    string HardwareEncoderSettings { get; }

    /// <summary>当前已写入的编码产物字节数估计。</summary>
    long CurrentOutputBytes { get; }

    /// <summary>已完成提交编码的帧数。</summary>
    int FramesWritten { get; }

    /// <summary>渲染一帧并直接从 GPU 显存零拷贝提交给硬件编码器。</summary>
    ValueTask<Task<GpuZeroCopyFrameResult>> BeginRenderAndSubmitAsync(
        RenderRequest request,
        long frameIndex,
        bool capturePreviewBgra,
        CancellationToken cancellationToken = default);

    /// <summary>刷新编码器并完成视频流封装。</summary>
    ValueTask<GpuZeroCopyExportStats> FinishAsync(CancellationToken cancellationToken = default);
}

/// <summary>声明渲染会话支持 Linux Vulkan DMA-BUF → VAAPI 零拷贝视频导出。</summary>
public interface IGpuZeroCopyExportRenderSession
{
    /// <summary>当前会话是否具备可用的原生零拷贝导出能力。</summary>
    bool SupportsGpuZeroCopyExport { get; }

    /// <summary>尝试开启原生零拷贝编码通道；若本机/驱动/原生库不可用则返回 <see langword="null"/>，调用方回退到 NV12 管道路径。</summary>
    ValueTask<IGpuZeroCopyExportChannel?> TryOpenGpuZeroCopyExportAsync(
        GpuZeroCopyExportConfig config,
        CancellationToken cancellationToken = default);
}
