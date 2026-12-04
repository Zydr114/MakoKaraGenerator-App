using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Hosting;

internal delegate BackendOperationResult<JobResponse> RegisterAuthorJob(string clientId, Func<BackendJob, Task> run,
    BackendJobInputDto? input, AuthorCompilationJobInputDto? compilation, AuthorValidationJobInputDto? validation);

internal sealed record AuthorJobServices(
    object Gate,
    Func<BackendTaskScheduler> CompilationScheduler,
    Func<(IBackendValidationExecutor? Executor, BackendValidationReportStore? Reports, BackendTaskScheduler? Scheduler)> ValidationServices,
    Func<IBackendValidationExecutor, string?, CancellationToken, Task<BackendOperationResult<ProjectSessionRegistry.TaskRenderSelection<IBackendValidationExecutor>>>> SelectBackend,
    Action<ProjectSnapshot, int> ValidatePlan,
    Action PruneReports,
    RegisterAuthorJob Register,
    Func<string, string, bool, JobResponse?> ReadJob,
    Func<IEnumerable<JobResponse>> RetainedJobs);

internal sealed partial class AuthorWorkflowCoordinator
{
    private BackendOperationResult<JobResponse> StartTrackedJob(string clientId, Func<BackendJob, Task> run,
        BackendJobInputDto? input = null, AuthorCompilationJobInputDto? compilation = null, AuthorValidationJobInputDto? validation = null)
    {
        if (!BeginOperation()) return Closing<JobResponse>();
        bool registered = false;
        try
        {
            var result = jobs.Register(clientId, async job =>
            {
                try { await run(job).ConfigureAwait(false); }
                finally { EndOperation(); }
            }, input, compilation, validation);
            registered = result.Accepted;
            return result;
        }
        finally { if (!registered) EndOperation(); }
    }
}
