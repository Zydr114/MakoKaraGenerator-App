using System.ComponentModel;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>Host固定源／授权文件送入独立Worker，只消费脱敏完整报告。</summary>
public sealed class WorkerBackendExportExecutor : IBackendExportExecutor,
    IBackendRenderBackendExecutor<IBackendExportExecutor>
{
    private readonly WorkerProcessOptions _options;
    private readonly string _ffmpeg, _ffprobe;
    private readonly TimeSpan _timeout;
    private readonly WorkerExportResourcePolicy _resourcePolicy;
    private string[] _sourceProfiles = [BackendSnapshotProfiles.StaticLyricsScene, BackendSnapshotProfiles.StaticLyricsSceneAnalysis];
    public WorkerBackendExportExecutor(string workerPath, string ffmpegPath, string ffprobePath, TimeSpan? operationTimeout = null, BackendExportOptions? exportOptions = null)
        : this(new WorkerProcessOptions(workerPath), ffmpegPath, ffprobePath, operationTimeout, exportOptions) { }
    public WorkerBackendExportExecutor(WorkerProcessOptions options, string ffmpegPath, string ffprobePath, TimeSpan? operationTimeout = null, BackendExportOptions? exportOptions = null)
    {
        ArgumentNullException.ThrowIfNull(options); options.Validate();
        exportOptions ??= new(); exportOptions.Validate();
        _resourcePolicy = exportOptions.ResourcePolicy(operationTimeoutSeconds: operationTimeout is { } configured && configured != Timeout.InfiniteTimeSpan
            ? checked((int)Math.Max(1d, Math.Ceiling(configured.TotalSeconds))) : null);
        _options = options with { ExportMediaFileSizeLimitBytes = exportOptions.MaxMediaBytes };
        _ffmpeg = ffmpegPath; _ffprobe = ffprobePath; _timeout = operationTimeout ?? Timeout.InfiniteTimeSpan;
        if (_timeout != Timeout.InfiniteTimeSpan && _timeout <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(operationTimeout));
        WorkerExportContract.ValidateMetadata(Metadata(new("opaqueMp4", false, "", null), capabilities: true), capabilities: true);
    }
    public void ValidateInput(ProjectSnapshot snapshot, BackendExportExecutionInput input) => _ = EncodeInput(snapshot, input);

    private WorkerBackendExportExecutor(WorkerBackendExportExecutor source, string renderBackend)
    {
        _options = source._options with { RenderBackend = renderBackend };
        _ffmpeg = source._ffmpeg; _ffprobe = source._ffprobe; _timeout = source._timeout;
        _resourcePolicy = source._resourcePolicy;
        _sourceProfiles = [.. Volatile.Read(ref source._sourceProfiles)];
    }

    public IBackendExportExecutor WithRenderBackend(string renderBackend)
    {
        if (renderBackend is not ("cpu" or "gpu")) throw new ArgumentException("渲染后端无效。", nameof(renderBackend));
        return new WorkerBackendExportExecutor(this, renderBackend);
    }

    private WorkerMessage EncodeInput(ProjectSnapshot snapshot, BackendExportExecutionInput input)
    {
        ArgumentNullException.ThrowIfNull(snapshot); ArgumentNullException.ThrowIfNull(input);
        if (snapshot.Composition.OutputDurationUs is not > 0)
            throw new RenderSessionFailureException("WorkerExportInputRejected", "静态导出要求显式正数时长。");
        var plan = CompositionFramePlan.Create(snapshot.Composition.OutputDurationUs.Value, snapshot.Composition.FrameRate);
        WorkerExportContract.ValidatePlanLimits(snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight,
            snapshot.Composition.FrameRate.Numerator, snapshot.Composition.FrameRate.Denominator, plan.TotalFrames, plan.VideoDurationUs, input.Format, input.ResourcePolicy ?? _resourcePolicy);
        byte[] fixedSource = input.RuntimeSource.ToArray();
        string profile = fixedSource.Length == 0 ? ProjectSnapshotSourceProfile.Select(snapshot)
            : ProjectRuntimeInputCodec.ValidateEnvelope(fixedSource);
        if (!Volatile.Read(ref _sourceProfiles).Contains(profile, StringComparer.Ordinal))
            throw new RenderSessionFailureException("WorkerExportProfileMismatch", "实际导出Worker未提供所选来源能力。");
        if (input.IncludeAudio && (snapshot.AudioPath is null || input.Audio is null || snapshot.AudioMedia is { } media
            && (media.Hash != input.Audio.Sha256 || media.ByteLength != input.Audio.Size)))
            throw new RenderSessionFailureException("WorkerExportAudioMismatch", "导出音频没有匹配的固定授权。");
        // The Core export validator is low cost; it performs no Runtime or media I/O.
        Project project = ProjectSnapshotSourceProject.Restore(snapshot);
        if (ProjectValidator.Validate(project, ValidationContext.Export).HasErrors)
            throw new RenderSessionFailureException("WorkerExportSourceInvalid", "固定工程含正式导出阻断。");
        byte[] snapshotBytes;
        if (input.RuntimeSource.IsEmpty) snapshotBytes = ProjectSnapshotSourceProfile.Encode(snapshot);
        else
        {
            snapshotBytes = fixedSource;
            ProjectRuntimeInputCodec.ValidateSnapshot(snapshotBytes, snapshot);
        }
        return CreateRequest(Metadata(input, false, profile), snapshotBytes, capabilities: false);
    }

    private static WorkerMessage CreateRequest(WorkerExportMetadata metadata, ReadOnlySpan<byte> source, bool capabilities)
    {
        Guid taskId = Guid.NewGuid();
        byte[] payload = WorkerExportContract.EncodeInput(taskId, metadata, source);
        return new(capabilities ? WorkerExportContract.CapabilitiesKind : WorkerExportContract.RequestKind,
            Guid.NewGuid().ToString("N"), WorkerProtocol.ComputeSha256(payload), payload,
            sourceSha256: WorkerProtocol.ComputeSha256(source), taskId: taskId.ToString("N"),
            exportFormat: metadata.Format, exportIncludeAudio: metadata.IncludeAudio);
    }
    private WorkerExportMetadata Metadata(BackendExportExecutionInput input, bool capabilities,
        string profile = BackendSnapshotProfiles.StaticLyricsScene) => new(WorkerExportContract.GetExecutionProfile(capabilities ? null : input.Audio?.AudioProfile),
        profile, input.Format, capabilities ? false : input.IncludeAudio, capabilities ? null : input.CandidatePath,
        capabilities || input.Audio is null ? null : new(input.Audio.Path, input.Audio.Size, input.Audio.Sha256,
            input.Audio.AudioProfile == BackendAudioInputProfiles.Pcm16Wave ? null : input.Audio.AudioProfile), _ffmpeg, _ffprobe,
        input.Quality, input.ResourcePolicy ?? _resourcePolicy, input.VideoEncoder,
        capabilities ? null : input.VerificationMode, capabilities ? null : input.EncodingOptions);
    public Task<BackendExportCapabilities> ProbeAsync(CancellationToken cancellationToken = default)
        => ProbeAsync(null, cancellationToken);

    public async Task<BackendExportCapabilities> ProbeAsync(WorkerProcessProxy? sharedProxy, CancellationToken cancellationToken = default)
    {
        Volatile.Write(ref _sourceProfiles, []);
        try
        {
            var request = CreateRequest(Metadata(new("opaqueMp4", false, "", null), true), [], capabilities: true);
            var message = await InvokeAsync(request, 0, null, cancellationToken, sharedProxy: sharedProxy).ConfigureAwait(false);
            var value = WorkerExportContract.DecodeJson<WorkerExportCapabilitiesDto>(message.Payload, 4096);
            if (value.FormatCapabilities is { } formats
                && (formats.Any(item => item is null || !Media.ExportProfile.TryGet(item.Format, out _)
                        || item.VideoEncoders is not { Length: > 0 }
                        || item.VideoEncoders.Distinct(StringComparer.Ordinal).Count() != item.VideoEncoders.Length
                        || item.VideoEncoders.Any(encoder => encoder is null or "auto"
                            || !WorkerExportContract.IsValidEncoding(item.Format, encoder, false, null)))
                    || formats.Select(item => item.Format).Distinct(StringComparer.Ordinal).Count() != formats.Length))
                return new(false, false, false, "WorkerExportProfileMismatch", [], []);
            if (value.EngineIdentity != StaticProjectSnapshotCodec.EngineIdentity || value.SourceProfiles is not { Length: > 0 }
                || value.SourceProfiles.Distinct(StringComparer.Ordinal).Count() != value.SourceProfiles.Length
                || !value.SourceProfiles.All(BackendSnapshotProfiles.IsExportSupported)
                || !value.SourceProfiles.Contains(BackendSnapshotProfiles.StaticLyricsScene, StringComparer.Ordinal)
                || !value.SourceProfiles.Contains(BackendSnapshotProfiles.StaticLyricsSceneAnalysis, StringComparer.Ordinal)
                || value.AudioProfiles is not { Length: 6 }
                || !value.AudioProfiles.Contains(BackendAudioInputProfiles.Pcm16Wave, StringComparer.Ordinal)
                || !value.AudioProfiles.Contains(BackendAudioInputProfiles.Mp3, StringComparer.Ordinal)
                || !value.AudioProfiles.Contains(BackendAudioInputProfiles.Flac, StringComparer.Ordinal)
                || !value.AudioProfiles.Contains(BackendAudioInputProfiles.Aac, StringComparer.Ordinal)
                || !value.AudioProfiles.Contains(BackendAudioInputProfiles.Mov, StringComparer.Ordinal)
                || !value.AudioProfiles.Contains(BackendAudioInputProfiles.Ogg, StringComparer.Ordinal)
                || value.ExecutionProfiles is not { Length: 2 }
                || !value.ExecutionProfiles.Contains(WorkerExportContract.ExecutionProfile, StringComparer.Ordinal)
                || !value.ExecutionProfiles.Contains(WorkerExportContract.CompressedExecutionProfile, StringComparer.Ordinal))
                return new(false, false, false, "WorkerExportProfileMismatch", [], []);
            Volatile.Write(ref _sourceProfiles, [.. value.SourceProfiles]);
            return new(value.GuardAvailable, value.OpaqueMp4, value.TransparentProRes4444, value.FailureCode,
                value.AudioProfiles, value.ExecutionProfiles, [.. value.SourceProfiles], value.VideoEncoders, value.FormatCapabilities);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (RenderSessionFailureException failure) when (cancellationToken.IsCancellationRequested)
        { throw new OperationCanceledException("导出能力探测已取消。", failure, cancellationToken); }
        catch (RenderSessionFailureException failure) { return new(false, false, false, failure.Code); }
        catch (WorkerProtocolException failure) { return new(false, false, false, failure.Code); }
    }
    public Task<ExportReportDto> ExecuteAsync(ProjectSnapshot snapshot, BackendExportExecutionInput input,
        IProgress<BackendJobProgressDto>? progress = null, CancellationToken cancellationToken = default)
        => ExecuteAsync(snapshot, input, progress, null, cancellationToken);
    public async Task<ExportReportDto> ExecuteAsync(ProjectSnapshot snapshot, BackendExportExecutionInput input,
        IProgress<BackendJobProgressDto>? progress, Action<BackendExportPreviewFrame>? onPreviewFrame,
        CancellationToken cancellationToken = default)
        => await PrepareExecution(snapshot, input).ExecuteAsync(progress, onPreviewFrame, cancellationToken).ConfigureAwait(false);

    // 仅在同一任务内转交已经验证的独立封包。多音轨会重写执行输入，仍由各次调用重新验证。
    internal PreparedExecution PrepareExecution(ProjectSnapshot snapshot, BackendExportExecutionInput input)
        => new(this, snapshot, input);

    internal sealed class PreparedExecution(WorkerBackendExportExecutor owner, ProjectSnapshot snapshot, BackendExportExecutionInput input)
    {
        private WorkerMessage? _request = owner.EncodeInput(snapshot, input);

        internal async Task<ExportReportDto> ExecuteAsync(IProgress<BackendJobProgressDto>? progress,
            Action<BackendExportPreviewFrame>? onPreviewFrame, CancellationToken cancellationToken)
        {
            var request = Interlocked.Exchange(ref _request, null)
                ?? throw new InvalidOperationException("已验证的导出封包只能执行一次。");
            var plan = CompositionFramePlan.Create(snapshot.Composition.OutputDurationUs!.Value, snapshot.Composition.FrameRate);
            WorkerMessage result = await owner.InvokeAsync(request, plan.TotalFrames, progress, cancellationToken, snapshot,
                onPreviewFrame: onPreviewFrame).ConfigureAwait(false);
            return WorkerExportContract.DecodeReport(result.Payload, new(input.Format, input.IncludeAudio,
                snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight, snapshot.Composition.FrameRate.Numerator,
                snapshot.Composition.FrameRate.Denominator, plan.TotalFrames, plan.VideoDurationUs, input.Audio?.AudioProfile, input.Quality,
                input.ResourcePolicy ?? owner._resourcePolicy, VerificationMode: input.VerificationMode));
        }
    }

    private async Task<WorkerMessage> InvokeAsync(WorkerMessage request, int frames, IProgress<BackendJobProgressDto>? progress, CancellationToken token,
        ProjectSnapshot? snapshot = null, WorkerProcessProxy? sharedProxy = null, Action<BackendExportPreviewFrame>? onPreviewFrame = null)
    {
        var proxy = sharedProxy ?? new WorkerProcessProxy(_options); Exception? primary = null;
        try { return await proxy.InvokeExportTaskAsync(request, frames, _timeout, progress, token, onPreviewFrame, snapshot).ConfigureAwait(false); }
        catch (Exception failure)
        {
            primary = failure;
            if (failure is WorkerProtocolException protocol)
            {
                throw NeutralFailure(protocol, "独立静态导出Worker未完成。", snapshot);
            }
            if (failure is Win32Exception or FileNotFoundException or DirectoryNotFoundException)
                throw new RenderSessionFailureException("WorkerExportUnavailable", "独立静态导出Worker不可用。", innerException: failure);
            if (failure is IOException)
                throw new RenderSessionFailureException("WorkerSessionConflict", "独立静态导出Worker连接提前结束。", innerException: failure);
            throw;
        }
        finally
        {
            if (sharedProxy is null)
            {
                try { await proxy.DisposeAsync().ConfigureAwait(false); }
                catch (Exception cleanup) when (primary is not null) { primary.Data["WorkerExportCleanupFailure"] = cleanup; }
            }
        }
    }
    private static RenderSessionFailureException NeutralFailure(WorkerProtocolException protocol, string message, ProjectSnapshot? snapshot)
    {
        RenderSourceMaterialFailure? source = null;
        if (protocol.SourceMaterialFailure is { } actual)
        {
            if (snapshot is null) throw new RenderSessionFailureException("WorkerExportProtocolInvalid", "能力回复不能携带源材质执行失败。", innerException: protocol);
            try { source = BackendSourceMaterialFailures.Decode(actual, snapshot); }
            catch (WorkerProtocolException invalid) { throw new RenderSessionFailureException(invalid.Code, "源材质诊断不属于固定导出工程。", innerException: invalid); }
        }
        var result = new RenderSessionFailureException(protocol.Code, message,
            protocol.Diagnostics is null ? null : DecodeDiagnostics(protocol.Diagnostics), protocol) { SourceMaterialFailure = source };
        if (protocol.Data["WorkerExportDiagnosticsFailureCode"] is { } secondary)
            result.Data["WorkerExportDiagnosticsFailureCode"] = secondary;
        return result;
    }
    internal static RuntimeDiagnosticSnapshot DecodeDiagnostics(WorkerDiagnosticsSnapshotDto snapshot)
    {
        WorkerExportContract.ValidateDiagnostics(snapshot);
        return RuntimeDiagnosticSnapshot.FromOccurrences(snapshot.Occurrences.Select(item =>
        {
            var value = item.Diagnostic;
            var diagnostic = new RuntimeDiagnostic(new(value.InstanceId), value.ArtifactHash, value.Stage, value.TimeUs,
                new(Enum.Parse<DiagnosticSeverity>(value.Severity), value.Code, value.Message,
                    value.Location is null ? null : new(value.Location.Path, value.Location.Line, value.Location.Column)))
            { PackageIdentity = value.Package is null ? null : new(value.Package.PackageId, value.Package.Revision, value.Package.ExportId) };
            return new RuntimeDiagnosticOccurrence(item.Epoch, item.Sequence, diagnostic);
        }));
    }
}
