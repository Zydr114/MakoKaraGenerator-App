using System.Diagnostics;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

public sealed partial class WorkerProcessProxy
{
    internal async Task<WorkerMessage> InvokeExportTaskAsync(WorkerMessage request, int totalFrames, TimeSpan timeout,
        IProgress<BackendJobProgressDto>? progress, CancellationToken cancellationToken, Action<BackendExportPreviewFrame>? onPreviewFrame = null,
        ProjectSnapshot? fixedSnapshot = null)
    {
        if (timeout != Timeout.InfiniteTimeSpan && timeout <= TimeSpan.Zero) throw new ArgumentOutOfRangeException(nameof(timeout));
        WorkerProtocol.Validate(request);
        using CancellationTokenSource deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(timeout);
        Process? packageVerifiedProcess = null;
        try
        {
            using var prepared = request.Kind == WorkerExportContract.RequestKind
                ? await PrepareExportScriptInputAsync().ConfigureAwait(false) : null;
            var result = await InvokeAsync().ConfigureAwait(false);
            prepared?.Complete(); return result;
        }
        catch (OperationCanceledException failure) when (!cancellationToken.IsCancellationRequested && deadline.IsCancellationRequested)
        { throw new RenderSessionFailureException("WorkerExportTimedOut", "静态导出超过任务期限。", innerException: failure); }

        async Task<PreparedScriptCall> PrepareExportScriptInputAsync()
        {
            var input = WorkerExportContract.DecodeInput(request.Payload, false);
            // Host 已按同一固定快照逐字节核验来源。脚本准备复用这个快照，Worker 仍独立读取并校验所有授权。
            // 设备核验与脚本编译之间没有依赖，包能力证明必须属于本次真实执行进程。
            using var preparationStop = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
            Task<PackageRenderWorkerCapabilities>? startup = fixedSnapshot is { Effects.Packages.IsEmpty: false }
                ? StartWorkerAsync() : null;
            PreparedScriptCall? inputLease = null;
            try
            {
                inputLease = await PrepareScriptCallAsync(input.SnapshotBytes, preparationStop.Token, fixedSnapshot).ConfigureAwait(false);
                byte[] payload = WorkerExportContract.EncodeInput(input.TaskId, input.Metadata, inputLease.Envelope);
                if (inputLease.HasPackages)
                {
                    var capabilities = await (startup ?? GetRuntimeInputCapabilitiesAsync(
                        TimeSpan.FromSeconds(20), deadline.Token)).ConfigureAwait(false);
                    inputLease.RequirePackageProfiles(capabilities);
                    packageVerifiedProcess = _runtimeInputVerifiedProcess;
                    if (packageVerifiedProcess is null)
                        throw new WorkerProtocolException("导出包能力证明对应的实际 Worker 已释放。", "WorkerPackageProfileMismatch");
                }
                request = request with
                {
                    Payload = payload, InputSha256 = WorkerProtocol.ComputeSha256(payload),
                    SourceSha256 = WorkerProtocol.ComputeSha256(inputLease.Envelope),
                };
                return inputLease;
            }
            catch (Exception error)
            {
                try
                {
                    if (startup is not null)
                    {
                        // 能力握手失败会 StopAsync，内部可能先取消了正在进行的脚本准备。
                        if (error is OperationCanceledException && !deadline.IsCancellationRequested)
                            await startup.ConfigureAwait(false);
                        else
                        {
                            await preparationStop.CancelAsync().ConfigureAwait(false);
                            await ((Task)startup).ConfigureAwait(ConfigureAwaitOptions.SuppressThrowing);
                        }
                    }
                }
                finally { inputLease?.Dispose(); }
                throw;
            }

            async Task<PackageRenderWorkerCapabilities> StartWorkerAsync()
            {
                try
                {
                    return await GetRuntimeInputCapabilitiesAsync(TimeSpan.FromSeconds(20), preparationStop.Token)
                        .ConfigureAwait(false);
                }
                catch (Exception failure)
                {
                    // 进程可能在脚本准备登记之前就启动失败，此时 StopAsync 看不到编译任务。
                    // 取消本次准备的公共令牌，已登记和稍后才开始的编译都能接到信号。
                    try { await preparationStop.CancelAsync().ConfigureAwait(false); }
                    catch (Exception cleanup) { failure.Data["WorkerExportPreparationCleanupFailure"] = cleanup; }
                    throw;
                }
            }
        }

        async Task<WorkerMessage> InvokeAsync()
        {
            await _callGate.WaitAsync(deadline.Token).ConfigureAwait(false);
            using CancellationTokenSource call = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token);
            lock (_lifecycleGate) { _activeCallCancellation = call; }
            Task<WorkerMessage>? read = null; bool matchedCancellation = false;
            Stream? invocationOutput = null;
            long sequence = 0; int completed = 0, stage = -1;
            try
            {
                await StartAsync(call.Token).ConfigureAwait(false); RequireExportGuards();
                await _lifecycleGate.WaitAsync(call.Token).ConfigureAwait(false);
                try
                {
                    if (packageVerifiedProcess is not null && !ReferenceEquals(_process, packageVerifiedProcess))
                        throw new WorkerProtocolException("导出实际 Worker 代次与包能力证明不一致。", "WorkerPackageProfileMismatch");
                    if (_process is null || _process.HasExited)
                        throw new WorkerProtocolException("导出实际 Worker 已退出。", "WorkerExportUnavailable");
                    invocationOutput = _output;
                    await WriteAsync(request, call.Token).ConfigureAwait(false);
                }
                finally { _lifecycleGate.Release(); }
                read = ReadLoopAsync();
                Task canceled = Task.Delay(Timeout.InfiniteTimeSpan, call.Token);
                bool cancellationWon = await Task.WhenAny(read, canceled).ConfigureAwait(false) != read;
                if (cancellationWon)
                {
                    if (!await SendCancellationAndWaitAsync(request, read).ConfigureAwait(false))
                        throw new OperationCanceledException(call.Token);
                }
                WorkerMessage outcome = await read.ConfigureAwait(false);
                if (outcome.Cancelled && !call.IsCancellationRequested) throw new WorkerProtocolException("Worker 无请求返回取消终态。", "WorkerExportProtocolInvalid");
                matchedCancellation = outcome.Cancelled;
                if (cancellationWon || call.IsCancellationRequested || outcome.Cancelled) throw new OperationCanceledException(call.Token);
                if (request.Kind == WorkerExportContract.RequestKind
                    && (stage != 6 || completed != totalFrames || outcome.ProgressSequence != sequence))
                    throw new WorkerProtocolException("导出终态缺少排水后的实际prepared进度。", "WorkerExportProtocolInvalid");
                return outcome;
            }
            catch (OperationCanceledException) when (matchedCancellation) { throw; }
            catch (Exception primary)
            {
                await _lifecycleGate.WaitAsync(CancellationToken.None).ConfigureAwait(false);
                try
                {
                    try { await StopProcessAsync(CancellationToken.None).ConfigureAwait(false); }
                    catch (Exception cleanup) { primary.Data["WorkerCleanupFailure"] = cleanup; }
                }
                finally { _lifecycleGate.Release(); }
                if (read is not null)
                {
                    try { await read.ConfigureAwait(false); }
                    catch (Exception failure) when (failure is IOException or WorkerProtocolException or ObjectDisposedException or OperationCanceledException) { }
                }
                throw;
            }
            finally { call.Cancel(); lock (_lifecycleGate) { _activeCallCancellation = null; } _callGate.Release(); }

            async Task<WorkerMessage> ReadLoopAsync()
            {
                while (true)
                {
                    WorkerMessage message = await ReadRequiredFromStreamAsync(invocationOutput!, CancellationToken.None).ConfigureAwait(false);
                    WorkerExportContract.ValidateCorrelation(request, message);
                    if (message.Kind == WorkerExportContract.PreviewFrameKind)
                    {
                        if (request.Kind != WorkerExportContract.RequestKind
                            || message.Payload.Length is < 2 or > WorkerExportContract.MaximumPreviewBytes
                            || message.Payload[0] != 0xff || message.Payload[1] != 0xd8
                            || message.FrameSequence is not long previewSequence || previewSequence < 1
                            || message.ProgressSequence is not long frameIndex || frameIndex < 0 || frameIndex >= totalFrames
                            || message.FrameTimeUs is not long timeUs || timeUs < 0
                            || message.FrameWidth is not int width || width <= 0 || message.FrameHeight is not int height || height <= 0
                            || message.Cancelled || message.Error is not null || message.ErrorCode is not null
                            || message.Diagnostics is not null || message.ExportProgress is not null)
                            throw new WorkerProtocolException("导出预览帧的元数据或 JPEG 无效。", "WorkerExportProtocolInvalid");
                        if (!call.IsCancellationRequested)
                            onPreviewFrame?.Invoke(new(previewSequence, (int)frameIndex, timeUs, width, height, message.Payload));
                        continue;
                    }
                    if (message.Kind == WorkerExportContract.ProgressKind)
                    {
                        BackendJobProgressDto? value = message.ExportProgress;
                        int nextStage = value?.Stage switch { "validating" => 0, "probing" => 1, "rendering" => 2,
                            "muxing" => 3, "verifying" => 4, "preparing-result" => 5, "prepared" => 6, _ => -1 };
                        if (request.Kind != WorkerExportContract.RequestKind
                            || value is null || message.ProgressSequence is null
                            || message.ProgressSequence <= sequence || message.ProgressSequence > (long)totalFrames + 16 || nextStage < stage || nextStage < 0
                            || value.CompletedFrames < completed || value.CompletedFrames > totalFrames || value.CompletedFrames < 0
                            || (nextStage < 2 ? value.CompletedFrames != 0 || value.TotalFrames != 0 : value.TotalFrames != totalFrames)
                            || nextStage >= 3 && value.CompletedFrames != totalFrames || value.TimeUs is not null || value.Transparent is not null
                            || message.Payload.Length != 0 || message.OutputSha256 is not null || message.Cancelled || message.Error is not null
                            || message.ErrorCode is not null || message.Diagnostics is not null)
                            throw new WorkerProtocolException("导出进度阶段、来源、计数或序号无效。", "WorkerExportProtocolInvalid");
                        stage = nextStage; sequence = message.ProgressSequence.Value; completed = value.CompletedFrames;
                        if (!call.IsCancellationRequested) progress?.Report(value);
                        continue;
                    }
                    if (message.Kind == "error")
                    {
                        if (message.Payload.Length != 0 || message.OutputSha256 is not null || message.Cancelled || message.ExportProgress is not null
                            || message.ProgressSequence is not null || string.IsNullOrWhiteSpace(message.ErrorCode))
                            throw new WorkerProtocolException("导出错误回执形状无效。", "WorkerExportProtocolInvalid");
                        if (message.Diagnostics is not null) throw new WorkerProtocolException("导出不能混用预览诊断字段。", "WorkerExportProtocolInvalid");
                        var failure = new WorkerProtocolException("Worker 静态导出失败。", message.ErrorCode ?? "WorkerExportFailed", message.ExportDiagnostics,
                            sourceMaterialFailure: message.ExportSourceMaterialFailure);
                        if (message.ExportDiagnosticsFailureCode is { } secondary) failure.Data["WorkerExportDiagnosticsFailureCode"] = secondary;
                        throw failure;
                    }
                    string expected = request.Kind == WorkerExportContract.CapabilitiesKind
                        ? WorkerExportContract.CapabilitiesResultKind
                        : WorkerExportContract.ResultKind;
                    if (message.Kind != expected && !(message.Cancelled && message.Kind == WorkerExportContract.ResultKind)
                        || message.ExportProgress is not null || message.Diagnostics is not null || message.Error is not null || message.ErrorCode is not null
                        || message.Cancelled && (message.Payload.Length != 0 || message.OutputSha256 is not null)
                        || !message.Cancelled && (message.OutputSha256 is null || message.ProgressSequence is null || message.ProgressSequence < sequence))
                        throw new WorkerProtocolException("导出终态形状无效。", "WorkerExportProtocolInvalid");
                    return message;
                }
            }
        }
    }
}
