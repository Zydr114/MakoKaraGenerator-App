using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ExportJobRequest(string ExpectedRevision, string Format = "opaqueMp4", bool IncludeAudio = true,
    RequestMetadataDto? Metadata = null, string Quality = "standard", string? RenderBackend = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VideoEncoder = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AudioMatrixDto? AudioMatrix = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VerificationMode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] MotionBlurSettingsDto? MotionBlur = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ExportEncodingOptionsDto? EncodingOptions = null);

/// <summary>导出进度采样时可用的运行指标。</summary>
/// <param name="InstantFps">最近采样的帧率。</param>
/// <param name="AverageFps">平均渲染帧率。</param>
/// <param name="PeakFps">预热后的最高帧率。</param>
/// <param name="MinFps">预热后的最低帧率。</param>
/// <param name="ElapsedSeconds">任务已用秒数。</param>
/// <param name="EtaSeconds">预计剩余渲染秒数。</param>
/// <param name="CurrentOutputBytes">当前输出文件字节数。</param>
/// <param name="EstimatedOutputBytes">预计成片字节数。</param>
/// <param name="CpuUtilizationPercent">系统 CPU 使用率。</param>
/// <param name="GpuUtilizationPercent">可采样 GPU 的最高使用率。</param>
/// <param name="RenderDeviceName">实际渲染设备。</param>
/// <param name="ActualVideoEncoder">实际使用的视频编码器。</param>
/// <param name="RenderLanes">渲染通道数。</param>
/// <param name="PreviewFrameIndex">最近预览采样的帧索引，从零开始。</param>
/// <param name="PreviewSequence">最近预览采样的序号，从一开始。</param>
/// <param name="PreviewTimeUs">最近预览采样的时间，以十进制微秒表示。</param>
public sealed record BackendExportMetricsDto(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? InstantFps = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? AverageFps = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? PeakFps = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? MinFps = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? ElapsedSeconds = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? EtaSeconds = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? CurrentOutputBytes = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? EstimatedOutputBytes = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? CpuUtilizationPercent = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] double? GpuUtilizationPercent = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RenderDeviceName = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ActualVideoEncoder = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? RenderLanes = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? PreviewFrameIndex = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] long? PreviewSequence = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? PreviewTimeUs = null);

public sealed record ExportReportDto(string Format, bool AudioIncluded, int ExpectedFrames, int? DecodedFrames,
    int FramesWritten, int DroppedFrames, int FailedFrames, int Width, int Height,
    int FrameRateNumerator, int FrameRateDenominator, string DerivedVideoDurationUs, string ActualVideoDurationUs,
    string? AudioDurationUs, string VideoCodec, string? AudioCodec, string PixelFormat, bool HasAlpha,
    long MediaSize, string Sha256, string[] Warnings, BackendDiagnosticDto[] Diagnostics, bool IsVerified, string? ActualAudioDurationUs = null, bool StrictlyVerified = false,
    string RequestedQuality = "standard", string ActualQuality = "standard",
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RenderBackend = null,
    BackendDiagnosticDto[] FallbackDiagnostics = null!, int FallbackFrameCount = 0, bool FallbackDiagnosticsTruncated = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AudioMatrixReportDto? AudioMatrix = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VerificationMode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? VerifiedPackets = null)
{
    /// <summary>去重后的兜底诊断。0.112.86 之前登记的报告没有兜底三项，读取时按空数组、0 与 false，旧产物升级后仍可读取。</summary>
    public BackendDiagnosticDto[] FallbackDiagnostics { get; init; } = FallbackDiagnostics ?? [];
}

public sealed record BackendExportAudioReferenceDto(string AssetId, long SizeBytes, string Sha256,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AudioProfile = null);
public sealed record BackendExportInputDto(string Format, bool IncludeAudio, BackendExportAudioReferenceDto? Audio,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ExecutionProfile = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? TaskProfile = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? BaseSourceProfile = null,
    string Quality = "standard",
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? RenderBackend = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VideoEncoder = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] AudioMatrixDto? AudioMatrix = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VerificationMode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] MotionBlurSettingsDto? MotionBlur = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ExportEncodingOptionsDto? EncodingOptions = null);
public sealed record BackendExportArtifactReferenceDto(string ArtifactId, string ContentType, long SizeBytes, string Sha256);
public sealed record ExportJobResultDto(BackendExportArtifactReferenceDto Artifact, BackendJobReportReferenceDto Report,
    int FallbackDiagnosticCount = 0);

public sealed record ExportDiagnosticsPageDto(string JobId, string ReportSha256, BackendDiagnosticDto[] Diagnostics,
    string? NextCursor, string? Cursor = null);

public sealed record ExportTaskCapabilitiesDto(bool Enabled, string SourceProfile, string[] Formats, string[] AudioProfiles,
    string Quality, string RenderQuality, int? MaxFrames, string? MaxDurationUs, int? MaxFrameRate,
    int? MaxCanvasWidth, int? MaxCanvasHeight, long? MaxRawFrameBytes, int? OperationTimeoutSeconds,
    int CancellationGraceSeconds, long? MaxMediaBytes, int MaxReportBytes, int MaxOccurrences,
    long? MaxArtifactStorageBytes, int MaxRunning, int MaxRunningPerClient, int MaxRunningPerProject,
    int MaxQueued, int MaxQueuedPerClient, string OutputFileGuard, BackendErrorResponse? DisabledReason = null,
    int MaxDiagnosticsPageSize = 128, string ExecutionProfile = "static-export-pcmwav-v1",
    string[]? SourceProfiles = null, string[]? ExecutionProfiles = null,
    string? MaxCompressedAudioDurationUs = null,
    string CompressedAudioDurationBasis = WorkerExportContract.CompressedAudioDurationBasis,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? ImageTaskProfile = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string[]? ImageBaseProfiles = null, string[]? Qualities = null, long? MaxAudioBytes = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string[]? VideoEncoders = null,
    bool AudioMatrixAvailable = false, bool RubberBandAvailable = false, string? AudioMatrixMessage = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ExportFormatCapabilityDto[]? FormatCapabilities = null);

public sealed record ExportFormatCapabilityDto(string Format, string[] VideoEncoders, bool SupportsAudio,
    bool SupportsQuality, bool RequiresEvenDimensions, bool HasAlpha, string Extension, string ContentType,
    int MinWidth, int MinHeight);

/// <summary>本次导出的有界覆盖项。质量值与目标视频码率互斥，音频码率独立控制。</summary>
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record ExportEncodingOptionsDto(
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? QualityValue = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? SpeedPreset = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? VideoBitrateKbps = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? AudioBitrateKbps = null);

public sealed record ExportFailureReportDto(string Kind, string FailureCode, BackendJobInputDto Source,
    BackendExportInputDto Input, BackendDiagnosticDto[] Diagnostics);

public sealed record BackendExportPreviewFrame(long Sequence, int FrameIndex, long TimeUs, int Width, int Height, byte[] JpegBytes);
