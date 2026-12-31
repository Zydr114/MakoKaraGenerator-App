using System.Text.Json;
using System.Collections.Concurrent;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Processes;

namespace MakoKaraGenerator.Backend.Worker;

/// <summary>受 Hosting 管理的 Worker，通过固定私有协议调用真实 Runtime.Hosting。</summary>
internal static class Program
{
    private static readonly JsonSerializerOptions FontJson = FontWorkerContract.JsonOptions;
    private static async Task<int> Main(string[] args)
    {
        if (args is ["--shm-g2-producer"] && Environment.GetEnvironmentVariable("MAKO_SHM_G2_BENCHMARK") == "1")
            return await ShmG2ProducerRunner.RunAsync().ConfigureAwait(false);

        PerformanceTelemetry.ConfigureFromEnvironment(Console.Error.WriteLine);
        // Fixed before any author code runs; later environment changes cannot change session devices.
        string renderBackend = RuntimeRenderBackendProbe.ResolveEnvironment();
        bool enableGpuPreview = Environment.GetEnvironmentVariable("MAKO_BACKEND_GPU_PREVIEW") == "1";
        bool previewDiagnostics = enableGpuPreview && Environment.GetEnvironmentVariable("MAKO_PREVIEW_DIAGNOSTICS") == "1";
        bool enableGpuPreviewBenchmark = enableGpuPreview && Environment.GetEnvironmentVariable("MAKO_BACKEND_GPU_PREVIEW_BENCHMARK") == "1";
        bool ownsGroup = ProcessGuards.InitializeCurrentProcessGuard();
        long? fileSizeLimit = null;
        if (Environment.GetEnvironmentVariable("MAKO_BACKEND_WORKER_MEDIA_LIMIT_BYTES") is { } configuredMediaLimit)
        {
            if (!long.TryParse(configuredMediaLimit, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out long maximum) || maximum <= 0)
                return 1;
            fileSizeLimit = ProcessGuards.ApplyCurrentFileSizeLimit(maximum, ownsGroup) ? maximum : 0;
        }
        using CancellationTokenSource shutdown = new();
        ConcurrentDictionary<string, CancellationTokenSource> active = new(StringComparer.Ordinal);
        SemaphoreSlim outputGate = new(1, 1);
        ConcurrentDictionary<string, Task> operations = new(StringComparer.Ordinal);
        await using GpuWorkerPreparationState gpuPreparation = new(enableGpuPreview && renderBackend == "vulkan");
        await using StaticRenderSession staticSession = new(renderBackend);
        await using PackageRenderSession packageSession = new(renderBackend, enableGpuPreview, enableGpuPreviewBenchmark, gpuPreparation);
        using SemaphoreSlim renderSessionGate = new(1, 1);
        string? renderSessionOwner = null;
        using SemaphoreSlim validationGate = new(1, 1);
        using SemaphoreSlim exportGate = new(1, 1);
        using SemaphoreSlim analysisGate = new(1, 1);
        using SemaphoreSlim preparationGate = new(1, 1);
        try
        {
            while (true)
            {
                WorkerMessage? message;
                try { message = await WorkerProtocol.ReadAsync(Console.OpenStandardInput(), shutdown.Token).ConfigureAwait(false); }
                catch (WorkerProtocolException error)
                {
                    if (previewDiagnostics) PreviewUpdateProgress.InvalidPacket();
                    await ReplyAsync(new("error", Guid.NewGuid().ToString("N"), error: error.Message)).ConfigureAwait(false);
                    // Framing/JSON failure has no trustworthy request boundary to resume from.
                    break;
                }
                if (message is null) break;
                var progress = previewDiagnostics && message.Kind == GpuStreamWorkerContract.UpdateInputKind
                    ? new PreviewUpdateProgress(message.RequestId) : null;
                progress?.Mark("received");
                switch (message.Kind)
                {
                    case "hello":
                        await ReplyAsync(new("hello", message.RequestId, processGroupId: ownsGroup ? Environment.ProcessId : null,
                            mediaFileSizeLimitBytes: fileSizeLimit)).ConfigureAwait(false);
                        break;
                    case "cancel":
                        lock (active)
                        {
                            if (active.TryGetValue(message.RequestId, out CancellationTokenSource? cancellation)) cancellation.Cancel();
                        }
                        break;
                    case GpuWorkerWarmupContract.DeviceStateKind:
                    case GpuWorkerWarmupContract.RequestKind:
                    case WorkerRenderBackendContract.RequestKind:
                    case WorkerSceneMeasurementContract.CapabilitiesKind:
                    case WorkerSceneMeasurementContract.RequestKind:
                    case WorkerSlotWidthContract.RequestKind:
                    case StaticRenderWorkerContract.CapabilitiesKind:
                    case StaticRenderWorkerContract.OpenKind:
                    case StaticRenderWorkerContract.RenderKind:
                    case StaticRenderWorkerContract.CloseKind:
                    case PackageRenderWorkerContract.CapabilitiesKind:
                    case PackageRenderWorkerContract.ValidationCapabilitiesKind:
                    case ProjectRuntimeInputWorkerContract.CapabilitiesKind:
                    case ProjectRuntimeInputWorkerContract.OpenKind:
                    case RuntimeValidationWorkerContract.CapabilitiesKind:
                    case PackageRenderWorkerContract.OpenKind:
                    case PackageRenderWorkerContract.RenderKind:
                    case PackageRenderWorkerContract.CloseKind:
                    case GpuStreamWorkerContract.OpenKind:
                    case GpuStreamWorkerContract.UpdateInputKind:
                    case GpuStreamWorkerContract.CloseKind:
                    case GpuStreamWorkerContract.ReadKind:
                    case PackageResourceWorkerContract.CapabilitiesKind:
                    case PackageResourceWorkerContract.ValidateKind:
                    case WorkerValidationContract.RequestKind:
                    case RuntimeValidationWorkerContract.RequestKind:
                    case WorkerExportContract.RequestKind:
                    case WorkerExportContract.CapabilitiesKind:
                    case WorkerAnalysisContract.RequestKind:
                    case WorkerAnalysisContract.CapabilitiesKind:
                    case WorkerAudioPreparationContract.RequestKind:
                    case FontWorkerContract.ListKind:
                    case FontWorkerContract.InspectKind:
                    case WorkerAudioPreparationContract.CapabilitiesKind:
                        CancellationTokenSource operationCancellation = CancellationTokenSource.CreateLinkedTokenSource(shutdown.Token);
                        bool added;
                        // One serialized call plus a just-published acknowledgement may overlap.
                        // Raw callers cannot accumulate work beyond that bounded handoff window.
                        lock (active) { added = active.Count < 2 && active.TryAdd(message.RequestId, operationCancellation); }
                        if (!added)
                        {
                            operationCancellation.Dispose();
                            await ReplyAsync(new("error", message.RequestId, message.InputSha256,
                                error: "Worker 已达到活动操作上限或 requestId 已在执行。", errorCode: "WorkerBusy",
                                sessionId: message.SessionId, sourceSha256: message.SourceSha256,
                                frameSequence: message.FrameSequence, taskId: message.TaskId,
                                validationFramesPerOutput: message.ValidationFramesPerOutput, exportFormat: message.ExportFormat,
                                exportIncludeAudio: message.ExportIncludeAudio)).ConfigureAwait(false);
                            break;
                        }
                        Task operation;
                        using (PerformanceTelemetry.BeginRequest(message.RequestId))
                        operation = message.Kind switch
                        {
                            GpuWorkerWarmupContract.DeviceStateKind => Task.Run(() => RunGpuDeviceStateAsync(message, operationCancellation.Token)),
                            GpuWorkerWarmupContract.RequestKind => Task.Run(() => RunGpuWarmupAsync(message, operationCancellation.Token)),
                            WorkerRenderBackendContract.RequestKind => Task.Run(() => RunRenderBackendVerificationAsync(message, operationCancellation.Token)),
                            WorkerSceneMeasurementContract.CapabilitiesKind or WorkerSceneMeasurementContract.RequestKind or WorkerSlotWidthContract.RequestKind
                                => Task.Run(() => RunSceneMeasurementAsync(message, operationCancellation.Token)),
                            StaticRenderWorkerContract.CapabilitiesKind => RunStaticCapabilitiesAsync(message, operationCancellation.Token),
                            WorkerValidationContract.RequestKind => RunValidationAsync(message, operationCancellation.Token),
                            RuntimeValidationWorkerContract.RequestKind => RunRuntimeValidationAsync(message, operationCancellation.Token),
                            WorkerExportContract.RequestKind or WorkerExportContract.CapabilitiesKind => RunExportAsync(message, operationCancellation.Token),
                            WorkerAnalysisContract.RequestKind or WorkerAnalysisContract.CapabilitiesKind => RunAnalysisAsync(message, operationCancellation.Token),
                            WorkerAudioPreparationContract.RequestKind or WorkerAudioPreparationContract.CapabilitiesKind => RunPreparationAsync(message, operationCancellation.Token),
                            FontWorkerContract.ListKind or FontWorkerContract.InspectKind => RunFontsAsync(message, operationCancellation.Token),
                            PackageRenderWorkerContract.CapabilitiesKind or PackageRenderWorkerContract.ValidationCapabilitiesKind
                                or ProjectRuntimeInputWorkerContract.CapabilitiesKind
                                or RuntimeValidationWorkerContract.CapabilitiesKind
                                or ProjectRuntimeInputWorkerContract.OpenKind or PackageRenderWorkerContract.OpenKind
                                or PackageRenderWorkerContract.RenderKind or PackageRenderWorkerContract.CloseKind
                                or GpuStreamWorkerContract.OpenKind or GpuStreamWorkerContract.UpdateInputKind or GpuStreamWorkerContract.CloseKind or GpuStreamWorkerContract.ReadKind
                                => Task.Run(() => RunPackageAsync(message, operationCancellation.Token, progress)),
                            PackageResourceWorkerContract.CapabilitiesKind or PackageResourceWorkerContract.ValidateKind
                                => Task.Run(() => RunPackageResourceAsync(message, operationCancellation.Token)),
                            _ => RunStaticAsync(message, operationCancellation.Token),
                        };
                        operations[message.RequestId] = operation;
                        _ = operation.ContinueWith(completed =>
                        {
                            // Observe failed pipe writes and retain only active operations during playback.
                            _ = completed.Exception;
                            operations.TryRemove(message.RequestId, out _);
                            ReleaseActive(message.RequestId);
                        }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
                        break;
                    case "shutdown":
                        shutdown.Cancel();
                        lock (active) { foreach (CancellationTokenSource item in active.Values) item.Cancel(); }
                        await ReplyAsync(new("shutdown", message.RequestId)).ConfigureAwait(false);
                        goto finished;
                    default:
                        await ReplyAsync(new("error", message.RequestId, error: $"未知 Worker kind：{message.Kind}。")).ConfigureAwait(false);
                        break;
                }
            }
        }
        finally
        {
            shutdown.Cancel();
            lock (active) { foreach (CancellationTokenSource item in active.Values) item.Cancel(); }
        }

    finished:
        try { await Task.WhenAll(operations.Values).ConfigureAwait(false); } catch { }
        await PerformanceTelemetry.ShutdownAsync().ConfigureAwait(false);
        outputGate.Dispose();
        return 0;

        async Task RunGpuDeviceStateAsync(WorkerMessage request, CancellationToken token)
        {
            try { await FinishAsync(gpuPreparation.ReadDevice(request, token)).ConfigureAwait(false); }
            catch (OperationCanceledException)
            { await FinishAsync(new(GpuWorkerWarmupContract.DeviceStateResultKind, request.RequestId, request.InputSha256, cancelled: true)).ConfigureAwait(false); }
            catch
            { await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "GPU Worker 设备状态不可用。", errorCode: GpuWorkerWarmupContract.FailureCode)).ConfigureAwait(false); }
        }

        async Task RunGpuWarmupAsync(WorkerMessage request, CancellationToken token)
        {
            try { await FinishAsync(gpuPreparation.Warm(request, token)).ConfigureAwait(false); }
            catch (OperationCanceledException)
            { await FinishAsync(new(GpuWorkerWarmupContract.ResultKind, request.RequestId, request.InputSha256, cancelled: true)).ConfigureAwait(false); }
            catch
            { await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "GPU Worker 预热失败。", errorCode: GpuWorkerWarmupContract.FailureCode)).ConfigureAwait(false); }
        }

        async Task RunRenderBackendVerificationAsync(WorkerMessage request, CancellationToken token)
        {
            try { await FinishAsync(RenderBackendVerificationTask.Execute(request, renderBackend, gpuPreparation, token)).ConfigureAwait(false); }
            catch (OperationCanceledException)
            { await FinishAsync(new(WorkerRenderBackendContract.ResultKind, request.RequestId, request.InputSha256, cancelled: true)).ConfigureAwait(false); }
            catch (Exception error)
            {
                string code = error is WorkerProtocolException protocol
                    ? WorkerRenderBackendContract.SafeFailureCode(protocol.Code) : WorkerRenderBackendContract.UnavailableCode;
                await FinishAsync(new("error", request.RequestId, request.InputSha256,
                    error: "所选渲染后端未通过实际设备检查。", errorCode: code)).ConfigureAwait(false);
            }
        }

        async Task RunFontsAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                cancellationToken.ThrowIfCancellationRequested(); byte[] payload;
                if (request.Kind == FontWorkerContract.ListKind)
                { if (!request.Payload.AsSpan().SequenceEqual(FontWorkerContract.ListPayload())) throw new WorkerProtocolException("字体目录请求无效。","FontWorkerInvalid"); payload = JsonSerializer.SerializeToUtf8Bytes(new FontListResponse([.. SkiaFontInspector.AvailableFamilies()], "worker-skia"), FontJson); }
                else { var input=FontWorkerContract.DecodeInspect(request.Payload); var inspection=SkiaFontInspector.Inspect(input.Text,new MakoKaraGenerator.Text.TextLayoutOptions { FamilyName=input.Family, FontSizePx=input.FontSizePx, FontWeight=input.FontWeight, IsItalic=input.Italic, FallbackFamilyNames=input.FallbackFamilies is null ? [] : [.. input.FallbackFamilies] }); payload=JsonSerializer.SerializeToUtf8Bytes(new FontInspectResponse(inspection.RequestedFamilyAvailable, inspection.ResolvedFamily,[.. inspection.AvailableWeights],inspection.SupportsItalic,[.. inspection.Elements.Select(x=>new FontElementDiagnosticDto(x.ElementIndex,x.Utf16Start,x.Text,x.ActualFamily,x.IsFallback,x.HasMissingGlyph))],"worker-skia"),FontJson); }
                await FinishAsync(new("result",request.RequestId,request.InputSha256,payload,outputSha256:WorkerProtocol.ComputeSha256(payload))).ConfigureAwait(false);
            } catch(Exception error) { await FinishAsync(new("error",request.RequestId,request.InputSha256,error:"字体 Worker 执行失败。",errorCode:error is WorkerProtocolException w ? w.Code : "FontWorkerFailed")).ConfigureAwait(false); }
        }

        async Task RunSceneMeasurementAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                byte[] payload;
                if (request.Kind == WorkerSceneMeasurementContract.CapabilitiesKind)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    if (!request.Payload.AsSpan().SequenceEqual(WorkerSceneMeasurementContract.CapabilitiesRequest()))
                        throw new WorkerProtocolException("测量能力查询输入无效。", "SceneMeasurementUnavailable");
                    payload = SceneMeasurementContract.EncodeBounded(new WorkerSceneMeasurementCapabilities(SceneMeasurementContract.Profile,
                        StaticProjectSnapshotCodec.EngineIdentity, [StaticProjectSnapshotCodec.Profile, StaticProjectSnapshotCodec.AnalysisProfile,
                            StaticProjectSnapshotCodec.PresetsProfile, PackageProjectSnapshotCodec.Profile, PackagePresetProjectSnapshotCodec.Profile, ProjectRuntimeInputWorkerContract.Profile]));
                }
                else if (request.Kind == WorkerSlotWidthContract.RequestKind)
                    payload = await SceneMeasurementWorker.MeasureSlotWidthsAsync(request.Payload, cancellationToken).ConfigureAwait(false);
                else payload = await SceneMeasurementWorker.ExecuteAsync(request.Payload, cancellationToken, renderBackend).ConfigureAwait(false);
                cancellationToken.ThrowIfCancellationRequested();
                await FinishAsync(new("result", request.RequestId, request.InputSha256, payload,
                    outputSha256: WorkerProtocol.ComputeSha256(payload))).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            { await FinishAsync(new("result", request.RequestId, request.InputSha256, cancelled: true)).ConfigureAwait(false); }
            catch (Exception error)
            {
                string code = error switch
                {
                    WorkerProtocolException failure => failure.Code,
                    SnapshotContractException failure => failure.Code,
                    PreparedFrameException failure => failure.Code,
                    EffectPackageException failure => failure.Code,
                    EffectOutputException failure => failure.Code,
                    EffectFailureException failure => failure.Code,
                    _ => "SceneMeasurementWorkerFailed",
                };
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "静态同帧测量失败。", errorCode: code)).ConfigureAwait(false);
            }
        }

        async Task RunStaticAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                await FinishAsync(await ExecuteRenderSessionAsync(request, cancellationToken).ConfigureAwait(false)).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                string kind = request.Kind == StaticRenderWorkerContract.RenderKind ? StaticRenderWorkerContract.FrameResultKind : StaticRenderWorkerContract.SessionResultKind;
                await FinishAsync(new(kind, request.RequestId, request.InputSha256, cancelled: true,
                    sessionId: request.SessionId, sourceSha256: request.SourceSha256, frameSequence: request.FrameSequence)).ConfigureAwait(false);
            }
            catch (Exception error)
            {
                Exception failure = error;
                WorkerDiagnosticsSnapshotDto? diagnostics = null;
                try
                {
                    diagnostics = error is WorkerProtocolException protocol ? protocol.Diagnostics
                        : error is EffectFailureException effect && GraphOutputFailure.Snapshot(effect) is { } actual
                            ? StaticRenderSession.EncodeDiagnostics(actual) : null;
                }
                catch (WorkerProtocolException budget) { failure = budget; }
                string code = failure switch
                {
                    WorkerProtocolException rejected => rejected.Code,
                    SnapshotContractException rejected => rejected.Code,
                    EffectFailureException rejected => rejected.Code,
                    PreparedFrameException rejected => rejected.Code,
                    _ => "WorkerRuntimeFailed",
                };
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: failure.Message,
                    sessionId: request.SessionId, sourceSha256: request.SourceSha256, frameSequence: request.FrameSequence,
                    diagnostics: diagnostics, errorCode: code)).ConfigureAwait(false);
            }
        }

        async Task RunStaticCapabilitiesAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (!request.Payload.AsSpan().SequenceEqual(StaticRenderWorkerContract.EncodeCapabilitiesRequest()))
                    throw new WorkerProtocolException("静态 Worker 能力查询输入无效。", "WorkerStaticProfileMismatch");
                byte[] payload = StaticRenderWorkerContract.EncodeCapabilitiesResult(new([
                    BackendSnapshotProfiles.StaticLyricsScene,
                    BackendSnapshotProfiles.StaticLyricsSceneAnalysis,
                    BackendSnapshotProfiles.StaticLyricsScenePresets]));
                await FinishAsync(new(StaticRenderWorkerContract.CapabilitiesResultKind, request.RequestId,
                    request.InputSha256, payload, outputSha256: WorkerProtocol.ComputeSha256(payload))).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                await FinishAsync(new(StaticRenderWorkerContract.CapabilitiesResultKind, request.RequestId,
                    request.InputSha256, cancelled: true)).ConfigureAwait(false);
            }
            catch (Exception failure)
            {
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: failure.Message,
                    errorCode: failure is WorkerProtocolException protocol ? protocol.Code : "WorkerStaticProfileMismatch")).ConfigureAwait(false);
            }
        }

        async Task RunValidationAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                if (!validationGate.Wait(0, cancellationToken)) throw new WorkerProtocolException("Worker 已在执行正式验证任务。", "WorkerBusy");
                WorkerMessage result;
                try { result = await StaticValidationTask.ExecuteAsync(request, ReplyAsync, cancellationToken, renderBackend).ConfigureAwait(false); }
                finally { validationGate.Release(); }
                await FinishAsync(result).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                await FinishAsync(new(WorkerValidationContract.ResultKind, request.RequestId, request.InputSha256,
                    cancelled: true, taskId: request.TaskId, sourceSha256: request.SourceSha256,
                    validationFramesPerOutput: request.ValidationFramesPerOutput)).ConfigureAwait(false);
            }
            catch (Exception failure)
            {
                string code = failure switch
                {
                    RuntimeValidationBudgetExceededException => "WorkerValidationReportBudgetExceeded",
                    WorkerProtocolException rejected => rejected.Code,
                    SnapshotContractException rejected => rejected.Code,
                    RenderSessionFailureException rejected => rejected.Code,
                    _ => "WorkerRuntimeFailed",
                };
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "固定静态正式验证失败。",
                    errorCode: code, taskId: request.TaskId, sourceSha256: request.SourceSha256,
                    validationFramesPerOutput: request.ValidationFramesPerOutput)).ConfigureAwait(false);
            }
        }

        async Task RunRuntimeValidationAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                if (!validationGate.Wait(0, cancellationToken)) throw new WorkerProtocolException("Worker 已在执行正式验证任务。", "WorkerBusy");
                WorkerMessage result;
                try { result = await StaticValidationTask.ExecuteRuntimeAsync(request, ReplyAsync, cancellationToken, renderBackend).ConfigureAwait(false); }
                finally { validationGate.Release(); }
                await FinishAsync(result).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                await FinishAsync(new(RuntimeValidationWorkerContract.ResultKind, request.RequestId, request.InputSha256,
                    cancelled: true, taskId: request.TaskId, sourceSha256: request.SourceSha256,
                    validationFramesPerOutput: request.ValidationFramesPerOutput)).ConfigureAwait(false);
            }
            catch (Exception failure)
            {
                string code = failure switch
                {
                    RuntimeValidationBudgetExceededException => "WorkerValidationReportBudgetExceeded",
                    WorkerProtocolException rejected => rejected.Code,
                    SnapshotContractException rejected => rejected.Code,
                    RenderSessionFailureException rejected => rejected.Code,
                    _ => "WorkerRuntimeFailed",
                };
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "固定Runtime正式验证失败。",
                    errorCode: code, taskId: request.TaskId, sourceSha256: request.SourceSha256,
                    validationFramesPerOutput: request.ValidationFramesPerOutput)).ConfigureAwait(false);
            }
        }

        async Task RunExportAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                if (!exportGate.Wait(0, cancellationToken)) throw new WorkerProtocolException("Worker 已执行导出任务。", "WorkerBusy");
                WorkerMessage result;
                try { result = await StaticExportTask.ExecuteAsync(request, ownsGroup && fileSizeLimit != 0,
                    ReplyAsync, cancellationToken, renderBackend, enforcedMediaLimitBytes: fileSizeLimit > 0 ? fileSizeLimit : null).ConfigureAwait(false); }
                finally { exportGate.Release(); }
                await FinishAsync(result).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                await FinishAsync(new(WorkerExportContract.ResultKind, request.RequestId, request.InputSha256, cancelled: true,
                    taskId: request.TaskId, sourceSha256: request.SourceSha256, exportFormat: request.ExportFormat,
                    exportIncludeAudio: request.ExportIncludeAudio)).ConfigureAwait(false);
            }
            catch (Exception failure)
            {
                var (code, actualDiagnostics, actualSource) = StaticExportTask.ClassifyFailure(failure, "WorkerExportFailed");
                WorkerDiagnosticsSnapshotDto? diagnostics = null; string? diagnosticsFailure = null;
                BackendSourceMaterialFailureDto? sourceMaterialFailure = null;
                if (actualDiagnostics is { } actual)
                {
                    try { diagnostics = StaticExportTask.EncodeDiagnostics(actual); }
                    catch (WorkerProtocolException budget) when (budget.Code == "WorkerExportReportBudgetExceeded")
                    { diagnosticsFailure = budget.Code; }
                }
                if (diagnosticsFailure is null && actualSource is { } source)
                {
                    try { sourceMaterialFailure = BackendSourceMaterialFailures.Encode(source); }
                    catch (WorkerProtocolException budget) when (budget.Code == "WorkerExportReportBudgetExceeded")
                    { diagnostics = null; diagnosticsFailure = budget.Code; }
                }
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "固定静态导出未能完成。", errorCode: code,
                    exportDiagnostics: diagnostics, exportDiagnosticsFailureCode: diagnosticsFailure,
                    exportSourceMaterialFailure: sourceMaterialFailure,
                    taskId: request.TaskId, sourceSha256: request.SourceSha256, exportFormat: request.ExportFormat,
                    exportIncludeAudio: request.ExportIncludeAudio)).ConfigureAwait(false);
            }
        }

        async Task RunAnalysisAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                if (!analysisGate.Wait(0, cancellationToken)) throw new WorkerProtocolException("Worker 已执行离线分析。", "WorkerBusy");
                WorkerMessage result;
                try { result = await StaticAudioAnalysisTask.ExecuteAsync(request, ownsGroup, ReplyAsync, cancellationToken).ConfigureAwait(false); }
                finally { analysisGate.Release(); }
                await FinishAsync(result).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                await FinishAsync(new(WorkerAnalysisContract.ResultKind, request.RequestId, request.InputSha256, cancelled: true,
                    taskId: request.TaskId, sourceSha256: request.SourceSha256)).ConfigureAwait(false);
            }
            catch (Exception failure)
            {
                string code = failure is WorkerProtocolException protocol ? protocol.Code : "WorkerAnalysisFailed";
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "固定离线音频分析未能完成。", errorCode: code,
                    taskId: request.TaskId, sourceSha256: request.SourceSha256)).ConfigureAwait(false);
            }
        }

        async Task RunPreparationAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                if (!preparationGate.Wait(0, cancellationToken))
                    throw new WorkerProtocolException("Worker 已在准备音频。", "WorkerBusy");
                WorkerMessage result;
                try { result = await AudioPreparationTask.ExecuteAsync(request, ownsGroup, cancellationToken).ConfigureAwait(false); }
                finally { preparationGate.Release(); }
                await FinishAsync(result).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            {
                string kind = request.Kind == WorkerAudioPreparationContract.CapabilitiesKind
                    ? WorkerAudioPreparationContract.CapabilitiesResultKind : WorkerAudioPreparationContract.ResultKind;
                await FinishAsync(new(kind, request.RequestId, request.InputSha256,
                    cancelled: true, taskId: request.TaskId, sourceSha256: request.SourceSha256)).ConfigureAwait(false);
            }
            catch (Exception failure)
            {
                string code = failure is WorkerProtocolException protocol ? protocol.Code : "WorkerAudioPreparationFailed";
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "固定音频准备未能完成。",
                    errorCode: code, taskId: request.TaskId, sourceSha256: request.SourceSha256)).ConfigureAwait(false);
            }
        }

        async Task RunPackageAsync(WorkerMessage request, CancellationToken cancellationToken, PreviewUpdateProgress? progress)
        {
            try
            {
                if (request.Kind is PackageRenderWorkerContract.CapabilitiesKind or PackageRenderWorkerContract.ValidationCapabilitiesKind
                    or ProjectRuntimeInputWorkerContract.CapabilitiesKind
                    or RuntimeValidationWorkerContract.CapabilitiesKind)
                {
                    if (request.Payload.Length != 0)
                        throw new WorkerProtocolException("能力请求不能携带业务输入。", request.Kind == RuntimeValidationWorkerContract.CapabilitiesKind
                            ? "WorkerRuntimeValidationUnavailable" : "WorkerPackageUnavailable");
                    cancellationToken.ThrowIfCancellationRequested();
                    string referenceDirectory = Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0");
                    ScriptReferenceIdentity references;
                    try { references = gpuPreparation.Prepared?.References ?? ScriptReferenceIdentity.Read(referenceDirectory); }
                    catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException)
                    { throw new WorkerProtocolException("包 Worker 的实际脚本参考集不可用。", "WorkerPackageUnavailable"); }
                    PackageRenderWorkerCapabilities capabilities = new(StaticProjectSnapshotCodec.EngineIdentity,
                        PackageProjectSnapshotCodec.Profile, ProjectEffectsJson.PackageProfile.PackageVersion,
                        ProjectEffectsJson.PackageProfile.SdkVersion, ProjectEffectsJson.PackageProfile.ShaderProfile,
                        references.Identity, references.Count,
                        ValidationProfiles: [PackageRenderWorkerContract.ValidationProfile],
                        SourceProfiles: [PackageProjectSnapshotCodec.Profile, PackagePresetProjectSnapshotCodec.Profile],
                        RuntimeInputProfile: request.Kind == ProjectRuntimeInputWorkerContract.CapabilitiesKind ? ProjectRuntimeInputWorkerContract.Profile : null,
                        SupportedPackageProfiles: WorkerPackageProfiles.Current);
                    byte[] capabilityPayload = request.Kind == RuntimeValidationWorkerContract.CapabilitiesKind
                        ? RuntimeValidationWorkerContract.EncodeCapabilities(new(RuntimeValidationWorkerContract.Profile,
                            RuntimeValidationWorkerContract.MaximumInputBytes, WorkerValidationContract.MaximumReportBytes, capabilities))
                        : PackageRenderWorkerContract.EncodeCapabilities(capabilities);
                    string resultKind = request.Kind == ProjectRuntimeInputWorkerContract.CapabilitiesKind
                        ? ProjectRuntimeInputWorkerContract.CapabilitiesResultKind
                        : request.Kind == RuntimeValidationWorkerContract.CapabilitiesKind
                        ? RuntimeValidationWorkerContract.CapabilitiesResultKind
                        : request.Kind == PackageRenderWorkerContract.ValidationCapabilitiesKind
                        ? PackageRenderWorkerContract.ValidationCapabilitiesResultKind
                        : PackageRenderWorkerContract.CapabilitiesResultKind;
                    await FinishAsync(new(resultKind, request.RequestId,
                        request.InputSha256, capabilityPayload, outputSha256: WorkerProtocol.ComputeSha256(capabilityPayload))).ConfigureAwait(false);
                    return;
                }
                await FinishAsync(await ExecuteRenderSessionAsync(request, cancellationToken, progress).ConfigureAwait(false)).ConfigureAwait(false);
                progress?.Mark("replied");
            }
            catch (OperationCanceledException)
            {
                string kind = request.Kind switch
                {
                    ProjectRuntimeInputWorkerContract.CapabilitiesKind => ProjectRuntimeInputWorkerContract.CapabilitiesResultKind,
                    RuntimeValidationWorkerContract.CapabilitiesKind => RuntimeValidationWorkerContract.CapabilitiesResultKind,
                    PackageRenderWorkerContract.CapabilitiesKind => PackageRenderWorkerContract.CapabilitiesResultKind,
                    PackageRenderWorkerContract.ValidationCapabilitiesKind => PackageRenderWorkerContract.ValidationCapabilitiesResultKind,
                    PackageRenderWorkerContract.RenderKind => PackageRenderWorkerContract.FrameResultKind,
                    GpuStreamWorkerContract.OpenKind => GpuStreamWorkerContract.OpenResultKind,
                    GpuStreamWorkerContract.UpdateInputKind => GpuStreamWorkerContract.UpdateInputResultKind,
                    GpuStreamWorkerContract.CloseKind => GpuStreamWorkerContract.CloseResultKind,
                    GpuStreamWorkerContract.ReadKind => GpuStreamWorkerContract.ReadResultKind,
                    _ => PackageRenderWorkerContract.SessionResultKind,
                };
                await FinishAsync(new(kind, request.RequestId, request.InputSha256, cancelled: true,
                    sessionId: request.SessionId, sourceSha256: request.SourceSha256, frameSequence: request.FrameSequence)).ConfigureAwait(false);
                progress?.Mark("cancelled");
            }
            catch (Exception failure)
            {
                Exception primary = failure;
                WorkerDiagnosticsSnapshotDto? diagnostics = null;
                try
                {
                    diagnostics = failure is WorkerProtocolException protocol ? protocol.Diagnostics
                        : failure is EffectFailureException effect && GraphOutputFailure.Snapshot(effect) is { } actual
                            ? StaticRenderSession.EncodeDiagnostics(actual) : null;
                }
                catch (WorkerProtocolException budget) { primary = budget; }
                string code = primary switch
                { WorkerProtocolException value => value.Code, SnapshotContractException value => value.Code,
                    EffectFailureException value => value.Code, PreparedFrameException value => value.Code,
                    ImageBackgroundDecodeException value => value.Code, GpuPreviewException value => value.Code,
                    ProjectEffectCompilationException => "WorkerPackageCompilationFailed", _ => "WorkerPackageRuntimeFailed" };
                await FinishAsync(new("error", request.RequestId, request.InputSha256, error: "包 Worker Runtime 会话失败。", errorCode: code,
                    diagnostics: diagnostics, sessionId: request.SessionId, sourceSha256: request.SourceSha256, frameSequence: request.FrameSequence,
                    packageDiagnostics: primary is WorkerProtocolException package ? package.PackageDiagnostics : null)).ConfigureAwait(false);
                progress?.Mark("rejected");
            }
        }

        async Task RunPackageResourceAsync(WorkerMessage request, CancellationToken cancellationToken)
        {
            try
            {
                if (request.Kind == PackageResourceWorkerContract.CapabilitiesKind)
                {
                    byte[] payload = PackageResourceWorkerContract.EncodeCapabilities(PackageResourceTask.Capabilities());
                    await FinishAsync(new(PackageResourceWorkerContract.CapabilitiesResultKind, request.RequestId,
                        request.InputSha256, payload, outputSha256: WorkerProtocol.ComputeSha256(payload))).ConfigureAwait(false);
                    return;
                }
                PackageResourceWorkerGrant grant = PackageResourceWorkerContract.DecodeGrant(request.Payload);
                PackageResourceInspection result = PackageResourceTask.Validate(grant, cancellationToken);
                byte[] response = PackageResourceWorkerContract.EncodeInspection(result);
                await FinishAsync(new(PackageResourceWorkerContract.ValidateResultKind, request.RequestId,
                    request.InputSha256, response, outputSha256: WorkerProtocol.ComputeSha256(response))).ConfigureAwait(false);
            }
            catch (OperationCanceledException)
            { await FinishAsync(new(PackageResourceWorkerContract.ValidateResultKind, request.RequestId, request.InputSha256, cancelled: true)).ConfigureAwait(false); }
            catch (Exception error)
            {
                string code = error is WorkerProtocolException protocol ? protocol.Code : "WorkerResourceValidationFailed";
                await FinishAsync(new("error", request.RequestId, request.InputSha256,
                    error: "包资源检查失败。", errorCode: code)).ConfigureAwait(false);
            }
        }

        async Task<WorkerMessage> ExecuteRenderSessionAsync(WorkerMessage request, CancellationToken token,
            PreviewUpdateProgress? progress = null)
        {
            await renderSessionGate.WaitAsync(token).ConfigureAwait(false);
            try
            {
                bool package = request.Kind is ProjectRuntimeInputWorkerContract.OpenKind or PackageRenderWorkerContract.OpenKind or PackageRenderWorkerContract.RenderKind or PackageRenderWorkerContract.CloseKind
                    or GpuStreamWorkerContract.OpenKind or GpuStreamWorkerContract.UpdateInputKind or GpuStreamWorkerContract.CloseKind or GpuStreamWorkerContract.ReadKind;
                bool opening = request.Kind is ProjectRuntimeInputWorkerContract.OpenKind or PackageRenderWorkerContract.OpenKind or StaticRenderWorkerContract.OpenKind;
                bool closing = request.Kind is PackageRenderWorkerContract.CloseKind or StaticRenderWorkerContract.CloseKind;
                string owner = package ? "package" : "static";
                if (opening && renderSessionOwner is not null)
                    throw new WorkerProtocolException("Worker 已持有固定渲染会话。", "WorkerSessionAlreadyOpen");
                if (!opening && renderSessionOwner != owner)
                    throw new WorkerProtocolException("请求不属于本进程固定渲染会话。", "WorkerSessionConflict");
                WorkerMessage result = package
                    ? await packageSession.ExecuteAsync(request, token, progress).ConfigureAwait(false)
                    : await staticSession.ExecuteAsync(request, token).ConfigureAwait(false);
                if (opening) renderSessionOwner = owner;
                if (closing) renderSessionOwner = null;
                return result;
            }
            finally { renderSessionGate.Release(); }
        }

        void ReleaseActive(string requestId)
        {
            lock (active)
            {
                if (active.TryRemove(requestId, out CancellationTokenSource? removed))
                    removed.Dispose();
            }
        }

        Task FinishAsync(WorkerMessage response)
        {
            // Release the active slot before flushing the terminal reply so fast sequential callers never hit WorkerBusy.
            ReleaseActive(response.RequestId);
            return ReplyAsync(response);
        }

        async Task ReplyAsync(WorkerMessage response)
        {
            await outputGate.WaitAsync().ConfigureAwait(false);
            try { await WorkerProtocol.WriteAsync(Console.OpenStandardOutput(), response).ConfigureAwait(false); }
            finally { outputGate.Release(); }
        }
    }
}
