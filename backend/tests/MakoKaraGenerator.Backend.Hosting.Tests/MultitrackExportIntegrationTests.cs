using System.IO.Compression;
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
        string target = temp.FilePath(mode == "separateFiles" ? "output.zip" : format == "opaqueMp4" ? "output.mp4" : "output.mov");
        var matrix = new AudioMatrixDto(mode, [new("original", 0), new("original", 0)]);
        var input = new BackendExportExecutionInput(format, true, target, new(audio, new FileInfo(audio).Length, hash), AudioMatrix: matrix);
        var report = await service.ExecuteAsync(counted, snapshot, input, null, null, CancellationToken.None);
        Assert.Equal(1, counted.Calls);
        Assert.True(report.StrictlyVerified);
        Assert.Equal(30, report.DecodedFrames);
        Assert.Single(report.AudioMatrix!.Tracks);
        Assert.Equal(1, report.AudioMatrix.Plan.AudioEncodeCount);
        WorkerExportContract.ValidateReport(report, new(format, true, 64, 64, 30, 1, 30, 1_000_000, AudioMatrix: matrix));
        if (mode == "separateFiles")
        {
            using var zip = ZipFile.OpenRead(target);
            var entry = Assert.Single(zip.Entries);
            Assert.Equal(report.AudioMatrix.Files[0].FileName, entry.Name);
            string extracted = temp.FilePath("extracted" + Path.GetExtension(entry.Name));
            entry.ExtractToFile(extracted);
            await new AudioExportTools(TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe).VerifyAsync(extracted, CancellationToken.None);
        }
        Assert.Empty(Directory.GetDirectories(temp.FilePath("audio-export"), "task-*"));
    }

    private sealed class CountedVideo(IBackendExportExecutor inner) : IBackendExportExecutor
    {
        internal int Calls;
        public Task<BackendExportCapabilities> ProbeAsync(CancellationToken cancellationToken = default) => inner.ProbeAsync(cancellationToken);
        public void ValidateInput(ProjectSnapshot snapshot, BackendExportExecutionInput input) => inner.ValidateInput(snapshot, input);
        public Task<ExportReportDto> ExecuteAsync(ProjectSnapshot snapshot, BackendExportExecutionInput input,
            IProgress<BackendJobProgressDto>? progress = null, CancellationToken cancellationToken = default)
        {
            Calls++;
            Assert.False(input.IncludeAudio);
            Assert.Null(input.Audio);
            return inner.ExecuteAsync(snapshot, input, progress, cancellationToken);
        }
    }
}
