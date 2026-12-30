using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class ProjectSessionRegistry
{
    private WorkerProcessOptions? _sceneMeasurementWorker;
    private readonly object _sceneMeasurementGate = new();
    private readonly Dictionary<string, TaskCompletionSource> _sceneMeasurementClients = new(StringComparer.Ordinal);
    private readonly CancellationTokenSource _sceneMeasurementShutdown = new();
    private bool _sceneMeasurementStopping;
    /// <summary>只配置受管理Worker；不回退到Host native。</summary>
    public void ConfigureSceneMeasurements(WorkerProcessOptions? worker) => _sceneMeasurementWorker = worker;

    private MeasureSlotLineWidths? SlotWidthMeasurement(string clientId, ProjectCommandDto? command)
    {
        if (command is not BasicLayoutCommandDto { SmartAlignment: true } || _sceneMeasurementWorker is not { } options)
            return null;
        return async (candidate, branchId, lineIds, cancellationToken) =>
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _sceneMeasurementShutdown.Token);
            deadline.CancelAfter(TimeSpan.FromSeconds(20));
            try
            {
                // 编排画布可能正在测量当前帧。共用 Worker 名额，等已发出的请求结束再批量测行宽。
                while (true)
                {
                    Task available;
                    lock (_sceneMeasurementGate)
                    {
                        if (ReserveMeasurement(clientId)) break;
                        if (_sceneMeasurementStopping || Volatile.Read(ref _stopping) != 0) return null;
                        available = _sceneMeasurementClients.TryGetValue(clientId, out var active) ? active.Task
                            : Task.WhenAny(_sceneMeasurementClients.Values.Select(done => done.Task));
                    }
                    await available.WaitAsync(deadline.Token).ConfigureAwait(false);
                }
                try
                {
                    await using var worker = new WorkerProcessProxy(options);
                    return await worker.MeasureSlotLineWidthRatiosAsync(candidate, branchId, lineIds, deadline.Token).ConfigureAwait(false);
                }
                finally { ReleaseMeasurement(clientId); }
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return null; }
            catch (WorkerProtocolException) { return null; }
        };
    }

    /// <summary>固定精确工程修订，在独立受管理Worker中产生一次有界同帧测量。</summary>
    public Task<BackendOperationResult<SceneMeasurementResponse>> MeasureSceneAsync(string clientId, string sessionId,
        SceneMeasurementRequest request, CancellationToken cancellationToken = default) =>
        MeasureSceneAsync(clientId, sessionId, request, null, cancellationToken);

    /// <summary>测量当前工程或已固定的编辑候选；候选路径只读预览快照，不写工程。</summary>
    public async Task<BackendOperationResult<SceneMeasurementResponse>> MeasureSceneAsync(string clientId, string sessionId,
        SceneMeasurementRequest request, BackendPreviewSessionRegistry? previews,
        CancellationToken cancellationToken = default)
    {
        var trace = PreviewStageTrace.Start("measurement");
        try
        {
            var result = await MeasureSceneCoreAsync(clientId, sessionId, request, previews, trace, cancellationToken).ConfigureAwait(false);
            trace?.Mark(result.Accepted ? "ready" : "failed", code: result.Error?.FailureCode ?? result.Error?.Code.ToString());
            return result;
        }
        catch (Exception error)
        {
            trace?.Mark("failed", code: error.GetType().Name);
            throw;
        }
    }

    private async Task<BackendOperationResult<SceneMeasurementResponse>> MeasureSceneCoreAsync(string clientId, string sessionId,
        SceneMeasurementRequest request, BackendPreviewSessionRegistry? previews, PreviewStageTrace? trace,
        CancellationToken cancellationToken)
    {
        try { SceneMeasurementContract.ValidateRequest(request); }
        catch (ArgumentException) { return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(BackendErrorCode.InvalidRequest, "测量请求无效。")); }
        ProjectSession session;
        await _membershipGate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (Volatile.Read(ref _stopping) != 0) return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(BackendErrorCode.SessionClosing, "宿主正在停止。"));
            if (!TryGet(clientId, sessionId, out session!)) return BackendOperationResult<SceneMeasurementResponse>.Rejected(MissingSessionError(sessionId));
            if (_sceneMeasurementWorker is null) return BackendOperationResult<SceneMeasurementResponse>.Rejected(MeasurementUnavailable());
            if (!ReserveMeasurement(clientId)) return BackendOperationResult<SceneMeasurementResponse>.Rejected(MeasurementBusy());
        }
        finally { _membershipGate.Release(); }
        IDisposable? candidateReference = null;
        BackendProjectRuntimeInputLease? runtimeLease = null;
        BackendPreparedProjectRuntimeInput? preparedInput = null;
        try
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _sceneMeasurementShutdown.Token); deadline.CancelAfter(TimeSpan.FromSeconds(20));
            ProjectSession.SceneMeasurementCapture capture;
            string? candidateBackend = null;
            if (request.PreviewId is { } previewId)
            {
                if (previews is null)
                    return BackendOperationResult<SceneMeasurementResponse>.Rejected(MeasurementUnavailable());
                BackendOperationResult<BackendPreviewPinnedInput> pinned = previews.ReadEditCandidateInput(clientId, sessionId,
                    previewId, request.ExpectedPreviewGeneration!, request.CandidateRevision!);
                if (!pinned.Accepted) return BackendOperationResult<SceneMeasurementResponse>.Rejected(pinned.Error!);
                candidateReference = pinned.Response!.RetentionLease;
                candidateBackend = pinned.Response.RenderBackend;
                if (pinned.Response.EditCandidate!.BaseProjectRevision != request.ExpectedRevision)
                    return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(BackendErrorCode.RevisionConflict,
                        "候选基础工程修订已经改变。", "expectedRevision"));
                try
                {
                    byte[] source = pinned.Response.PreparedInput?.SourceBytes.ToArray() ?? ProjectSnapshotSourceProfile.Encode(pinned.Response.Snapshot);
                    capture = new(session.Workspace.Project, pinned.Response.Snapshot, pinned.Response.EditCandidate.CandidateRevision,
                        source, WorkerProtocol.ComputeSha256(source));
                }
                catch (SnapshotContractException error)
                {
                    return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(
                        error.Code == "SnapshotSizeExceeded" ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.CommandRejected,
                        "候选预览固定来源不支持场景测量。", "previewId", FailureCode: error.Code));
                }
            }
            else
            {
                var captured = await session.CaptureSceneMeasurementAsync(request.ExpectedRevision, deadline.Token).ConfigureAwait(false);
                if (captured.Error is { } error) return BackendOperationResult<SceneMeasurementResponse>.Rejected(error);
                capture = captured.Capture!;
                runtimeLease = capture.RuntimeLease;
                runtimeLease!.TransparentOutput = request.AlphaMode == "transparent";
                var preparation = await runtimeLease.PrepareAsync(deadline.Token).ConfigureAwait(false);
                if (!preparation.Accepted) return BackendOperationResult<SceneMeasurementResponse>.Rejected(preparation.Error!);
                preparedInput = preparation.Response!;
                byte[] source = preparedInput.SourceBytes.ToArray();
                capture = capture with { Source = source, SourceSha256 = WorkerProtocol.ComputeSha256(source) };
            }
            trace?.Mark("capture");
            var selection = await SelectMeasurementRenderBackendAsync(request.RenderBackend, candidateBackend, deadline.Token).ConfigureAwait(false);
            if (!selection.Accepted) return BackendOperationResult<SceneMeasurementResponse>.Rejected(selection.Error!);
            WorkerProcessOptions workerOptions = selection.Response!.Executor;
            request = request with { RenderBackend = selection.Response.RenderBackend };
            trace?.Mark("selection", code: request.RenderBackend);
            Task<WorkerSceneMeasurementOutput> measurement;
            if (request.PreviewId is null)
            {
                await session.Writer.WaitAsync(deadline.Token).ConfigureAwait(false);
                try
                {
                    if (!TryGet(clientId, sessionId, out var current) || !ReferenceEquals(current, session) || session.OwnerClientId != clientId)
                        return BackendOperationResult<SceneMeasurementResponse>.Rejected(MissingSessionError(sessionId));
                    if (session.MutationBlocked) return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(BackendErrorCode.SessionClosing, "工程会话正在关闭。"));
                    if (session.ProjectRevision.ToString(System.Globalization.CultureInfo.InvariantCulture) != request.ExpectedRevision
                        || !ReferenceEquals(session.Workspace.Project, capture.Project))
                        return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(BackendErrorCode.RevisionConflict, "固定媒体准备期间工程修订已经改变。", "expectedRevision"));
                    measurement = MeasureCapturedAsync(capture, request, workerOptions, trace, deadline.Token);
                }
                finally { session.Writer.Release(); }
            }
            else measurement = MeasureCapturedAsync(capture, request, workerOptions, trace, deadline.Token);
            var measured = await measurement.ConfigureAwait(false);
            var response = new SceneMeasurementResponse(sessionId, capture.Revision, measured.Measurement);
            try { _ = SceneMeasurementContract.EncodeBounded(response); }
            catch (WorkerProtocolException ex) when (ex.Code == "SceneMeasurementBudgetExceeded" && response.Measurement.Png is not null)
            {
                // HTTP 外层身份字段也占预算，保持与 Worker 相同的可降级分类。
                _ = SceneMeasurementContract.EncodeBounded(response with { Measurement = response.Measurement with { Png = [] } });
                throw new WorkerProtocolException("测量图片编码后超出响应预算。", "SceneMeasurementImageBudgetExceeded");
            }
            return BackendOperationResult<SceneMeasurementResponse>.Success(response);
        }
        catch (OperationCanceledException) when (_sceneMeasurementShutdown.IsCancellationRequested && !cancellationToken.IsCancellationRequested)
        { return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(BackendErrorCode.SessionClosing, "宿主正在停止。", FailureCode: "SceneMeasurementStopping")); }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        { return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(BackendErrorCode.TaskUnavailable, "测量超过20秒期限。", FailureCode: "SceneMeasurementDeadlineExceeded")); }
        catch (WorkerProtocolException error) { return BackendOperationResult<SceneMeasurementResponse>.Rejected(MeasurementFailure(error)); }
        catch (Exception error) when (error is IOException or InvalidOperationException or System.ComponentModel.Win32Exception)
        { return BackendOperationResult<SceneMeasurementResponse>.Rejected(new(BackendErrorCode.TaskUnavailable, "受管理测量Worker不可用。", FailureCode: "SceneMeasurementWorkerFailed")); }
        finally { ReleaseMeasurementInputs(clientId, preparedInput, runtimeLease, candidateReference); }
    }

    private void ReleaseMeasurementInputs(string clientId, params IDisposable?[] inputs)
    {
        try
        {
            foreach (var input in inputs)
            {
                try { input?.Dispose(); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                {
                    Console.Error.WriteLine($"BACKEND_SCENE_MEASUREMENT_CLEANUP_FAILED type={error.GetType().Name} hresult={error.HResult:X8}");
                }
            }
        }
        finally { ReleaseMeasurement(clientId); }
    }

    private static async Task<WorkerSceneMeasurementOutput> MeasureCapturedAsync(ProjectSession.SceneMeasurementCapture capture,
        SceneMeasurementRequest request,
        WorkerProcessOptions workerOptions, PreviewStageTrace? trace, CancellationToken token)
    {
        var input = new WorkerSceneMeasurementInput(request, capture.SourceSha256, "");
        input = input with { SampleInputFingerprint = WorkerSceneMeasurementContract.Fingerprint(capture.Source, input) };
        await using var worker = new WorkerProcessProxy(workerOptions);
        if (request.RenderBackend is not null)
        {
            try { await worker.StartAsync(token).ConfigureAwait(false); }
            catch (WorkerProtocolException error)
            { throw new WorkerProtocolException("所选渲染后端当前不可用。", WorkerRenderBackendContract.SafeFailureCode(error.Code)); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException or System.ComponentModel.Win32Exception)
            { throw new WorkerProtocolException("所选渲染后端当前不可用。", WorkerRenderBackendContract.UnavailableCode); }
        }
        trace?.Mark("worker", worker.ProcessId);
        WorkerSceneMeasurementOutput result = await worker.MeasureSceneAsync(input, capture.Source, capture.Snapshot, token, trace).ConfigureAwait(false);
        if (result.Measurement.RenderBackend is not null && result.Measurement.RenderBackend != request.RenderBackend)
            throw new WorkerProtocolException("测量回执渲染后端不属于当前固定输入。", "SceneMeasurementProtocolInvalid");
        return result with { Measurement = result.Measurement with { RenderBackend = request.RenderBackend } };
    }
    private bool ReserveMeasurement(string clientId)
    {
        lock (_sceneMeasurementGate)
        {
            if (_sceneMeasurementStopping || Volatile.Read(ref _stopping) != 0 || _sceneMeasurementClients.Count >= 2 || _sceneMeasurementClients.ContainsKey(clientId)) return false;
            _sceneMeasurementClients.Add(clientId, new(TaskCreationOptions.RunContinuationsAsynchronously)); return true;
        }
    }
    private void ReleaseMeasurement(string clientId)
    {
        TaskCompletionSource? done;
        lock (_sceneMeasurementGate) _sceneMeasurementClients.Remove(clientId, out done);
        done?.TrySetResult();
    }
    private bool HasSceneMeasurement(string clientId) { lock (_sceneMeasurementGate) return _sceneMeasurementClients.ContainsKey(clientId); }
    private async Task StopSceneMeasurementsAsync()
    {
        Task[] pending;
        lock (_sceneMeasurementGate)
        {
            _sceneMeasurementStopping = true;
            pending = _sceneMeasurementClients.Values.Select(done => done.Task).ToArray();
        }
        _sceneMeasurementShutdown.Cancel();
        await Task.WhenAll(pending).ConfigureAwait(false);
    }
    private static BackendErrorResponse MeasurementUnavailable() => new(BackendErrorCode.TaskUnavailable, "受管理同帧测量Worker未部署。", FailureCode: "SceneMeasurementUnavailable");
    private static BackendErrorResponse MeasurementBusy() => new(BackendErrorCode.RequestQuotaExceeded, "测量名额已用尽；全局最多2个，每client最多1个。");
    private static BackendErrorResponse MeasurementFailure(WorkerProtocolException error) => error.Code is
        WorkerRenderBackendContract.UnavailableCode or WorkerRenderBackendContract.UnsupportedCode or
        WorkerRenderBackendContract.MismatchCode or WorkerRenderBackendContract.InvalidCode
        ? new(BackendErrorCode.TaskUnavailable, "所选渲染后端当前不可用。", "renderBackend", FailureCode: error.Code)
        : new(
        error.Code is "SceneMeasurementBudgetExceeded" or "SceneMeasurementImageBudgetExceeded"
            ? BackendErrorCode.ResourceTooLarge : BackendErrorCode.TaskUnavailable,
        "受管理同帧测量未完成。", FailureCode: error.Code);
}
