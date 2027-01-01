using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Validation;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Media;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    private IBackendExportExecutor? _exportExecutor;
    private BackendExportOptions? _exportOptions;
    private BackendExportCapabilities? _exportDeployment;
    private BackendJobArtifactStore? _exportArtifacts;
    private int? _exportTimeoutSeconds;
    private string[] _exportSourceProfiles = [];
    private string[] _exportAudioProfiles = [];
    private string[] _exportExecutionProfiles = [];
    private MultitrackAudioExport? _multitrackAudio;

    public void ConfigureMultitrackAudio(MultitrackAudioExport service) => _multitrackAudio = service;

    public void ConfigureExportTasks(IBackendExportExecutor? executor, BackendExportCapabilities deployment,
        BackendExportOptions? options = null, int? operationTimeoutSeconds = null)
    {
        if (_persistence is null || _exportOptions is not null) throw new InvalidOperationException("导出只在既有持久任务宿主配置一次。");
        ArgumentNullException.ThrowIfNull(deployment);
        options ??= new(); options.Validate();
        if (operationTimeoutSeconds is <= 0) throw new ArgumentOutOfRangeException(nameof(operationTimeoutSeconds));
        EnsureTaskScheduler();
        _exportOptions = options; _exportTimeoutSeconds = operationTimeoutSeconds; _exportDeployment = deployment;
        // Trusted in-process legacy adapters retain only their original WAV capability.
        // The real Worker probe rejects missing new fields before reaching this seam.
        string[] audioProfiles = deployment.AudioProfiles ?? [BackendAudioInputProfiles.Pcm16Wave];
        string[] executionProfiles = deployment.ExecutionProfiles ?? [WorkerExportContract.ExecutionProfile];
        string[] sourceProfiles = deployment.SourceProfiles ?? [BackendSnapshotProfiles.StaticLyricsScene, BackendSnapshotProfiles.StaticLyricsSceneAnalysis];
        bool validProfiles = sourceProfiles.Length > 0
            && sourceProfiles.Distinct(StringComparer.Ordinal).Count() == sourceProfiles.Length
            && sourceProfiles.All(BackendSnapshotProfiles.IsExportSupported)
            && sourceProfiles.Contains(BackendSnapshotProfiles.StaticLyricsScene, StringComparer.Ordinal)
            && sourceProfiles.Contains(BackendSnapshotProfiles.StaticLyricsSceneAnalysis, StringComparer.Ordinal)
            && audioProfiles.Length > 0 && executionProfiles.Length > 0
            && audioProfiles.Distinct(StringComparer.Ordinal).Count() == audioProfiles.Length
            && executionProfiles.Distinct(StringComparer.Ordinal).Count() == executionProfiles.Length
            && audioProfiles.All(BackendAudioInputProfiles.IsSupported)
            && executionProfiles.All(profile => profile is WorkerExportContract.ExecutionProfile or WorkerExportContract.CompressedExecutionProfile)
            && executionProfiles.Contains(WorkerExportContract.ExecutionProfile, StringComparer.Ordinal)
            && audioProfiles.All(profile => executionProfiles.Contains(WorkerExportContract.GetExecutionProfile(profile), StringComparer.Ordinal))
            && executionProfiles.All(profile => profile == WorkerExportContract.ExecutionProfile
                || audioProfiles.Any(audio => WorkerExportContract.GetExecutionProfile(audio) == profile));
        _exportDeployment = deployment;
        _exportExecutor = deployment.GuardAvailable && validProfiles ? executor : null;
        if (_exportExecutor is not null) { _exportSourceProfiles = [.. sourceProfiles]; _exportAudioProfiles = [.. audioProfiles]; _exportExecutionProfiles = [.. executionProfiles]; }
        _exportArtifacts = new(_persistence.StateRoot, options); PruneExportArtifacts();
    }

    // Older trusted executors have only the original flags. New Workers report each probed profile separately.
    private ExportFormatCapabilityDto[] AvailableExportFormats()
    {
        if (_exportDeployment is not { } deployment) return [];
        WorkerExportFormatCapability[] available = deployment.FormatCapabilities ??
        [
            .. deployment.OpaqueMp4 ? new[] { new WorkerExportFormatCapability("opaqueMp4", deployment.VideoEncoders ?? ["software"], true) } : [],
            .. deployment.TransparentProRes4444 ? new[] { new WorkerExportFormatCapability("transparentProRes4444", ["software"], true) } : [],
        ];
        return available.Select(item =>
        {
            var profile = ExportProfile.Get(item.Format);
            string[] encoders = profile.SupportsHardware ? ["auto", .. item.VideoEncoders] : [.. item.VideoEncoders];
            return new ExportFormatCapabilityDto(item.Format, encoders, item.SupportsAudio, profile.SupportsQuality,
                profile.RequiresEvenDimensions, profile.HasAlpha, profile.Extension, profile.ContentType,
                profile.MinWidth, profile.MinHeight);
        }).ToArray();
    }

    public ExportTaskCapabilitiesDto ExportCapabilities
    {
        get
        {
            BackendExportOptions options = _exportOptions ?? new(); BackendTaskSchedulingOptions scheduling = _taskScheduler?.Options ?? new();
            var formatCapabilities = AvailableExportFormats();
            string[] formats = [.. formatCapabilities.Select(item => item.Format)];
            bool enabled = _exportExecutor is not null && formats.Length != 0 && !_persistenceStopping;
            return new(enabled, StaticProjectSnapshotCodec.Profile, formats, enabled ? [.. _exportAudioProfiles] : [], "standard", "final",
                options.MaxFrames, options.MaxDurationUs?.ToString(CultureInfo.InvariantCulture), options.MaxFrameRate,
                options.MaxCanvasWidth, options.MaxCanvasHeight, options.MaxRawFrameBytes, _exportTimeoutSeconds, 2,
                options.MaxMediaBytes, options.MaxReportBytes, options.MaxOccurrences, options.MaxArtifactStorageBytes,
                scheduling.MaxRunning, scheduling.MaxRunningPerClient, scheduling.MaxRunningPerProject,
                scheduling.MaxQueued, scheduling.MaxQueuedPerClient,
                _exportDeployment?.GuardAvailable == true ? options.MaxMediaBytes is not null ? "linux-x64-rlimit-fsize" : "linux-process-group" : "unavailable",
                enabled ? null : new(BackendErrorCode.TaskUnavailable, "当前部署缺少已验证的导出Worker、文件限制或编码能力。", "export"),
                options.MaxDiagnosticsPageSize, WorkerExportContract.ExecutionProfile,
                enabled ? [.. _exportSourceProfiles] : [],
                enabled ? [.. _exportExecutionProfiles] : [],
                options.MaxCompressedAudioDurationUs?.ToString(CultureInfo.InvariantCulture),
                WorkerExportContract.CompressedAudioDurationBasis,
                null, null, enabled ? ["draft", "standard", "high"] : [], options.MaxAudioBytes,
                VideoEncoders: enabled ? ["auto", .. (_exportDeployment?.VideoEncoders ?? ["software"])] : null,
                AudioMatrixAvailable: enabled && _multitrackAudio is not null,
                RubberBandAvailable: _multitrackAudio?.RubberBandAvailable == true,
                AudioMatrixMessage: _multitrackAudio?.RubberBandAvailable == true ? null
                    : "升降调需要 Rubber Band R3 动态库或带 rubberband 滤镜的 FFmpeg，请安装后重启。",
                FormatCapabilities: formatCapabilities);
        }
    }

    public Task<BackendOperationResult<JobResponse>> StartExportAsync(string clientId, string sessionId,
        ExportJobRequest request, CancellationToken cancellationToken = default) =>
        StartExportAsync(clientId, sessionId, request, null, cancellationToken);

    public Task<BackendOperationResult<JobResponse>> StartExportAsync(string clientId, string sessionId,
        ExportJobRequest request, Func<bool>? canRegister, CancellationToken cancellationToken = default) =>
        Receipts.ExecuteAsync(clientId, request.Metadata, "POST /api/v1/project-sessions/" + sessionId + "/export-jobs",
            request with { Metadata = null }, () => StartExportCoreAsync(clientId, sessionId, request, canRegister, cancellationToken), cancellationToken);

    private async Task<BackendOperationResult<JobResponse>> StartExportCoreAsync(string clientId, string sessionId,
        ExportJobRequest request, Func<bool>? canRegister, CancellationToken cancellationToken)
    {
        if (request.RenderBackend is not (null or "cpu" or "gpu"))
            return BackendOperationResult<JobResponse>.Rejected(InvalidRenderBackend());
        if (!WorkerExportContract.IsValidVideoEncoder(request.VideoEncoder))
            return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "视频编码器必须为 auto、software、nvenc、vaapi、qsv 或 amf。");
        if (!WorkerExportContract.IsValidVerificationMode(request.VerificationMode))
            return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "导出验证模式必须为 fast 或 fullDecode。");
        var motion = request.MotionBlur?.ToSettings();
        if (request.MotionBlur is not null && motion is null)
            return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "本次导出的快门设置无效。");
        if (!ExportCapabilities.Enabled) return BackendOperationResult<JobResponse>.Rejected(ExportCapabilities.DisabledReason!);
        if (request.AudioMatrix is { } matrix)
        {
            if (!request.IncludeAudio || _multitrackAudio is null)
                return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "多音轨导出需要开启音轨并使用支持此能力的后端。");
            AudioExportPlanDto audioPlan;
            try { audioPlan = _multitrackAudio.Validate(matrix); }
            catch (ArgumentException error) { return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, error.Message); }
            request = request with { AudioMatrix = matrix with { Tracks = audioPlan.Tracks } };
        }
        if (request.Quality is not ("draft" or "standard" or "high"))
            return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "导出质量必须为 draft、standard 或 high。");
        if (!ExportProfile.TryGet(request.Format, out _))
            return Reject<JobResponse>(BackendErrorCode.CommandNotSupported, "导出格式不受支持。");
        if (!WorkerExportContract.IsValidEncoding(request.Format, request.VideoEncoder, request.IncludeAudio, request.EncodingOptions))
            return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "当前格式、编码器或音轨不支持所选编码参数，或参数超出范围。");
        var capability = AvailableExportFormats().SingleOrDefault(item => item.Format == request.Format);
        if (capability is null || request.VideoEncoder is not (null or "auto")
                && !capability.VideoEncoders.Contains(request.VideoEncoder, StringComparer.Ordinal))
            return Reject<JobResponse>(BackendErrorCode.TaskUnavailable, "当前部署缺少此格式或编码器的真实编码能力。");
        if (request.EncodingOptions?.SpeedPreset is not null && request.VideoEncoder is null or "auto")
        {
            if (!capability.VideoEncoders.Contains("software", StringComparer.Ordinal))
                return Reject<JobResponse>(BackendErrorCode.TaskUnavailable, "自动模式指定编码速度需要可用的软件编码器。");
            request = request with { VideoEncoder = "software" };
        }
        if (!TryGet(clientId, sessionId, out ProjectSession session)) return Reject<JobResponse>(BackendErrorCode.SessionNotFound, "工程会话不存在。");
        var selection = await SelectTaskRenderBackendAsync(_exportExecutor!, request.RenderBackend, cancellationToken).ConfigureAwait(false);
        if (!selection.Accepted) return BackendOperationResult<JobResponse>.Rejected(selection.Error!);
        IBackendExportExecutor executor = selection.Response!.Executor;
        request = request with { RenderBackend = selection.Response.RenderBackend };
        bool runtimeRequired;
        await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (CheckPersistenceMutation(session, request.ExpectedRevision, allowReadOnly: true) is { } mutation)
                return BackendOperationResult<JobResponse>.Rejected(mutation);
            runtimeRequired = ProjectRuntimeInputCodec.RequiresPreparation(ProjectSnapshot.FromProject(session.Workspace.Project));
        }
        finally { session.Writer.Release(); }
        if (runtimeRequired && _exportSourceProfiles.Contains(ProjectRuntimeInputCodec.Profile, StringComparer.Ordinal))
            return await StartRuntimeExportCoreAsync(clientId, session, request, executor, motion, canRegister).ConfigureAwait(false);
        if (runtimeRequired)
            return Reject<JobResponse>(BackendErrorCode.TaskUnavailable, "实际导出Worker未提供固定媒体运行输入能力。");
        IDisposable? audioPin = null; BackendTaskScheduler.Reservation? slot = null; BackendJobArtifactStore.Reservation? disk = null;
        await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (CheckPersistenceMutation(session, request.ExpectedRevision, allowReadOnly: true) is { } mutation)
                return BackendOperationResult<JobResponse>.Rejected(mutation);
            var project = ExportSource(session.Workspace.Project, motion);
            ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
            if (ScriptBackendError(snapshot, request.RenderBackend) is { } scriptBackendError)
                return BackendOperationResult<JobResponse>.Rejected(scriptBackendError);
            string profile = ProjectSnapshotSourceProfile.Select(snapshot);
            if (!_exportSourceProfiles.Contains(profile, StringComparer.Ordinal))
                return Reject<JobResponse>(BackendErrorCode.TaskUnavailable, "实际导出Worker未提供所选来源能力。");
            byte[] encoded = ProjectSnapshotSourceProfile.Encode(snapshot);
            var sourceReport = ProjectValidator.Validate(project, ValidationContext.Export);
            if (sourceReport.HasErrors) return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "工程存在阻断导出的领域错误，需先修正歌词或工程设置。");
            CompositionFramePlan plan = ValidateExportPlan(snapshot, request.Format);
            request = NormalizeMissingExportAudio(request, snapshot, session.AudioAssetId);
            if (ExportAudioIssue(request) is { } issue)
                return Reject<JobResponse>(BackendErrorCode.ExportAudioUnsupported, issue);
            BackendExportAudioGrant? grant = null; BackendExportAudioReferenceDto? audioReference = null; StoredAsset? capturedAudio = null;
            if (request.IncludeAudio)
            {
                if (string.IsNullOrEmpty(session.AudioAssetId)) return Reject<JobResponse>(BackendErrorCode.ExportAudioUnsupported, "带音轨导出需要已授权的受管音轨资源。");
                audioPin = _resources.AcquireReference(clientId, session.AudioAssetId);
                StoredAsset audio = _resources.GetAuthorized(clientId, session.AudioAssetId);
                if (new FileInfo(audio.StoragePath).LinkTarget is not null || audio.Size > _exportOptions!.MaxAudioBytes
                    || snapshot.AudioMedia is { } media && (media.Hash != audio.Sha256 || media.ByteLength != audio.Size))
                    return Reject<JobResponse>(BackendErrorCode.ExportAudioUnsupported, "工程音频固定身份与授权资源不一致。");
                VerifyFixedAudioSource(clientId, audio, cancellationToken);
                BackendAudioInputInfo info = ClassifyExportAudio(_resources.AcquireRead(clientId, session.AudioAssetId));
                if (!_exportAudioProfiles.Contains(info.AudioProfile, StringComparer.Ordinal))
                    return Reject<JobResponse>(BackendErrorCode.TaskUnavailable, "当前部署没有此固定音频格式的导出能力。");
                capturedAudio = audio;
                grant = new(audio.StoragePath, audio.Size, audio.Sha256, info.AudioProfile);
                audioReference = new(audio.AssetId, audio.Size, audio.Sha256,
                    info.AudioProfile == BackendAudioInputProfiles.Pcm16Wave ? null : info.AudioProfile);
            }
            PruneExportArtifacts();
            disk = _exportArtifacts!.TryReserve();
            if (disk is null) return Reject<JobResponse>(BackendErrorCode.ResourceQuotaExceeded, "导出产物预留配额不足。");
            slot = _taskScheduler!.TryReserve(clientId, sessionId);
            if (slot is null) return Reject<JobResponse>(BackendErrorCode.RequestQuotaExceeded, "正式任务排队配额已满。");
            BackendJobInputDto input = new("project", sessionId, request.ExpectedRevision, profile,
                WorkerProtocol.ComputeSha256(encoded), plan.TotalFrames, snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight,
                snapshot.Composition.FrameRate.Numerator, snapshot.Composition.FrameRate.Denominator,
                snapshot.Composition.OutputDurationUs!.Value.ToString(CultureInfo.InvariantCulture), RenderBackend: request.RenderBackend);
            ExportWork work = new(snapshot, request.Format, request.IncludeAudio, clientId, capturedAudio, audioPin, slot, disk, executor,
                verificationMode: request.VerificationMode);
            BackendOperationResult<JobResponse> accepted = StartJob(clientId, "export", sessionId, job => RunExportAsync(work, job),
                input: input, failureMapper: ExportFailure, cancelOnShutdown: true, deferRunning: true, canRegister: canRegister,
                exportInput: new(request.Format, request.IncludeAudio, audioReference,
                    grant is { } audioGrant && WorkerExportContract.GetExecutionProfile(audioGrant.AudioProfile) == WorkerExportContract.CompressedExecutionProfile
                        ? WorkerExportContract.CompressedExecutionProfile : null, Quality: request.Quality, RenderBackend: request.RenderBackend,
                    VideoEncoder: request.VideoEncoder, AudioMatrix: request.AudioMatrix, VerificationMode: request.VerificationMode,
                    MotionBlur: snapshot.Composition.MotionBlur.ToDto(), EncodingOptions: request.EncodingOptions), beforeRegistration: job =>
                {
                    string candidate = _exportArtifacts.CreateCandidate(work.Disk!, job.Id, request.Format);
                    work.Execution = new(request.Format, request.IncludeAudio, candidate, grant, request.Quality,
                        _exportOptions!.ResourcePolicy(work.Disk!.MaximumMediaBytes, _exportTimeoutSeconds), VideoEncoder: request.VideoEncoder,
                        AudioMatrix: request.AudioMatrix, VerificationMode: request.VerificationMode, EncodingOptions: request.EncodingOptions);
                    try { work.Executor.ValidateInput(snapshot, work.Execution); return null; }
                    catch (Exception error) when (error is WorkerProtocolException or SnapshotContractException or RenderSessionFailureException or ArgumentException)
                    { return new(error is WorkerProtocolException { Code: "WorkerSnapshotBudgetExceeded" }
                        ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.ExportInputRejected,
                        "固定来源及动态任务封包不满足导出合同。"); }
                });
            if (accepted.Accepted) { audioPin = null; slot = null; disk = null; }
            return accepted;
        }
        catch (SnapshotContractException error)
        { return Reject<JobResponse>(error.Code == "SnapshotSizeExceeded" ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.CommandNotSupported,
            "工程超出静态导出来源能力或总输入预算。"); }
        catch (WorkerProtocolException)
        { return Reject<JobResponse>(BackendErrorCode.ExportAudioUnsupported, "固定音频不是本能力支持的自包含WAV／MP3／FLAC候选。"); }
        catch (Exception error) when (error is ArgumentException or OverflowException)
        { return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "画布、帧率、时长或计划超出导出边界。"); }
        catch (ResourceStoreException error) { return BackendOperationResult<JobResponse>.Rejected(new(error.Code, "固定音频资源不可用。", "audio")); }
        catch (EffectPackageException error)
        { return BackendOperationResult<JobResponse>.Rejected(new(BackendErrorCode.CommandNotSupported, "工程效果包不满足导出合同。", "source", FailureCode: error.Code)); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "固定来源或受控候选存储不可用。"); }
        finally { session.Writer.Release(); try { audioPin?.Dispose(); } finally { try { slot?.Dispose(); } finally { disk?.Dispose(); } } }
    }

    // 任务捕获独立工程值。设置进入快照、摘要和固定源哈希，不写入工作区或撤销历史。
    private static Project ExportSource(Project project, MotionBlurSettings? motion) =>
        motion is null ? project : CompositionEditor.SetMotionBlur(project, motion);

    private async Task<BackendOperationResult<JobResponse>> StartRuntimeExportCoreAsync(string clientId, ProjectSession session,
        ExportJobRequest request, IBackendExportExecutor executor, MotionBlurSettings? motion, Func<bool>? canRegister)
    {
        BackendProjectRuntimeInputLease? inputLease = null;
        IDisposable? audioPin = null;
        BackendTaskScheduler.Reservation? slot = null;
        BackendJobArtifactStore.Reservation? disk = null;
        await session.Writer.WaitAsync().ConfigureAwait(false);
        try
        {
            if (!TryGet(clientId, session.ProjectSessionId, out ProjectSession current) || !ReferenceEquals(session, current))
                return Reject<JobResponse>(BackendErrorCode.SessionNotFound, "工程会话不存在。");
            if (CheckPersistenceMutation(session, request.ExpectedRevision, allowReadOnly: true) is { } mutation)
                return BackendOperationResult<JobResponse>.Rejected(mutation);
            var project = ExportSource(session.Workspace.Project, motion);
            ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
            if (ScriptBackendError(snapshot, request.RenderBackend) is { } scriptBackendError)
                return BackendOperationResult<JobResponse>.Rejected(scriptBackendError);
            string basis = ProjectSnapshotSourceProfile.Select(snapshot with { Background = BackgroundSource.Color });
            if (!_exportSourceProfiles.Contains(basis, StringComparer.Ordinal))
                return Reject<JobResponse>(BackendErrorCode.TaskUnavailable, "实际导出Worker未提供所选基础来源能力。");
            if (ProjectValidator.Validate(project, ValidationContext.Export).HasErrors)
                return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "工程存在阻断导出的领域错误。");
            CompositionFramePlan plan = ValidateExportPlan(snapshot, request.Format);
            request = NormalizeMissingExportAudio(request, snapshot, session.AudioAssetId);
            if (ExportAudioIssue(request) is { } issue)
                return Reject<JobResponse>(BackendErrorCode.ExportAudioUnsupported, issue);
            StoredAsset? capturedAudio = null;
            BackendExportAudioGrant? grant = null;
            BackendExportAudioReferenceDto? audioReference = null;
            if (!string.IsNullOrEmpty(session.AudioAssetId))
            {
                audioPin = _resources.AcquireReference(clientId, session.AudioAssetId);
                if (request.IncludeAudio)
                {
                    capturedAudio = _resources.GetAuthorized(clientId, session.AudioAssetId);
                    if (new FileInfo(capturedAudio.StoragePath).LinkTarget is not null || capturedAudio.Size > _exportOptions!.MaxAudioBytes
                        || snapshot.AudioMedia is { } media && (media.Hash != capturedAudio.Sha256 || media.ByteLength != capturedAudio.Size))
                        return Reject<JobResponse>(BackendErrorCode.ExportAudioUnsupported, "工程音频固定身份与授权资源不一致。");
                    ProjectDirectoryHandles.EnsurePathHasNoLinks(capturedAudio.StoragePath);
                    BackendAudioInputInfo info = ClassifyExportAudio(_resources.AcquireRead(clientId, capturedAudio.AssetId));
                    if (!_exportAudioProfiles.Contains(info.AudioProfile, StringComparer.Ordinal))
                        return Reject<JobResponse>(BackendErrorCode.TaskUnavailable, "当前部署没有此固定音频格式的导出能力。");
                    grant = new(capturedAudio.StoragePath, capturedAudio.Size, capturedAudio.Sha256, info.AudioProfile);
                    audioReference = new(capturedAudio.AssetId, capturedAudio.Size, capturedAudio.Sha256,
                        info.AudioProfile == BackendAudioInputProfiles.Pcm16Wave ? null : info.AudioProfile);
                }
            }
            else if (request.IncludeAudio)
                return Reject<JobResponse>(BackendErrorCode.ExportAudioUnsupported, "带音轨导出需要已授权的受管音轨资源。");
            // 同步准入阶段只计算固定源身份并占位，将大背景复制与媒体特征分析等待移入异步导出任务，避免阻塞 HTTP 202。
            string sourceSha256 = ProjectRuntimeInputCodec.ComputeFixedSourceSha256(snapshot);
            inputLease = session.AcquireProjectRuntimeInput(snapshot);
            inputLease.TransparentOutput = ExportProfile.Get(request.Format).HasAlpha;
            inputLease.WaitForMediaFeatures = true;
            PruneExportArtifacts();
            disk = _exportArtifacts!.TryReserve();
            if (disk is null) return Reject<JobResponse>(BackendErrorCode.ResourceQuotaExceeded, "导出产物预留配额不足。");
            slot = _taskScheduler!.TryReserve(clientId, session.ProjectSessionId);
            if (slot is null) return Reject<JobResponse>(BackendErrorCode.RequestQuotaExceeded, "正式任务排队配额已满。");
            BackendJobInputDto input = new("project", session.ProjectSessionId, request.ExpectedRevision,
                ProjectRuntimeInputCodec.Profile, sourceSha256, plan.TotalFrames,
                snapshot.Composition.CanvasWidth, snapshot.Composition.CanvasHeight,
                snapshot.Composition.FrameRate.Numerator, snapshot.Composition.FrameRate.Denominator,
                snapshot.Composition.OutputDurationUs!.Value.ToString(CultureInfo.InvariantCulture), RenderBackend: request.RenderBackend);
            ExportWork work = new(snapshot, request.Format, request.IncludeAudio, clientId, capturedAudio,
                audioPin, slot, disk, executor, runtimeInputLease: inputLease, audioGrant: grant, quality: request.Quality,
                videoEncoder: request.VideoEncoder, audioMatrix: request.AudioMatrix, verificationMode: request.VerificationMode, encodingOptions: request.EncodingOptions);
            BackendOperationResult<JobResponse> accepted = StartJob(clientId, "export", session.ProjectSessionId,
                job => RunExportAsync(work, job), input: input, failureMapper: ExportFailure, cancelOnShutdown: true,
                deferRunning: true, canRegister: canRegister,
                exportInput: new(request.Format, request.IncludeAudio, audioReference,
                    grant is { } audioGrant && WorkerExportContract.GetExecutionProfile(audioGrant.AudioProfile) == WorkerExportContract.CompressedExecutionProfile
                        ? WorkerExportContract.CompressedExecutionProfile : null, Quality: request.Quality, RenderBackend: request.RenderBackend,
                    VideoEncoder: request.VideoEncoder, AudioMatrix: request.AudioMatrix, VerificationMode: request.VerificationMode,
                    MotionBlur: snapshot.Composition.MotionBlur.ToDto(), EncodingOptions: request.EncodingOptions),
                beforeRegistration: job =>
                {
                    work.CandidatePath = _exportArtifacts.CreateCandidate(work.Disk!, job.Id, request.Format);
                    return null;
                });
            if (accepted.Accepted) { inputLease = null; audioPin = null; slot = null; disk = null; }
            return accepted;
        }
        catch (SnapshotContractException error)
        { return BackendOperationResult<JobResponse>.Rejected(new(error.Code == "SnapshotSizeExceeded" ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.CommandNotSupported,
            "工程运行输入不满足当前导出合同。", "source", FailureCode: error.Code)); }
        catch (EffectPackageException error)
        { return BackendOperationResult<JobResponse>.Rejected(new(error.Code is "PackageFileCapacityExceeded" or "PackageFileBudgetExceeded"
            or "PackageFileCountExceeded" or "PackageContentBudgetExceeded" ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.CommandNotSupported,
            "工程效果包不满足导出合同。", "source", FailureCode: error.Code)); }
        catch (WorkerProtocolException error)
        { return BackendOperationResult<JobResponse>.Rejected(new(error.Code == "WorkerSnapshotBudgetExceeded" ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.ExportAudioUnsupported,
            "固定运行输入或音频格式不满足导出合同。", "source", FailureCode: error.Code)); }
        catch (Exception error) when (error is ArgumentException or OverflowException or RenderSessionFailureException)
        { return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "导出固定来源、画布、帧率或时长超出边界。"); }
        catch (ResourceStoreException error)
        { return BackendOperationResult<JobResponse>.Rejected(new(error.Code, "导出来源资源不可用。", "source")); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { return Reject<JobResponse>(BackendErrorCode.ExportInputRejected, "固定来源或受控候选存储不可用。"); }
        finally
        {
            session.Writer.Release();
            try { inputLease?.Dispose(); }
            finally { try { audioPin?.Dispose(); } finally { try { slot?.Dispose(); } finally { disk?.Dispose(); } } }
        }
    }

    private string? ExportAudioIssue(ExportJobRequest request)
    {
        if (request.IncludeAudio && !AvailableExportFormats().Single(item => item.Format == request.Format).SupportsAudio)
            return "此格式在当前环境只能导出静音视频。";
        if (!request.IncludeAudio && request.EncodingOptions?.AudioBitrateKbps is not null)
            return "工程没有可设置码率的音轨。";
        return request.AudioMatrix is not null && !request.IncludeAudio ? "多音轨导出需要工程音频。" : null;
    }

    // A project without a declared or managed source produces a pure video even when audio was requested.
    // A declared source with a missing grant remains an error; it must not be mistaken for an audio-free project.
    private static ExportJobRequest NormalizeMissingExportAudio(ExportJobRequest request, ProjectSnapshot snapshot, string audioAssetId)
        => request.IncludeAudio && string.IsNullOrEmpty(audioAssetId) && snapshot.AudioPath is null && snapshot.AudioMedia is null
            ? request with { IncludeAudio = false } : request;

    private CompositionFramePlan ValidateExportPlan(ProjectSnapshot snapshot, string format)
    {
        var composition = snapshot.Composition; BackendExportOptions options = _exportOptions!;
        if (composition.OutputDurationUs is not { } duration || duration <= 0 || duration > options.MaxDurationUs
            || composition.FrameRate.Value > options.MaxFrameRate || composition.CanvasWidth < 1 || composition.CanvasHeight < 1
            || composition.CanvasWidth > options.MaxCanvasWidth || composition.CanvasHeight > options.MaxCanvasHeight
            || checked((long)composition.CanvasWidth * composition.CanvasHeight * 4) > options.MaxRawFrameBytes
            || !ExportProfile.Get(format).SupportsDimensions(composition.CanvasWidth, composition.CanvasHeight))
            throw new ArgumentOutOfRangeException(nameof(snapshot));
        CompositionFramePlan plan = CompositionFramePlan.Create(duration, composition.FrameRate);
        if (plan.TotalFrames > options.MaxFrames || plan.VideoDurationUs > options.MaxDurationUs) throw new ArgumentOutOfRangeException(nameof(snapshot));
        return plan;
    }

    private static BackendAudioInputInfo ClassifyExportAudio(ResourceReadLease read)
    {
        Exception? primary = null;
        try { return BackendAudioInputClassifier.Classify(read.Stream, read.Asset.Size); }
        catch (Exception failure) { primary = failure; throw; }
        finally
        {
            try { read.Dispose(); }
            catch (Exception cleanup) when (primary is not null) { primary.Data["ExportAudioReadCleanupFailure"] = cleanup; }
        }
    }

    private async Task RunExportAsync(ExportWork work, BackendJob job)
    {
        Exception? primary = null;
        try
        {
            await work.Slot!.WaitAsync(job.Cancellation).ConfigureAwait(false);
            CompositionFramePlan plan = ValidateExportPlan(work.Snapshot!, work.Format);
            lock (_jobGate)
            {
                job.Cancellation.ThrowIfCancellationRequested();
                job.SetState("running", true);
                if (work.RuntimeInputLease is not null)
                    job.ReportProgress(new("validating", 0, plan.TotalFrames));
            }
            WorkerBackendExportExecutor.PreparedExecution? preparedExecution = null;
            if (Interlocked.Exchange(ref work.RuntimeInputLease, null) is { } lease)
            {
                var prepared = await PrepareJobRuntimeInputAsync(lease, input => work.RuntimeInput = input,
                    job.Cancellation).ConfigureAwait(false);
                if (prepared.SourceProfile != ProjectRuntimeInputCodec.Profile)
                    throw new RenderSessionFailureException("ExportInputRejected", "媒体导出缺少固定授权闭包。");
                if (work.AudioAsset is { } audio) VerifyFixedAudioSource(work.ClientId, audio, job.Cancellation);
                work.Execution = new(work.Format, work.IncludeAudio, work.CandidatePath!, work.AudioGrant, work.Quality,
                    _exportOptions!.ResourcePolicy(work.Disk!.MaximumMediaBytes, _exportTimeoutSeconds), prepared.SourceBytes, work.VideoEncoder,
                    work.AudioMatrix, work.VerificationMode, work.EncodingOptions);
                try
                {
                    if (work.Executor is WorkerBackendExportExecutor worker && work.Execution.AudioMatrix is null)
                        preparedExecution = worker.PrepareExecution(work.Snapshot!, work.Execution);
                    else work.Executor.ValidateInput(work.Snapshot!, work.Execution);
                }
                catch (Exception error) when (error is WorkerProtocolException or SnapshotContractException or RenderSessionFailureException or ArgumentException)
                {
                    string code = error switch
                    {
                        WorkerProtocolException protocol => protocol.Code,
                        SnapshotContractException contract => contract.Code,
                        RenderSessionFailureException render => render.Code,
                        _ => "ExportInputRejected",
                    };
                    throw new RenderSessionFailureException(code, "固定运行来源与实际任务封包不满足导出合同。", innerException: error);
                }
            }
            var progress = new InlineValidationProgress(job);
            ExportReportDto report;
            if (preparedExecution is not null)
                report = await preparedExecution.ExecuteAsync(progress, job.UpdateExportPreview, job.Cancellation).ConfigureAwait(false);
            else if (work.Execution!.AudioMatrix is not null)
                report = await _multitrackAudio!.ExecuteAsync(work.Executor, work.Snapshot!, work.Execution, progress,
                    job.UpdateExportPreview, job.Cancellation).ConfigureAwait(false);
            else
                report = await work.Executor.ExecuteAsync(work.Snapshot!, work.Execution, progress,
                    job.UpdateExportPreview, job.Cancellation).ConfigureAwait(false);
            string? backend = job.Read().Input?.RenderBackend;
            if (report.RenderBackend is not null && report.RenderBackend != backend)
                throw new ExportTaskException("ExportReportInvalid", "导出报告渲染后端与固定任务不一致。");
            report = report with { RenderBackend = backend };
            work.ReleaseAudio();
            var composition = work.Snapshot!.Composition;
            WorkerExportReportExpectation expected = new(work.Format, work.IncludeAudio, composition.CanvasWidth, composition.CanvasHeight,
                composition.FrameRate.Numerator, composition.FrameRate.Denominator, plan.TotalFrames, plan.VideoDurationUs, work.Execution!.Audio?.AudioProfile,
                work.Execution.Quality, work.Execution.ResourcePolicy, work.Execution.AudioMatrix, work.Execution.VerificationMode);
            byte[] bytes = WorkerExportContract.EncodeReport(report, expected);
            if (bytes.Length > _exportOptions!.MaxReportBytes || report.Diagnostics.Length > _exportOptions.MaxOccurrences)
                throw new ExportTaskException("ExportReportBudgetExceeded", "完整导出报告超过公布预算。");
            await _exportArtifacts!.PrepareAsync(work.Disk!, job.Id, report, bytes, job.Cancellation).ConfigureAwait(false);
            job.Cancellation.ThrowIfCancellationRequested();
            lock (_jobGate)
            {
                if (!job.EnterCommitting()) throw new OperationCanceledException(job.Cancellation);
                ExportJobResultDto result = _exportArtifacts.Publish(work.Disk!);
                job.Finish(null, exportResult: result);
            }
        }
        catch (Exception failure)
        {
            primary = failure;
            if (failure is RenderSessionFailureException actual && (actual.DiagnosticSnapshot is { Count: > 0 } || actual.SourceMaterialFailure is not null))
            {
                try
                {
                    work.ReleaseAudio();
                    ExportFailureReportDto report = BackendExportFailureReportCodec.Project(actual, job.Read(), _exportOptions!.MaxOccurrences);
                    byte[] bytes = BackendExportFailureReportCodec.Encode(report, _exportOptions.MaxReportBytes, _exportOptions.MaxOccurrences);
                    _exportArtifacts!.PrepareFailure(work.Disk!, job.Id, bytes);
                    job.Cancellation.ThrowIfCancellationRequested();
                    lock (_jobGate)
                    {
                        if (!job.EnterCommitting()) throw new OperationCanceledException(job.Cancellation);
                        BackendJobReportReferenceDto reference = _exportArtifacts.PublishFailure(work.Disk!, job.Id);
                        job.Finish(null, ExportFailure(actual), failureCode: actual.Code, failureReportRef: reference);
                    }
                    return;
                }
                catch (Exception reportFailure) { failure.Data["ExportFailureReportFailure"] = reportFailure; }
            }
            throw;
        }
        finally
        {
            try { work.Release(job); }
            catch (Exception cleanup) when (primary is not null) { primary.Data["ExportInputCleanupFailure"] = cleanup; }
        }
    }

    private static BackendErrorResponse ExportFailure(Exception error) => new(BackendErrorCode.TaskExecutionFailed,
        error switch
        {
            ExportTaskException => "导出候选、完整报告或公开提交失败。",
            RenderSessionFailureException failure when GraphOutputFailureMessage.From(failure.Code, failure.DiagnosticSnapshot) is { } message => message,
            _ => "独立导出执行器失败，未公开新的成片。",
        });

    private JobResponse? FindExportJob(string clientId, string jobId, bool recovered) => recovered
        ? ReadRecoveredJobs(clientId).FirstOrDefault(value => value.Job.JobId == jobId)?.Job
        : TryFindJob(clientId, jobId, out BackendJob job) ? job.Read() : null;

    /// <summary>读取当前客户端导出任务最新的 JPEG 预览帧。</summary>
    public BackendOperationResult<BackendExportPreviewFrame?> ReadExportPreview(string clientId, string jobId)
    {
        if (string.IsNullOrWhiteSpace(clientId) || Clients?.IsClientActive(clientId) == false)
            return Reject<BackendExportPreviewFrame?>(BackendErrorCode.UnauthorizedClient, "客户端未登记或已失效。");
        if (!TryFindJob(clientId, jobId, out BackendJob job) || job.Read().Kind != "export")
            return Reject<BackendExportPreviewFrame?>(BackendErrorCode.JobNotFound, "导出任务不存在或保留期已经结束。");
        return BackendOperationResult<BackendExportPreviewFrame?>.Success(job.LatestExportPreview);
    }

    public BackendOperationResult<byte[]> ReadExportResult(string clientId, string jobId, bool recovered = false,
        bool redactAudioHandle = false)
    {
        JobResponse? job = FindExportJob(clientId, jobId, recovered);
        if (job is null || (job.ExportResult is null && job.FailureReportRef is null) || _exportArtifacts is null)
            return Reject<byte[]>(BackendErrorCode.ExportArtifactNotFound, "此任务没有登记可读取的完整产物或实际失败报告。");
        try
        {
            if (job.ExportResult is not null && job.FailureReportRef is not null) throw new IOException("成功与失败报告引用不能并存。");
            if (job.FailureReportRef is { } failure)
            {
                _ = ReportExpectation(job);
                byte[] failedBytes = _exportArtifacts.ReadFailureReport(jobId, failure);
                ExportFailureReportDto failed = BackendExportFailureReportCodec.Decode(failedBytes, _exportOptions!.MaxReportBytes, _exportOptions.MaxOccurrences);
                if (failed.Source != job.Input || !BackendExportFailureReportCodec.MatchesInput(failed.Input, job.ExportInput)
                    || failed.FailureCode != job.FailureCode)
                    throw new IOException("失败报告来源与唯一账本不一致。");
                // Only project a verified report. MCP status, pagination and chunks all describe these exact bytes.
                if (redactAudioHandle && failed.Input.Audio is { } audio)
                {
                    var input = failed.Input with { Audio = audio with { AssetId = "" } };
                    failedBytes = BackendExportFailureReportCodec.Encode(failed with { Input = input },
                        _exportOptions.MaxReportBytes, _exportOptions.MaxOccurrences);
                }
                return BackendOperationResult<byte[]>.Success(failedBytes);
            }
            byte[] bytes = _exportArtifacts.ReadReport(jobId, job.ExportResult!);
            var expected = ReportExpectation(job);
            ExportReportDto report = WorkerExportContract.DecodeReport(bytes, expected);
            if (report.RenderBackend != job.Input!.RenderBackend)
                throw new IOException("导出报告渲染后端与唯一账本不一致。");
            if (report.MediaSize != job.ExportResult!.Artifact.SizeBytes || report.Sha256 != job.ExportResult.Artifact.Sha256)
                throw new IOException("产物报告与账本不一致。");
            return BackendOperationResult<byte[]>.Success(bytes);
        }
        catch (Exception failure) when (failure is IOException or WorkerProtocolException or ArgumentException or OverflowException)
        { return Reject<byte[]>(BackendErrorCode.TaskExecutionFailed, "已登记导出报告固定计划或完整性校验失败。"); }
    }

    private WorkerExportReportExpectation ReportExpectation(JobResponse job)
    {
        if (job.Kind != "export" || job.Input is not { SourceKind: "project" } source || job.ExportInput is null
            || !ValidExportSourceProfile(source.SourceProfile, job.ExportInput)
            || source.RenderBackend is not (null or "cpu" or "gpu") || source.RenderBackend != job.ExportInput.RenderBackend
            || source.SourceId != job.ProjectSessionId || !ValidHash(source.SourceSha256)
            || !long.TryParse(source.SourceRevision, NumberStyles.None, CultureInfo.InvariantCulture, out long revision) || revision < 0
            || job.ExportInput is null || !ValidExportAudioReference(job.ExportInput)
            || !long.TryParse(source.OutputDurationUs, NumberStyles.None, CultureInfo.InvariantCulture, out long duration))
            throw new IOException("登记来源不符合导出合同。");
        FrameRate rate = new(source.FrameRateNumerator, source.FrameRateDenominator); CompositionFramePlan plan = CompositionFramePlan.Create(duration, rate);
        if (plan.TotalFrames != source.FramesPerOutput) throw new IOException("登记帧计划不一致。");
        return new(job.ExportInput.Format, job.ExportInput.IncludeAudio, source.CanvasWidth, source.CanvasHeight,
            source.FrameRateNumerator, source.FrameRateDenominator, plan.TotalFrames, plan.VideoDurationUs, job.ExportInput.Audio?.AudioProfile,
            job.ExportInput.Quality, _exportOptions!.ResourcePolicy(operationTimeoutSeconds: _exportTimeoutSeconds), job.ExportInput.AudioMatrix,
            job.ExportInput.VerificationMode);
    }

    internal static bool ValidExportSourceProfile(string sourceProfile, BackendExportInputDto input) =>
        BackendSnapshotProfiles.IsExportSupported(sourceProfile) && input.TaskProfile is null && input.BaseSourceProfile is null
        && (input.MotionBlur is null || input.MotionBlur.ToSettings() is not null)
        && WorkerExportContract.IsValidEncoding(input.Format, input.VideoEncoder, input.IncludeAudio, input.EncodingOptions);

    private static bool ValidExportAudioReference(BackendExportInputDto input)
    {
        string execution = input.ExecutionProfile ?? WorkerExportContract.ExecutionProfile;
        if (!input.IncludeAudio) return input.Audio is null && execution == WorkerExportContract.ExecutionProfile;
        if (input.Audio is not { } audio || !BackendAudioInputProfiles.TryResolveExportAudioProfile(audio.AudioProfile, out string profile)) return false;
        return execution == WorkerExportContract.GetExecutionProfile(profile)
            && audio.SizeBytes >= 4
            && (profile != BackendAudioInputProfiles.Pcm16Wave || audio.SizeBytes >= 44)
            && audio.AssetId is { Length: > 6 and <= 80 } && audio.AssetId.StartsWith("asset-", StringComparison.Ordinal)
            && audio.AssetId.Skip(6).All(char.IsAsciiLetterOrDigit) && ValidHash(audio.Sha256);
    }
    private static bool ValidHash(string? hash) => hash is { Length: 64 }
        && hash.All(value => value is >= '0' and <= '9' or >= 'a' and <= 'f');

    public BackendOperationResult<BackendExportReadLease> AcquireExportRead(string clientId, string jobId, bool recovered = false, string? fileName = null)
    {
        BackendOperationResult<byte[]> report = ReadExportResult(clientId, jobId, recovered);
        if (!report.Accepted) return BackendOperationResult<BackendExportReadLease>.Rejected(report.Error!);
        JobResponse? job = FindExportJob(clientId, jobId, recovered);
        if (job?.ExportResult is null) return Reject<BackendExportReadLease>(BackendErrorCode.ExportArtifactNotFound, "产物已到期。");
        AudioExportFileDto? file = null;
        if (fileName is not null || job.ExportResult.Artifact.ContentType == AudioExportFileSet.ContentType)
        {
            var matrix = WorkerExportContract.DecodeReport(report.Response!, ReportExpectation(job)).AudioMatrix;
            if (matrix?.FileSet != AudioExportFileSet.Version || fileName is null
                || (file = matrix.Files.SingleOrDefault(item => item.FileName == fileName)) is null)
                return Reject<BackendExportReadLease>(BackendErrorCode.ExportArtifactNotFound, "请选择该任务输出清单中的视频文件。");
        }
        try { return BackendOperationResult<BackendExportReadLease>.Success(_exportArtifacts!.AcquireRead(jobId, job.ExportResult, file)); }
        catch (IOException) { return Reject<BackendExportReadLease>(BackendErrorCode.TaskExecutionFailed, "已登记媒体长度或类型校验失败。"); }
    }

    public BackendOperationResult<ExportDiagnosticsPageDto> ReadExportDiagnostics(string clientId, string jobId,
        string? cursor, int? limit, bool recovered = false, bool redactAudioHandle = false)
    {
        BackendOperationResult<byte[]> bytes = ReadExportResult(clientId, jobId, recovered, redactAudioHandle);
        if (!bytes.Accepted) return BackendOperationResult<ExportDiagnosticsPageDto>.Rejected(bytes.Error!);
        JobResponse? job = FindExportJob(clientId, jobId, recovered);
        if (job is null || (job.ExportResult is null && job.FailureReportRef is null))
            return Reject<ExportDiagnosticsPageDto>(BackendErrorCode.ExportArtifactNotFound, "报告已到期。");
        int size = limit ?? _exportOptions!.MaxDiagnosticsPageSize;
        if (size < 1 || size > _exportOptions!.MaxDiagnosticsPageSize) return Reject<ExportDiagnosticsPageDto>(BackendErrorCode.DiagnosticLimitExceeded, "诊断页大小超限。");
        string hash = redactAudioHandle && job.FailureReportRef is not null
            ? WorkerProtocol.ComputeSha256(bytes.Response!) : job.FailureReportRef?.Sha256 ?? job.ExportResult!.Report.Sha256;
        string prefix = jobId + ":" + hash + ":"; int offset = 0;
        if (cursor is not null && (!cursor.StartsWith(prefix, StringComparison.Ordinal)
            || !int.TryParse(cursor.AsSpan(prefix.Length), NumberStyles.None, CultureInfo.InvariantCulture, out offset)))
            return Reject<ExportDiagnosticsPageDto>(BackendErrorCode.DiagnosticCursorExpired, "游标不属于此导出报告。");
        BackendDiagnosticDto[] diagnostics = job.FailureReportRef is null
            ? WorkerExportContract.DecodeReport(bytes.Response!, ReportExpectation(job)).Diagnostics
            : BackendExportFailureReportCodec.Decode(bytes.Response!, _exportOptions!.MaxReportBytes, _exportOptions.MaxOccurrences).Diagnostics;
        if (offset > diagnostics.Length) return Reject<ExportDiagnosticsPageDto>(BackendErrorCode.DiagnosticCursorExpired, "游标超出报告范围。");
        BackendDiagnosticDto[] page = diagnostics.Skip(offset).Take(size).ToArray();
        string? next = offset + page.Length < diagnostics.Length ? prefix + (offset + page.Length).ToString(CultureInfo.InvariantCulture) : null;
        return BackendOperationResult<ExportDiagnosticsPageDto>.Success(new(jobId, hash, page, next, cursor));
    }

    private void PruneExportArtifacts()
    {
        if (_exportArtifacts is null) return;
        lock (_jobGate)
        {
            IEnumerable<JobResponse> current = _jobs.Values.Select(value => value.Read()).Where(value => value.ExpiresAtUtc > _timeProvider.GetUtcNow() || !BackendJobLedger.IsTerminal(value.State));
            IEnumerable<JobResponse> recovered = _ledger?.ReadRecovered().Select(value => value.Job) ?? [];
            _exportArtifacts.Prune(current.Concat(recovered).Where(value => value.ExportResult is not null || value.FailureReportRef is not null)
                .Select(value => value.ExportResult?.Artifact.ArtifactId ?? "artifact-" + value.JobId[4..]));
        }
    }

    private sealed class ExportWork(ProjectSnapshot snapshot, string format, bool includeAudio, string clientId, StoredAsset? audioAsset,
        IDisposable? audio, BackendTaskScheduler.Reservation slot, BackendJobArtifactStore.Reservation disk, IBackendExportExecutor executor,
        BackendPreparedProjectRuntimeInput? runtimeInput = null, BackendProjectRuntimeInputLease? runtimeInputLease = null,
        BackendExportAudioGrant? audioGrant = null, string quality = "standard", string? videoEncoder = null,
        AudioMatrixDto? audioMatrix = null, string? verificationMode = null, ExportEncodingOptionsDto? encodingOptions = null)
    {
        internal ProjectSnapshot? Snapshot = snapshot;
        internal BackendPreparedProjectRuntimeInput? RuntimeInput = runtimeInput;
        internal BackendProjectRuntimeInputLease? RuntimeInputLease = runtimeInputLease;
        internal string Format { get; } = format;
        internal bool IncludeAudio { get; } = includeAudio;
        internal string ClientId { get; } = clientId;
        internal StoredAsset? AudioAsset { get; } = audioAsset;
        internal BackendExportAudioGrant? AudioGrant { get; } = audioGrant;
        internal string Quality { get; } = quality;
        internal string? VideoEncoder { get; } = videoEncoder;
        internal AudioMatrixDto? AudioMatrix { get; } = audioMatrix;
        internal string? VerificationMode { get; } = verificationMode;
        internal ExportEncodingOptionsDto? EncodingOptions { get; } = encodingOptions;
        internal string? CandidatePath;
        internal BackendExportExecutionInput? Execution;
        internal BackendTaskScheduler.Reservation? Slot = slot;
        internal BackendJobArtifactStore.Reservation? Disk = disk;
        internal IBackendExportExecutor Executor { get; } = executor;
        private IDisposable? _audio = audio;
        internal void ReleaseAudio() => Interlocked.Exchange(ref _audio, null)?.Dispose();
        internal void Release(BackendJob job)
        {
            try { ReleaseAudio(); }
            finally { Snapshot = null; Execution = null;
                try { Interlocked.Exchange(ref RuntimeInputLease, null)?.Dispose(); }
                finally { try { job.ReleaseOrDefer(Interlocked.Exchange(ref RuntimeInput, null)); }
                    finally { try { Interlocked.Exchange(ref Slot, null)?.Dispose(); } finally { Interlocked.Exchange(ref Disk, null)?.Dispose(); } } } }
        }
    }
}
