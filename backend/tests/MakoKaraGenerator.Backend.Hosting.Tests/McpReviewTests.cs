using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class McpReviewTests
{
    [Fact]
    public async Task 真实审片含音轨且重启后可独立读取并核对来源()
    {
        using TemporaryDirectory directory = new();
        var options = new WorkerProcessOptions("dotnet", [WorkerBinaryLocator.LocateBackendWorkerDll()]);
        using BackendRenderBackendConfiguration devices = new(options, "cpu");
        var exporter = new WorkerBackendExportExecutor(options, TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);
        await using var registry = Create(directory, "one", out var resources);
        registry.ConfigureRenderBackends(devices);
        registry.ConfigureValidationTasks(new WorkerBackendValidationExecutor(options));
        registry.ConfigureExportTasks(exporter, await exporter.ProbeAsync());
        string id = await CreateProject(directory, registry, resources);
        string? fingerprint = await registry.McpProjectFingerprintAsync("owner", id, "0");
        Assert.NotNull(fingerprint);
        Assert.Null(await registry.McpProjectFingerprintAsync("other", id, "0"));
        var steps = new List<string>();
        var result = await registry.RenderMcpReviewAsync("owner", id, "0", "cpu",
            onJob: (kind, jobId) => steps.Add(kind));
        Assert.True(result.Accepted, result.Error?.ToString());
        var film = result.Response!;
        Assert.Equal(["validation", "export"], steps);
        Assert.True(film.IncludeAudio);
        Assert.Equal(fingerprint, film.SourceSha256);
        Assert.Equal(30, film.FrameCount);
        Assert.Equal(1_000_000, film.DurationUs);
        Assert.Equal("video/webm", film.ContentType);
        Assert.Equal(320, film.Width);
        Assert.Equal(180, film.Height);
        Assert.Equal(WorkerExportContract.FullDecodeVerificationMode, registry.ReadJob("owner", film.ExportJobId).Response!.ExportInput!.VerificationMode);

        await registry.ShutdownAsync();
        Directory.Delete(directory.FilePath("one"), true);
        Directory.Delete(Path.Combine(directory.FilePath("state"), "export-artifacts"), true);
        await using var next = Create(directory, "two", out var other);
        string reopened = await CreateProject(directory, next, other);
        Assert.Equal(fingerprint, await next.McpProjectFingerprintAsync("owner", reopened, "0"));
        Assert.False((await next.AcquireMcpReviewReadAsync(film with { Width = 32 })).Accepted);
        Assert.False((await next.AcquireMcpReviewReadAsync(film with { ArtifactId = "../state" })).Accepted);
        using (var lease = (await next.AcquireMcpReviewReadAsync(film)).Response!)
        {
            Assert.True(await lease.VerifyHashAsync());
            Assert.False(next.DeleteMcpReviewArtifact(film));
        }
        var last = await next.ReadMcpReviewFrameAsync(film, film.FrameCount - 1, TestMediaToolPaths.Ffmpeg);
        Assert.True(last.Accepted, last.Error?.ToString());
        Assert.Equal("PNG"u8.ToArray(), last.Response![1..4]);
        Assert.Empty(Directory.EnumerateFiles(Path.Combine(next.McpCollaborationRoot, "frames")));
        Assert.Equal(BackendErrorCode.InvalidRequest, (await next.ReadMcpReviewFrameAsync(film, film.FrameCount, TestMediaToolPaths.Ffmpeg)).Error!.Code);
        Assert.True(next.DeleteMcpReviewArtifact(film));
        Assert.Equal(BackendErrorCode.ExportArtifactExpired, (await next.AcquireMcpReviewReadAsync(film)).Error!.Code);
    }

    [Fact]
    public async Task 拒绝非所有者过期修订撤权与取消且不发布部分成片()
    {
        using TemporaryDirectory directory = new();
        await using var registry = Create(directory, "one", out var resources);
        string id = await CreateProject(directory, registry, resources);
        Assert.Equal(BackendErrorCode.SessionNotFound, (await registry.RenderMcpReviewAsync("other", id, "0")).Error!.Code);
        Assert.Equal(BackendErrorCode.RevisionConflict, (await registry.RenderMcpReviewAsync("owner", id, "1")).Error!.Code);
        Assert.Equal(BackendErrorCode.UnauthorizedClient, (await registry.RenderMcpReviewAsync("owner", id, "0", canPublish: () => false)).Error!.Code);
        Assert.Equal(BackendErrorCode.TaskUnavailable, (await registry.RenderMcpReviewAsync("owner", id, "0")).Error!.Code);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            registry.RenderMcpReviewAsync("owner", id, "0", cancellationToken: new CancellationToken(true)));
        Assert.False(Directory.Exists(Path.Combine(registry.McpCollaborationRoot, "artifacts")));
    }

    internal static ProjectSessionRegistry Create(TemporaryDirectory directory, string host, out ResourceStore resources)
    {
        resources = new(new() { ResourceRoot = directory.FilePath(host) });
        WaveformPeakBuilder peaks = new();
        peaks.Append(new float[8000]);
        LoadedWaveform waveform = new(new(1_000_000, 8000, 1, "pcm", "wav"), peaks.Build(8000));
        ProjectSessionRegistry registry = new(host, resources, new((_, _) => Task.FromResult<LoadedWaveform?>(waveform)));
        registry.ConfigurePersistence(new() { StateRoot = directory.FilePath("state") });
        return registry;
    }

    internal static async Task<string> CreateProject(TemporaryDirectory directory, ProjectSessionRegistry registry, ResourceStore resources)
    {
        string audio = directory.FilePath("song.wav");
        WavWriter.Write(audio, new float[8000], 8000);
        await using var file = File.OpenRead(audio);
        var wav = await resources.UploadAsync("owner", "song.wav", "audio/wav", file);
        using var timing = new MemoryStream("[00:00.00]<00:00.00>test<00:01.00>\n"u8.ToArray());
        var lyrics = await resources.UploadAsync("owner", "test.lrc", "text/plain", timing);
        var created = await registry.CreateAsync("owner", new("review", wav.AssetId, lyrics.AssetId, new(320, 180, OutputDurationUs: 1_000_000), ImporterId: "lrc.enhanced"));
        Assert.True(created.Accepted);
        return created.Session!.ProjectSessionId;
    }
}
