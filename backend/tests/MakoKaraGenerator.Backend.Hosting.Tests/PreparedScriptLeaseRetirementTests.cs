using System.Buffers.Binary;
using System.Globalization;
using System.IO.Pipes;
using System.Net.Sockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class PreparedScriptLeaseRetirementTests
{
    [Fact]
    public async Task GpuStreamHotUpdates_RetireSupersededScriptTempDirectoriesAndPreserveDeltaBasis()
    {
        using TemporaryDirectory cacheDir = new();
        string workerDll = WorkerBinaryLocator.LocateBackendWorkerDll();
        string refsDir = Path.Combine(Path.GetDirectoryName(workerDll)!, "script-refs", "net10.0");
        var compiler = new ScriptCompiler(refsDir, cacheDir.Path);
        var options = new WorkerProcessOptions("dotnet", [workerDll])
        {
            ScriptCompilationService = compiler,
            RenderBackend = "cpu",
            EnableGpuPreview = true,
        };

        await using var pool = new GpuWorkerPool(options);
        Project baseProject = CreateProject("Initial Line", RgbaColor.Parse("#102030"));
        using BackendPreparedProjectRuntimeInput initialPrepared = await PrepareDetachedAsync(baseProject);

        string streamId = "stream-retire-" + Guid.NewGuid().ToString("N")[..8];
        string hostInstanceId = "host-retire-test";
        await using GpuStreamWorkerSession worker = await GpuStreamWorkerSession.OpenAsync(
            pool,
            initialPrepared,
            streamId,
            hostInstanceId,
            "1",
            width: 320,
            height: 180,
            transparent: false,
            mainPid: Environment.ProcessId,
            transport: PreviewTransportKind.Shm,
            pixelFormat: PreviewPixelFormat.Bgra8888,
            strideBytes: 0,
            backendApi: "cpu");

        WorkerProcessProxy proxy = worker.ProxyForTests;
        string currentRoot = ReadRootDirectory(worker.SessionForTests);
        Assert.True(Directory.Exists(currentRoot));
        Assert.Equal(1, proxy.RetainedPreparedScriptInputCount);

        using Stream consumer = await ConnectAndHandshakeShmConsumerAsync(
            worker.BrokerPath, streamId, hostInstanceId, worker.Opened.ProducerEpoch, worker.Handshake);

        long generation = 1;
        BackendPreparedProjectRuntimeInput currentInput = initialPrepared;
        List<BackendPreparedProjectRuntimeInput> disposables = [];
        try
        {
            // 1. 连续 50 次非增量热更新：每次都必须立即释放上一代临时目录，活跃租约始终为 1。
            for (int i = 1; i <= 50; i++)
            {
                Project nextProject = CreateProject($"Edited Line #{i}", RgbaColor.Parse("#102030"));
                BackendPreparedProjectRuntimeInput nextInput = await PrepareDetachedAsync(nextProject);
                disposables.Add(nextInput);
                generation++;

                await worker.HotUpdateInputAsync(
                    pool,
                    nextInput,
                    hostInstanceId,
                    generation.ToString(CultureInfo.InvariantCulture),
                    transparent: false,
                    trace: null,
                    CancellationToken.None);

                string nextRoot = ReadRootDirectory(worker.SessionForTests);
                Assert.NotEqual(currentRoot, nextRoot);
                Assert.False(Directory.Exists(currentRoot), $"第 {i} 次热更新后旧代脚本输入目录未被清理：{currentRoot}");
                Assert.True(Directory.Exists(nextRoot));
                Assert.Equal(1, proxy.RetainedPreparedScriptInputCount);
                Assert.Equal(0, proxy.RetiringPreparedScriptInputCount);

                currentRoot = nextRoot;
                currentInput = nextInput;
            }

            // 2. 颜色增量热更新：必须保留基础租约与目录，不误释放。
            string basisRootBeforeDelta = currentRoot;
            RetainedPreparedScriptInput? basisRetained = worker.SessionForTests.PreparedInput;
            Project recoloredProject = CreateProject("Edited Line #50", RgbaColor.Parse("#405060"));
            BackendPreparedProjectRuntimeInput deltaInput = await PrepareDetachedAsync(recoloredProject, previewBasis: currentInput);
            disposables.Add(deltaInput);
            Assert.True(deltaInput.IsPreviewDelta);

            generation++;
            await worker.HotUpdateInputAsync(
                pool,
                deltaInput,
                hostInstanceId,
                generation.ToString(CultureInfo.InvariantCulture),
                transparent: false,
                trace: null,
                CancellationToken.None);

            Assert.Same(basisRetained, worker.SessionForTests.PreparedInput);
            Assert.True(Directory.Exists(basisRootBeforeDelta), "颜色增量热更新期间绝不可提前释放基础脚本输入目录。");
            Assert.Equal(1, proxy.RetainedPreparedScriptInputCount);

            // 3. 增量之后再次非增量热更新：先前的 delta 基础目录应被准确回收。
            Project postDeltaProject = CreateProject("Post Delta Line", RgbaColor.Parse("#405060"));
            BackendPreparedProjectRuntimeInput postDeltaInput = await PrepareDetachedAsync(postDeltaProject);
            disposables.Add(postDeltaInput);

            generation++;
            await worker.HotUpdateInputAsync(
                pool,
                postDeltaInput,
                hostInstanceId,
                generation.ToString(CultureInfo.InvariantCulture),
                transparent: false,
                trace: null,
                CancellationToken.None);

            string postDeltaRoot = ReadRootDirectory(worker.SessionForTests);
            Assert.False(Directory.Exists(basisRootBeforeDelta), "非增量热更新取代颜色增量链后，旧基础输入目录必须释放。");
            Assert.True(Directory.Exists(postDeltaRoot));
            Assert.Equal(1, proxy.RetainedPreparedScriptInputCount);
        }
        finally
        {
            foreach (var item in disposables) item.Dispose();
        }
    }

    [Fact]
    public async Task IdenticalPreviewReusesPinnedScriptsAcrossHotUpdateAndResizeButNotRecoloredSource()
    {
        using TemporaryDirectory cacheDir = new();
        string dll = WorkerBinaryLocator.LocateBackendWorkerDll();
        var compiler = new ScriptCompiler(Path.Combine(Path.GetDirectoryName(dll)!, "script-refs", "net10.0"), cacheDir.Path);
        await using var pool = new GpuWorkerPool(new WorkerProcessOptions("dotnet", [dll]) { ScriptCompilationService = compiler });
        var project = CreateProject("Pinned", RgbaColor.Parse("#102030"));
        using var initial = await PrepareDetachedAsync(project);
        using var same = await PrepareDetachedAsync(project);
        string streamId = "reuse-" + Guid.NewGuid().ToString("N")[..8];
        const string host = "host-reuse";
        using var output = new StringWriter();
        var trace = new PreviewStageTrace("create", output);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var worker = await GpuStreamWorkerSession.OpenAsync(pool, initial, streamId, host, "1",
            320, 180, false, Environment.ProcessId, transport: PreviewTransportKind.Shm, backendApi: "cpu",
            trace: trace, token: timeout.Token);
        string epoch = worker.Opened.ProducerEpoch;
        var retained = worker.SessionForTests.PreparedInput;
        string originalRoot = ReadRootDirectory(worker.SessionForTests);
        using var consumer = await ConnectAndHandshakeShmConsumerAsync(worker.BrokerPath, streamId, host, epoch, worker.Handshake);
        await worker.HotUpdateInputAsync(pool, same, host, "2", false, trace, timeout.Token);
        Assert.Same(retained, worker.SessionForTests.PreparedInput);
        Assert.Equal(epoch, worker.Opened.ProducerEpoch);
        Guid oldSession = worker.SessionForTests.SessionId;
        string? oldShm = worker.Opened.ShmResourceName;
        using (CancellationTokenSource cancelled = new())
        {
            cancelled.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => worker.ReplaceAsync(
                pool, same, host, "3", 640, 360, false, Environment.ProcessId, PreviewTransportKind.Shm, "cpu", trace, cancelled.Token));
            Assert.Equal(epoch, worker.Opened.ProducerEpoch);
            Assert.Equal(oldSession, worker.SessionForTests.SessionId);
        }
        await worker.ReplaceAsync(pool, same, host, "3", 640, 360, false, Environment.ProcessId,
            PreviewTransportKind.Shm, "cpu", trace, timeout.Token);
        Assert.NotEqual(epoch, worker.Opened.ProducerEpoch);
        Assert.NotEqual(oldSession, worker.SessionForTests.SessionId);
        Assert.NotEqual(oldShm, worker.Opened.ShmResourceName);
        Assert.Equal((640, 360), (worker.Opened.Width, worker.Opened.Height));
        Assert.Same(retained, worker.SessionForTests.PreparedInput);
        Assert.True(Directory.Exists(originalRoot));
        Assert.Equal(1, worker.ProxyForTests.RetainedPreparedScriptInputCount);
        Assert.Contains("cpu_on_demand", output.ToString());
        Assert.Contains("verifySource", output.ToString());
        Assert.Contains("prepareScripts", output.ToString());
        Assert.Contains("retainedScripts", output.ToString());
        Assert.Contains("retainedRuntime", output.ToString());
        Assert.Contains("retained_renderer", output.ToString());

        using var reattached = await ConnectAndHandshakeShmConsumerAsync(worker.BrokerPath, streamId, host,
            worker.Opened.ProducerEpoch, worker.Handshake);
        var recolored = CreateProject("Pinned", RgbaColor.Parse("#405060"));
        using var delta = await PrepareDetachedAsync(recolored, same);
        Assert.True(delta.IsPreviewDelta);
        await worker.HotUpdateInputAsync(pool, delta, host, "4", false, trace, timeout.Token);
        Assert.Same(retained, worker.SessionForTests.PreparedInput);
        Assert.Null(worker.ProxyForTests.MatchPreviewScripts(worker.SessionForTests, same));
        string afterDeltaHash = worker.SessionForTests.SourceSha256;
        using var full = await PrepareDetachedAsync(recolored);
        Assert.Null(worker.ProxyForTests.MatchPreviewScripts(worker.SessionForTests, full));
        await worker.ReplaceAsync(pool, full, host, "5", 320, 180, false, Environment.ProcessId,
            PreviewTransportKind.Shm, "cpu", trace, timeout.Token);
        Assert.Equal(afterDeltaHash, worker.SessionForTests.SourceSha256);
        Assert.NotSame(retained, worker.SessionForTests.PreparedInput);
        Assert.False(Directory.Exists(originalRoot));
        await worker.DisposeAsync();
        Assert.Equal(0, worker.ProxyForTests.RetainedPreparedScriptInputCount);
    }

    [Fact]
    public async Task ReopeningDrainedOutputRevalidatesRetainedScriptSourceAndTerminatesOnFailure()
    {
        using var cache = new TemporaryDirectory();
        string dll = WorkerBinaryLocator.LocateBackendWorkerDll();
        var compiler = new ScriptCompiler(Path.Combine(Path.GetDirectoryName(dll)!, "script-refs", "net10.0"), cache.Path);
        await using var pool = new GpuWorkerPool(new WorkerProcessOptions("dotnet", [dll]) { ScriptCompilationService = compiler });
        var project = CreateProject("Pinned", RgbaColor.Parse("#102030"));
        using var input = await PrepareDetachedAsync(project);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        const string stream = "tamper-test", host = "host-reuse";
        await using var worker = await GpuStreamWorkerSession.OpenAsync(pool, input, stream, host, "1",
            320, 180, false, Environment.ProcessId, transport: PreviewTransportKind.Shm, backendApi: "cpu",
            token: timeout.Token);
        string epoch = worker.Opened.ProducerEpoch;
        using var consumer = await ConnectAndHandshakeShmConsumerAsync(worker.BrokerPath, stream, host, epoch, worker.Handshake);
        string root = ReadRootDirectory(worker.SessionForTests);
        string source = Path.Combine(root, "source.bin");
        if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(source, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        var bytes = await File.ReadAllBytesAsync(source, timeout.Token);
        bytes[^1] ^= 1;
        await File.WriteAllBytesAsync(source, bytes, timeout.Token);
        await Assert.ThrowsAsync<WorkerProtocolException>(() => worker.ReplaceAsync(
            pool, input, host, "2", 640, 360, false, Environment.ProcessId, PreviewTransportKind.Shm, "cpu", null, timeout.Token));
        Assert.Equal(epoch, worker.Opened.ProducerEpoch);
        await worker.DisposeAsync();
        Assert.True(worker.TerminationConfirmed);
        Assert.False(Directory.Exists(root));
    }

    [Fact]
    public async Task DetachedConsumerRejectsHotUpdateAndReopensWithSameWorkerAfterDrain()
    {
        using TemporaryDirectory cacheDir = new();
        string dll = WorkerBinaryLocator.LocateBackendWorkerDll();
        var compiler = new ScriptCompiler(Path.Combine(Path.GetDirectoryName(dll)!, "script-refs", "net10.0"), cacheDir.Path);
        await using var pool = new GpuWorkerPool(new WorkerProcessOptions("dotnet", [dll]) { ScriptCompilationService = compiler });
        using var initial = await PrepareDetachedAsync(CreateProject("Original", RgbaColor.Parse("#102030")));
        using var next = await PrepareDetachedAsync(CreateProject("Edited", RgbaColor.Parse("#102030")));
        string streamId = "detached-" + Guid.NewGuid().ToString("N")[..8];
        const string host = "host-detached";
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var worker = await GpuStreamWorkerSession.OpenAsync(pool, initial, streamId, host, "1",
            320, 180, false, Environment.ProcessId, transport: PreviewTransportKind.Shm, backendApi: "cpu", token: timeout.Token);
        int pid = worker.Opened.WorkerPid;
        string epoch = worker.Opened.ProducerEpoch;
        string originalRoot = ReadRootDirectory(worker.SessionForTests);
        using var consumer = await ConnectAndHandshakeShmConsumerAsync(worker.BrokerPath, streamId, host, epoch, worker.Handshake);
        byte[] payload = JsonSerializer.SerializeToUtf8Bytes(new
        {
            type = "stop", protocolVersion = 1, streamId, hostInstanceId = host, producerEpoch = epoch,
            inputGeneration = "1", consumerEpoch = "1",
        });
        byte[] framed = new byte[4 + payload.Length];
        BinaryPrimitives.WriteUInt32LittleEndian(framed, (uint)payload.Length);
        payload.CopyTo(framed, 4);
        await consumer.WriteAsync(framed, timeout.Token);
        while ((await worker.ReadAsync(timeout.Token)).State != "stopped")
            await Task.Delay(10, timeout.Token);

        var failure = await Assert.ThrowsAsync<WorkerProtocolException>(() =>
            worker.HotUpdateInputAsync(pool, next, host, "2", false, null, timeout.Token));
        Assert.Equal("WorkerGpuStreamUnavailable", failure.Code);
        Assert.True(worker.IsWorkerAlive);
        Assert.True(Directory.Exists(originalRoot));
        Assert.Equal(1, worker.ProxyForTests.RetainedPreparedScriptInputCount);

        await worker.ReplaceAsync(pool, next, host, "2", 320, 180, false, Environment.ProcessId,
            PreviewTransportKind.Shm, "cpu", null, timeout.Token);
        Assert.Equal(pid, worker.Opened.WorkerPid);
        Assert.NotEqual(epoch, worker.Opened.ProducerEpoch);
        Assert.False(Directory.Exists(originalRoot));
        Assert.Equal(1, worker.ProxyForTests.RetainedPreparedScriptInputCount);
        using var reattached = await ConnectAndHandshakeShmConsumerAsync(worker.BrokerPath, streamId, host,
            worker.Opened.ProducerEpoch, worker.Handshake);
        await worker.DisposeAsync();
        Assert.True(worker.TerminationConfirmed);
    }

    internal static async Task<Stream> ConnectAndHandshakeShmConsumerAsync(
        string brokerPath,
        string streamId,
        string hostInstanceId,
        string producerEpoch,
        string handshake)
    {
        IDisposable? connection = null;
        try
        {
            Stream stream;
            if (OperatingSystem.IsWindows())
            {
                const string prefix = @"\\.\pipe\";
                Assert.StartsWith(prefix, brokerPath, StringComparison.Ordinal);
                var pipe = new NamedPipeClientStream(".", brokerPath[prefix.Length..], PipeDirection.InOut, PipeOptions.Asynchronous);
                connection = pipe;
                await pipe.ConnectAsync(5000);
                stream = pipe;
            }
            else
            {
                var socket = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
                connection = socket;
                await socket.ConnectAsync(new UnixDomainSocketEndPoint(brokerPath));
                stream = new NetworkStream(socket, ownsSocket: true);
                connection = stream;
            }

            byte[] payload = JsonSerializer.SerializeToUtf8Bytes(new
            {
                type = "hello",
                protocolVersion = 1,
                consumerId = "test-consumer",
                consumerEpoch = "1",
                streamId,
                hostInstanceId,
                producerEpoch,
                handshake,
                senderMonotonicNs = "1000",
            });
            byte[] framed = new byte[4 + payload.Length];
            BinaryPrimitives.WriteUInt32LittleEndian(framed.AsSpan(0, 4), (uint)payload.Length);
            payload.CopyTo(framed, 4);
            await stream.WriteAsync(framed);

            // 读取 helloAccepted 回执确认预览流已进入运行态。
            byte[] header = new byte[4];
            await stream.ReadExactlyAsync(header);
            uint replyLen = BinaryPrimitives.ReadUInt32LittleEndian(header);
            byte[] reply = new byte[replyLen];
            await stream.ReadExactlyAsync(reply);
            using JsonDocument doc = JsonDocument.Parse(reply);
            Assert.Equal("hello-accepted", doc.RootElement.GetProperty("type").GetString());
            return stream;
        }
        catch
        {
            connection?.Dispose();
            throw;
        }
    }

    private static string ReadRootDirectory(StaticWorkerSessionHandle handle)
    {
        Assert.NotNull(handle.PreparedInput);
        return JsonNode.Parse(handle.PreparedInput!.Input.Envelope.AsSpan(8))!.AsObject()["Root"]!.GetValue<string>();
    }

    internal static Project CreateProject(string text, RgbaColor backgroundColor)
    {
        var line = LyricLine.Create(
            "l1",
            text,
            new TimeRange(0, 1_000_000),
            TimingStatus.Edited,
            [LyricToken.Create("t1", text, new TimeRange(0, 1_000_000), TimingStatus.Edited)]);
        return Project.Create(
            "hot-swap-retire",
            Composition.Create(320, 180, FrameRate.Fps30, backgroundColor, outputDurationUs: 1_000_000),
            LyricsDocument.Create([line]));
    }

    internal static async Task<BackendPreparedProjectRuntimeInput> PrepareDetachedAsync(
        Project project,
        BackendPreparedProjectRuntimeInput? previewBasis = null)
    {
        var snapshot = ProjectSnapshot.FromProject(project);
        using var lease = BackendProjectRuntimeInputLease.CreateDetached(snapshot);
        lease.PreviewBasis = previewBasis;
        var result = await lease.PrepareAsync();
        Assert.True(result.Accepted);
        return result.Response!;
    }
}
