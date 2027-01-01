using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class McpReviewTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 送审无需验证或导出任务且重启后仍能准备同一输入(bool explicitDuration)
    {
        using TemporaryDirectory directory = new();
        await using var registry = Create(directory, "one", out var resources);
        string id = await CreateProject(directory, registry, resources, explicitDuration);
        string? fingerprint = await registry.McpProjectFingerprintAsync("owner", id, "0");
        Assert.NotNull(fingerprint);
        Assert.Null(await registry.McpProjectFingerprintAsync("other", id, "0"));
        var result = await registry.CaptureMcpReviewAsync("owner", id, "0", "cpu");
        Assert.True(result.Accepted, result.Error?.ToString());
        var preview = result.Response!;
        Assert.True(preview.HasAudio);
        Assert.Equal(fingerprint, preview.SourceSha256);
        Assert.Equal(30, preview.FrameCount);
        Assert.Equal("1000000", preview.DurationUs);
        Assert.Equal(320, preview.Width);
        Assert.Equal(180, preview.Height);
        string stored = Path.Combine(registry.McpCollaborationRoot, "artifacts", preview.ArtifactId);
        Assert.False(File.Exists(Path.Combine(stored, "video")));
        Assert.False(File.Exists(Path.Combine(stored, "export.json")));
        var line = Assert.Single((await registry.ReadLyricsAsync("owner", id, "primary"))!.Lines);
        var edit = await registry.ExecuteCommandAsync("owner", id,
            new("0", new("lyrics.setTimeRange", new("primary", line.Id, line.Tokens[0].Id), "100000", "900000"),
                Guid.NewGuid().ToString("N"), registry.HostInstanceId, DateTimeOffset.UtcNow.AddMinutes(1)));
        Assert.True(edit.Accepted, edit.Error?.Message);
        Assert.NotEqual(fingerprint, await registry.McpProjectFingerprintAsync("owner", id, "1"));
        await registry.ShutdownAsync();
        Directory.Delete(directory.FilePath("one"), true);

        await using var next = Create(directory, "two", out _);
        Assert.False((await next.OpenMcpReviewInputAsync(preview with { Width = 32 })).Accepted);
        Assert.False((await next.OpenMcpReviewInputAsync(preview with { ArtifactId = "../state" })).Accepted);
        var opened = await next.OpenMcpReviewInputAsync(preview);
        Assert.True(opened.Accepted, opened.Error?.Message);
        var input = opened.Response!;
        using (input.Lease)
        {
            Assert.Equal("cpu", input.RenderBackend);
            Assert.Equal(0, input.Snapshot.Lyrics.Branches[0].Lines[0].Time!.Value.StartUs);
            Assert.StartsWith(stored, input.Snapshot.AudioPath!, StringComparison.Ordinal);
            var prepared = await input.Lease.PrepareAsync();
            Assert.True(prepared.Accepted, prepared.Error?.Message);
            prepared.Response!.Dispose();
        }
        await File.WriteAllBytesAsync(input.Snapshot.AudioPath!, [0]);
        Assert.Equal(BackendErrorCode.ResourceNotFound, (await next.OpenMcpReviewInputAsync(preview)).Error!.Code);
        next.DiscardUnpublishedMcpReview(preview);
        Assert.False(Directory.Exists(stored));
    }

    [Fact]
    public async Task 旧版成片清单仍能读取且核对媒体摘要()
    {
        using TemporaryDirectory directory = new();
        await using var registry = Create(directory, "one", out _);
        byte[] bytes = [1, 2, 3, 4];
        McpReviewArtifact film = new("film-" + Guid.NewGuid().ToString("N"), "0", "opaqueWebmVp9", "video/webm",
            320, 180, 30, 1, 30, 1_000_000, bytes.Length, Convert.ToHexStringLower(SHA256.HashData(bytes)),
            true, new string('f', 64), "validation", "export");
        string stored = Path.Combine(registry.McpCollaborationRoot, "artifacts", film.ArtifactId);
        Directory.CreateDirectory(stored);
        await File.WriteAllBytesAsync(Path.Combine(stored, "video"), bytes);
        await File.WriteAllBytesAsync(Path.Combine(stored, "review.json"), JsonSerializer.SerializeToUtf8Bytes(new
        {
            Version = 1, Artifact = film,
            Input = new BackendJobInputDto("project", "id", "0", "profile", film.SourceSha256, 30, 320, 180),
            Options = new BackendExportInputDto(film.Format, true, null),
        }));
        Assert.False((await registry.AcquireMcpReviewReadAsync(film with { Width = 32 })).Accepted);
        Assert.False((await registry.AcquireMcpReviewReadAsync(film with { ArtifactId = "../state" })).Accepted);
        using (var lease = (await registry.AcquireMcpReviewReadAsync(film)).Response!)
        {
            Assert.True(await lease.VerifyHashAsync());
            Assert.False(registry.DeleteMcpReviewArtifact(film));
        }
        Assert.True(registry.DeleteMcpReviewArtifact(film));
        Assert.Equal(BackendErrorCode.ExportArtifactExpired, (await registry.AcquireMcpReviewReadAsync(film)).Error!.Code);
    }

    [Fact]
    public async Task 拒绝非所有者过期修订撤权与取消且不发布部分副本()
    {
        using TemporaryDirectory directory = new();
        await using var registry = Create(directory, "one", out var resources);
        string id = await CreateProject(directory, registry, resources);
        Assert.Equal(BackendErrorCode.SessionNotFound, (await registry.CaptureMcpReviewAsync("other", id, "0")).Error!.Code);
        Assert.Equal(BackendErrorCode.RevisionConflict, (await registry.CaptureMcpReviewAsync("owner", id, "1")).Error!.Code);
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            registry.CaptureMcpReviewAsync("owner", id, "0", cancellationToken: new CancellationToken(true)));
        int checks = 0;
        var result = await registry.CaptureMcpReviewAsync("owner", id, "0", canPublish: () => ++checks == 1);
        Assert.Equal(BackendErrorCode.UnauthorizedClient, result.Error!.Code);
        Assert.Empty(Directory.EnumerateFileSystemEntries(Path.Combine(registry.McpCollaborationRoot, "artifacts")));
    }

    [Fact]
    public async Task 存储配额不足不发布审片或留下临时副本()
    {
        using TemporaryDirectory directory = new();
        await using var registry = Create(directory, "one", out var resources, quota: 8192);
        string id = await CreateProject(directory, registry, resources);
        var result = await registry.CaptureMcpReviewAsync("owner", id, "0");
        Assert.Equal(BackendErrorCode.ResourceQuotaExceeded, result.Error!.Code);
        Assert.Empty(Directory.EnumerateFileSystemEntries(Path.Combine(registry.McpCollaborationRoot, "artifacts")));
    }

    internal static ProjectSessionRegistry Create(TemporaryDirectory directory, string host, out ResourceStore resources, long quota = 8L * 1024 * 1024 * 1024)
    {
        resources = new(new() { ResourceRoot = directory.FilePath(host) });
        WaveformPeakBuilder peaks = new();
        peaks.Append(new float[8000]);
        LoadedWaveform waveform = new(new(1_000_000, 8000, 1, "pcm", "wav"), peaks.Build(8000));
        ProjectSessionRegistry registry = new(host, resources, new((_, _) => Task.FromResult<LoadedWaveform?>(waveform)));
        registry.ConfigurePersistence(new() { StateRoot = directory.FilePath("state"), MaxPinnedClosureBytes = quota });
        return registry;
    }

    internal static async Task<string> CreateProject(TemporaryDirectory directory, ProjectSessionRegistry registry, ResourceStore resources, bool explicitDuration = true)
    {
        string audio = directory.FilePath("song.wav");
        WavWriter.Write(audio, new float[8000], 8000);
        await using var file = File.OpenRead(audio);
        var wav = await resources.UploadAsync("owner", "song.wav", "audio/wav", file);
        using var timing = new MemoryStream("[00:00.00]<00:00.00>test<00:01.00>\n"u8.ToArray());
        var lyrics = await resources.UploadAsync("owner", "test.lrc", "text/plain", timing);
        var created = await registry.CreateAsync("owner", new("review", wav.AssetId, lyrics.AssetId, new(320, 180, OutputDurationUs: explicitDuration ? 1_000_000 : null), ImporterId: "lrc.enhanced"));
        Assert.True(created.Accepted);
        return created.Session!.ProjectSessionId;
    }
}
