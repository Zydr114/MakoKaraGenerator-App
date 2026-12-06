namespace MakoKaraGenerator.Export;

/// <summary>已编码为 JPEG 的导出预览帧。</summary>
/// <param name="Sequence">导出中的预览序号，从一开始。</param>
/// <param name="FrameIndex">从零开始的视频帧索引。</param>
/// <param name="TimeUs">帧在工程时间轴上的微秒位置。</param>
/// <param name="Width">JPEG 宽度（像素）。</param>
/// <param name="Height">JPEG 高度（像素）。</param>
/// <param name="JpegBytes">完整 JPEG 图像数据。</param>
public sealed record ExportPreviewFrame(long Sequence, int FrameIndex, long TimeUs, int Width, int Height, byte[] JpegBytes);

/// <summary>供宿主在导出后台回调中编码的预览像素。</summary>
/// <param name="Sequence">导出中的预览序号，丢弃的采样会留下间隔。</param>
/// <param name="FrameIndex">从零开始的视频帧索引。</param>
/// <param name="TimeUs">帧在工程时间轴上的微秒位置。</param>
/// <param name="Width">采样宽度（像素）。</param>
/// <param name="Height">采样高度（像素）。</param>
/// <param name="BgraPixels">紧密排列的预乘 BGRA 像素，仅在同步回调返回前有效。</param>
public sealed record ExportPreviewSample(long Sequence, int FrameIndex, long TimeUs, int Width, int Height, ReadOnlyMemory<byte> BgraPixels);
