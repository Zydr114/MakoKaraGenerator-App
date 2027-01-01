using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed partial class BackendExportJobTests
{
    [Theory]
    [InlineData("edit", BackendErrorCode.RevisionConflict)]
    [InlineData("revoke", BackendErrorCode.UnauthorizedClient)]
    [InlineData("cancel", null)]
    public async Task McpReview验证期间修改撤权或取消都不会重新选取新修订(string action, BackendErrorCode? expected)
    {
        using TemporaryDirectory directory = new();
        await using var registry = McpReviewTests.Create(directory, "one", out var resources);
        ReviewValidation validator = new();
        Executor exporter = new();
        registry.ConfigureValidationTasks(validator);
        registry.ConfigureExportTasks(exporter, new(true, true, false));
        string id = await McpReviewTests.CreateProject(directory, registry, resources);
        bool allowed = true;
        using CancellationTokenSource stop = new();
        var operation = registry.RenderMcpReviewAsync("owner", id, "0", canPublish: () => allowed, cancellationToken: stop.Token);
        await validator.Started.Task.WaitAsync(TimeSpan.FromSeconds(8));
        if (action == "cancel")
        {
            await stop.CancelAsync();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => operation.WaitAsync(TimeSpan.FromSeconds(8)));
            await validator.Drained.Task.WaitAsync(TimeSpan.FromSeconds(8));
        }
        else
        {
            if (action == "edit") await EditReviewProject(registry, id);
            if (action == "revoke") allowed = false;
            validator.Release.SetResult();
            var result = await operation.WaitAsync(TimeSpan.FromSeconds(8));
            Assert.Equal(expected, result.Error!.Code);
        }
        Assert.Equal(0, exporter.Calls);
        Assert.False(Directory.Exists(Path.Combine(registry.McpCollaborationRoot, "artifacts")));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task McpReview导出期间编辑仍固定送审修订且配额不足不发布(bool full)
    {
        using TemporaryDirectory directory = new();
        await using var registry = McpReviewTests.Create(directory, "one", out var resources);
        ReviewValidation validator = new();
        validator.Release.SetResult();
        Executor exporter = new() { SourceAudioDuration = "1000000" };
        registry.ConfigureValidationTasks(validator);
        registry.ConfigureExportTasks(exporter, new(true, true, false),
            full ? new() { MaxArtifactStorageBytes = 8192, MaxReportBytes = 4096 } : null);
        string id = await McpReviewTests.CreateProject(directory, registry, resources);
        string? baseline = await registry.McpProjectFingerprintAsync("owner", id, "0");
        var operation = registry.RenderMcpReviewAsync("owner", id, "0");
        var call = await exporter.Next();
        Assert.Equal("opaqueMp4", call.Input.Format);
        await EditReviewProject(registry, id);
        call.Release.SetResult();
        var result = await operation.WaitAsync(TimeSpan.FromSeconds(8));
        string root = Path.Combine(registry.McpCollaborationRoot, "artifacts");
        if (full)
        {
            Assert.Equal(BackendErrorCode.ResourceQuotaExceeded, result.Error!.Code);
            Assert.Empty(Directory.GetDirectories(root));
            return;
        }
        Assert.True(result.Accepted, result.Error?.Message);
        Assert.Equal("0", result.Response!.ProjectRevision);
        Assert.Equal(baseline, result.Response.SourceSha256);
        Assert.NotEqual(baseline, await registry.McpProjectFingerprintAsync("owner", id, "1"));
        string video = Path.Combine(root, result.Response.ArtifactId, "video");
        await File.WriteAllBytesAsync(video, new byte[result.Response.SizeBytes]);
        Assert.Equal(BackendErrorCode.ExportArtifactExpired, (await registry.AcquireMcpReviewReadAsync(result.Response)).Error!.Code);
    }

    private static async Task EditReviewProject(ProjectSessionRegistry registry, string id)
    {
        var line = Assert.Single((await registry.ReadLyricsAsync("owner", id, "primary"))!.Lines);
        var edit = await registry.ExecuteCommandAsync("owner", id,
            new("0", new("lyrics.setTimeRange", new("primary", line.Id, line.Tokens[0].Id), "100000", "900000"),
                Guid.NewGuid().ToString("N"), registry.HostInstanceId, DateTimeOffset.UtcNow.AddMinutes(1)));
        Assert.True(edit.Accepted, edit.Error?.Message);
    }

    private sealed class ReviewValidation : IBackendValidationExecutor
    {
        internal TaskCompletionSource Started { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal TaskCompletionSource Drained { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task<ValidationReportDto> ExecuteAsync(ProjectSnapshot snapshot, int framesPerOutput,
            IProgress<BackendJobProgressDto>? progress = null, CancellationToken cancellationToken = default)
        {
            Started.SetResult();
            try
            {
                await Release.Task.WaitAsync(cancellationToken);
                return new(true, framesPerOutput, framesPerOutput, [], []);
            }
            finally { Drained.TrySetResult(); }
        }
    }
}
