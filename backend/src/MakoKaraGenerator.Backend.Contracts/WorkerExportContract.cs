using MakoKaraGenerator.Media;
using System.Buffers.Binary;
using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace MakoKaraGenerator.Backend.Contracts;

/// <summary>静态下载导出的私有有界合同，媒体仅存在Host授权的候选目录。</summary>
public static class WorkerExportContract
{
    public const string ExecutionProfile = "static-export-pcmwav-v1";
    /// <summary>快速容器/封包探测验证模式（默认，不执行整片视频解码）。</summary>
    public const string FastVerificationMode = "fast";
    /// <summary>可选完整逐帧解码验证模式（使用 ffprobe -count_frames 校验实际可解码帧数）。</summary>
    public const string FullDecodeVerificationMode = "fullDecode";
    /// <summary>新增压缩来源必须显式采用此执行能力；旧WAV和纯视频保持原profile。</summary>
    public const string CompressedExecutionProfile = "static-export-compressed-audio-v1";
    /// <summary>精确覆盖判断来自完整解码采样帧，报告微秒是整数下取整。</summary>
    public const string CompressedAudioDurationBasis = "strict-source-rate-decoded-sample-frames";
    public const string RequestKind = "task-export-v1";
    public const string CapabilitiesKind = "task-export-capabilities-v1";
    public const string ProgressKind = "task-export-progress-v1";
    /// <summary>导出期间发送的独立 JPEG 预览帧。</summary>
    public const string PreviewFrameKind = "task-export-preview-v1";
    /// <summary>单张导出预览 JPEG 的字节上限。</summary>
    public const int MaximumPreviewBytes = 256 * 1024;
    public const string ResultKind = "task-export-result-v1";
    public const string CapabilitiesResultKind = "task-export-capabilities-result-v1";
    public const int HeaderBytes = 32;
    public const int MaximumMetadataBytes = 32 * 1024;
    public const int MaximumReportBytes = 256 * 1024;
    public const int MaximumOccurrences = 512;
    // Compatibility values retained for old capability DTO readers and test fixtures.
    // Actual export limits come from WorkerExportResourcePolicy and may be null.
    public const long MaximumMediaBytes = 64 * 1024 * 1024;
    public const long MaximumAudioBytes = 16 * 1024 * 1024;
    public const int MaximumFrames = 600;
    public const long MaximumDurationUs = 10_000_000;
    public const int MaximumFrameRate = 60;
    public const long MaximumCompressedAudioDurationUs = 300_000_000;
    public const int MaximumWarnings = 256;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    { UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow };

    public static byte[] EncodeInput(Guid taskId, WorkerExportMetadata metadata, ReadOnlySpan<byte> snapshot)
    {
        if (taskId == Guid.Empty) throw Invalid("导出任务身份无效。");
        ValidateMetadata(metadata, snapshot.Length == 0);
        byte[] meta = EncodeJson(metadata, MaximumMetadataBytes, "WorkerSnapshotBudgetExceeded");
        if (snapshot.Length > WorkerProtocol.MaxPayloadBytes - HeaderBytes - meta.Length)
            throw new WorkerProtocolException("快照超过扣除导出头和实际metadata后的输入预算。", "WorkerSnapshotBudgetExceeded");
        byte[] bytes = new byte[HeaderBytes + meta.Length + snapshot.Length];
        "KEX1"u8.CopyTo(bytes); bytes[4] = 1; taskId.TryWriteBytes(bytes.AsSpan(8, 16));
        BinaryPrimitives.WriteInt32LittleEndian(bytes.AsSpan(24, 4), meta.Length);
        meta.CopyTo(bytes.AsSpan(HeaderBytes)); snapshot.CopyTo(bytes.AsSpan(HeaderBytes + meta.Length));
        return bytes;
    }
    public static WorkerExportInput DecodeInput(ReadOnlySpan<byte> bytes, bool capabilities)
    {
        if (bytes.Length <= HeaderBytes || bytes.Length > WorkerProtocol.MaxPayloadBytes || !bytes[..4].SequenceEqual("KEX1"u8)
            || bytes[4] != 1 || bytes[5] != 0 || bytes[6] != 0 || bytes[7] != 0 || BinaryPrimitives.ReadInt32LittleEndian(bytes.Slice(28, 4)) != 0)
            throw Invalid("导出封包header无效。");
        Guid id = new(bytes.Slice(8, 16)); int metaLength = BinaryPrimitives.ReadInt32LittleEndian(bytes.Slice(24, 4));
        if (id == Guid.Empty || metaLength is <= 0 or > MaximumMetadataBytes || metaLength > bytes.Length - HeaderBytes
            || capabilities != (bytes.Length == HeaderBytes + metaLength)) throw Invalid("导出metadata或snapshot边界无效。");
        var metadata = DecodeJson<WorkerExportMetadata>(bytes.Slice(HeaderBytes, metaLength), MaximumMetadataBytes);
        ValidateMetadata(metadata, capabilities);
        byte[] snapshot = bytes[(HeaderBytes + metaLength)..].ToArray();
        return new(id, metadata, snapshot, WorkerProtocol.ComputeSha256(snapshot));
    }
    /// <summary>验证导出请求及 Worker 元数据共用的视频编码器选项。</summary>
    public static bool IsValidVideoEncoder(string? value) =>
        value is null or "auto" or "software" or "nvenc" or "vaapi" or "qsv" or "amf";

    /// <summary>验证导出验证模式选项：null/fast（快速容器探测）或 fullDecode（完整解码验证）。</summary>
    public static bool IsValidVerificationMode(string? value) =>
        value is null or FastVerificationMode or FullDecodeVerificationMode;

    /// <summary>将可空验证模式规范化为具体执行模式（缺省为 fast）。</summary>
    public static string NormalizeVerificationMode(string? value) =>
        string.IsNullOrEmpty(value) ? FastVerificationMode : value;

    /// <summary>Host 和 Worker 都只接受预设支持的强类型编码参数，禁止透传命令行。</summary>
    public static bool IsValidEncoding(string format, string? encoder, bool includeAudio, ExportEncodingOptionsDto? options)
    {
        if (!ExportProfile.TryGet(format, out var profile) || !IsValidVideoEncoder(encoder)
            || !profile.SupportsHardware && encoder is not (null or "auto" or "software"))
            return false;
        return options is null || profile.IsValidEncoding(encoder, includeAudio, options.QualityValue,
            options.SpeedPreset, options.VideoBitrateKbps, options.AudioBitrateKbps);
    }

    public static void ValidateMetadata(WorkerExportMetadata metadata, bool capabilities)
    {
        if (metadata is null || metadata.Quality is not ("draft" or "standard" or "high") || !BackendSnapshotProfiles.IsExportSupported(metadata.CodecProfile)
            || !IsValidEncoding(metadata.Format, metadata.VideoEncoder, metadata.IncludeAudio, metadata.EncodingOptions)
            || !IsValidVerificationMode(metadata.VerificationMode)
            || !PathValue(metadata.FfmpegPath) || !PathValue(metadata.FfprobePath)
            || capabilities && (metadata.CandidatePath is not null || metadata.Audio is not null || metadata.IncludeAudio || metadata.ExecutionProfile != ExecutionProfile)
            || !capabilities && (!PathValue(metadata.CandidatePath) || metadata.IncludeAudio != (metadata.Audio is not null))
            || !BackendAudioInputProfiles.TryResolveExportAudioProfile(metadata.Audio?.AudioProfile, out string audioProfile)
            || metadata.ExecutionProfile != GetExecutionProfile(metadata.Audio is null ? null : audioProfile)
            || metadata.Audio is { } audio && (!PathValue(audio.Path) || (audio.Size <= 0 || audio.Size > metadata.ResourcePolicy?.MaxAudioBytes) || !Hash(audio.Sha256)))
            throw Invalid("导出固定选项或Host文件能力无效。");
        metadata.ResourcePolicy?.Validate();
    }
    /// <summary>从受信来源格式唯一派生执行profile，不增加可由客户端选择的策略字段。</summary>
    public static string GetExecutionProfile(string? audioProfile) => audioProfile switch
    {
        null or BackendAudioInputProfiles.Pcm16Wave => ExecutionProfile,
        BackendAudioInputProfiles.Mp3 or BackendAudioInputProfiles.Flac or BackendAudioInputProfiles.Aac
            or BackendAudioInputProfiles.Mov or BackendAudioInputProfiles.Ogg => CompressedExecutionProfile,
        _ => throw new ArgumentException("导出音频来源能力不受支持。", nameof(audioProfile)),
    };
    public static void ValidateCorrelation(WorkerMessage request, WorkerMessage response)
    {
        if (response.RequestId != request.RequestId || response.TaskId != request.TaskId || response.InputSha256 != request.InputSha256
            || response.SourceSha256 != request.SourceSha256 || response.ExportFormat != request.ExportFormat || response.ExportIncludeAudio != request.ExportIncludeAudio
            || response.SessionId is not null || response.ValidationProgress is not null || response.ValidationFramesPerOutput is not null
            || (response.Kind != PreviewFrameKind && (response.FrameSequence is not null || response.FrameWidth is not null
                || response.FrameHeight is not null || response.FrameTimeUs is not null))
            || response.FrameStride is not null || response.FrameFormat is not null || response.FrameQuality is not null
            || response.FrameTransparentBackground is not null || response.ProcessGroupId is not null
            || response.MediaFileSizeLimitBytes is not null || response.DelayMilliseconds != 0)
            throw Invalid("导出回执不属于当前固定来源及选项。");
    }
    public static byte[] EncodeReport(ExportReportDto report, WorkerExportReportExpectation expected)
    { ValidateReport(report, expected); return EncodeJson(report, MaximumReportBytes); }
    public static ExportReportDto DecodeReport(ReadOnlySpan<byte> bytes, WorkerExportReportExpectation expected)
    { var report = DecodeJson<ExportReportDto>(bytes, MaximumReportBytes); ValidateReport(report, expected); return report; }
    /// <summary>导出失败完整诊断独立于预览64KiB／256项合同，不截断真实发生。</summary>
    public static void ValidateDiagnostics(WorkerDiagnosticsSnapshotDto snapshot)
    {
        if (snapshot?.Occurrences is null) throw Invalid("导出实际诊断数组缺失。");
        if (snapshot.Occurrences.Length > MaximumOccurrences)
            throw new WorkerProtocolException("导出实际诊断次数超过完整报告预算。", "WorkerExportReportBudgetExceeded");
        HashSet<Guid> epochs = []; Guid epoch = Guid.Empty; long sequence = 0; bool hasError = false;
        foreach (var item in snapshot.Occurrences)
        {
            if (item is null || item.Epoch == Guid.Empty || item.Diagnostic is null) throw Invalid("导出实际发生身份缺失。");
            if (item.Epoch != epoch)
            { if (!epochs.Add(item.Epoch)) throw Invalid("导出实际发生代次重复。"); epoch = item.Epoch; sequence = 0; }
            var value = item.Diagnostic;
            if (item.Sequence != ++sequence || string.IsNullOrWhiteSpace(value.InstanceId) || value.ArtifactHash is null
                || string.IsNullOrWhiteSpace(value.Stage) || value.TimeUs < 0 || value.Severity is not ("Info" or "Warning" or "Error")
                || string.IsNullOrWhiteSpace(value.Code) || string.IsNullOrWhiteSpace(value.Message)
                || value.Location is { } location && (string.IsNullOrWhiteSpace(location.Path) || location.Line < 1 || location.Column < 1)
                || value.Package is { } package && (string.IsNullOrWhiteSpace(package.PackageId) || string.IsNullOrWhiteSpace(package.ExportId)
                    || package.Revision is null || package.Revision.Length != 71 || !package.Revision.StartsWith("sha256:", StringComparison.Ordinal)
                    || !Hash(package.Revision[7..]))) throw Invalid("导出实际发生序号或来源字段无效。");
            hasError |= value.Severity == "Error";
        }
        if (snapshot.HasError != hasError) throw Invalid("导出实际Error标记不一致。");
        _ = EncodeJson(snapshot, MaximumReportBytes);
    }
    public static void ValidateReport(ExportReportDto report, WorkerExportReportExpectation expected)
    {
        if (expected is null || !ExportProfile.TryGet(expected.Format, out var profile) || expected.Quality is not ("draft" or "standard" or "high")) throw Invalid("导出报告缺少固定计划或质量无效。");
        ValidateAudioMatrixReport(report, expected);
        if (!BackendAudioInputProfiles.TryResolveExportAudioProfile(expected.AudioProfile, out string audioProfile)
            || !expected.IncludeAudio && audioProfile != BackendAudioInputProfiles.Pcm16Wave)
            throw Invalid("导出报告来源格式与固定音轨计划不匹配。");
        ValidatePlanLimits(expected.Width, expected.Height, expected.FrameRateNumerator, expected.FrameRateDenominator,
            expected.TotalFrames, expected.VideoDurationUs, expected.Format, expected.ResourcePolicy);
        if (report is null || expected is null || report.RenderBackend is not (null or "cpu" or "gpu")
            || report.Format != expected.Format || report.AudioIncluded != expected.IncludeAudio
            || report.RequestedQuality != expected.Quality || report.ActualQuality != expected.Quality
            || report.ExpectedFrames != expected.TotalFrames || report.FramesWritten != expected.TotalFrames
            || report.DroppedFrames != 0 || report.FailedFrames != 0 || report.Width != expected.Width || report.Height != expected.Height
            || report.FrameRateNumerator != expected.FrameRateNumerator || report.FrameRateDenominator != expected.FrameRateDenominator
            || !Number(report.DerivedVideoDurationUs, out long duration) || duration != expected.VideoDurationUs
            || !Number(report.ActualVideoDurationUs, out long actual) || Math.Abs(actual - duration) > 200_000
            || report.MediaSize <= 0 || expected.ResourcePolicy?.MaxMediaBytes is { } mediaLimit && report.MediaSize > mediaLimit || !Hash(report.Sha256)
            || report.Warnings is null || report.Diagnostics is null || report.Warnings.Length > MaximumWarnings || report.Diagnostics.Length > MaximumOccurrences
            || report.Warnings.Any(value => value is null) || report.Diagnostics.Any(value => value is null)
            || string.IsNullOrWhiteSpace(report.VideoCodec) || string.IsNullOrWhiteSpace(report.PixelFormat))
            throw Invalid("导出报告计数、来源、实测媒体或预算无效。");
        if (!IsValidVerificationMode(expected.VerificationMode) || !IsValidVerificationMode(report.VerificationMode))
            throw Invalid("导出报告验证模式无效。");
        string expectedMode = NormalizeVerificationMode(expected.VerificationMode);
        bool legacyStrict = report.VerificationMode is null && expected.VerificationMode is null && report.StrictlyVerified;
        if (legacyStrict)
        {
            if (report.DecodedFrames != expected.TotalFrames)
                throw Invalid("旧版严格导出报告缺少匹配的解码帧数。");
        }
        else if (expectedMode == FullDecodeVerificationMode)
        {
            if (report.VerificationMode is not (null or FullDecodeVerificationMode)
                || !report.StrictlyVerified
                || report.DecodedFrames != expected.TotalFrames)
                throw Invalid("导出报告未通过完整逐帧解码验证。");
        }
        else
        {
            // 快速容器/封包验证模式：不得将 packet 数直接声明为实际解码帧数，且 StrictlyVerified 必须为 false。
            if (report.VerificationMode != FastVerificationMode
                || !report.IsVerified
                || report.StrictlyVerified
                || report.DecodedFrames is not null
                || report.VerifiedPackets != expected.TotalFrames)
                throw Invalid("导出报告快速容器验证字段或严格标记语义无效。");
        }
        if (report.HasAlpha != profile.HasAlpha || report.VideoCodec != profile.VideoCodec
            || !profile.MatchesPixelFormat(report.PixelFormat)
            || expected.IncludeAudio && (report.AudioCodec != profile.AudioCodec
                || !Number(report.AudioDurationUs, out long audio)
                || expected.ResourcePolicy?.MaxCompressedAudioDurationUs is { } compressedLimit
                    && expected.AudioProfile is not null && expected.AudioProfile != BackendAudioInputProfiles.Pcm16Wave && audio > compressedLimit)
            || !expected.IncludeAudio && (report.AudioCodec is not null || report.AudioDurationUs is not null)) throw Invalid("实际格式、Alpha或音轨不符合固定导出选项。");
        if (expected.IncludeAudio ? !Number(report.ActualAudioDurationUs, out long actualAudio) || Math.Abs(actualAudio - duration) > 50_000
            : report.ActualAudioDurationUs is not null) throw Invalid("实际产物音轨时长不符合明示的50ms量化容差。");
        // 兜底诊断：有兜底帧就至少有一条诊断或标了截断；没有兜底帧则两者都为空。
        if (!BackendFallbackDiagnosticsContract.IsValid(report.FallbackDiagnostics)
            || report.FallbackFrameCount < 0 || report.FallbackFrameCount > expected.TotalFrames
            || (report.FallbackFrameCount == 0
                ? report.FallbackDiagnostics.Length != 0 || report.FallbackDiagnosticsTruncated
                : report.FallbackDiagnostics.Length == 0 && !report.FallbackDiagnosticsTruncated))
            throw Invalid("导出兜底诊断、帧数或截断标记无效。");
        Dictionary<Guid, long> sequences = [];
        foreach (var diagnostic in report.Diagnostics)
        {
            var occurrence = diagnostic.Occurrence;
            if (diagnostic.OriginKind != "runtime" || diagnostic.SourceMaterialFailure is not null || diagnostic.Severity is not ("info" or "warning") || string.IsNullOrWhiteSpace(diagnostic.Code)
                || string.IsNullOrWhiteSpace(diagnostic.Message) || occurrence is null || occurrence.Epoch == Guid.Empty
                || !Number(occurrence.Sequence, out long sequence) || sequence <= 0 || !Number(occurrence.TimeUs, out long time, positive: false) || time >= duration
                || string.IsNullOrWhiteSpace(occurrence.InstanceId) || occurrence.ArtifactHash is null || string.IsNullOrWhiteSpace(occurrence.Stage)
                || occurrence.Location is { } location && (string.IsNullOrWhiteSpace(location.Path) || location.Line < 1 || location.Column < 1)
                || occurrence.Package is { } package && (string.IsNullOrWhiteSpace(package.PackageId) || string.IsNullOrWhiteSpace(package.ExportId)
                    || package.Revision is null || package.Revision.Length != 71 || !package.Revision.StartsWith("sha256:", StringComparison.Ordinal)
                    || !Hash(package.Revision[7..])))
                throw Invalid("导出实际诊断无效或含Error。");
            sequences.TryGetValue(occurrence.Epoch, out long previous);
            if (sequence != previous + 1) throw Invalid("导出实际发生序号不连续。");
            sequences[occurrence.Epoch] = sequence;
        }
    }

    private static void ValidateAudioMatrixReport(ExportReportDto report, WorkerExportReportExpectation expected)
    {
        if (expected.AudioMatrix is null)
        {
            if (report?.AudioMatrix is not null) throw Invalid("普通导出报告含未请求的音轨矩阵。");
            return;
        }
        var plan = AudioExportPlanner.Create(expected.AudioMatrix);
        var matrix = report?.AudioMatrix;
        if (!expected.IncludeAudio || matrix is null || matrix.OutputMode != expected.AudioMatrix.OutputMode
            || matrix.DefaultTrack != expected.AudioMatrix.DefaultTrack
            || matrix.FileSet is not (null or AudioExportFileSet.Version)
            || matrix.FileSet is not null && matrix.OutputMode != "separateFiles"
            || !MatchesPlan(matrix.Plan, plan)
                && !MatchesPlan(matrix.Plan, AudioExportPlanner.Create(expected.AudioMatrix, AudioExportPlanner.Routing.SplitVocals))
                && !MatchesPlan(matrix.Plan, AudioExportPlanner.Create(expected.AudioMatrix, AudioExportPlanner.Routing.SplitLead))
            || matrix.Tracks?.Length != plan.Tracks.Length
            || matrix.Files?.Length != plan.OutputFileCount)
            throw Invalid("音轨矩阵报告与固定最小执行计划不一致。");
        for (int i = 0; i < plan.Tracks.Length; i++)
        {
            var track = matrix.Tracks[i];
            if (track is null || track.Recipe != plan.Tracks[i].Recipe || track.Semitones != plan.Tracks[i].Semitones
                || string.IsNullOrWhiteSpace(track.Title) || !double.IsFinite(track.MixGain) || track.MixGain is <= 0 or > 1)
                throw Invalid("音轨配方或削波保护增益无效。");
        }
        string extension = ExportProfile.Get(expected.Format).Extension;
        if (matrix.Files.Any(file => file is null || string.IsNullOrEmpty(file.FileName)
                || file.FileName.Any(character => !char.IsAsciiLetterOrDigit(character) && character is not ('.' or '-' or '+'))
                || !file.FileName.EndsWith(extension, StringComparison.Ordinal)
                || file.SizeBytes <= 0 || !Hash(file.Sha256))
            || matrix.Files.Select(file => file.FileName).Distinct(StringComparer.Ordinal).Count() != matrix.Files.Length
            || matrix.OutputMode == "multitrack" && (matrix.Files[0].Sha256 != report!.Sha256 || matrix.Files[0].SizeBytes != report.MediaSize)
            || matrix.FileSet is not null && (matrix.Files.Sum(file => file.SizeBytes) != report!.MediaSize || AudioExportFileSet.Hash(matrix.Files) != report.Sha256))
            throw Invalid("音轨输出文件清单无效。");
    }

    private static bool MatchesPlan(AudioExportPlanDto? actual, AudioExportPlanDto plan) =>
        actual?.Tracks is { } tracks && tracks.SequenceEqual(plan.Tracks)
        && actual.SeparationStages is { } stages && stages.SequenceEqual(plan.SeparationStages)
        && actual.StemShifts is { } shifts && shifts.SequenceEqual(plan.StemShifts)
        && actual.VideoRenderCount == plan.VideoRenderCount && actual.AudioEncodeCount == plan.AudioEncodeCount
        && actual.OutputFileCount == plan.OutputFileCount;
    public static void ValidatePlanLimits(int width, int height, int numerator, int denominator, int frames, long videoDuration, string format, WorkerExportResourcePolicy? policy = null)
    {
        policy?.Validate();
        if (width < 1 || height < 1 || (long)width * height * 4 > int.MaxValue
            || numerator < 1 || denominator < 1 || frames < 1 || videoDuration <= 0
            || width > policy?.MaxCanvasWidth || height > policy?.MaxCanvasHeight
            || (long)width * height * 4 > policy?.MaxRawFrameBytes
            || numerator > (long?)policy?.MaxFrameRate * denominator || frames > policy?.MaxFrames || videoDuration > policy?.MaxDurationUs
            || !ExportProfile.TryGet(format, out var profile) || !profile.SupportsDimensions(width, height))
            throw new WorkerProtocolException("派生正式导出计划超过静态能力。", "WorkerExportInputRejected");
    }
    public static byte[] EncodeJson<T>(T value, int maximumBytes)
        => EncodeJson(value, maximumBytes, "WorkerExportReportBudgetExceeded");
    private static byte[] EncodeJson<T>(T value, int maximumBytes, string budgetFailureCode)
    { using var stream = new BoundedStream(maximumBytes, budgetFailureCode); JsonSerializer.Serialize(stream, value, Json); return stream.ToArray(); }
    public static T DecodeJson<T>(ReadOnlySpan<byte> bytes, int maximumBytes)
    {
        if (bytes.Length is <= 0 || bytes.Length > maximumBytes) throw Invalid("导出JSON超出预算。");
        try
        {
            using JsonDocument doc = JsonDocument.Parse(bytes.ToArray(), new() { MaxDepth = 16 });
            RejectDuplicate(doc.RootElement);
            return JsonSerializer.Deserialize<T>(bytes, Json) ?? throw Invalid("导出JSON为空。");
        }
        catch (JsonException) { throw Invalid("导出JSON格式无效。"); }
    }
    private static void RejectDuplicate(JsonElement element)
    {
        if (element.ValueKind == JsonValueKind.Object)
        {
            HashSet<string> fields = [];
            foreach (var field in element.EnumerateObject()) { if (!fields.Add(field.Name)) throw Invalid("导出JSON字段重复。"); RejectDuplicate(field.Value); }
        }
        else if (element.ValueKind == JsonValueKind.Array) foreach (var item in element.EnumerateArray()) RejectDuplicate(item);
    }
    private static bool PathValue(string? path) => path is { Length: > 0 and <= 4096 } && Path.IsPathFullyQualified(path) && !path.Any(char.IsControl);
    private static bool Hash(string? hash) => hash is { Length: 64 } && hash.All(value => value is >= '0' and <= '9' or >= 'a' and <= 'f');
    private static bool Number(string? text, out long value, bool positive = true) => long.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out value)
        && (positive ? value > 0 : value >= 0) && text == value.ToString(CultureInfo.InvariantCulture);
    private static WorkerProtocolException Invalid(string message) => new(message, "WorkerExportProtocolInvalid");
    private sealed class BoundedStream(int maximum, string budgetFailureCode) : Stream
    {
        private readonly MemoryStream _inner = new();
        public override bool CanRead => false; public override bool CanSeek => false; public override bool CanWrite => true;
        public override long Length => _inner.Length; public override long Position { get => _inner.Position; set => throw new NotSupportedException(); }
        public byte[] ToArray() => _inner.ToArray(); public override void Flush() => _inner.Flush();
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => Write(buffer.AsSpan(offset, count));
        public override void Write(ReadOnlySpan<byte> buffer)
        { if (buffer.Length > maximum - Length) throw new WorkerProtocolException("导出完整JSON超过预算。", budgetFailureCode); _inner.Write(buffer); }
        protected override void Dispose(bool disposing) { if (disposing) _inner.Dispose(); base.Dispose(disposing); }
    }
}
public sealed record WorkerExportMetadata(string ExecutionProfile, string CodecProfile, string Format, bool IncludeAudio,
    string? CandidatePath, WorkerExportAudioGrant? Audio, string FfmpegPath, string FfprobePath, string Quality = "standard",
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] WorkerExportResourcePolicy? ResourcePolicy = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VideoEncoder = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? VerificationMode = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] ExportEncodingOptionsDto? EncodingOptions = null);
public sealed record WorkerExportAudioGrant(string Path, long Size, string Sha256,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AudioProfile = null);
public sealed record WorkerExportInput(Guid TaskId, WorkerExportMetadata Metadata, byte[] SnapshotBytes, string SourceSha256);
public sealed record WorkerExportReportExpectation(string Format, bool IncludeAudio, int Width, int Height,
    int FrameRateNumerator, int FrameRateDenominator, int TotalFrames, long VideoDurationUs, string? AudioProfile = null,
    string Quality = "standard", WorkerExportResourcePolicy? ResourcePolicy = null, AudioMatrixDto? AudioMatrix = null,
    string? VerificationMode = null);
public sealed record WorkerExportCapabilitiesDto(bool GuardAvailable, bool OpaqueMp4, bool TransparentProRes4444, string? FailureCode = null,
    string? EngineIdentity = null, string[]? SourceProfiles = null, string[]? AudioProfiles = null, string[]? ExecutionProfiles = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string[]? VideoEncoders = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] WorkerExportFormatCapability[]? FormatCapabilities = null);

public sealed record WorkerExportFormatCapability(string Format, string[] VideoEncoders, bool SupportsAudio);
