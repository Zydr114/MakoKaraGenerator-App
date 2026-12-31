using System.Diagnostics;
using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using Xunit.Abstractions;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

/// <summary>独立 Worker 从捕获固定运行输入到宿主验证并发布临时媒体的端到端计时。</summary>
[Trait("Category", "PerfBenchmark")]
public sealed class WorkerExportBenchmarkTests(ITestOutputHelper output)
{
    [Fact]
    public async Task RealWorkerExportAsync()
    {
        if (Environment.GetEnvironmentVariable("MAKO_EXPORT_WORKER_BENCH") != "1") return;
        string? path = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_PATH");
        Assert.True(File.Exists(path), "需要指定 MAKO_REAL_PROJ_PATH。");
        const string host = "host-perf", client = "client-perf", format = "opaqueMp4";
        int count = int.TryParse(Environment.GetEnvironmentVariable("MAKO_EXPORT_FRAMES"), out var requested) ? requested : 60;
        int rounds = int.TryParse(Environment.GetEnvironmentVariable("MAKO_EXPORT_ROUNDS"), out var repeats) ? repeats : 2;
        Assert.InRange(rounds, 1, 10);
        string backend = Environment.GetEnvironmentVariable("MAKO_REAL_PROJ_BACKEND") == "cpu" ? "cpu" : "gpu";
        using TemporaryDirectory directory = new();
        using TemporaryDirectory cache = new();
        using TemporaryDirectory state = new();
        var loaded = ProjectStore.LoadContainer(path, directory.Path);
        Assert.True(loaded.CanExport, string.Join('\n', loaded.Report.Issues.Select(issue => issue.Message)));
        var original = loaded.Project!;
        var rate = original.Composition.FrameRate;
        Assert.InRange(count, 4, CompositionFramePlan.Create(original.Composition.OutputDurationUs!.Value, rate).TotalFrames);
        long durationUs = checked((long)count * 1_000_000 * rate.Denominator / rate.Numerator);
        var project = original with { Composition = original.Composition with { OutputDurationUs = durationUs } };
        var plan = CompositionFramePlan.Create(durationUs, rate);
        Assert.Equal(count, plan.TotalFrames);
        using ProjectWorkspace workspace = ProjectWorkspace.Adopt(project);
        var session = new ProjectSession("benchmark", host, client, workspace, "", 0,
            TimeProvider.System, new(), new(host, 100)) { PinnedInputDirectory = directory.Path };
        try
        {
            if (project.Background is { Path: { } file, Media: { } media })
            {
                var asset = new StoredAsset("video", client, media.OriginalName, "video/mp4", media.ByteLength, media.Hash, file);
                session.BindBackground(asset, file, new MemoryStream(), static () => new MemoryStream());
            }
            var compiler = new ScriptCompiler(Path.Combine(WorkerBinaryLocator.LocateBackendWorkerScriptReferences(), "net10.0"), cache.Path);
            var options = new WorkerProcessOptions("dotnet", [WorkerBinaryLocator.LocateBackendWorkerDll()]) { ScriptCompilationService = compiler };
            var policy = new BackendExportOptions();
            var worker = new WorkerBackendExportExecutor(options, TestMediaToolPaths.Ffmpeg, TestMediaToolPaths.Ffprobe, exportOptions: policy);
            var artifacts = new BackendJobArtifactStore(state.Path, policy);
            using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(10));
            var token = timeout.Token;
            var probe = Stopwatch.StartNew();
            var capabilities = await worker.ProbeAsync(token);
            Assert.True(capabilities.OpaqueMp4, capabilities.FailureCode);
            probe.Stop();
            var executor = Assert.IsType<WorkerBackendExportExecutor>(worker.WithRenderBackend(backend));
            for (int round = 0; round < rounds; round++)
            {
                int compilations = compiler.CompilationCount;
                var timer = Stopwatch.StartNew();
                var snapshot = ProjectSnapshot.FromProject(project);
                using var lease = session.AcquireProjectRuntimeInput(snapshot);
                lease.WaitForMediaFeatures = true;
                using var disk = artifacts.TryReserve()!;
                string job = "job-" + Guid.NewGuid().ToString("N");
                string candidate = artifacts.CreateCandidate(disk, job, format);
                var result = await lease.PrepareAsync(token);
                Assert.True(result.Accepted, result.Error?.Message);
                using var input = result.Response!;
                double inputMs = timer.Elapsed.TotalMilliseconds;
                var execution = new BackendExportExecutionInput(format, false, candidate, null, ResourcePolicy: policy.ResourcePolicy(),
                    RuntimeSource: input.SourceBytes, VideoEncoder: Environment.GetEnvironmentVariable("MAKO_EXPORT_ENCODER") ?? "auto",
                    VerificationMode: WorkerExportContract.FastVerificationMode);
                var prepared = executor.PrepareExecution(snapshot, execution);
                double readyMs = timer.Elapsed.TotalMilliseconds;
                var events = new ProgressLog(timer);
                int previews = 0;
                var report = await prepared.ExecuteAsync(events, _ => previews++, token);
                double workerDoneMs = timer.Elapsed.TotalMilliseconds;
                var expected = new WorkerExportReportExpectation(format, false, project.Composition.CanvasWidth,
                    project.Composition.CanvasHeight, rate.Numerator, rate.Denominator, count, plan.VideoDurationUs,
                    ResourcePolicy: execution.ResourcePolicy, VerificationMode: execution.VerificationMode);
                await artifacts.PrepareAsync(disk, job, report, WorkerExportContract.EncodeReport(report, expected), token);
                var published = artifacts.Publish(disk);
                timer.Stop();
                Assert.True(report.IsVerified);
                Assert.Equal(count, report.VerifiedPackets);
                Assert.Equal(count, report.FramesWritten);
                Assert.Equal(0, report.FailedFrames);
                Assert.Equal(0, report.DroppedFrames);
                Assert.Equal(report.MediaSize, published.Artifact.SizeBytes);
                var first = events.Items.First(item => item.Progress.Stage == "rendering");
                var last = events.Items.Last(item => item.Progress.ExportMetrics is not null);
                var metrics = last.Progress.ExportMetrics!;
                double? At(string stage) => events.Items.Where(item => item.Progress.Stage == stage)
                    .Select(item => (double?)item.Ms).FirstOrDefault();
                output.WriteLine("WORKER_EXPORT_BENCH " + JsonSerializer.Serialize(new
                {
                    project.Name, round, count, backend, metrics.RenderDeviceName, metrics.RenderLanes, metrics.ActualVideoEncoder,
                    probeMs = probe.Elapsed.TotalMilliseconds, inputMs, validationMs = readyMs - inputMs,
                    beforeFirstEventMs = events.Items[0].Ms - readyMs, firstFrameMs = first.Ms,
                    firstObservedFrame = first.Progress.CompletedFrames, muxMs = At("muxing"), verificationMs = At("verifying"),
                    preparedMs = At("prepared"), workerDoneMs, publishMs = timer.Elapsed.TotalMilliseconds - workerDoneMs,
                    totalMs = timer.Elapsed.TotalMilliseconds, totalFps = count / timer.Elapsed.TotalSeconds,
                    previews, report.MediaSize, report.Sha256, compiled = compiler.CompilationCount - compilations,
                }));
            }
        }
        finally { session.DisposeResources(); }
    }

    private sealed class ProgressLog(Stopwatch clock) : IProgress<BackendJobProgressDto>
    {
        internal List<(double Ms, BackendJobProgressDto Progress)> Items { get; } = [];
        public void Report(BackendJobProgressDto value) => Items.Add((clock.Elapsed.TotalMilliseconds, value));
    }
}
