namespace MakoKaraGenerator.Export;

/// <summary>单次导出的编码参数覆盖。省略的参数由所选预设及质量档位决定。</summary>
/// <param name="QualityValue">恒定质量因子（软编）或硬件后端对应的量化值，与视频目标码率互斥。</param>
/// <param name="SpeedPreset">仅允许 fast、medium、slow，由各编码器映射到专用参数。</param>
/// <param name="VideoBitrateKbps">视频目标码率（kb/s）。</param>
/// <param name="AudioBitrateKbps">AAC 或 Opus 目标码率（kb/s），要求音轨重编码。</param>
public sealed record ExportEncodingOptions(
    int? QualityValue = null,
    string? SpeedPreset = null,
    int? VideoBitrateKbps = null,
    int? AudioBitrateKbps = null)
{
    internal bool HasVideoOverrides => QualityValue.HasValue || SpeedPreset is not null || VideoBitrateKbps.HasValue;
}
