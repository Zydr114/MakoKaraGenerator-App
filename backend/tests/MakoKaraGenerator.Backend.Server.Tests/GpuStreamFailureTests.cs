using System.Net.Http.Json;
using System.Reflection;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Server.Tests;

// Mutates process-wide MAKO_PREVIEW_TRANSPORT; shares the process-environment collection.
[Collection("ProcessEnvironment")]
public sealed class GpuStreamFailureTests : PreviewTransportTestBase
{
    [Fact]
    public async Task Replacement_trace_spans_membership_wait_and_reports_rejection_without_identifiers()
    {
        await using Fixture fixture = await Fixture.Create();
        const string key = "MAKO_PREVIEW_DIAGNOSTICS", prefix = "PREVIEW_DIAGNOSTIC ", stream = "private-stream";
        string? original = Environment.GetEnvironmentVariable(key);
        TextWriter stderr = Console.Error;
        using var log = new StringWriter();
        var gate = (SemaphoreSlim)typeof(PreviewBackendService).GetField("_membership",
            BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(fixture.Service)!;
        try
        {
            Environment.SetEnvironmentVariable(key, "1");
            Console.SetError(log);
            await gate.WaitAsync();
            Task<BackendOperationResult<GpuPreviewStreamState>> request;
            try
            {
                request = fixture.Service.ReplaceGpuStreamAsync(fixture.Client.ClientId, stream,
                    new("1", fixture.Source, fixture.Metadata()));
                Assert.False(request.IsCompleted);
                Assert.Contains("\"begin\"", log.ToString());
                Assert.DoesNotContain("\"queue\"", log.ToString());
            }
            finally { gate.Release(); }
            var result = await request;
            Assert.False(result.Accepted);
            Assert.DoesNotContain(stream, log.ToString());
            var events = log.ToString().Split('\n').Where(line => line.StartsWith(prefix, StringComparison.Ordinal))
                .Select(line => JsonSerializer.Deserialize<JsonElement>(line[prefix.Length..]))
                .Where(e => e.GetProperty("operation").GetString() == "replace").ToArray();
            Assert.Equal(["begin", "queue", "finished"], events.Select(e => e.GetProperty("stage").GetString()));
            Assert.Single(events.Select(e => e.GetProperty("id").GetInt64()).Distinct());
            Assert.Equal(result.Error!.Code.ToString(), events[^1].GetProperty("code").GetString());
        }
        finally
        {
            Console.SetError(stderr);
            Environment.SetEnvironmentVariable(key, original);
        }
    }

    [Theory]
    [InlineData("CHANGE", "WorkerPackageProtocolInvalid", "通信协议校验失败")]
    [InlineData("CHANGE", "WorkerGpuStreamProtocolInvalid", "通信协议校验失败")]
    [InlineData("CREATE", "WorkerProtocolInvalid", "通信协议校验失败")]
    [InlineData("CHANGE", "WorkerPackageCompilationFailed", "效果包编译失败")]
    [InlineData("CHANGE", "WorkerGpuRenderCancellationTimeout", "未能及时停止")]
    [InlineData("CHANGE", "WorkerGpuConsumerTimeout", "传输超时")]
    [InlineData("CHANGE", "WorkerPackageRuntimeFailed", "更新失败")]
    [InlineData("CREATE", "WorkerPackageRuntimeFailed", "初始化失败")]
    public void Stream_failure_preserves_code_without_disclosing_worker_details(string stage, string code, string expected)
    {
        Assert.True(PreviewBackendService.TryMapGpuStreamException(stage,
            new WorkerProtocolException("private-path", code), false, out var failure));
        Assert.Equal(BackendErrorCode.PreviewUnavailable, failure!.Code);
        Assert.Equal(code, failure.FailureCode);
        Assert.Contains(expected, failure.Message);
        Assert.DoesNotContain("private-path", failure.Message);
    }

    [Fact]
    public void Stream_change_timeout_shutdown_and_broken_pipe_have_distinct_diagnostics()
    {
        Assert.True(PreviewBackendService.TryMapGpuStreamException("CHANGE", new OperationCanceledException(), false, out var change));
        Assert.Equal("GpuStreamChangeTimeout", change!.FailureCode);
        Assert.Contains("更新超时", change.Message);
        Assert.True(PreviewBackendService.TryMapGpuStreamException("CREATE", new TimeoutException(), false, out var open));
        Assert.Equal("GpuStreamOpenTimeout", open!.FailureCode);
        Assert.Contains("初始化超时", open.Message);
        Assert.True(PreviewBackendService.TryMapGpuStreamException("CHANGE", new OperationCanceledException(), true, out var shutdown));
        Assert.Equal(BackendErrorCode.SessionClosing, shutdown!.Code);
        Assert.True(PreviewBackendService.TryMapGpuStreamException("CHANGE", new EndOfStreamException(), false, out var eof));
        Assert.Equal("GpuStreamIoFailed", eof!.FailureCode);
        Assert.Contains("通信已中断", eof.Message);
    }

    [Fact]
    public async Task Consumer_failure_requires_claimed_exact_identity_and_terminates_only_owned_worker_without_reopening_quota()
    {
        await using Fixture fixture = await Fixture.Create();
        const string consumer = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        GpuPreviewStreamRegistry registry = new();
        typeof(PreviewBackendService).GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(fixture.Service, registry);
        typeof(PreviewBackendService).GetField("_desktopConsumer", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, DesktopConsumerIdentity.Create(consumer, secret, "123"));
        int stopped = 0;
        await using var pool = new GpuWorkerSparePool<WorkerProcessProxy>("isolation-fixture",
            () => new(new WorkerProcessOptions("unused", [], TimeSpan.FromSeconds(1))),
            (_, _) => Task.CompletedTask, _ => { Interlocked.Increment(ref stopped); return Task.CompletedTask; }, _ => true);
        var workerLease = await pool.AcquireAsync();
        GpuStreamWorkerOpened opened = new("stream", "1", "1", 64, 64, 3, 49152, 123, 0, 0, 0, 0, "device");
        GpuStreamWorkerSession worker = (GpuStreamWorkerSession)Activator.CreateInstance(typeof(GpuStreamWorkerSession),
            BindingFlags.Instance | BindingFlags.NonPublic, null,
            [workerLease.Worker, workerLease, new StaticWorkerSessionHandle(Guid.NewGuid(), "hash"), "unused", "1", "unused", "secret", opened], null)!;
        var state = new GpuPreviewStreamState("stream", "1", "1", "ready", fixture.Source, new(64, 64), PreviewAlphaMode.Straight,
            "vulkan", "1", "1", 3, 49152);
        using IDisposable reservation = registry.TryReserve(fixture.Client.ClientId, consumer)!;
        Assert.True(registry.Publish(reservation, state, new(fixture.Source, null!, null!), worker));
        Assert.False(await fixture.Service.AbortGpuConsumerAsync("stream", consumer, "host", "1", "1", secret));
        var entries = (System.Collections.IDictionary)typeof(GpuPreviewStreamRegistry).GetField("_entries", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(registry)!;
        object entry = entries["stream"]!;
        entry.GetType().GetField("Claimed", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(entry, true);
        foreach (var request in new[]
        {
            ("stream", consumer, "host", "1", "1", "wrong"), ("stream", "other", "host", "1", "1", secret),
            ("stream", consumer, "other", "1", "1", secret), ("other", consumer, "host", "1", "1", secret),
            ("stream", consumer, "host", "2", "1", secret), ("stream", consumer, "host", "1", "2", secret),
        }) Assert.False(await fixture.Service.AbortGpuConsumerAsync(request.Item1, request.Item2, request.Item3, request.Item4, request.Item5, request.Item6));
        Assert.Equal(0, stopped);
        Assert.True(await fixture.Service.AbortGpuConsumerAsync("stream", consumer, "host", "1", "1", secret));
        Assert.Equal(1, stopped); Assert.True(worker.TerminationConfirmed);
        Assert.Equal("GpuConsumerCompletionUnknown", registry.Read(fixture.Client.ClientId, "stream")!.FailureCode);
        Assert.Null(registry.Read(fixture.Client.ClientId, "stream")!.WorkerState);
        Assert.Null(registry.TryReserve(fixture.Client.ClientId, consumer));
        Assert.Null(registry.Claim(consumer, "stream", "1"));
        await workerLease.Worker.DisposeAsync();
    }

    [Fact]
    public async Task Drained_failure_preserves_diagnostics_across_reads_and_can_close_and_reopen_quota()
    {
        await using Fixture fixture = await Fixture.Create();
        string client = fixture.Client.ClientId;
        GpuPreviewStreamRegistry registry = new();
        typeof(PreviewBackendService).GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(fixture.Service, registry);
        await using var pool = new GpuWorkerSparePool<WorkerProcessProxy>("drained-fixture",
            () => new(new WorkerProcessOptions("unused", [], TimeSpan.FromSeconds(1))),
            (_, _) => Task.CompletedTask, worker => worker.DisposeAsync().AsTask(), _ => true);
        var workerLease = await pool.AcquireAsync();
        WorkerProcessProxy proxy = workerLease.Worker;
        GpuStreamWorkerOpened opened = new("stream", "1", "1", 64, 64, 3, 49152, 123, 0, 0, 0, 0, "device");
        GpuStreamWorkerSession worker = (GpuStreamWorkerSession)Activator.CreateInstance(typeof(GpuStreamWorkerSession),
            BindingFlags.Instance | BindingFlags.NonPublic, null,
            [proxy, workerLease, new StaticWorkerSessionHandle(Guid.NewGuid(), "hash"), "unused", "1", "unused", "secret", opened], null)!;
        typeof(GpuStreamWorkerSession).GetField("_disposeTask", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(worker, Task.CompletedTask);
        typeof(GpuStreamWorkerSession).GetField("_terminationConfirmed", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(worker, true);
        var source = fixture.Source;
        var state = new GpuPreviewStreamState("stream", "1", "1", "ready", source, new(64, 64), PreviewAlphaMode.Straight,
            "vulkan", "1", "1", 3, 49152);
        var input = new BackendPreviewPinnedInput(source, null!, null!);
        using IDisposable reservation = registry.TryReserve(client, "consumer")!;
        Assert.True(registry.Publish(reservation, state, input, worker));
        Assert.True(registry.TryBeginChange(client, "stream", "1", out _));
        GpuStreamDiagnosticSummary diagnostics = new(1, 0, 1, false, [new("error", "compile", "invalid source", null, null)]);
        GpuStreamWorkerState failed = new("failed", 7, "1", "reset", "paused", null, "authorError", true, diagnostics);
        Assert.True(registry.FailChange(client, "stream", worker, "authorError", failed));

        for (int i = 0; i < 3; i++)
        {
            var read = await fixture.Service.ReadGpuStreamAsync(client, "stream");
            Assert.Equal("authorError", read.Response!.FailureCode);
            Assert.Equal(failed, read.Response.WorkerState);
        }
        var closed = await fixture.Service.CloseGpuStreamAsync(client, "stream", new("1", fixture.Metadata()));
        Assert.Equal("closed", closed.Response!.RegistrationState);
        using IDisposable? retry = registry.TryReserve(client, "consumer");
        Assert.NotNull(retry);
        await proxy.DisposeAsync();
    }

    [Fact]
    public void Desktop_shm_preference_only_changes_the_automatic_vulkan_transport()
    {
        const string preference = "MAKO_PREVIEW_TRANSPORT_PREFERENCE";
        string? previous = Environment.GetEnvironmentVariable(preference);
        try
        {
            Environment.SetEnvironmentVariable(preference, "shm");
            Assert.Equal(PreviewTransportKind.Shm, GpuStreamWorkerSession.ResolveEffectiveTransport("cpu", envOverride: ""));
            Assert.Equal(PreviewTransportKind.Shm, GpuStreamWorkerSession.ResolveEffectiveTransport("vulkan", envOverride: ""));
            if (OperatingSystem.IsLinux())
                Assert.Equal(PreviewTransportKind.DmaBuf, GpuStreamWorkerSession.ResolveEffectiveTransport("vulkan", envOverride: "dma-buf"));

            Environment.SetEnvironmentVariable(preference, "dma-buf");
            Assert.Equal(PreviewTransportKind.Shm, GpuStreamWorkerSession.ResolveEffectiveTransport("cpu", envOverride: ""));
            Assert.Equal(OperatingSystem.IsLinux() ? PreviewTransportKind.DmaBuf : PreviewTransportKind.Shm,
                GpuStreamWorkerSession.ResolveEffectiveTransport("vulkan", envOverride: ""));
        }
        finally { Environment.SetEnvironmentVariable(preference, previous); }
    }

    [Fact]
    public async Task Explicit_dmabuf_transport_rejects_cpu_preview_stream_without_silent_fallback()
    {
        await using Fixture fixture = await Fixture.Create();
        const string consumer = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        GpuPreviewStreamRegistry registry = new();
        typeof(PreviewBackendService).GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(fixture.Service, registry);
        typeof(PreviewBackendService).GetField("_gpuWorkerOptions", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, new WorkerProcessOptions("unused", [], TimeSpan.FromSeconds(1)));
        typeof(PreviewBackendService).GetField("_desktopConsumer", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, DesktopConsumerIdentity.Create(consumer, secret, "123"));

        string? previous = Environment.GetEnvironmentVariable("MAKO_PREVIEW_TRANSPORT");
        string? previousPreference = Environment.GetEnvironmentVariable("MAKO_PREVIEW_TRANSPORT_PREFERENCE");
        try
        {
            Environment.SetEnvironmentVariable("MAKO_PREVIEW_TRANSPORT", "dma-buf");
            Environment.SetEnvironmentVariable("MAKO_PREVIEW_TRANSPORT_PREFERENCE", "shm");
            var result = await fixture.Service.CreateGpuStreamAsync(fixture.Client.ClientId,
                new(new(640, 360), PreviewAlphaMode.Opaque, "cpu", consumer, Source: fixture.Source, Metadata: fixture.Metadata()));
            Assert.False(result.Accepted);
            Assert.Equal(BackendErrorCode.CommandNotSupported, result.Error!.Code);
            Assert.Equal("PreviewTransportUnsupported", result.Error.FailureCode);

            if (OperatingSystem.IsWindows())
            {
                var winVulkan = await fixture.Service.CreateGpuStreamAsync(fixture.Client.ClientId,
                    new(new(640, 360), PreviewAlphaMode.Opaque, "vulkan", consumer, Source: fixture.Source, Metadata: fixture.Metadata()));
                Assert.False(winVulkan.Accepted);
                Assert.Equal(BackendErrorCode.PreviewUnavailable, winVulkan.Error!.Code);
                Assert.Equal("GpuPreviewUnsupportedPlatform", winVulkan.Error.FailureCode);
            }
        }
        finally
        {
            Environment.SetEnvironmentVariable("MAKO_PREVIEW_TRANSPORT", previous);
            Environment.SetEnvironmentVariable("MAKO_PREVIEW_TRANSPORT_PREFERENCE", previousPreference);
        }
    }

    [Fact]
    public async Task Claim_propagates_shm_transport_to_trusted_desktop_consumer()
    {
        await using Fixture fixture = await Fixture.Create();
        const string consumer = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        GpuPreviewStreamRegistry registry = new();
        typeof(PreviewBackendService).GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(fixture.Service, registry);
        typeof(PreviewBackendService).GetField("_desktopConsumer", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, DesktopConsumerIdentity.Create(consumer, secret, "123"));
        await using var pool = new GpuWorkerSparePool<WorkerProcessProxy>("claim-shm-fixture",
            () => new(new WorkerProcessOptions("unused", [], TimeSpan.FromSeconds(1))),
            (_, _) => Task.CompletedTask, worker => worker.DisposeAsync().AsTask(), _ => true);
        var workerLease = await pool.AcquireAsync();
        GpuStreamWorkerOpened opened = new("stream-shm", "1", "1", 640, 360, 3, 640UL * 360 * 4 * 3, 123, 0, 0, 0, 0, "",
            Transport: "shm", BackendApi: "cpu", PixelFormat: "bgra8888", StrideBytes: 640 * 4, ShmResourceName: "/dev/shm/mkg-shm-test");
        GpuStreamWorkerSession worker = (GpuStreamWorkerSession)Activator.CreateInstance(typeof(GpuStreamWorkerSession),
            BindingFlags.Instance | BindingFlags.NonPublic, null,
            [workerLease.Worker, workerLease, new StaticWorkerSessionHandle(Guid.NewGuid(), "hash"), "unused", "1", "/tmp/broker.sock", "secret", opened], null)!;
        typeof(GpuStreamWorkerSession).GetField("_disposeTask", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(worker, Task.CompletedTask);
        typeof(GpuStreamWorkerSession).GetField("_terminationConfirmed", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(worker, true);
        var state = new GpuPreviewStreamState("stream-shm", "1", "1", "ready", fixture.Source, new(640, 360),
            PreviewAlphaMode.Opaque, "cpu", "1", "1", 3, 640L * 360 * 4 * 3, Transport: "shm");
        using IDisposable reservation = registry.TryReserve(fixture.Client.ClientId, consumer)!;
        Assert.True(registry.Publish(reservation, state, new(fixture.Source, null!, null!), worker));

        // Validate state preserves explicit cpu/shm negotiation and unopened SHM cleanup path does not throw.
        GpuPreviewStreamState? observed = registry.Read(fixture.Client.ClientId, "stream-shm");
        Assert.NotNull(observed);
        Assert.Equal("cpu", observed!.Api);
        Assert.Equal("shm", observed.Transport);
        Assert.Equal("failed", observed.RegistrationState);
        Assert.Equal("GpuWorkerExited", observed.FailureCode);
        await workerLease.Worker.DisposeAsync();
    }

    private sealed class ThrowingRetentionLease : IDisposable
    {
        public int DisposeCount { get; private set; }
        public void Dispose() { DisposeCount++; throw new IOException("Simulated Windows handle lock"); }
    }

    [Fact]
    public async Task Close_releases_quota_after_confirmed_termination_even_when_protocol_and_retention_io_fail()
    {
        await using Fixture fixture = await Fixture.Create();
        string client = fixture.Client.ClientId;
        const string consumer = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        GpuPreviewStreamRegistry registry = new();
        typeof(PreviewBackendService).GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(fixture.Service, registry);
        typeof(PreviewBackendService).GetField("_desktopConsumer", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, DesktopConsumerIdentity.Create(consumer, secret, "123"));
        await using var pool = new GpuWorkerSparePool<WorkerProcessProxy>("close-fault-fixture",
            () => new(new WorkerProcessOptions("unused", [], TimeSpan.FromSeconds(1))),
            (_, _) => Task.CompletedTask, _ => Task.CompletedTask, _ => true);
        var workerLease = await pool.AcquireAsync();
        GpuStreamWorkerOpened opened = new("stream-close", "1", "1", 64, 64, 3, 49152, 123, 0, 0, 0, 0, "device",
            Transport: "shm", BackendApi: "cpu", PixelFormat: "bgra8888", StrideBytes: 256);
        GpuStreamWorkerSession worker = (GpuStreamWorkerSession)Activator.CreateInstance(typeof(GpuStreamWorkerSession),
            BindingFlags.Instance | BindingFlags.NonPublic, null,
            [workerLease.Worker, workerLease, new StaticWorkerSessionHandle(Guid.NewGuid(), "hash"), "unused", "1", "unused", "secret", opened], null)!;
        var throwingLease = new ThrowingRetentionLease();
        var state = new GpuPreviewStreamState("stream-close", "1", "1", "ready", fixture.Source, new(64, 64),
            PreviewAlphaMode.Opaque, "cpu", "1", "1", 3, 49152, Transport: "shm");
        using (IDisposable reservation = registry.TryReserve(client, consumer)!)
            Assert.True(registry.Publish(reservation, state, new(fixture.Source, null!, null!, throwingLease), worker));

        var closed = await fixture.Service.CloseGpuStreamAsync(client, "stream-close", new("1", fixture.Metadata()));
        Assert.True(closed.Accepted);
        Assert.Equal("closed", closed.Response!.RegistrationState);
        Assert.True(worker.TerminationConfirmed);
        Assert.Equal(1, throwingLease.DisposeCount);

        var listed = await fixture.Service.ReadGpuStreamsAsync(client);
        Assert.True(listed.Accepted);
        Assert.Empty(listed.Response!.Streams);
        using IDisposable? reopened = registry.TryReserve(client, consumer);
        Assert.NotNull(reopened);
        await workerLease.Worker.DisposeAsync();
    }

    [Fact]
    public async Task Quarantined_stream_appears_in_list_and_close_rejects_cleanly_without_reopening_quota()
    {
        await using Fixture fixture = await Fixture.Create();
        string client = fixture.Client.ClientId;
        const string consumer = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        GpuPreviewStreamRegistry registry = new();
        typeof(PreviewBackendService).GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(fixture.Service, registry);
        typeof(PreviewBackendService).GetField("_desktopConsumer", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, DesktopConsumerIdentity.Create(consumer, secret, "123"));
        int stopped = 0;
        await using var pool = new GpuWorkerSparePool<WorkerProcessProxy>("quarantine-close-fixture",
            () => new(new WorkerProcessOptions("unused", [], TimeSpan.FromSeconds(1))),
            (_, _) => Task.CompletedTask, _ => { Interlocked.Increment(ref stopped); return Task.CompletedTask; }, _ => true);
        var workerLease = await pool.AcquireAsync();
        GpuStreamWorkerOpened opened = new("stream-q", "1", "1", 64, 64, 3, 49152, 123, 0, 0, 0, 0, "device");
        GpuStreamWorkerSession worker = (GpuStreamWorkerSession)Activator.CreateInstance(typeof(GpuStreamWorkerSession),
            BindingFlags.Instance | BindingFlags.NonPublic, null,
            [workerLease.Worker, workerLease, new StaticWorkerSessionHandle(Guid.NewGuid(), "hash"), "unused", "1", "unused", "secret", opened], null)!;
        var state = new GpuPreviewStreamState("stream-q", "1", "1", "ready", fixture.Source, new(64, 64), PreviewAlphaMode.Opaque,
            "cpu", "1", "1", 3, 49152, Transport: "shm");
        using IDisposable reservation = registry.TryReserve(client, consumer)!;
        Assert.True(registry.Publish(reservation, state, new(fixture.Source, null!, null!), worker));
        var entries = (System.Collections.IDictionary)typeof(GpuPreviewStreamRegistry)
            .GetField("_entries", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(registry)!;
        entries["stream-q"]!.GetType().GetField("Claimed", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(entries["stream-q"], true);
        Assert.True(await fixture.Service.AbortGpuConsumerAsync("stream-q", consumer, "host", "1", "1", secret));
        Assert.Equal(1, stopped);

        var listed = await fixture.Service.ReadGpuStreamsAsync(client);
        Assert.True(listed.Accepted);
        Assert.Single(listed.Response!.Streams);
        Assert.True(listed.Response.Streams[0].Quarantined);
        Assert.Equal("GpuConsumerCompletionUnknown", listed.Response.Streams[0].FailureCode);

        var closeAttempt = await fixture.Service.CloseGpuStreamAsync(client, "stream-q", new("1", fixture.Metadata()));
        Assert.False(closeAttempt.Accepted);
        Assert.Equal(BackendErrorCode.PreviewUnavailable, closeAttempt.Error!.Code);
        Assert.Equal("GpuConsumerCompletionUnknown", closeAttempt.Error.FailureCode);
        Assert.Equal(1, stopped);
        Assert.Null(registry.TryReserve(client, consumer));
        await workerLease.Worker.DisposeAsync();
    }

    [Fact]
    public async Task Project_closed_notification_drains_non_quarantined_gpu_streams_for_project()
    {
        await using Fixture fixture = await Fixture.Create();
        string client = fixture.Client.ClientId;
        const string consumer = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        GpuPreviewStreamRegistry registry = new();
        typeof(PreviewBackendService).GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(fixture.Service, registry);
        typeof(PreviewBackendService).GetField("_desktopConsumer", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, DesktopConsumerIdentity.Create(consumer, secret, "123"));
        await using var pool = new GpuWorkerSparePool<WorkerProcessProxy>("project-drain-fixture",
            () => new(new WorkerProcessOptions("unused", [], TimeSpan.FromSeconds(1))),
            (_, _) => Task.CompletedTask, _ => Task.CompletedTask, _ => true);
        var workerLease = await pool.AcquireAsync();
        GpuStreamWorkerOpened opened = new("stream-proj", "1", "1", 64, 64, 3, 49152, 123, 0, 0, 0, 0, "device",
            Transport: "shm", BackendApi: "cpu", PixelFormat: "bgra8888", StrideBytes: 256);
        GpuStreamWorkerSession worker = (GpuStreamWorkerSession)Activator.CreateInstance(typeof(GpuStreamWorkerSession),
            BindingFlags.Instance | BindingFlags.NonPublic, null,
            [workerLease.Worker, workerLease, new StaticWorkerSessionHandle(Guid.NewGuid(), "hash"), "unused", "1", "unused", "secret", opened], null)!;
        var state = new GpuPreviewStreamState("stream-proj", "1", "1", "ready", fixture.Source, new(64, 64), PreviewAlphaMode.Opaque,
            "cpu", "1", "1", 3, 49152, Transport: "shm");
        using (IDisposable reservation = registry.TryReserve(client, consumer)!)
            Assert.True(registry.Publish(reservation, state, new(fixture.Source, null!, null!), worker));

        BackendOperationResult<JobResponse> close = await fixture.Projects.StartCloseAsync(client,
            fixture.Project.ProjectSessionId, new("0", Policy: "discard", Metadata: fixture.Metadata()));
        Assert.True(close.Accepted);
        await WaitUntil(() => fixture.Projects.ReadJob(client, close.Response!.JobId).Response!.State == "succeeded");

        var listed = await fixture.Service.ReadGpuStreamsAsync(client);
        Assert.True(listed.Accepted);
        Assert.Empty(listed.Response!.Streams);
        using IDisposable? reopened = registry.TryReserve(client, consumer);
        Assert.NotNull(reopened);
        await workerLease.Worker.DisposeAsync();
    }

    [Fact]
    public async Task Gpu_stream_requires_exactly_one_of_source_or_template_source_and_validates_workshop_template_sample()
    {
        await using Fixture fixture = await Fixture.Create();
        fixture.Projects.ConfigureTemplateLibrary();
        string client = fixture.Client.ClientId;
        const string consumer = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", secret = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        GpuPreviewStreamRegistry registry = new();
        typeof(PreviewBackendService).GetField("_gpuStreams", BindingFlags.Instance | BindingFlags.NonPublic)!.SetValue(fixture.Service, registry);
        typeof(PreviewBackendService).GetField("_gpuWorkerOptions", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, new WorkerProcessOptions("unused", [], TimeSpan.FromSeconds(1)));
        typeof(PreviewBackendService).GetField("_desktopConsumer", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(fixture.Service, DesktopConsumerIdentity.Create(consumer, secret, "123"));

        var library = (await fixture.Http.GetFromJsonAsync<TemplateListResponse>(TemplateRoot + "/builtin/templates", Json))!;
        var template = Assert.Single(library.Templates, item => item.TemplateId == "builtin:line-classic");
        var templateSource = new TemplatePreviewSourceDto("savedTemplate", "builtin", library.Revision, template.TemplateId, template.TemplateRevision);
        var gpuTemplate = new GpuPreviewTemplateSourceDto(templateSource, TemplatePreviewLimits.SingleLineSampleId, "line");

        // 两者都空 -> InvalidRequest
        var neither = await fixture.Service.CreateGpuStreamAsync(client,
            new(new(640, 360), PreviewAlphaMode.Opaque, "cpu", consumer, Source: null, Metadata: fixture.Metadata(), TemplateSource: null));
        Assert.False(neither.Accepted);
        Assert.Equal(BackendErrorCode.InvalidRequest, neither.Error!.Code);

        // 两者同时提供 -> InvalidRequest
        var both = await fixture.Service.CreateGpuStreamAsync(client,
            new(new(640, 360), PreviewAlphaMode.Opaque, "cpu", consumer, Source: fixture.Source, Metadata: fixture.Metadata(), TemplateSource: gpuTemplate));
        Assert.False(both.Accepted);
        Assert.Equal(BackendErrorCode.InvalidRequest, both.Error!.Code);

        // 替换接口同样要求严格二选一
        var replaceNeither = await fixture.Service.ReplaceGpuStreamAsync(client, "missing",
            new("1", null, fixture.Metadata(), TemplateSource: null));
        Assert.False(replaceNeither.Accepted);
        Assert.Equal(BackendErrorCode.InvalidRequest, replaceNeither.Error!.Code);
        var replaceBoth = await fixture.Service.ReplaceGpuStreamAsync(client, "missing",
            new("1", fixture.Source, fixture.Metadata(), TemplateSource: gpuTemplate));
        Assert.False(replaceBoth.Accepted);
        Assert.Equal(BackendErrorCode.InvalidRequest, replaceBoth.Error!.Code);

        // default-v1 不允许走工坊连续流
        var badSample = await fixture.Service.CreateGpuStreamAsync(client,
            new(new(640, 360), PreviewAlphaMode.Opaque, "cpu", consumer, Source: null, Metadata: fixture.Metadata(),
                TemplateSource: new(templateSource, TemplatePreviewLimits.DefaultSampleId)));
        Assert.False(badSample.Accepted);
        Assert.Equal(BackendErrorCode.InvalidRequest, badSample.Error!.Code);

        // 无效目标在进入 Worker 前被拒绝
        var badTarget = await fixture.Service.CreateGpuStreamAsync(client,
            new(new(640, 360), PreviewAlphaMode.Opaque, "cpu", consumer, Source: null, Metadata: fixture.Metadata(),
                TemplateSource: new(templateSource, TemplatePreviewLimits.SingleLineSampleId, "token")));
        Assert.False(badTarget.Accepted);
        Assert.Equal("TemplateSampleTargetUnavailable", badTarget.Error!.FailureCode);

        // 严格 GPU JSON 反序列化（与 /api/v1/gpu-preview-streams 端点使用完全相同的 StrictGpuRequestJson）：
        // 省略 source 仅传 templateSource（savedTemplate、static draft 与 full draft）必须成功反序列化并进入业务校验
        var strictGpuJson = (System.Text.Json.JsonSerializerOptions)typeof(ServerEndpoints)
            .GetField("StrictGpuRequestJson", BindingFlags.Static | BindingFlags.NonPublic)!.GetValue(null)!;

        string savedJson = System.Text.Json.JsonSerializer.Serialize(new
        {
            templateSource = new
            {
                source = new { kind = "savedTemplate", libraryId = "builtin", libraryRevision = library.Revision, templateId = template.TemplateId, templateRevision = template.TemplateRevision },
                sampleId = TemplatePreviewLimits.SingleLineSampleId,
                targetKey = "token",
            },
            size = new { width = 640, height = 360 },
            alphaMode = "opaque",
            api = "cpu",
            consumerId = consumer,
            metadata = fixture.Metadata(),
        }, Json);
        var parsedSaved = System.Text.Json.JsonSerializer.Deserialize<GpuPreviewStreamCreateRequest>(savedJson, strictGpuJson);
        Assert.NotNull(parsedSaved);
        Assert.Null(parsedSaved!.Source);
        Assert.NotNull(parsedSaved.TemplateSource);
        var parsedSavedResult = await fixture.Service.CreateGpuStreamAsync(client, parsedSaved);
        Assert.Equal("TemplateSampleTargetUnavailable", parsedSavedResult.Error!.FailureCode);

        var detail = (await fixture.Http.GetFromJsonAsync<TemplateDetailResponse>(
            TemplateRoot + $"/builtin/templates/detail?expectedRevision={library.Revision}&templateId={template.TemplateId}&definitionFormat=full", Json))!;
        string fullDraftJson = System.Text.Json.JsonSerializer.Serialize(new
        {
            templateSource = new
            {
                source = new { kind = "draft", draftRevision = "draft-1", definitionFormat = "full", definition = detail.Definition },
                sampleId = TemplatePreviewLimits.SingleLineSampleId,
                targetKey = "token",
            },
            size = new { width = 640, height = 360 },
            alphaMode = "opaque",
            api = "cpu",
            consumerId = consumer,
            metadata = fixture.Metadata(),
        }, Json);
        var parsedFullDraft = System.Text.Json.JsonSerializer.Deserialize<GpuPreviewStreamCreateRequest>(fullDraftJson, strictGpuJson);
        Assert.NotNull(parsedFullDraft);
        Assert.Null(parsedFullDraft!.Source);
        Assert.NotNull(parsedFullDraft.TemplateSource);
        var parsedDraftResult = await fixture.Service.CreateGpuStreamAsync(client, parsedFullDraft);
        Assert.Equal("TemplateSampleTargetUnavailable", parsedDraftResult.Error!.FailureCode);

        string replaceJson = System.Text.Json.JsonSerializer.Serialize(new
        {
            expectedStreamRevision = "1",
            templateSource = new
            {
                source = new { kind = "savedTemplate", libraryId = "builtin", libraryRevision = library.Revision, templateId = template.TemplateId, templateRevision = template.TemplateRevision },
                sampleId = TemplatePreviewLimits.SingleLineSampleId,
                targetKey = "line",
            },
            metadata = fixture.Metadata(),
        }, Json);
        var parsedReplace = System.Text.Json.JsonSerializer.Deserialize<GpuPreviewStreamReplaceRequest>(replaceJson, strictGpuJson);
        Assert.NotNull(parsedReplace);
        Assert.Null(parsedReplace!.Source);
        Assert.NotNull(parsedReplace.TemplateSource);
        var parsedReplaceResult = await fixture.Service.ReplaceGpuStreamAsync(client, "missing", parsedReplace);
        Assert.Equal(BackendErrorCode.SessionNotFound, parsedReplaceResult.Error!.Code);

        // RegisterPreparedInputAsync 接受 template 固定来源登记
        var templatePinned = new BackendPreviewPinnedInput(
            new("template", "builtin:line-classic", $"{library.Revision}:{template.TemplateRevision}",
                new(TemplatePreviewLimits.SingleLineSampleId, "line")),
            null!, null!);
        var registered = await fixture.Projects.RegisterPreparedInputAsync(client, templatePinned,
            () => BackendOperationResult<string>.Success("ok"));
        Assert.True(registered.Accepted);
        Assert.Equal("ok", registered.Response);
    }
}
