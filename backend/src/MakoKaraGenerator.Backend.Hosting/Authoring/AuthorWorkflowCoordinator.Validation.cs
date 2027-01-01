using System.Globalization;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Runtime.Hosting.Authoring;

namespace MakoKaraGenerator.Backend.Hosting;

internal sealed partial class AuthorWorkflowCoordinator
{
    internal const string AuthorValidationProfile = "author-script-sample-v1";
    internal Task<BackendOperationResult<JobResponse>> StartAuthorValidationAsync(string clientId, string draftId,
        AuthorValidationJobRequest request, Func<Task<BackendErrorResponse?>>? beforeRegistration, CancellationToken cancellationToken) =>
        RunAuthorMutationAsync(clientId, draftId, request.Metadata, "POST /api/v1/drafts/validation-jobs",
            request with { Metadata = null }, document => StartAuthorValidationCoreAsync(clientId, document, request,
                beforeRegistration, cancellationToken), cancellationToken);

    private async Task<BackendOperationResult<JobResponse>> StartAuthorValidationCoreAsync(string clientId, AuthorDraftDocument document,
        AuthorValidationJobRequest request, Func<Task<BackendErrorResponse?>>? beforeRegistration, CancellationToken cancellationToken)
    {
        if (request.RenderBackend is not (null or "cpu" or "gpu"))
            return BackendOperationResult<JobResponse>.Rejected(ProjectSessionRegistry.InvalidRenderBackend());
        var services = jobs.ValidationServices();
        if (services.Executor is null)
            return AuthorReject<JobResponse>(BackendErrorCode.TaskUnavailable, "作者验证Worker未部署固定Runtime验证能力。", "worker");
        var selection = await jobs.SelectBackend(services.Executor, request.RenderBackend, cancellationToken).ConfigureAwait(false);
        if (!selection.Accepted) return BackendOperationResult<JobResponse>.Rejected(selection.Error!);
        if (selection.Response!.Executor is not IBackendRuntimeValidationExecutor { RuntimeValidationAvailable: true } runtimeExecutor)
            return AuthorReject<JobResponse>(BackendErrorCode.TaskUnavailable, "作者验证Worker未部署固定Runtime验证能力。", "worker");
        request = request with { RenderBackend = selection.Response.RenderBackend };
        if (services.Reports is null || services.Scheduler is null)
            return AuthorReject<JobResponse>(BackendErrorCode.TaskUnavailable, "正式验证任务尚未配置。", "validation");
        if (!string.Equals(document.DraftRevision, request.ExpectedDraftRevision, StringComparison.Ordinal))
            return AuthorReject<JobResponse>(BackendErrorCode.RevisionConflict, "作者草稿修订已经改变，请重新读取草稿。", "expectedDraftRevision");
        if (request.SampleId is not (TemplatePreviewLimits.SingleLineSampleId or TemplatePreviewLimits.MultiLineSampleId))
            return AuthorReject<JobResponse>(BackendErrorCode.InvalidRequest, "作者验证样本版本不受支持。", "sampleId");
        try
        {
            AuthorDraftConfigurationDocument saved = document.Configuration ?? DefaultConfiguration(document);
            EffectPackageContents package = await LoadPackageAsync(document.DraftId, saved.SourceRevision,
                _authorStop.Token).ConfigureAwait(false);
            ScriptConfiguration configuration = BuildConfiguration(package, saved);
            if (request.RenderBackend != "gpu")
                return AuthorReject<JobResponse>(BackendErrorCode.CommandNotSupported,
                    "SDK v2 效果仅支持 Vulkan；请显式选择 GPU 后端后再验证。", "renderBackend", "PackageBackendUnsupported");
            TemplateMaterialSlot slot = ParseMaterialSlot(request.MaterialSlot, configuration);
            bool multiLine = request.SampleId == TemplatePreviewLimits.MultiLineSampleId;
            TemplateSampleTarget[] targets = ScriptSampleBuilder.Targets(configuration, slot,
                request.SampleId == TemplatePreviewLimits.MultiLineSampleId);
            TemplateSampleTarget? target = targets.FirstOrDefault(item => item.Key == request.TargetKey);
            if (target is null) return AuthorReject<JobResponse>(BackendErrorCode.InvalidRequest, "作者验证目标不属于固定样本。", "targetKey");
            AuthorValidationJobInputDto authorInput = new(document.DraftId, document.DraftRevision,
                saved.SourceRevision, request.SampleId, target.Key, request.MaterialSlot, request.RenderBackend);
            BackendTaskScheduler.Reservation? reservation = services.Scheduler.TryReserve(clientId, "author-draft:" + document.DraftId);
            if (reservation is null) return AuthorReject<JobResponse>(BackendErrorCode.RequestQuotaExceeded, "验证任务排队配额已满。", "draftId");
            AuthorValidationWork? work = null;
            try
            {
                work = await AuthorValidationWork.PrepareAsync(runtimeExecutor, new(configuration, target, slot, multiLine),
                    createSampleInput, reservation, _authorStop.Token).ConfigureAwait(false);
                ProjectSnapshot sampleSnapshot = work.Input.Snapshot;
                jobs.ValidatePlan(sampleSnapshot, ScriptSampleValidator.FramesPerOutput);
                if (work.Input.SourceBytes.Length > RuntimeValidationWorkerContract.MaximumInputBytes)
                    return AuthorReject<JobResponse>(BackendErrorCode.ResourceTooLarge, "作者固定输入超过正式验证封包预算。", "source");
                BackendJobInputDto input = new("authorDraft", document.DraftId, saved.SourceRevision, AuthorValidationProfile,
                    WorkerProtocol.ComputeSha256(work.Input.SourceBytes.Span), ScriptSampleValidator.FramesPerOutput,
                    sampleSnapshot.Composition.CanvasWidth, sampleSnapshot.Composition.CanvasHeight,
                    sampleSnapshot.Composition.FrameRate.Numerator, sampleSnapshot.Composition.FrameRate.Denominator,
                    sampleSnapshot.Composition.OutputDurationUs!.Value.ToString(CultureInfo.InvariantCulture), RenderBackend: request.RenderBackend);
                jobs.PruneReports();
                // A user may pause or revoke the grant during device checks or workshop media preparation.
                if (beforeRegistration is not null && await beforeRegistration().ConfigureAwait(false) is { } blocked)
                    return BackendOperationResult<JobResponse>.Rejected(blocked);
                AuthorValidationWork captured = work;
                BackendOperationResult<JobResponse> accepted = StartTrackedJob(clientId,
                    job => RunAuthorValidationAsync(captured, job, services.Reports), input: input, validation: authorInput);
                if (accepted.Accepted) { reservation = null; work = null; }
                return accepted;
            }
            finally { if (work is not null) await work.DisposeAsync().ConfigureAwait(false); reservation?.Dispose(); }
        }
        catch (DirectoryNotFoundException) { return AuthorReject<JobResponse>(BackendErrorCode.ResourceNotFound, "作者配置固定源码不存在。", "sourceRevision"); }
        catch (EffectPackageException error) { return AuthorReject<JobResponse>(BackendErrorCode.CommandRejected, error.Message, error.Path, error.Code); }
        catch (TemplateSampleException error) { return AuthorReject<JobResponse>(BackendErrorCode.InvalidRequest, "作者试样选区不受支持。", "targetKey", error.Code); }
        catch (ArgumentException error) { return AuthorReject<JobResponse>(BackendErrorCode.InvalidRequest, error.Message, "configuration", "AuthorConfigurationInvalid"); }
        catch (WorkerProtocolException error) { return AuthorReject<JobResponse>(BackendErrorCode.InvalidRequest, error.Message, "sampleId", error.Code); }
        catch (AuthorSamplePreparationException error) { return BackendOperationResult<JobResponse>.Rejected(error.Error); }
    }

    private static TemplateMaterialSlot ParseMaterialSlot(string? value, ScriptConfiguration configuration)
    {
        if (configuration.Kind != ScriptConfigurationKind.Material)
        {
            if (value is not null) throw new ArgumentException("效果配置不得提供材质槽位。", nameof(value));
            return TemplateMaterialSlot.UnsungFill;
        }
        return TemplateMaterialSlots.TryParse(value, out var slot)
            ? slot
            : throw new ArgumentException("材质配置必须提供合法材质槽位。", nameof(value));
    }

    private async Task RunAuthorValidationAsync(AuthorValidationWork work, BackendJob job, BackendValidationReportStore reports)
    {
        try
        {
            await work.Reservation!.WaitAsync(job.Cancellation).ConfigureAwait(false);
            lock (jobs.Gate)
            {
                job.Cancellation.ThrowIfCancellationRequested();
                job.SetState("running", true);
                job.ReportProgress(new("validating", 0, ScriptSampleValidator.TotalFrames));
            }
            ValidationReportDto report = await work.ValidateAsync(new ProjectSessionRegistry.InlineValidationProgress(job), job.Cancellation).ConfigureAwait(false);
            string? backend = job.Read().Input?.RenderBackend;
            if (report.RenderBackend is not null && report.RenderBackend != backend)
                throw new ValidationTaskException("ValidationReportInvalid", "作者验证报告渲染后端与固定任务不一致。");
            report = report with { RenderBackend = backend };
            byte[] bytes = reports.Encode(report, ScriptSampleValidator.FramesPerOutput);
            job.Cancellation.ThrowIfCancellationRequested();
            lock (jobs.Gate)
            {
                if (!job.EnterCommitting()) throw new OperationCanceledException(job.Cancellation);
                BackendJobReportReferenceDto reference = reports.Publish(job.Id, bytes);
                job.Finish(null, report.Succeeded ? null : new(BackendErrorCode.ValidationFailed, "作者固定试样正式验证未通过。"),
                    validationResult: new(report.Succeeded, report.OpaqueFrames, report.TransparentFrames, reference),
                    failureCode: report.Succeeded ? null : "ValidationFailed");
            }
        }
        finally { await work.DisposeAsync().ConfigureAwait(false); }
    }

    private sealed class AuthorValidationWork : IAsyncDisposable
    {
        private AuthorValidationWork(IBackendRuntimeValidationExecutor executor, BackendPreparedProjectRuntimeInput input,
            BackendTaskScheduler.Reservation reservation)
        { Executor = executor; Input = input; Reservation = reservation; }
        internal BackendPreparedProjectRuntimeInput Input { get; }
        private IBackendRuntimeValidationExecutor Executor { get; }
        internal BackendTaskScheduler.Reservation? Reservation;
        internal Task<ValidationReportDto> ValidateAsync(IProgress<BackendJobProgressDto> progress, CancellationToken token) =>
            Executor.ExecuteRuntimeAsync(Input.SourceBytes, ScriptSampleValidator.FramesPerOutput, progress, token);
        internal static async Task<AuthorValidationWork> PrepareAsync(IBackendRuntimeValidationExecutor executor,
            ScriptSampleRequest request, Func<ProjectSnapshot, string, BackendProjectRuntimeInputLease> createSampleInput,
            BackendTaskScheduler.Reservation reservation,
            CancellationToken token)
        {
            // 正式验证与导出一样是最终消费者：等背景分析完成，透明半程由 Worker 另建透明无媒体输入。
            BackendPreparedProjectRuntimeInput input = await AuthorSampleRuntimeInput.PrepareAsync(request, createSampleInput,
                transparentOutput: false, waitForCompletion: true, token).ConfigureAwait(false);
            return new(executor, input, reservation);
        }
        public async ValueTask DisposeAsync()
        {
            try { Input.Dispose(); }
            finally { Interlocked.Exchange(ref Reservation, null)?.Dispose(); }
        }
    }
}
