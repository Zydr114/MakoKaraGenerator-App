using System.Buffers.Binary;
using System.Diagnostics;
using System.Globalization;
using System.IO.MemoryMappedFiles;
using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using Xunit.Abstractions;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

/// <summary>从固定工程捕获或 seek 命令发出计时，截止真实 Worker 的 SHM 帧到达。像素哈希在计时结束后读取。</summary>
[Trait("Category", "PerfBenchmark")]
public sealed class PreviewStreamBenchmarkTests(ITestOutputHelper output)
{
    private const string Host = "host-perf";
    private const string Client = "client-perf";
    private readonly string _streamId = Guid.NewGuid().ToString("N");

    [Fact]
    public async Task RealProjectStreamLatency()
    {
        if (Environment.GetEnvironmentVariable("MAKO_PREVIEW_BENCH_PROJECT") is not { Length: > 0 } path) return;
        string api = Environment.GetEnvironmentVariable("MAKO_PREVIEW_BENCH_API") ?? "vulkan";
        int rounds = int.TryParse(Environment.GetEnvironmentVariable("MAKO_PREVIEW_BENCH_ROUNDS"), out int value) ? value : 5;
        Assert.InRange(rounds, 1, 50);
        Assert.NotEqual("1", Environment.GetEnvironmentVariable("MAKO_BACKEND_GPU_PREVIEW_BENCHMARK"));
        using TemporaryDirectory directory = new();
        Project project = Assert.IsType<Project>(ProjectStore.LoadContainer(path, directory.Path).Project);
        Assert.False(project.Composition.OutputDurationUs < 100_000_000);
        using ProjectWorkspace workspace = ProjectWorkspace.Adopt(project);
        var session = new ProjectSession("benchmark", Host, Client, workspace, "", 0,
            TimeProvider.System, new(), new(Host, 100)) { PinnedInputDirectory = directory.Path };
        if (project.Background is { Path: { } file, Media: { } media })
        {
            var asset = new StoredAsset("video", Client, media.OriginalName, "video/mp4", media.ByteLength, media.Hash, file);
            // 在私有解包目录上模拟已托管背景，目录一直保留到 Worker 退出。
            session.BindBackground(asset, file, new MemoryStream(), static () => new MemoryStream());
        }
        using TemporaryDirectory cache = new();
        var compiler = new ScriptCompiler(Path.Combine(WorkerBinaryLocator.LocateBackendWorkerScriptReferences(), "net10.0"), cache.Path);
        var options = new WorkerProcessOptions("dotnet", [WorkerBinaryLocator.LocateBackendWorkerDll()]) { ScriptCompilationService = compiler };
        var factory = new WorkerPackageRenderFrameSessionFactory(options);
        await using var pool = new GpuWorkerPool(options);
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(5));
        var token = timeout.Token;
        BackendPreviewPinnedInput? previous = null;
        GpuStreamWorkerSession? worker = null;
        Stream? consumer = null;
        int generation = 0;
        const long start = 30_000_000;
        long control = 0;
        try
        {
            await ChangeAsync("open", project, false);
            foreach (long time in new long[] { 45_000_000, 20_000_000, 65_000_000, 10_000_000, 80_000_000, start })
            {
                var sw = Stopwatch.StartNew();
                await SeekAsync(time);
                await ReceiveFrameAsync("seek", time, sw, 0, 0);
            }
            for (int i = 0; i < rounds; i++)
                await ChangeAsync("opacity", project with
                {
                    StyleOverride = (project.StyleOverride ?? new()) with { Opacity = i % 2 == 0 ? 0.7f : 0.95f },
                }, false);
            Project styled = workspace.Project;
            for (int i = 0; i < rounds; i++)
                await ChangeAsync("color", styled with
                {
                    Composition = styled.Composition with { BackgroundColor = i % 2 == 0 ? RgbaColor.Parse("#203040") : RgbaColor.Parse("#503020") },
                }, false);
            for (int i = 0; i < rounds; i++)
                await ChangeAsync("reopen", workspace.Project, true);
        }
        finally
        {
            try { if (worker is not null) await worker.DisposeAsync(); }
            finally
            {
                consumer?.Dispose();
                previous?.PreparedInput?.Dispose();
                session.DisposeResources();
            }
        }

        string Generation() => generation.ToString(CultureInfo.InvariantCulture);

        async Task ChangeAsync(string kind, Project next, bool reopen)
        {
            if (!ReferenceEquals(workspace.Project, next))
            {
                workspace.Replace(next);
                session.ProjectRevision++;
            }
            generation++;
            var sw = Stopwatch.StartNew();
            var trace = PreviewStageTrace.Start(kind);
            var captured = await session.CapturePreviewInputAsync(Client, session.ProjectRevision.ToString(CultureInfo.InvariantCulture),
                factory, null, true, previous, token);
            Assert.Null(captured.Error);
            using var lease = captured.RuntimeInput!;
            await using var scripts = worker is null && Environment.GetEnvironmentVariable("MAKO_PREVIEW_BENCH_SERIAL_OPEN") != "1"
                ? new PreviewScriptPreparation(compiler, token) : null;
            scripts?.Start(captured.Input!.Snapshot);
            var result = await lease.PrepareAsync(token);
            Assert.True(result.Accepted, result.Error?.Message);
            BackendPreparedProjectRuntimeInput input = result.Response!;
            double captureMs = sw.Elapsed.TotalMilliseconds;
            trace?.Mark("capture");
            try
            {
                if (worker is null || reopen)
                {
                    if (worker is null)
                        worker = await GpuStreamWorkerSession.OpenAsync(pool, input, _streamId, Host, Generation(),
                            1920, 1080, false, Environment.ProcessId, PreviewTransportKind.Shm, backendApi: api, trace: trace, scripts: scripts, token: token);
                    else
                        await worker.ReplaceAsync(pool, input, Host, Generation(), 1920, 1080, false,
                            Environment.ProcessId, PreviewTransportKind.Shm, api, trace, token);
                    consumer?.Dispose();
                    consumer = await PreparedScriptLeaseRetirementTests.ConnectAndHandshakeShmConsumerAsync(
                        worker.BrokerPath, _streamId, Host, worker.Opened.ProducerEpoch, worker.Handshake);
                    control = 0;
                    await SeekAsync(start);
                }
                else await worker.HotUpdateInputAsync(pool, input, Host, Generation(), false, trace, token);
                double readyMs = sw.Elapsed.TotalMilliseconds;
                await ReceiveFrameAsync(kind, start, sw, captureMs, readyMs);
                trace?.Report(worker.Opened, Generation(), kind);
            }
            catch
            {
                input.Dispose();
                throw;
            }
            previous?.PreparedInput?.Dispose();
            previous = captured.Input! with { PreparedInput = input };
        }

        Task SeekAsync(long time) => SendAsync(consumer!, new
        {
            type = "set-playback-state", protocolVersion = 1, streamId = _streamId, hostInstanceId = Host,
            producerEpoch = worker!.Opened.ProducerEpoch, inputGeneration = Generation(), consumerEpoch = "1",
            controlSeq = ++control, mode = "paused", mediaTimeUs = time, rate = 1.0, targetFps = 60,
            timelineResetId = "seek-" + control.ToString(CultureInfo.InvariantCulture),
            clockSample = new { mediaTimeUs = time, senderMonotonicNs = "2002000" },
        }, token);

        async Task ReceiveFrameAsync(string kind, long time, Stopwatch sw, double captureMs, double readyMs)
        {
            JsonElement frame;
            do
            {
                byte[] header = new byte[4];
                await consumer!.ReadExactlyAsync(header, token);
                int size = BinaryPrimitives.ReadInt32LittleEndian(header);
                Assert.InRange(size, 1, GpuStreamWorkerContract.MaximumBytes);
                byte[] body = new byte[size];
                await consumer.ReadExactlyAsync(body, token);
                using var document = JsonDocument.Parse(body);
                frame = document.RootElement.Clone();
                Assert.True(frame.GetProperty("type").GetString() is "clock-ping" or "control-applied" or "input-updated" or "frame", frame.GetRawText());
            } while (frame.GetProperty("type").GetString() != "frame");
            sw.Stop();
            Assert.Equal(worker!.Opened.ProducerEpoch, frame.GetProperty("producerEpoch").GetString());
            Assert.Equal(Generation(), frame.GetProperty("inputGeneration").GetString());
            Assert.Equal(control, frame.GetProperty("controlSeq").GetInt64());
            Assert.Equal(time, frame.GetProperty("timeUs").GetInt64());
            Assert.Equal("runtime", frame.GetProperty("provider").GetString());
            string hash;
            using (var map = OperatingSystem.IsWindows()
                ? MemoryMappedFile.OpenExisting(worker.Opened.ShmResourceName!, MemoryMappedFileRights.Read)
                : MemoryMappedFile.CreateFromFile(worker.Opened.ShmResourceName!, FileMode.Open, null, 0, MemoryMappedFileAccess.Read))
            using (var bytes = map.CreateViewStream(frame.GetProperty("slotOffsetBytes").GetInt64(),
                frame.GetProperty("slotSizeBytes").GetInt64(), MemoryMappedFileAccess.Read))
                hash = Convert.ToHexStringLower(SHA256.HashData(bytes));
            await SendAsync(consumer, new
            {
                type = "release", protocolVersion = 1, streamId = _streamId, hostInstanceId = Host,
                producerEpoch = worker.Opened.ProducerEpoch, inputGeneration = Generation(), consumerEpoch = "1",
                timelineEpoch = frame.GetProperty("timelineEpoch").GetString(), poolGeneration = frame.GetProperty("poolGeneration").GetString(),
                slotId = frame.GetProperty("slotId").GetUInt32(), slotEpoch = frame.GetProperty("slotEpoch").GetString(),
                frameSeq = frame.GetProperty("frameSeq").GetInt64(),
            }, token);
            output.WriteLine("PREVIEW_BENCH " + JsonSerializer.Serialize(new
            {
                api, kind, generation, time, captureMs, readyMs, totalMs = sw.Elapsed.TotalMilliseconds,
                timings = frame.GetProperty("timings"), hash,
            }));
        }
    }

    private static async Task SendAsync<T>(Stream consumer, T message, CancellationToken token)
    {
        byte[] body = GpuStreamWorkerContract.Encode(message);
        byte[] framed = new byte[body.Length + 4];
        BinaryPrimitives.WriteInt32LittleEndian(framed, body.Length);
        body.CopyTo(framed, 4);
        await consumer.WriteAsync(framed, token);
    }
}
