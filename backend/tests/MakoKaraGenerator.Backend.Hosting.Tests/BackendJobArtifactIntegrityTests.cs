using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class BackendJobArtifactIntegrityTests
{
    [Fact]
    public async Task PrepareAsync_RejectsWrongSha256OrSameLengthTamperedCandidateAndReleasesBudget()
    {
        using TemporaryDirectory stateRoot = new();
        var store = new BackendJobArtifactStore(stateRoot.Path, new BackendExportOptions
        {
            MaxArtifactStorageBytes = 10 * 1024 * 1024,
            MaxMediaBytes = 4 * 1024 * 1024,
            MaxReportBytes = 256 * 1024,
        });

        string jobId = "job-" + Guid.NewGuid().ToString("N");
        byte[] validMedia = new byte[4096];
        RandomNumberGenerator.Fill(validMedia);
        string validSha = Convert.ToHexStringLower(SHA256.HashData(validMedia));
        byte[] reportBytes = Encoding.UTF8.GetBytes("{\"ok\":true}");

        // 1. 报告中 SHA-256 与实际文件不符（或报告后文件被同长度篡改）：必须拒绝且释放磁盘预算。
        using (var reservation = store.TryReserve()!)
        {
            Assert.True(store.UsedBytes > 0);
            string candidate = store.CreateCandidate(reservation, jobId, "opaqueMp4");
            byte[] tampered = (byte[])validMedia.Clone();
            tampered[128] ^= 0xFF;
            await File.WriteAllBytesAsync(candidate, tampered);

            ExportReportDto report = CreateReport("opaqueMp4", validMedia.Length, validSha);
            var ex = await Assert.ThrowsAsync<ExportTaskException>(() =>
                store.PrepareAsync(reservation, jobId, report, reportBytes, CancellationToken.None));
            Assert.Equal("ExportArtifactInvalid", ex.Code);
            Assert.Null(reservation.PreparedResult);
        }
        Assert.Equal(0, store.UsedBytes);
        Assert.False(Directory.Exists(Path.Combine(stateRoot.Path, "export-artifacts", "artifact-" + jobId[4..])));

        // 2. 多文件独立导出中仅同长度篡改其中一个文件：必须拒绝且释放磁盘预算。
        string multiJobId = "job-" + Guid.NewGuid().ToString("N");
        byte[] track1 = new byte[2048];
        byte[] track2 = new byte[2048];
        RandomNumberGenerator.Fill(track1);
        RandomNumberGenerator.Fill(track2);
        string sha1 = Convert.ToHexStringLower(SHA256.HashData(track1));
        string sha2 = Convert.ToHexStringLower(SHA256.HashData(track2));

        using (var reservation = store.TryReserve()!)
        {
            string firstCandidate = store.CreateCandidate(reservation, multiJobId, "opaqueMp4");
            string stageDir = Path.GetDirectoryName(firstCandidate)!;
            await File.WriteAllBytesAsync(Path.Combine(stageDir, "track-01.mp4"), track1);
            byte[] tamperedTrack2 = (byte[])track2.Clone();
            tamperedTrack2[0] ^= 0xAA;
            await File.WriteAllBytesAsync(Path.Combine(stageDir, "track-02.mp4"), tamperedTrack2);

            var files = new[]
            {
                new AudioExportFileDto("track-01.mp4", track1.Length, sha1),
                new AudioExportFileDto("track-02.mp4", track2.Length, sha2),
            };
            var plan = new AudioExportPlanDto(
                [new AudioMatrixTrackDto("original", 0), new AudioMatrixTrackDto("instrumental", 0)],
                [],
                [],
                1,
                2,
                2);
            var matrix = new AudioMatrixReportDto(
                "separateFiles",
                plan,
                [
                    new AudioExportTrackReportDto("original", 0, "Original", 1.0),
                    new AudioExportTrackReportDto("instrumental", 0, "Instrumental", 1.0),
                ],
                files,
                FileSet: AudioExportFileSet.Version);
            ExportReportDto report = CreateReport("opaqueMp4", track1.Length + track2.Length, sha1, matrix);
            var ex = await Assert.ThrowsAsync<ExportTaskException>(() =>
                store.PrepareAsync(reservation, multiJobId, report, reportBytes, CancellationToken.None));
            Assert.Equal("ExportArtifactInvalid", ex.Code);
        }
        Assert.Equal(0, store.UsedBytes);

        // 3. 内容完整匹配时，PrepareAsync 与 Publish 正常通过。
        string okJobId = "job-" + Guid.NewGuid().ToString("N");
        using (var reservation = store.TryReserve()!)
        {
            string candidate = store.CreateCandidate(reservation, okJobId, "opaqueMp4");
            await File.WriteAllBytesAsync(candidate, validMedia);
            ExportReportDto report = CreateReport("opaqueMp4", validMedia.Length, validSha);
            await store.PrepareAsync(reservation, okJobId, report, reportBytes, CancellationToken.None);
            ExportJobResultDto published = store.Publish(reservation);
            Assert.Equal(validSha, published.Artifact.Sha256);
        }
        Assert.Equal(validMedia.Length + reportBytes.Length, store.UsedBytes);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 清理失败不改写已发布的成片或账本写失败的未知终态(bool failTerminalWrite)
    {
        using TemporaryDirectory root = new();
        ProjectPersistenceOptions options = new() { StateRoot = root.Path };
        BackendJobLedger ledger = new("host-1", options, TimeProvider.System);
        BackendJobArtifactStore store = new(root.Path, new());
        List<string> writes = [], events = [];
        int mapped = 0;
        using BackendJob job = new("client", "export", null, DateTimeOffset.UtcNow.AddHours(1),
            response =>
            {
                writes.Add(response.State);
                if (failTerminalWrite && response.State == "succeeded") throw new IOException("ledger");
                ledger.Write(response, "client", null, null, null);
            }, TimeProvider.System, options.JobRetention, new object(), summary => events.Add(summary.State),
            failureMapper: _ => { mapped++; return new(BackendErrorCode.TaskExecutionFailed, "export"); });
        byte[] media = [1, 2, 3], reportBytes = "{}"u8.ToArray();
        job.PersistQueued();
        job.Start(async current =>
        {
            using var reservation = store.TryReserve()!;
            string path = store.CreateCandidate(reservation, current.Id, "opaqueMp4");
            await File.WriteAllBytesAsync(path, media);
            var report = CreateReport("opaqueMp4", media.Length, Convert.ToHexStringLower(SHA256.HashData(media)));
            await store.PrepareAsync(reservation, current.Id, report, reportBytes, CancellationToken.None);
            if (!current.EnterCommitting()) throw new InvalidOperationException();
            current.Finish(null, exportResult: store.Publish(reservation));
            throw new IOException("post-commit cleanup");
        });
        await job.Completion.WaitAsync(TimeSpan.FromSeconds(10));

        JobResponse response = job.Read();
        string expected = failTerminalWrite ? "unknown" : "succeeded";
        Assert.Equal(expected, response.State);
        Assert.Equal(0, mapped);
        Assert.Equal(["queued", "committing", "succeeded"], writes);
        Assert.Equal(["queued", "running", "committing", expected], events);
        Assert.NotNull(response.ExportResult);
        store.Prune([response.ExportResult.Artifact.ArtifactId]);
        Assert.Equal(reportBytes, store.ReadReport(job.Id, response.ExportResult));
        var recovered = Assert.Single(new BackendJobLedger("host-2", options, TimeProvider.System).ReadRecovered()).Job;
        Assert.Equal(expected, recovered.State);
        if (!failTerminalWrite) Assert.Equal(response.ExportResult, recovered.ExportResult);
    }

    [Fact]
    public async Task 发布前失败只记录一次且后续回调不能重开任务()
    {
        List<string> writes = [], events = [];
        using BackendJob job = new("client", "export", null, DateTimeOffset.UtcNow.AddHours(1),
            response => writes.Add(response.State), TimeProvider.System, TimeSpan.FromHours(1), new object(),
            summary => events.Add(summary.State), failureMapper: _ => new(BackendErrorCode.TaskExecutionFailed, "export"));
        job.PersistQueued();
        job.Start(_ => throw new IOException("pre-commit"));
        await job.Completion.WaitAsync(TimeSpan.FromSeconds(10));
        job.Finish(null, cancelled: true);
        job.SetState("running", true);
        Assert.False(job.EnterCommitting());
        Assert.Equal("failed", job.Read().State);
        Assert.Equal(BackendErrorCode.TaskExecutionFailed, job.Read().Error!.Code);
        Assert.Null(job.Read().ExportResult);
        Assert.Equal(["queued", "failed"], writes);
        Assert.Equal(["queued", "running", "failed"], events);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 固定输入清理失败仅重试一次且在完成信号前排空(bool permanent)
    {
        var resource = new RetryableInput(permanent);
        List<string> states = [];
        using BackendJob job = new("client", "validation", null, DateTimeOffset.UtcNow.AddHours(1),
            _ => { }, TimeProvider.System, TimeSpan.FromHours(1), new object(), summary => states.Add(summary.State));
        job.Start(current =>
        {
            current.Finish(null);
            current.ReleaseOrDefer(resource);
            throw new OperationCanceledException();
        });
        await job.Completion.WaitAsync(TimeSpan.FromSeconds(5));
        Assert.Equal(2, resource.Attempts);
        Assert.Equal("succeeded", job.Read().State);
        Assert.Equal(["running", "succeeded"], states);
    }

    private sealed class RetryableInput(bool permanent) : IDisposable
    {
        internal int Attempts { get; private set; }
        public void Dispose()
        {
            if (++Attempts == 1 || permanent) throw new IOException("fixed input cleanup");
        }
    }

    private static ExportReportDto CreateReport(
        string format,
        long size,
        string sha256,
        AudioMatrixReportDto? matrix = null)
        => new(
            format,
            AudioIncluded: false,
            ExpectedFrames: 30,
            DecodedFrames: null,
            FramesWritten: 30,
            DroppedFrames: 0,
            FailedFrames: 0,
            Width: 320,
            Height: 180,
            FrameRateNumerator: 30,
            FrameRateDenominator: 1,
            DerivedVideoDurationUs: "1000000",
            ActualVideoDurationUs: "1000000",
            AudioDurationUs: null,
            VideoCodec: "h264",
            AudioCodec: null,
            PixelFormat: "yuv420p",
            HasAlpha: false,
            MediaSize: size,
            Sha256: sha256,
            Warnings: [],
            Diagnostics: [],
            IsVerified: true,
            ActualAudioDurationUs: null,
            StrictlyVerified: false,
            RequestedQuality: "standard",
            ActualQuality: "standard",
            AudioMatrix: matrix);
}
