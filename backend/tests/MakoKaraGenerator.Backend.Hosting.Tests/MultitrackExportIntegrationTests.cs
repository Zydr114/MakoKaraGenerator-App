using System.Security.Cryptography;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class MultitrackExportIntegrationTests
{
    [Theory]
    [InlineData("opaqueMp4", "multitrack")]
    [InlineData("opaqueMp4", "separateFiles")]
    [InlineData("transparentProRes4444", "multitrack")]
    [InlineData("transparentProRes4444", "separateFiles")]
    [InlineData("opaqueMp4Hevc", "multitrack")]
    [InlineData("opaqueWebmVp9", "multitrack")]
    [InlineData("transparentWebmVp9", "separateFiles")]
    [InlineData("transparentMovAnimation", "separateFiles")]
    public async Task RealWorkerRendersOnceAndCopiesStreamsIntoVerifiedOutputs(string format, string mode)
    {
        using TemporaryDirectory temp = new();
        string audio = temp.FilePath("source.wav");
        await AudioExportTools.RunAsync(TestMediaToolPaths.Ffmpeg,
            ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "1", "-ac", "2", "-c:a", "pcm_s16le", audio], CancellationToken.None);
        string hash = Convert.ToHexStringLower(SHA256.HashData(await File.ReadAllBytesAsync(audio)));
        var snapshot = ProjectSnapshot.FromProject(Project.Create("multitrack", Composition.Create(64, 64, FrameRate.Fps30,
            new(0, 0, 0, 255), 1_000_000), LyricsDocument.Create([]), audioPath: audio));
        var actual = new WorkerBackendExportExecutor(new WorkerProcessOptions("dotnet", [WorkerBinaryLocator.LocateBackendWorkerDll()]),
            TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);
        var counted = new CountedVideo(actual);
        var service = new MultitrackAudioExport(new(temp.Path), temp.Path, TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe, true);
        var artifacts = new BackendJobArtifactStore(temp.Path, new());
        using var reservation = artifacts.TryReserve()!;
        string jobId = "job-" + Guid.NewGuid().ToString("N");
        string target = artifacts.CreateCandidate(reservation, jobId, format);
        var matrix = new AudioMatrixDto(mode, [new("original", 0), new("original", 0)]);
        var profile = ExportProfile.Get(format);
        var input = new BackendExportExecutionInput(format, true, target, new(audio, new FileInfo(audio).Length, hash),
            AudioMatrix: matrix, EncodingOptions: profile.AudioCodec == "opus" ? new(AudioBitrateKbps: 96) : null);
        var report = await service.ExecuteAsync(counted, snapshot, input, null, null, CancellationToken.None);
        Assert.Equal(1, counted.Calls);
        Assert.True(report.IsVerified);
        Assert.False(report.StrictlyVerified);
        Assert.Null(report.DecodedFrames);
        Assert.Equal(30, report.VerifiedPackets);
        Assert.Equal(profile.VideoCodec, report.VideoCodec);
        Assert.Equal(profile.AudioCodec, report.AudioCodec);
        Assert.Equal(profile.HasAlpha, report.HasAlpha);
        Assert.Single(report.AudioMatrix!.Tracks);
        Assert.EndsWith(profile.Extension, Assert.Single(report.AudioMatrix.Files).FileName, StringComparison.Ordinal);
        Assert.Equal(1, report.AudioMatrix.Plan.AudioEncodeCount);
        var expectation = new WorkerExportReportExpectation(format, true, 64, 64, 30, 1, 30, 1_000_000, AudioMatrix: matrix);
        await artifacts.PrepareAsync(reservation, jobId, report, WorkerExportContract.EncodeReport(report, expectation), CancellationToken.None);
        var result = artifacts.Publish(reservation);
        if (mode == "separateFiles")
        {
            Assert.Equal(AudioExportFileSet.ContentType, result.Artifact.ContentType);
            using var lease = artifacts.AcquireRead(jobId, result, Assert.Single(report.AudioMatrix.Files));
            Assert.Equal(profile.ContentType, lease.Artifact.ContentType);
            Assert.True(await lease.VerifyHashAsync());
            Assert.Equal(report.MediaSize, lease.Stream.Length);
        }
        else Assert.Equal(profile.ContentType, result.Artifact.ContentType);
        Assert.Empty(Directory.GetDirectories(temp.FilePath("audio-export"), "task-*"));
    }

    [Theory]
    [InlineData("opaqueMp4", "multitrack")]
    [InlineData("opaqueMp4", "separateFiles")]
    [InlineData("transparentWebmVp9", "multitrack")]
    [InlineData("opaqueWebmVp9", "separateFiles")]
    [InlineData("transparentMovAnimation", "multitrack")]
    public async Task FullDecodeMode_DecodesFinalRemuxedOutputAndMarksStrictlyVerified(string format, string mode)
    {
        using TemporaryDirectory temp = new();
        string audio = temp.FilePath("source.wav");
        await AudioExportTools.RunAsync(TestMediaToolPaths.Ffmpeg,
            ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100", "-t", "1", "-ac", "2", "-c:a", "pcm_s16le", audio], CancellationToken.None);
        string hash = Convert.ToHexStringLower(SHA256.HashData(await File.ReadAllBytesAsync(audio)));
        var snapshot = ProjectSnapshot.FromProject(Project.Create("multitrack-full-decode", Composition.Create(64, 64, FrameRate.Fps30,
            new(0, 0, 0, 255), 1_000_000), LyricsDocument.Create([]), audioPath: audio));
        var actual = new WorkerBackendExportExecutor(new WorkerProcessOptions("dotnet", [WorkerBinaryLocator.LocateBackendWorkerDll()]),
            TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe);
        var counted = new CountedVideo(actual);
        var service = new MultitrackAudioExport(new(temp.Path), temp.Path, TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe, true);
        var artifacts = new BackendJobArtifactStore(temp.Path, new());
        using var reservation = artifacts.TryReserve()!;
        string jobId = "job-" + Guid.NewGuid().ToString("N");
        string target = artifacts.CreateCandidate(reservation, jobId, format);
        var matrix = new AudioMatrixDto(mode, [new("original", 0)]);
        var input = new BackendExportExecutionInput(format, true, target, new(audio, new FileInfo(audio).Length, hash),
            AudioMatrix: matrix, VerificationMode: WorkerExportContract.FullDecodeVerificationMode);

        var report = await service.ExecuteAsync(counted, snapshot, input, null, null, CancellationToken.None);

        Assert.Equal(1, counted.Calls);
        Assert.Equal(WorkerExportContract.FastVerificationMode, counted.LastVerificationMode);
        Assert.True(report.IsVerified);
        Assert.True(report.StrictlyVerified);
        Assert.Equal(WorkerExportContract.FullDecodeVerificationMode, report.VerificationMode);
        Assert.Equal(30, report.DecodedFrames);
        Assert.Null(report.VerifiedPackets);
        var expectation = new WorkerExportReportExpectation(format, true, 64, 64, 30, 1, 30, 1_000_000,
            AudioMatrix: matrix, VerificationMode: WorkerExportContract.FullDecodeVerificationMode);
        await artifacts.PrepareAsync(reservation, jobId, report, WorkerExportContract.EncodeReport(report, expectation), CancellationToken.None);
        artifacts.Publish(reservation);
    }

    private sealed class CountedVideo(IBackendExportExecutor inner) : IBackendExportExecutor
    {
        internal int Calls;
        internal string? LastVerificationMode;
        public Task<BackendExportCapabilities> ProbeAsync(CancellationToken cancellationToken = default) => inner.ProbeAsync(cancellationToken);
        public void ValidateInput(ProjectSnapshot snapshot, BackendExportExecutionInput input) => inner.ValidateInput(snapshot, input);
        public Task<ExportReportDto> ExecuteAsync(ProjectSnapshot snapshot, BackendExportExecutionInput input,
            IProgress<BackendJobProgressDto>? progress = null, CancellationToken cancellationToken = default)
        {
            Calls++;
            LastVerificationMode = input.VerificationMode;
            Assert.False(input.IncludeAudio);
            Assert.Null(input.Audio);
            Assert.Null(input.EncodingOptions?.AudioBitrateKbps);
            return inner.ExecuteAsync(snapshot, input, progress, cancellationToken);
        }
    }
}
