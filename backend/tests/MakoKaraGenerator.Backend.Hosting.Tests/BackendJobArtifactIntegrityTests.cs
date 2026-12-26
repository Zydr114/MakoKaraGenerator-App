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
