using System.Buffers.Binary;
using System.Diagnostics;
using System.Globalization;
using System.IO.MemoryMappedFiles;
using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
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
        bool stress = Environment.GetEnvironmentVariable("MAKO_PREVIEW_BENCH_STRESS") == "1";
        int rounds = int.TryParse(Environment.GetEnvironmentVariable("MAKO_PREVIEW_BENCH_ROUNDS"), out int value) ? value : 5;
        Assert.InRange(rounds, 1, 50);
        Assert.NotEqual("1", Environment.GetEnvironmentVariable("MAKO_BACKEND_GPU_PREVIEW_BENCHMARK"));
        using TemporaryDirectory directory = new();
        Project project = Assert.IsType<Project>(ProjectStore.LoadContainer(path, directory.Path).Project);
        Assert.False(project.Composition.OutputDurationUs < 100_000_000);
        if (stress) Assert.True(project.Background.HasVideo, "交错换源测试需要视频背景。");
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
        long position = start;
        long control = 0;
        int width = stress ? 1280 : 1920, height = stress ? 720 : 1080;
        try
        {
            await ChangeAsync("open", project, false);
            if (stress)
            {
                var (kind, edited) = EditStyleParameter(project);
                // 近跳保留正在预取的解码器，远跳触发重新定位。换源时不能让旧目标帧占住池。
                long[] targets = [start + 125_000, 45_000_000, 45_125_000, start];
                for (int i = 0; i < rounds; i++)
                {
                    // 留出 FFmpeg 轮询交互输入的时间，模拟暂停后修改样式。
                    await Task.Delay(650, token);
                    await ChangeAsync(kind, edited, false);
                    await ChangeAsync("restore-with-seek", project, false, targets[i % targets.Length]);
                }
                return;
            }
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

        string Generation(int offset = 0) => (generation + offset).ToString(CultureInfo.InvariantCulture);

        async Task ChangeAsync(string kind, Project next, bool reopen, long? concurrentSeek = null)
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
                            width, height, false, Environment.ProcessId, PreviewTransportKind.Shm, backendApi: api, trace: trace, scripts: scripts, token: token);
                    else
                        await worker.ReplaceAsync(pool, input, Host, Generation(), width, height, false,
                            Environment.ProcessId, PreviewTransportKind.Shm, api, trace, token);
                    consumer?.Dispose();
                    consumer = await PreparedScriptLeaseRetirementTests.ConnectAndHandshakeShmConsumerAsync(
                        worker.BrokerPath, _streamId, Host, worker.Opened.ProducerEpoch, worker.Handshake);
                    control = 0;
                    await SeekAsync(start);
                }
                else
                {
                    var update = worker.HotUpdateInputAsync(pool, input, Host, Generation(), false, trace, token);
                    // 桌面尚未收到 input-updated 时只能用上一代身份发定位。
                    if (concurrentSeek is long time) await Task.WhenAll(update, SeekAsync(time, Generation(-1)));
                    else await update;
                }
                double readyMs = sw.Elapsed.TotalMilliseconds;
                await ReceiveFrameAsync(kind, concurrentSeek ?? position, sw, captureMs, readyMs, concurrentSeek.HasValue);
                position = concurrentSeek ?? position;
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

        Task SeekAsync(long time, string? input = null) => SendAsync(consumer!, new
        {
            type = "set-playback-state", protocolVersion = 1, streamId = _streamId, hostInstanceId = Host,
            producerEpoch = worker!.Opened.ProducerEpoch, inputGeneration = input ?? Generation(), consumerEpoch = "1",
            controlSeq = ++control, mode = "paused", mediaTimeUs = time, rate = 1.0, targetFps = stress ? 24 : 60,
            timelineResetId = "seek-" + control.ToString(CultureInfo.InvariantCulture),
            clockSample = new { mediaTimeUs = time, senderMonotonicNs = "2002000" },
        }, token);

        async Task ReceiveFrameAsync(string kind, long time, Stopwatch sw, double captureMs, double readyMs, bool concurrent = false)
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(token);
            deadline.CancelAfter(TimeSpan.FromSeconds(30));
            JsonElement frame;
            bool confirmed = false;
            int superseded = 0;
            var opened = worker!.Opened;
            while (true)
            {
                byte[] header = new byte[4];
                await consumer!.ReadExactlyAsync(header, deadline.Token);
                int size = BinaryPrimitives.ReadInt32LittleEndian(header);
                Assert.InRange(size, 1, GpuStreamWorkerContract.MaximumBytes);
                byte[] body = new byte[size];
                await consumer.ReadExactlyAsync(body, deadline.Token);
                using var document = JsonDocument.Parse(body);
                frame = document.RootElement.Clone();
                string? type = frame.GetProperty("type").GetString();
                if (type is "clock-ping" or "control-applied") continue;
                Assert.True(type is "input-updated" or "frame", frame.GetRawText());
                Assert.Equal(_streamId, frame.GetProperty("streamId").GetString());
                Assert.Equal(opened.ProducerEpoch, frame.GetProperty("producerEpoch").GetString());
                Assert.Equal(opened.PoolGeneration, frame.GetProperty("poolGeneration").GetString());
                string? input = frame.GetProperty("inputGeneration").GetString();
                if (type == "input-updated")
                {
                    Assert.False(confirmed);
                    Assert.Equal(Generation(-1), frame.GetProperty("previousInputGeneration").GetString());
                    Assert.Equal(Generation(), input);
                    confirmed = true;
                    continue;
                }
                Assert.Equal(opened.WorkerPid, frame.GetProperty("producerPid").GetInt32());
                Assert.Equal("shm", frame.GetProperty("transport").GetString());
                Assert.Equal(api, frame.GetProperty("api").GetString());
                long seq = frame.GetProperty("controlSeq").GetInt64();
                Assert.Equal("seek-" + seq.ToString(CultureInfo.InvariantCulture), frame.GetProperty("timelineResetId").GetString());
                if (input == Generation() && seq == control) break;
                // 定位先被应用则可能收到旧代新位置，换源先提交则可能收到新代旧位置。
                // 两种情况下均只能按帧自身的身份归还，不能将其计入换源成功。
                superseded++;
                Assert.True(concurrent && superseded == 1, frame.GetRawText());
                Assert.Equal(confirmed ? Generation() : Generation(-1), input);
                Assert.Equal(confirmed ? control - 1 : control, seq);
                Assert.Equal(confirmed ? position : time, frame.GetProperty("timeUs").GetInt64());
                await ReleaseAsync(frame);
            }
            sw.Stop();
            if (stress && generation > 1) Assert.True(confirmed);
            Assert.Equal(time, frame.GetProperty("timeUs").GetInt64());
            Assert.Equal("runtime", frame.GetProperty("provider").GetString());
            string hash;
            using (var map = OperatingSystem.IsWindows()
                ? MemoryMappedFile.OpenExisting(worker.Opened.ShmResourceName!, MemoryMappedFileRights.Read)
                : MemoryMappedFile.CreateFromFile(worker.Opened.ShmResourceName!, FileMode.Open, null, 0, MemoryMappedFileAccess.Read))
            using (var bytes = map.CreateViewStream(frame.GetProperty("slotOffsetBytes").GetInt64(),
                frame.GetProperty("slotSizeBytes").GetInt64(), MemoryMappedFileAccess.Read))
                hash = Convert.ToHexStringLower(SHA256.HashData(bytes));
            await ReleaseAsync(frame);
            output.WriteLine("PREVIEW_BENCH " + JsonSerializer.Serialize(new
            {
                api, kind, generation, time, captureMs, readyMs, totalMs = sw.Elapsed.TotalMilliseconds,
                pid = opened.WorkerPid, epoch = opened.ProducerEpoch, pool = opened.PoolGeneration, control, superseded,
                timings = frame.GetProperty("timings"), hash,
            }));
        }

        Task ReleaseAsync(JsonElement frame) => SendAsync(consumer!, new
        {
            type = "release", protocolVersion = 1, streamId = _streamId, hostInstanceId = Host,
            producerEpoch = worker!.Opened.ProducerEpoch, inputGeneration = frame.GetProperty("inputGeneration").GetString(), consumerEpoch = "1",
            timelineEpoch = frame.GetProperty("timelineEpoch").GetString(), poolGeneration = frame.GetProperty("poolGeneration").GetString(),
            slotId = frame.GetProperty("slotId").GetUInt32(), slotEpoch = frame.GetProperty("slotEpoch").GetString(),
            frameSeq = frame.GetProperty("frameSeq").GetInt64(),
        }, token);
    }

    private static (string Kind, Project Edited) EditStyleParameter(Project project)
    {
        foreach (var app in project.PresetApplications.Items)
        foreach (var recipe in app.Snapshot.EffectRecipes.Where(app.IsRecipeEnabled))
        {
            var package = app.Snapshot.Packages.Single(p => p.PackageId == recipe.PackageId && p.Revision == recipe.Revision);
            var definition = EffectPackageDefinition.Read(package);
            var parameters = recipe.Parameters.Merge(app.RecipeOverrides.GetValueOrDefault(recipe.RecipeId)?.Parameters);
            var current = definition.ResolveParameters(recipe.ExportId, parameters.Encode());
            foreach (var parameter in definition.Parameters)
            {
                if (parameter.Options.Length < 2 || current.GetValueOrDefault(parameter.Id) is not EffectParameterValue.Choice choice) continue;
                string option = parameter.Options.First(o => o.Value != choice.Value).Value;
                var patch = EffectParameterOverrides.Parse(JsonSerializer.Serialize(new Dictionary<string, string> { [parameter.Id] = option }));
                Assert.True(PresetApplicationsEditor.TryPatchRecipeOverride(project, app.Id, recipe.RecipeId,
                    new(parameters: patch), out var edited, out string reason), reason);
                return ("recipe-parameter", edited);
            }
        }
        var style = project.StyleOverride ?? new();
        return ("opacity", project with { StyleOverride = style with { Opacity = style.Opacity == 0.7f ? 0.95f : 0.7f } });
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
