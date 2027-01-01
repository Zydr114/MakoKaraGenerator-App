using System.Collections.Concurrent;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Application.Editing;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Core.Lyrics.Import;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;

namespace MakoKaraGenerator.Backend.Hosting;

/// <summary>创建结果，成功和中立拒绝互斥。</summary>
public sealed class ProjectSessionCreateResult
{
    internal ProjectSessionCreateResult(ProjectSession session) => Session = session;
    internal ProjectSessionCreateResult(ProjectSession session, ProjectSessionSummaryResponse summary) => (Session, Summary) = (session, summary);
    internal ProjectSessionCreateResult(BackendErrorResponse error) => Error = error;
    internal ProjectSessionCreateResult(ProjectSessionSummaryResponse summary) => Summary = summary;
    public ProjectSessionSummaryResponse? Summary { get; }

    /// <summary>成功注册的会话；摘要须通过注册表的锁内查询捕获。</summary>
    public ProjectSession? Session { get; }
    /// <summary>新建被拒绝时的协议错误。</summary>
    public BackendErrorResponse? Error { get; }
    /// <summary>是否已成功注册会话。</summary>
    public bool Accepted => Session is not null || Summary is not null;
}

/// <summary>Hosting 命令执行的成功或协议拒绝结果。</summary>
public sealed class ProjectCommandExecutionResult
{
    private ProjectCommandExecutionResult(ProjectCommandResponse? response, BackendErrorResponse? error) =>
        (Response, Error) = (response, error);

    /// <summary>成功命令的只读传输投影。</summary>
    public ProjectCommandResponse? Response { get; }
    /// <summary>命令被拒绝时的协议错误。</summary>
    public BackendErrorResponse? Error { get; }
    /// <summary>是否已成功处理命令，包含无变化结果。</summary>
    public bool Accepted => Response is not null;

    internal static ProjectCommandExecutionResult FromResponse(ProjectCommandResponse response) => new(response, null);
    internal static ProjectCommandExecutionResult Rejected(BackendErrorResponse error) => new(null, error);
}

/// <summary>
/// Hosting 组合根：固定资源、单写者编辑、目录授权以及保存、重开和恢复。
/// 独立服务会话不修改桌面 Application 的工作区。
/// </summary>
public sealed partial class ProjectSessionRegistry : IDisposable, IAsyncDisposable
{
    private readonly string _hostInstanceId;
    private readonly ResourceStore _resources;
    private readonly NewProjectPreparationService _preparation;
    private readonly WaveformCache _waveforms;
    private readonly TimeProvider _timeProvider;
    private readonly ProjectCommandRetentionOptions _commandRetention;
    private readonly ConcurrentDictionary<string, ProjectSession> _sessions = new(StringComparer.Ordinal);
    private readonly object _createGate = new();
    private readonly Dictionary<string, int> _createReservations = new(StringComparer.Ordinal);
    private TaskCompletionSource? _createsDrained;
    internal readonly SemaphoreSlim _membershipGate = new(1, 1);
    private readonly ClientLifecycleOptions _lifecycleOptions;
    private readonly ClientEventJournal _events;
    private readonly object _shutdownGate = new();
    private readonly object _projectClosedGate = new();
    private readonly List<Func<string, string, Task>> _projectClosedListeners = [];
    private Task? _shutdown;
    // Set before draining accepted receipts so trusted in-process callers cannot
    // publish a new session while shutdown is releasing the existing graph.
    private int _stopping;
    private int _disposed;
    internal AuthorWorkflowCoordinator AuthorWorkflows { get; }
    internal TemplateLibraryCoordinator TemplateLibrary { get; }

    /// <summary>HTTP组合根的凭证注册表；可信进程内调用可省略。</summary>
    public ClientRegistry? Clients { get; }
    /// <summary>所有具名B2副作用共用的client级有限回执。</summary>
    public ClientRequestReceiptStore Receipts { get; }

    /// <summary>组合固定资源、无 GUI 新建服务、可注入时钟与有限命令回执策略。</summary>
    public ProjectSessionRegistry(string hostInstanceId, ResourceStore resources, NewProjectPreparationService preparation,
        TimeProvider? timeProvider = null, ProjectCommandRetentionOptions? commandRetention = null,
        ClientRegistry? clients = null, ClientLifecycleOptions? lifecycleOptions = null, WaveformCache? waveformCache = null)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(hostInstanceId);
        ArgumentNullException.ThrowIfNull(resources);
        ArgumentNullException.ThrowIfNull(preparation);
        _hostInstanceId = hostInstanceId;
        _resources = resources;
        _preparation = preparation;
        _waveforms = waveformCache ?? new();
        _timeProvider = timeProvider ?? TimeProvider.System;
        _commandRetention = commandRetention ?? new();
        _commandRetention.Validate();
        Clients = clients;
        _lifecycleOptions = lifecycleOptions ?? clients?.Options ?? new();
        _lifecycleOptions.Validate();
        _events = new(_hostInstanceId, _lifecycleOptions.MaxEventsPerClient, _timeProvider,
            clients is null ? null : clients.IsClientActive);
        Receipts = new(_hostInstanceId, _commandRetention, _timeProvider, clients);
        TemplateLibrary = new(resources, Receipts, _timeProvider, () => _persistence?.StateRoot,
            () => Volatile.Read(ref _stopping) != 0, ResolveEffectPackageReferenceAsync);
        AuthorWorkflows = new(resources, Receipts, clients, TemplateLibrary, _timeProvider,
            () => _persistence?.StateRoot, () => Volatile.Read(ref _stopping) != 0,
            () => _renderBackends?.DefaultBackend ?? "cpu", CreateOwnedTemplateSample,
            ResolveEffectPackageReferenceAsync, CreateAuthorJobServices());
    }

    /// <summary>当前后端进程身份。</summary>
    public string HostInstanceId => _hostInstanceId;

    /// <summary>注册工程会话关闭完成后的异步清理回调，仅在会话移出索引并释放写锁后触发。</summary>
    public void RegisterProjectClosedListener(Func<string, string, Task> listener)
    {
        ArgumentNullException.ThrowIfNull(listener);
        lock (_projectClosedGate) _projectClosedListeners.Add(listener);
    }

    private static bool IsLyricsAsset(StoredAsset asset) =>
        asset.ContentType.StartsWith("text/", StringComparison.Ordinal)
        || asset.ContentType == "application/ttml+xml"
        || (asset.ContentType == "application/octet-stream"
            && LyricsFormatCatalog.Default.CandidatesFor(asset.FileName).Count > 0);

    /// <summary>命令元信息使用的当前服务时钟。</summary>
    public DateTimeOffset ServerTimeUtc => _timeProvider.GetUtcNow();

    /// <summary>公布给客户端的最大命令重试窗口秒数。</summary>
    public int MaxCommandRetryWindowSeconds => _commandRetention.MaxRetryWindowSeconds;

    /// <summary>旧能力字段的兼容别名；实际为client共享有效回执数量上限。</summary>
    public int MaxCommandReceiptsPerSession => _commandRetention.MaxReceiptsPerSession;

    /// <summary>可信字节调用同样转为流式准备，再以完整SHA和元信息统一去重发布。</summary>
    public async Task<BackendOperationResult<AssetResponse>> UploadAssetAsync(string clientId, RequestMetadataDto? metadata,
        string fileName, string? contentType, byte[] content, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(content);
        if (string.IsNullOrWhiteSpace(fileName))
            return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.InvalidRequest, "上传文件名不能为空。"));
        if (content.Length > _resources.MaxAssetBytes)
            return BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.ResourceTooLarge, "资源超过单文件大小上限。"));
        byte[] fixedBytes = [.. content];
        try
        {
            using ResourceStore.PreparedUpload upload = await _resources.PrepareUploadAsync(clientId, fileName, contentType,
                new MemoryStream(fixedBytes, writable: false), Receipts.HasUnexpiredReceipt(clientId, metadata?.RequestId), cancellationToken).ConfigureAwait(false);
            return await UploadAssetAsync(clientId, metadata, upload, cancellationToken).ConfigureAwait(false);
        }
        catch (ResourceStoreException error)
        {
            return BackendOperationResult<AssetResponse>.Rejected(new(error.Code, error.Message, error.Field));
        }
    }

    /// <summary>HTTP先在资源存储中完成流式固定；接受后只转移候选，不重读或复制完整文件。</summary>
    public Task<BackendOperationResult<AssetResponse>> UploadAssetAsync(string clientId, RequestMetadataDto? metadata,
        ResourceStore.PreparedUpload upload, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(upload);
        if (!upload.BelongsTo(_resources) || upload.OwnerClientId != clientId)
            return Task.FromResult(BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.ResourceUnauthorized, "上传候选不属于当前客户端。")));
        string fileName = upload.FileName, mime = upload.ContentType, hash = upload.Sha256;
        return Receipts.ExecuteAsync(clientId, metadata, "POST /api/v1/assets", new { fileName, mime, hash }, () =>
        {
            try
            {
                if (upload.ReplayOnly)
                    return Task.FromResult(BackendOperationResult<AssetResponse>.Rejected(new(BackendErrorCode.RequestExpired, "上传重试回执已不可用。")));
                StoredAsset asset = upload.Publish();
                return Task.FromResult(BackendOperationResult<AssetResponse>.Success(new(asset.AssetId, asset.Sha256, asset.Size, asset.ContentType, asset.FileName, asset.ExpiresAtUtc)));
            }
            catch (ResourceStoreException error)
            {
                return Task.FromResult(BackendOperationResult<AssetResponse>.Rejected(new(error.Code, error.Message, error.Field)));
            }
        }, cancellationToken);
    }

    /// <summary>无传输元信息的直接用例入口用于进程内可信调用；HTTP必须提供Metadata。</summary>
    public async Task<ProjectSessionCreateResult> CreateAsync(string clientId, CreateProjectSessionRequest? request,
        CancellationToken cancellationToken = default)
    {
        if (request?.Metadata is null) return await CreateCoreAsync(clientId, request, cancellationToken).ConfigureAwait(false);
        BackendOperationResult<ProjectSessionSummaryResponse> result = await Receipts.ExecuteAsync(clientId,
            request?.Metadata, "POST /api/v1/project-sessions", request is null ? null : request with { Metadata = null }, async () =>
            {
                ProjectSessionCreateResult created = await CreateCoreAsync(clientId, request, CancellationToken.None).ConfigureAwait(false);
                if (!created.Accepted) return BackendOperationResult<ProjectSessionSummaryResponse>.Rejected(created.Error!);
                return BackendOperationResult<ProjectSessionSummaryResponse>.Success(
                    (await ReadSummaryAsync(clientId, created.Session!.ProjectSessionId).ConfigureAwait(false))!);
            }, cancellationToken).ConfigureAwait(false);
        if (result.Error is not null) return new(result.Error);
        return TryGet(clientId, result.Response!.ProjectSessionId, out ProjectSession session)
            ? new(session, result.Response) : new(result.Response);
    }

    /// <summary>使用客户端授权的固定资源创建一个未保存的独立工程会话。</summary>
    private async Task<ProjectSessionCreateResult> CreateCoreAsync(
        string clientId, CreateProjectSessionRequest? request, CancellationToken cancellationToken = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(clientId);
        using IDisposable? clientPin = Clients?.TryPinClient(clientId);
        if (Clients is not null && clientPin is null)
            return Reject(BackendErrorCode.UnauthorizedClient, "客户端已不存在或正在回收。");
        if (Volatile.Read(ref _stopping) != 0)
            return Reject(BackendErrorCode.SessionClosing, "服务正在停止接收新的工程会话。");
        if (request is null) return Reject(BackendErrorCode.InvalidRequest, "新建工程请求不能为空。");
        // Validate request-only values before reserving a managed preparation slot. These checks
        // have no resource or project side effects and must retain the original InvalidRequest
        // contract even when the Worker is unavailable or its queue is full.
        if (string.IsNullOrWhiteSpace(request.Name)) return Reject(BackendErrorCode.InvalidRequest, "工程名称不能为空。", nameof(request.Name));
        if (request.AudioAssetId is not null && string.IsNullOrWhiteSpace(request.AudioAssetId))
            return Reject(BackendErrorCode.InvalidRequest, "音频资源 ID 不能为空。", nameof(request.AudioAssetId));
        if (request.LyricsAssetId is not null && string.IsNullOrWhiteSpace(request.LyricsAssetId))
            return Reject(BackendErrorCode.InvalidRequest, "歌词资源 ID 不能为空。", nameof(request.LyricsAssetId));
        if (!TryMapComposition(request.Composition, out Composition composition, out string? compositionError))
            return Reject(BackendErrorCode.InvalidRequest, compositionError!, nameof(request.Composition));
        if (!Enum.IsDefined(typeof(Core.Lyrics.TokenSplitRule), request.SplitRule))
            return Reject(BackendErrorCode.InvalidRequest, "SplitRule 超出协议范围。", nameof(request.SplitRule));
        AudioPreparationOperation? audioOperation = null;
        bool reserved = false;
        IDisposable? audioPreparationLease = null;
        IDisposable? lyricsPreparationLease = null;
        ProjectSession? candidateSession = null; Exception? primary = null;
        try
        {
            StoredAsset? audio = null, lyrics = null;
            lock (_createGate)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (Volatile.Read(ref _stopping) != 0)
                    return Reject(BackendErrorCode.SessionClosing, "服务正在停止接收新的工程会话。");
                if (SessionQuotaReached(clientId))
                    return Reject(BackendErrorCode.SessionQuotaExceeded, "客户端工程会话已达到上限。");
                _createReservations[clientId] = _createReservations.GetValueOrDefault(clientId) + 1;
                reserved = true;
                if (request.AudioAssetId is { } audioId)
                    audioPreparationLease = _resources.AcquireReference(clientId, audioId, out audio);
                if (request.LyricsAssetId is { } lyricsId)
                    lyricsPreparationLease = _resources.AcquireReference(clientId, lyricsId, out lyrics);
                if (audio is not null && audio.ContentType.StartsWith("text/", StringComparison.Ordinal))
                    return Reject(BackendErrorCode.InvalidRequest, "音频资源必须是音频 MIME。", nameof(request.AudioAssetId));
                if (lyrics is not null && !IsLyricsAsset(lyrics))
                    return Reject(BackendErrorCode.InvalidRequest, "歌词资源必须是文本、TTML 或已登记歌词扩展名的二进制上传。", nameof(request.LyricsAssetId));
                if (lyrics is not null && !File.Exists(lyrics.StoragePath))
                    return Reject(BackendErrorCode.ResourceNotFound, "歌词资源已不可用。", nameof(request.LyricsAssetId));
                if (audio is not null && !File.Exists(audio.StoragePath))
                    return Reject(BackendErrorCode.ResourceNotFound, "音频资源已不可用。", nameof(request.AudioAssetId));
            }

            if (request.AudioAssetId is not null) audioOperation = ReserveAudioPreparation(clientId, cancellationToken);
            if (audioOperation is not null)
            {
                cancellationToken = audioOperation.Token;
                await audioOperation.WaitAsync().ConfigureAwait(false);
            }
            LyricsImportSource? source = lyrics is null ? null : new(lyrics.FileName,
                await File.ReadAllBytesAsync(lyrics.StoragePath, cancellationToken).ConfigureAwait(false));
            LyricsImportOptions options = new()
            {
                ImporterId = request.ImporterId,
                EncodingName = request.EncodingName,
                SplitRule = (Core.Lyrics.TokenSplitRule)request.SplitRule,
                EstimateSplitTimes = request.EstimateSplitTimes,
            };
            if (audio is not null) VerifyFixedAudioSource(clientId, audio, cancellationToken);
            OptionalNewProjectPreparationResult prepared = audioOperation is null
                ? await _preparation.PrepareOptionalAsync(request.Name.Trim(), composition, audio?.StoragePath, source, options, cancellationToken).ConfigureAwait(false)
                : await NewProjectPreparationService.PrepareOptionalUsingAsync(request.Name.Trim(), composition, audio!.StoragePath, source, options,
                    (_, token) => PrepareManagedAudioAsync(audio, token), cancellationToken).ConfigureAwait(false);
            if (prepared.Error is { } error)
            {
                return Reject(Map(error.Code), PublicPreparationMessage(error.Code), error.Field);
            }

            if (audio is not null) VerifyFixedAudioSource(clientId, audio, cancellationToken);
            // The fixed upload already carries the content identity. Bind it before publishing revision zero;
            // adopting analysis later must never repair the audio declaration as a second edit.
            Project project = prepared.Project!;
            if (audio is not null) project = project with { AudioMedia = new(audio.Sha256, audio.Size, audio.FileName) };
            ProjectWorkspace workspace = ProjectWorkspace.Adopt(project, isSaved: false);
            ProjectSession session = candidateSession = new(
                "project-" + Guid.NewGuid().ToString("N"), _hostInstanceId, clientId, workspace,
                audio?.AssetId ?? string.Empty, prepared.Waveform?.Peaks.DurationUs ?? 0, _timeProvider, _commandRetention, _events,
                audio is null ? null : _resources.AcquireReference(clientId, audio.AssetId));
            if (audio is not null) session.BindWaveform(_waveforms, prepared.Waveform!, audio);
            await _membershipGate.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                lock (_createGate)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (Volatile.Read(ref _stopping) != 0 || !TryAddSession(session))
                        throw new ResourceStoreException(BackendErrorCode.SessionConflict, "无法注册工程会话。");
                    candidateSession = null; // Membership owns the session even if publishing the event fails.
                    ReleaseCreateReservation(clientId);
                    reserved = false;
                    session.PublishEvent("project.opened");
                }
            }
            finally { _membershipGate.Release(); }
            return new(session);
        }
        catch (ResourceStoreException exception)
        {
            primary = exception;
            return Reject(exception.Code, exception.Message, exception.Field);
        }
        catch (FileNotFoundException error)
        {
            primary = error;
            return Reject(BackendErrorCode.ResourceNotFound, "工程资源已不可用。",
                request.AudioAssetId is null ? nameof(request.LyricsAssetId) : nameof(request.AudioAssetId));
        }
        catch (OperationCanceledException error) when (audioOperation is { TimedOut: true })
        {
            primary = AudioPreparationOperation.TimeoutFailure(error);
            return new(AudioPreparationFailure(primary));
        }
        catch (RenderSessionFailureException error) when (audioOperation is not null)
        {
            primary = error;
            return new(AudioPreparationFailure(error));
        }
        catch (Exception error) { primary = error; throw; }
        finally
        {
            try
            {
                using (audioOperation)
                using (audioPreparationLease)
                using (lyricsPreparationLease)
                {
                    try { candidateSession?.DisposeResources(); }
                    catch (Exception cleanup) when (primary is not null) { primary.Data["CreateCandidateCleanupFailure"] = cleanup; }
                }
            }
            finally
            {
                if (reserved)
                    lock (_createGate) ReleaseCreateReservation(clientId);
            }
        }
    }

    /// <summary>按客户端归属及服务身份查找会话，不暴露可变工程状态。</summary>
    public bool TryGet(string clientId, string sessionId, out ProjectSession session)
    {
        if (Volatile.Read(ref _disposed) == 0 && _sessions.TryGetValue(sessionId, out session!) && !session.IsClosed && string.Equals(session.OwnerClientId, clientId, StringComparison.Ordinal)
            && string.Equals(session.HostInstanceId, _hostInstanceId, StringComparison.Ordinal)) return true;
        session = null!;
        return false;
    }

    /// <summary>在会话唯一写者内执行具名工程命令。</summary>
    public Task<ProjectCommandExecutionResult> ExecuteCommandAsync(
        string clientId, string sessionId, ProjectCommandRequest? request, CancellationToken cancellationToken = default) =>
        ExecuteCommandCoreAsync(clientId, sessionId, request, null, null, cancellationToken);

    /// <summary>需要各自的历史或固定资源，不允许嵌进编辑批次的独立命令。</summary>
    public static bool SupportsDelegatedStandaloneCommand(string? type) => type is
        "history.undo" or "history.redo" or "lyrics.importAsset" or "audio.analysis.apply" or
        "audio.replaceAsset" or "audio.clear" or "composition.setBackgroundAsset";

    /// <summary>委托方在回执内部核对资产、作业与历史归属。在真实工程 Writer 内重新确认授权，覆盖候选准备期间的撤权。</summary>
    public Task<ProjectCommandExecutionResult> ExecuteDelegatedEditsAsync(string clientId, string sessionId,
        ProjectCommandRequest request, Func<bool> canCommit, Func<BackendErrorResponse?>? validateDelegation = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(canCommit);
        if (request?.Command is not ApplyProjectEditsCommandDto &&
            (request?.Command is null || !SupportsDelegatedStandaloneCommand(request.Command.Type)))
            return Task.FromResult(ProjectCommandExecutionResult.Rejected(new(BackendErrorCode.InvalidRequest, "委托编辑必须是原子批次或允许的独立命令。")));
        return ExecuteCommandCoreAsync(clientId, sessionId, request, canCommit, validateDelegation, cancellationToken);
    }

    private async Task<ProjectCommandExecutionResult> ExecuteCommandCoreAsync(
        string clientId, string sessionId, ProjectCommandRequest? request, Func<bool>? canCommit,
        Func<BackendErrorResponse?>? validateDelegation, CancellationToken cancellationToken)
    {
        if (request is null)
            return ProjectCommandExecutionResult.Rejected(new(BackendErrorCode.InvalidRequest, "命令请求不能为空。"));
        if (ValidateCommandIntent(request.Command) is { } intentError)
            return ProjectCommandExecutionResult.Rejected(intentError);
        ProjectCommandRequest canonicalRequest = ProjectSession.CanonicalCommand(request);
        BackendOperationResult<ProjectCommandResponse> result = await Receipts.ExecuteAsync(clientId,
            new(canonicalRequest.RequestId, canonicalRequest.HostInstanceId, canonicalRequest.ValidUntilUtc),
            "POST /api/v1/project-sessions/" + sessionId + "/commands",
            canonicalRequest, async () =>
            {
                if (!TryGet(clientId, sessionId, out ProjectSession session))
                    return BackendOperationResult<ProjectCommandResponse>.Rejected(MissingSessionError(sessionId));
                // Replays must not re-evaluate a now-different undo stack or access external resources twice.
                if (validateDelegation?.Invoke() is { } denied)
                    return BackendOperationResult<ProjectCommandResponse>.Rejected(denied);
                if (canonicalRequest.Command is ApplyProjectEditsCommandDto)
                {
                    var edits = await ExecuteApplyEditsAsync(clientId, session, canonicalRequest, canCommit).ConfigureAwait(false);
                    return edits.Accepted ? BackendOperationResult<ProjectCommandResponse>.Success(edits.Response!)
                        : BackendOperationResult<ProjectCommandResponse>.Rejected(edits.Error!);
                }
                if (canonicalRequest.Command is SetBackgroundAssetCommandDto or ClearBackgroundCommandDto or SetBackgroundFitCommandDto or SetBackgroundPlaybackCommandDto)
                {
                    ProjectCommandExecutionResult background = await ExecuteBackgroundCommandAsync(clientId, session, canonicalRequest, canCommit).ConfigureAwait(false);
                    return background.Accepted ? BackendOperationResult<ProjectCommandResponse>.Success(background.Response!)
                        : BackendOperationResult<ProjectCommandResponse>.Rejected(background.Error!);
                }
                if (canonicalRequest.Command?.Type is "audio.replaceAsset" or "audio.clear")
                {
                    ProjectCommandExecutionResult audio = await ExecuteBasicAudioCommandAsync(clientId, session, canonicalRequest, canCommit).ConfigureAwait(false);
                    return audio.Accepted ? BackendOperationResult<ProjectCommandResponse>.Success(audio.Response!)
                        : BackendOperationResult<ProjectCommandResponse>.Rejected(audio.Error!);
                }
                if (canonicalRequest.Command?.Type is "lyrics.importAsset" or "lyrics.appendText")
                {
                    ProjectCommandExecutionResult imported = await ExecuteImportCommandAsync(clientId, session, canonicalRequest, canCommit).ConfigureAwait(false);
                    return imported.Accepted ? BackendOperationResult<ProjectCommandResponse>.Success(imported.Response!)
                        : BackendOperationResult<ProjectCommandResponse>.Rejected(imported.Error!);
                }
                StyleTemplate? assignmentSnapshot = null;
                if (canonicalRequest.Command is ApplyPresetApplicationCommandDto or UpdatePresetApplicationCommandDto)
                {
                    var captured = await TemplateLibrary.CaptureAssignmentTemplateAsync(canonicalRequest.Command).ConfigureAwait(false);
                    if (!captured.Accepted)
                        return BackendOperationResult<ProjectCommandResponse>.Rejected(new(BackendErrorCode.SessionClosing, "模板库服务正在停止。", "command"));
                    assignmentSnapshot = captured.Template;
                }
                ProjectCommandExecutionResult command = await session.ExecuteCommandAsync(canonicalRequest, CancellationToken.None,
                    (current, jobId) => PrepareAnalysisAdoption(clientId, current, jobId),
                    _ => assignmentSnapshot, measureWidths: SlotWidthMeasurement(clientId, canonicalRequest.Command),
                    canCommit: canCommit).ConfigureAwait(false);
                return command.Accepted ? BackendOperationResult<ProjectCommandResponse>.Success(command.Response!)
                    : BackendOperationResult<ProjectCommandResponse>.Rejected(command.Error!);
            }, cancellationToken).ConfigureAwait(false);
        return result.Accepted ? ProjectCommandExecutionResult.FromResponse(result.Response!)
            : ProjectCommandExecutionResult.Rejected(result.Error!);
    }

    private static BackendErrorResponse? ValidateCommandIntent(ProjectCommandDto? command)
    {
        if (command is ApplyProjectEditsCommandDto { Edits: { } edits } && ValidateLeadInEditIntents(edits) is { } editError)
            return editError;
        if (command is { } refactorIntent && ProjectSession.CheckLyricRefactorIntent(refactorIntent) is { } refactorError)
            return refactorError;
        if (command is { } rubyIntent && ProjectSession.CheckRubyIntent(rubyIntent) is { } rubyError)
            return rubyError;
        if (command is ResplitLineCommandDto { Segments.Length: > TokenEditingLimits.MaxSegments })
            return new(BackendErrorCode.ResourceTooLarge,
                "segments 超过单次操作的项数预算。", "command.segments");
        if (command is not null && ProjectSession.CheckPerformerIntent(command) is { } performerError) return performerError;
        if (command is { } styleIntent && ProjectSession.CheckStyleIntentBudget(styleIntent) is { } styleError)
            return styleError;
        if (command is { } localIntent && ProjectSession.CheckLineLocalTransformIntent(localIntent) is { } localError)
            return localError;
        if (command is { } propertiesIntent && ProjectSession.CheckOrchestrationPropertiesIntent(propertiesIntent) is { } propertiesError)
            return propertiesError;
        // Bind the receipt and queued execution to one detached payload before awaiting the writer.
        if (command is { } nodeIntent && ProjectSession.CheckNodeCreationIntent(nodeIntent) is { } nodeError)
            return nodeError;
        if (command is { } leadInIntent && ProjectSession.CheckLeadInIntent(leadInIntent) is { } leadInError)
            return leadInError;
        if (command is { } leadInEditingIntent && ProjectSession.CheckLeadInEditingIntent(leadInEditingIntent) is { } leadInEditingError)
            return leadInEditingError;
        if (command is { } completionIntent && ProjectSession.CheckLayoutAndLineAnimationIntent(completionIntent) is { } completionError)
            return completionError;
        if (command is { } presetIntent && ProjectSession.CheckPresetApplicationIntent(presetIntent) is { } presetError)
            return presetError;
        if (command is { } clipMembersIntent && ProjectSession.CheckClipMembersIntent(clipMembersIntent) is { } clipMembersError)
            return clipMembersError;
        return null;
    }

    /// <summary>读取和命令提交处于同一写者闸门内的原子摘要。</summary>
    public async Task<ProjectSessionSummaryResponse?> ReadSummaryAsync(
        string clientId, string sessionId, CancellationToken cancellationToken = default)
    {
        if (!TryGet(clientId, sessionId, out ProjectSession session)) return null;
        return await session.ReadSummaryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>读取绑定精确工程修订的完整预设应用投影。</summary>
    public async Task<BackendOperationResult<ProjectPresetApplicationsResponse>> ReadPresetApplicationsAsync(
        string clientId, string sessionId, string? expectedRevision, CancellationToken cancellationToken = default)
    {
        if (!TryGet(clientId, sessionId, out ProjectSession session))
            return BackendOperationResult<ProjectPresetApplicationsResponse>.Rejected(MissingSessionError(sessionId));
        return await session.ReadPresetApplicationsAsync(expectedRevision, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>读取工程分配固定的完整模板定义及工程包引用。</summary>
    public Task<BackendOperationResult<ProjectPresetApplicationSnapshotResponse>> ReadPresetApplicationSnapshotAsync(
        string clientId, string sessionId, string? expectedRevision, string applicationId, CancellationToken cancellationToken = default) =>
        TryGet(clientId, sessionId, out ProjectSession session)
            ? session.ReadPresetApplicationSnapshotAsync(expectedRevision, applicationId, cancellationToken)
            : Task.FromResult(BackendOperationResult<ProjectPresetApplicationSnapshotResponse>.Rejected(MissingSessionError(sessionId)));

    /// <summary>读取工程固定配方及其包参数定义。</summary>
    public Task<BackendOperationResult<ProjectPresetApplicationRecipesResponse>> ReadPresetApplicationRecipesAsync(
        string clientId, string sessionId, string? expectedRevision, string applicationId, CancellationToken cancellationToken = default) =>
        TryGet(clientId, sessionId, out ProjectSession session)
            ? session.ReadPresetApplicationRecipesAsync(expectedRevision, applicationId, cancellationToken)
            : Task.FromResult(BackendOperationResult<ProjectPresetApplicationRecipesResponse>.Rejected(MissingSessionError(sessionId)));

    /// <summary>读取当前会话的历史查询，和写入共用同一闸门。</summary>
    public async Task<ProjectHistoryResponse?> ReadHistoryAsync(
        string clientId, string sessionId, CancellationToken cancellationToken = default)
    {
        if (!TryGet(clientId, sessionId, out ProjectSession session)) return null;
        return await session.ReadHistoryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>读取绑定精确工程修订的歌词行投影。</summary>
    public async Task<LyricsLinesResponse?> ReadLyricsAsync(
        string clientId, string sessionId, string branchId, CancellationToken cancellationToken = default)
    {
        if (!TryGet(clientId, sessionId, out ProjectSession session)) return null;
        return await session.ReadLyricsAsync(branchId, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>不区分不存在与无权限的中立会话错误。</summary>
    public static BackendErrorResponse MissingSessionError(string sessionId) =>
        new(BackendErrorCode.SessionNotFound, "工程会话不存在或不属于当前客户端。", nameof(sessionId));

    /// <summary>安全停止先等已接受操作，再结束持有引用和写入闸门。</summary>
    public void Dispose() => DisposeAsync().AsTask().GetAwaiter().GetResult();
    /// <summary>等已接受命令与保存结束后释放工程和资源引用。</summary>
    public ValueTask ShutdownAsync() => DisposeAsync();
    /// <summary>幂等等待回执、保存和恢复写入，然后释放资源。</summary>
    public ValueTask DisposeAsync()
    {
        lock (_shutdownGate) return new(_shutdown ??= DisposeCoreAsync());
    }

    private async Task DisposeCoreAsync()
    {
        Task pendingCreates;
        lock (_createGate)
        {
            Volatile.Write(ref _stopping, 1);
            pendingCreates = _createReservations.Count == 0 ? Task.CompletedTask
                : (_createsDrained = new(TaskCreationOptions.RunContinuationsAsynchronously)).Task;
        }
        AuthorWorkflows.StopAccepting();
        Receipts.StopAccepting();
        TemplateLibrary.StopAccepting();
        try
        {
            await StopSceneMeasurementsAsync().ConfigureAwait(false);
            await StopAudioPreparationAsync().ConfigureAwait(false);
            await pendingCreates.ConfigureAwait(false);
            await Receipts.DrainAsync().ConfigureAwait(false);
            await TemplateLibrary.DrainAsync().ConfigureAwait(false);
            await DisposePersistenceAsync().ConfigureAwait(false);
        }
        finally
        {
            await AuthorWorkflows.DrainAsync().ConfigureAwait(false);
            AuthorWorkflows.Dispose();
            TemplateLibrary.Dispose();
            ClearLyricsExports();
            foreach (ProjectSession session in _sessions.Values)
                session.DisposeResources();
            _audioSpectra?.Dispose();
            Volatile.Write(ref _disposed, 1);
            // SemaphoreSlim只有托管等待者；不在结束时Dispose仍可能已排队的查询。
            // 服务入口停止接受并等待HTTP读取响应后，由GC收敛这些短闸门。
        }
    }

    internal async Task<bool> RegisterSessionAsync(ProjectSession session, CancellationToken cancellationToken = default)
    {
        if (Volatile.Read(ref _stopping) != 0) return false;
        await _membershipGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            lock (_createGate)
            {
                if (Volatile.Read(ref _stopping) != 0 || SessionQuotaReached(session.OwnerClientId) || !TryAddSession(session))
                    return false;
                session.PublishEvent("project.opened");
                return true;
            }
        }
        finally { _membershipGate.Release(); }
    }

    // Admission and publication share _createGate. Publication also holds _membershipGate for state snapshots.
    private bool SessionQuotaReached(string clientId) =>
        _createReservations.GetValueOrDefault(clientId) + _sessions.Values.Count(item => item.OwnerClientId == clientId && !item.IsClosed)
            >= _lifecycleOptions.MaxSessionsPerClient;

    private bool TryAddSession(ProjectSession session)
    {
        session.MediaFeatures = MediaFeatures;
        session.SpectrumResources = _resources;
        session.AudioSpectra = _audioSpectra;
        return _sessions.TryAdd(session.ProjectSessionId, session);
    }

    private void ReleaseCreateReservation(string clientId)
    {
        if (--_createReservations[clientId] == 0) _createReservations.Remove(clientId);
        if (_createReservations.Count == 0) _createsDrained?.TrySetResult();
    }

    internal async Task RemoveClosedSessionAsync(ProjectSession session)
    {
        await _membershipGate.WaitAsync().ConfigureAwait(false);
        try
        {
            _sessions.TryRemove(session.ProjectSessionId, out _);
            RemoveSessionLyricsExports(session.ProjectSessionId);
        }
        finally { _membershipGate.Release(); }
    }

    internal async Task NotifyProjectClosedAsync(string clientId, string projectSessionId)
    {
        if (string.IsNullOrWhiteSpace(clientId) || string.IsNullOrWhiteSpace(projectSessionId)) return;
        Func<string, string, Task>[] listeners;
        lock (_projectClosedGate) listeners = [.. _projectClosedListeners];
        foreach (Func<string, string, Task> listener in listeners)
        {
            try { await listener(clientId, projectSessionId).ConfigureAwait(false); }
            catch (Exception error)
            {
                Console.Error.WriteLine($"BACKEND_PROJECT_CLOSED_LISTENER_FAILED type={error.GetType().Name}");
            }
        }
    }

    /// <summary>读取当前client的有界事件重放。</summary>
    public ClientEventsResponse ReadEvents(string clientId, string? afterCursor) => _events.ReadAfter(clientId, afterCursor);
    /// <summary>等待下一次client事件，断开只取消等待。</summary>
    public Task<ClientEventsResponse> WaitForEventsAsync(string clientId, string? afterCursor, CancellationToken cancellationToken = default) =>
        _events.WaitForEventsAsync(clientId, afterCursor, cancellationToken);

    /// <summary>成员资格与全部工程写者统一锁定后捕获摘要和事件游标。</summary>
    public async Task<ClientStateResponse> ReadClientStateAsync(string clientId, CancellationToken cancellationToken = default)
    {
        await _membershipGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        List<ProjectSession> locked = [];
        try
        {
            ProjectSession[] sessions = [.. _sessions.Values.Where(session => session.OwnerClientId == clientId && !session.IsClosed)
                .OrderBy(session => session.ProjectSessionId, StringComparer.Ordinal)];
            foreach (ProjectSession session in sessions)
            {
                await session.Writer.WaitAsync(cancellationToken).ConfigureAwait(false);
                locked.Add(session);
            }
            DateTimeOffset expires = DateTimeOffset.MaxValue;
            bool dormant = false;
            Clients?.TryReadLease(clientId, out expires, out dormant);
            lock (_jobGate)
            {
                string cursor = _events.Cursor(clientId);
                ProjectSessionSummaryResponse[] summaries = [.. sessions.Where(session => !session.IsClosed)
                    .Select(session => session.BuildSummary() with { EventCursor = cursor })];
                return new(clientId, _hostInstanceId, dormant, expires, cursor, summaries, BuildJobSummaries(clientId));
            }
        }
        finally
        {
            foreach (ProjectSession session in locked) session.Writer.Release();
            _membershipGate.Release();
        }
    }

    private static ProjectSessionCreateResult Reject(BackendErrorCode code, string message, string? field = null) =>
        new(new BackendErrorResponse(code, message, field));

    private static BackendErrorCode Map(NewProjectPreparationErrorCode code) => code switch
    {
        NewProjectPreparationErrorCode.EmptyLyrics => BackendErrorCode.EmptyLyrics,
        NewProjectPreparationErrorCode.LyricsImportFailed => BackendErrorCode.LyricsImportFailed,
        NewProjectPreparationErrorCode.NoAudioStream => BackendErrorCode.NoAudioStream,
        NewProjectPreparationErrorCode.AudioPreparationFailed => BackendErrorCode.AudioPreparationFailed,
        _ => BackendErrorCode.InvalidRequest,
    };

    private static string PublicPreparationMessage(NewProjectPreparationErrorCode code) => code switch
    {
        NewProjectPreparationErrorCode.EmptyLyrics => "歌词资源没有可导入行。",
        NewProjectPreparationErrorCode.LyricsImportFailed => "歌词资源无法识别或解析。",
        NewProjectPreparationErrorCode.NoAudioStream => "音频资源没有可用音轨。",
        NewProjectPreparationErrorCode.AudioPreparationFailed => "音频资源探测或解码失败。",
        _ => "新建工程请求不合法。",
    };

    private static bool TryMapComposition(CompositionDto? dto, out Composition composition, out string? error)
    {
        dto ??= new CompositionDto();
        composition = new Composition();
        error = null;
        if (dto.CanvasWidth <= 0 || dto.CanvasHeight <= 0 || dto.FrameRateNumerator <= 0 || dto.FrameRateDenominator <= 0
            || dto.OutputDurationUs is <= 0)
        {
            error = "画布、帧率和输出时长必须为正，时长也可以留空。";
            return false;
        }
        MotionBlurSettings? motion = dto.MotionBlur is null ? composition.MotionBlur : dto.MotionBlur.ToSettings();
        if (motion is null)
        {
            error = "快门参数无效。";
            return false;
        }
        try
        {
            composition = Composition.Create(dto.CanvasWidth, dto.CanvasHeight,
                new FrameRate(dto.FrameRateNumerator, dto.FrameRateDenominator),
                new RgbaColor(dto.BackgroundRed, dto.BackgroundGreen, dto.BackgroundBlue, dto.BackgroundAlpha),
                dto.OutputDurationUs) with { MotionBlur = motion };
            return true;
        }
        catch (ArgumentOutOfRangeException exception)
        {
            error = exception.Message;
            return false;
        }
    }
}
