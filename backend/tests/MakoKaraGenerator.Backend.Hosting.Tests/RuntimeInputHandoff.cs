using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

internal static class RuntimeInputHandoff
{
    internal static async Task CancelAfterPreparationAsync(ProjectSessionRegistry registry,
        Func<Task<JobResponse>> start, Func<string, Task<JobResponse>> terminal, string? managedPath = null)
    {
        var ready = new TaskCompletionSource<BackendPreparedProjectRuntimeInput>(TaskCreationOptions.RunContinuationsAsynchronously);
        var resume = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        registry.RuntimeInputPreparedForTests = input =>
        {
            ready.SetResult(input);
            return resume.Task.WaitAsync(TimeSpan.FromSeconds(10));
        };
        JobResponse job = await start();
        using var input = await ready.Task.WaitAsync(TimeSpan.FromSeconds(5));
        string path = input.Grant!.FilePath;
        try
        {
            Assert.True(File.Exists(path));
            Assert.True(registry.CancelJob("client", job.JobId).Accepted);
        }
        finally { resume.TrySetResult(); }
        Assert.Equal("cancelled", (await terminal(job.JobId)).State);
        if (managedPath is null) Assert.False(Directory.Exists(Path.GetDirectoryName(path)));
        else
        {
            Assert.Equal(managedPath, path);
            Assert.True(File.Exists(path));
        }
        Assert.Throws<ObjectDisposedException>(() => input.AcquireReference());
    }
}
