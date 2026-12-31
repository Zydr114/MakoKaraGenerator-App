using System.Collections.Concurrent;
using System.Globalization;
using System.Reflection;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class GpuStreamSessionTests
{
    private static readonly GpuStreamWorkerOpen Open = new("stream", "host", "1", 16, 16, true, 1024 * 1024, 123, "/unused", new('a', 64));
    private static readonly GpuDeviceIdentity Device = new("fixture", 1, 2, 226, 128, new('0', 32));
    private static readonly GpuFramePoolInfo Pool = new(1, 2, 16, 16, 3, 12288, Device);
    private static GpuRenderFrame Frame(Lease lease, long time = 0) => new(new() { PixelWidth = 16, PixelHeight = 16 }, time, lease);

    [Fact]
    public async Task SwapInputAsyncHotUpdatesGenerationEmitsNotificationDrainsPreviousLeaseAndRendersNewFrame()
    {
        using var channel = new Channel();
        var oldLease = new Lease(1);
        var newLease = new Lease(2);
        int newRenderCalls = 0;
        await using var stream = new GpuStreamSession(Open, Pool, channel,
            (time, _, _) => ValueTask.FromResult(Frame(oldLease, time)), false);

        channel.Control(1, "initial", 123);
        var firstFrame = await channel.Wait("frame", 1);
        Assert.Equal("1", firstFrame.GetProperty("inputGeneration").GetString());
        Assert.Equal(123, firstFrame.GetProperty("timeUs").GetInt64());

        // 保持旧代次帧尚未归还（在途状态），立即触发热更新到 inputGeneration=2。
        await stream.SwapInputAsync("2", (_, _) => Task.FromResult<Func<long, ulong, CancellationToken, ValueTask<PreviewRenderFrame>>>(
            (time, _, _) =>
            {
                Interlocked.Increment(ref newRenderCalls);
                var timings = new PreviewFrameTimings(1, 0);
                return ValueTask.FromResult(new PreviewRenderFrame(
                    new() { PixelWidth = 16, PixelHeight = 16 }, time,
                    DmaBufPreviewPort.AdaptGpuLease(newLease), timings));
            }), CancellationToken.None);

        var updated = await channel.Wait("input-updated", 1);
        Assert.Equal("1", updated.GetProperty("previousInputGeneration").GetString());
        Assert.Equal("2", updated.GetProperty("inputGeneration").GetString());

        // 暂停模式下热更新应自动渲染新代次首帧，无需客户端重发控制包。
        var secondFrame = await channel.Wait("frame", 2);
        Assert.Equal("2", secondFrame.GetProperty("inputGeneration").GetString());
        Assert.Equal(123, secondFrame.GetProperty("timeUs").GetInt64());
        Assert.Equal(1, Volatile.Read(ref newRenderCalls));

        // 在途旧代次帧与新代次帧均可按各自原 inputGeneration 精确归还。
        channel.Release(firstFrame);
        channel.Release(secondFrame);
        Assert.True(await stream.StopAsync(CancellationToken.None));
        Assert.True(oldLease.Released);
        Assert.True(newLease.Released);
    }

    [Fact]
    public async Task InputUpdateBackpressureStopsRenderingAndDrainsAcknowledgedGeneration()
    {
        using var channel = new Channel { BlockUpdates = true };
        var oldLease = new Lease(1);
        int renders = 0;
        await using var stream = new GpuStreamSession(Open, Pool, channel,
            (time, _, _) => ValueTask.FromResult(Frame(oldLease, time)), false);
        channel.Control(1);
        var frame = await channel.Wait("frame", 1);
        var failure = await Assert.ThrowsAsync<WorkerProtocolException>(() => stream.SwapInputAsync("2",
            (_, _) => Task.FromResult<Func<long, ulong, CancellationToken, ValueTask<PreviewRenderFrame>>>(
                (_, _, _) =>
                {
                    Interlocked.Increment(ref renders);
                    throw new InvalidOperationException("确认失败后不得再渲染。");
                }), CancellationToken.None));
        Assert.Equal("WorkerGpuControlBackpressure", failure.Code);
        Assert.False(oldLease.Released);
        channel.Release(frame);
        var failed = await channel.Wait("failed", 1).WaitAsync(TimeSpan.FromSeconds(3));
        Assert.Equal(0, Volatile.Read(ref renders));
        Assert.Equal("1", failed.GetProperty("inputGeneration").GetString());
        Assert.Equal(failure.Code, failed.GetProperty("code").GetString());
        Assert.True(failed.GetProperty("drained").GetBoolean());
        Assert.True(await stream.StopAsync(CancellationToken.None));
        Assert.True(oldLease.Released);
        Assert.False(oldLease.Quarantined);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task PackageSessionOwnsCommittedRuntimeUntilCloseAfterInputUpdateBackpressure(bool rebuild)
    {
        // 运行真实 CPU 预览会话和硬件移交，只将桌面端通道换成确定性背压。
        await using var worker = new PackageRenderSession("cpu", enableGpuPreview: true);
        byte[] initial = Input(16, 0);
        Guid id = Guid.NewGuid();
        string hash = WorkerProtocol.ComputeSha256(initial);
        Task<WorkerMessage> Execute(string kind, byte[] payload, long sequence) =>
            worker.ExecuteAsync(new(kind, Guid.NewGuid().ToString("N"), WorkerProtocol.ComputeSha256(payload), payload,
                sessionId: id.ToString("N"), sourceSha256: hash, frameSequence: sequence), CancellationToken.None);
        await Execute(ProjectRuntimeInputWorkerContract.OpenKind, PackageRenderWorkerContract.EncodeOpen(id, initial), 0);
        var previous = (IPreviewRenderSession)Field("_session").GetValue(worker)!;
        using var channel = new Channel { BlockUpdates = true };
        var stream = new GpuStreamSession(Open, Pool, channel, (_, _, _) => throw new InvalidOperationException(), false);
        Field("_gpuStream").SetValue(worker, stream);
        Field("_gpuOpen").SetValue(worker, Open);
        await channel.Wait("clock-calibrated", 1);

        byte[] changed = Input(rebuild ? 32 : 16, 128);
        var update = new GpuStreamWorkerUpdateInput(Open.StreamId, Open.HostInstanceId, "1", "1", "2",
            Guid.NewGuid(), WorkerProtocol.ComputeSha256(changed), Open.TransparentBackground, false);
        var error = await Assert.ThrowsAsync<WorkerProtocolException>(() => Execute(GpuStreamWorkerContract.UpdateInputKind,
            GpuStreamWorkerContract.EncodeUpdateInput(update, changed), 1));
        Assert.Equal("WorkerGpuControlBackpressure", error.Code);
        var active = (IPreviewRenderSession)Field("_session").GetValue(worker)!;
        Assert.Equal(rebuild, !ReferenceEquals(previous, active));
        Assert.True(active.SupportsPreviewFrames);
        var runtime = (ProjectRuntimeInput)Field("_runtimeInput").GetValue(worker)!;
        Assert.Equal(changed, runtime.Source.ToArray());
        Assert.Same(runtime.Snapshot, Field("_snapshot").GetValue(worker));

        // 消费者和 Host 尚未收到切换成功的回包，仍须以原身份完成排空和最终清理。
        var closed = await Execute(GpuStreamWorkerContract.CloseKind,
            GpuStreamWorkerContract.Encode(new GpuStreamWorkerClose(Open.StreamId, "1", "1")), 2);
        Assert.True(GpuStreamWorkerContract.Decode<GpuStreamWorkerClosed>(closed.Payload).Drained);
        await Execute(PackageRenderWorkerContract.CloseKind, PackageRenderWorkerContract.EncodeClose(id, hash, 3), 3);
        Assert.False(active.SupportsPreviewFrames);
        Assert.Null(Field("_runtimeInput").GetValue(worker));
        Assert.Null(Field("_continuation").GetValue(worker));

        static FieldInfo Field(string name) =>
            typeof(PackageRenderSession).GetField(name, BindingFlags.NonPublic | BindingFlags.Instance)!;
        static byte[] Input(int width, byte red) => ProjectRuntimeInputCodec.Encode(ProjectSnapshot.FromProject(
            Project.Create("swap", Composition.Create(width, 16, FrameRate.Fps30, new(red, 0, 0, 255),
                outputDurationUs: 500_000), LyricsDocument.Create([]))), null);
    }

    [Fact]
    public async Task NativeStateMeasuresRenderMailboxTargetsAndActualPoolOccupancy()
    {
        using var channel = new Channel();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var ready = new TaskCompletionSource<GpuRenderFrame>(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var stream = new GpuStreamSession(Open, Pool with { RetainedAllocationBytes = 24576 }, channel, (time, seq, _) =>
        {
            if (seq == 1) { started.SetResult(); return new(ready.Task); }
            return ValueTask.FromResult(Frame(new Lease(seq), time));
        }, false);
        channel.ReadState();
        var empty = await channel.Wait("state", 1);
        Assert.Equal(0, empty.GetProperty("executingRender").GetInt32());
        Assert.Equal(0, empty.GetProperty("pendingControls").GetInt32());
        Assert.Equal(0, empty.GetProperty("peaks").GetProperty("executingRender").GetInt32());
        Assert.Equal(3, empty.GetProperty("slotCount").GetInt32());
        Assert.Equal(Pool.AllocationBytes, empty.GetProperty("actualAllocationBytes").GetUInt64());
        Assert.Equal(24576ul, empty.GetProperty("retainedAllocationBytes").GetUInt64());

        channel.Control(1);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(3));
        channel.ControlAndReadState(2, "seek", 100);
        var pending = await channel.Wait("state", 2);
        Assert.Equal(1, pending.GetProperty("executingRender").GetInt32());
        Assert.Equal(1, pending.GetProperty("pendingControls").GetInt32());
        Assert.Equal(0, pending.GetProperty("outstanding").GetInt32());
        await channel.Wait("control-applied", 2);
        channel.ReadState();
        var target = await channel.Wait("state", 3);
        Assert.Equal(0, target.GetProperty("pendingControls").GetInt32());
        Assert.Equal(1, target.GetProperty("pendingRenderTargets").GetInt32());

        ready.SetResult(Frame(new Lease(1)));
        var frames = new List<JsonElement> { await channel.Wait("frame", 1) };
        for (int seq = 3; seq <= 4; seq++)
        {
            channel.Control(seq, "seek", seq * 100);
            frames.Add(await channel.Wait("frame", seq - 1));
        }
        channel.Control(5, "seek", 500);
        await channel.Wait("control-applied", 5);
        channel.ReadState();
        var full = await channel.Wait("state", 4);
        Assert.Equal(0, full.GetProperty("executingRender").GetInt32());
        Assert.Equal(0, full.GetProperty("pendingControls").GetInt32());
        Assert.Equal(1, full.GetProperty("pendingRenderTargets").GetInt32());
        Assert.Equal(3, full.GetProperty("outstanding").GetInt32());
        var peaks = full.GetProperty("peaks");
        Assert.Equal(1, peaks.GetProperty("executingRender").GetInt32());
        Assert.Equal(1, peaks.GetProperty("pendingControls").GetInt32());
        Assert.Equal(1, peaks.GetProperty("pendingRenderTargets").GetInt32());
        Assert.Equal(3, peaks.GetProperty("outstanding").GetInt32());

        channel.Release(frames[0]);
        frames.Add(await channel.Wait("frame", 4));
        channel.ReadState();
        var resumed = await channel.Wait("state", 5);
        Assert.Equal(0, resumed.GetProperty("pendingRenderTargets").GetInt32());
        Assert.Equal(3, resumed.GetProperty("outstanding").GetInt32());
        foreach (var frame in frames.Skip(1)) channel.Release(frame);
        channel.ReadState();
        var drained = await channel.Wait("state", 6);
        Assert.Equal(0, drained.GetProperty("outstanding").GetInt32());
        Assert.Equal(3, drained.GetProperty("peaks").GetProperty("outstanding").GetInt32());
        Assert.True(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(3)));
    }

    [Fact]
    public async Task StopWaitsForExactOldTimelineRelease()
    {
        using var channel = new Channel();
        var leases = new ConcurrentQueue<Lease>();
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, seq, _) =>
        {
            var lease = new Lease(seq); leases.Enqueue(lease); return ValueTask.FromResult(Frame(lease, time));
        }, false);
        channel.Control(1, "first", 100);
        var first = await channel.Wait("frame", 1);
        channel.Control(2, "seek", 50);
        var second = await channel.Wait("frame", 2);
        Assert.Equal("1", first.GetProperty("timelineEpoch").GetString());
        Assert.Equal("2", second.GetProperty("timelineEpoch").GetString());
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        Task<bool> stopping = stream.StopAsync(timeout.Token);
        await Task.Delay(15, timeout.Token);
        Assert.False(stopping.IsCompleted);
        channel.Release(first); channel.Release(second);
        Assert.True(await stopping);
        Assert.All(leases, lease => Assert.True(lease.Released));
        Assert.True(stream.ReadState().Drained);
        Assert.Equal("stopped", stream.ReadState().State);
    }

    [Fact]
    public async Task NewControlDiscardsOldReadyAndKeepsCapturedIdentity()
    {
        using var channel = new Channel();
        var ready = new TaskCompletionSource<GpuRenderFrame>(TaskCreationOptions.RunContinuationsAsynchronously);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var oldLease = new Lease(1); var newLease = new Lease(2);
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, seq, _) =>
        {
            if (seq == 1) { started.TrySetResult(); return new(ready.Task); }
            return ValueTask.FromResult(Frame(newLease, time));
        }, false);
        channel.Control(1, "first", 100);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(3));
        channel.Control(2, "seek", 50);
        await channel.Wait("control-applied", 2);
        ready.SetResult(Frame(oldLease, 100));
        var published = await channel.Wait("frame", 1);
        Assert.Equal(2, published.GetProperty("controlSeq").GetInt64());
        Assert.Equal(50, published.GetProperty("timeUs").GetInt64());
        Assert.Equal(2, published.GetProperty("frameSeq").GetInt64());
        Assert.Equal("seek", published.GetProperty("timelineResetId").GetString());
        Assert.True(oldLease.Disposed); Assert.False(oldLease.Exported);
        Assert.True(long.Parse(published.GetProperty("producerReadyMonotonicNs").GetString()!, CultureInfo.InvariantCulture) >=
            long.Parse(published.GetProperty("renderStartMonotonicNs").GetString()!, CultureInfo.InvariantCulture));
        channel.Release(published);
        Assert.True(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(3)));
    }

    [Fact]
    public async Task RapidPausedSeekCancelsStaleRenderAndCoalescesToLastPositionOnSameTimeline()
    {
        using var channel = new Channel { AutoReleaseFrames = true };
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cancelled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var calls = new ConcurrentQueue<long>();
        await using var stream = new GpuStreamSession(Open, Pool, channel, async (time, seq, token) =>
        {
            calls.Enqueue(time);
            if (seq == 1)
            {
                started.SetResult();
                try { await Task.Delay(Timeout.Infinite, token); }
                catch (OperationCanceledException) { cancelled.SetResult(); throw; }
            }
            token.ThrowIfCancellationRequested();
            return Frame(new Lease(seq), time);
        }, false);
        channel.Control(1, time: 100);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(3));
        channel.SeekBurst();
        await cancelled.Task.WaitAsync(TimeSpan.FromSeconds(3));
        var frame = await channel.Wait("frame", 1);
        Assert.Equal(4, frame.GetProperty("controlSeq").GetInt64());
        Assert.Equal(400, frame.GetProperty("timeUs").GetInt64());
        Assert.Equal([100L, 400L], calls.ToArray());
        Assert.True(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(3)));
    }

    [Fact]
    public async Task StopCancelsObsoleteRenderButStillWaitsForPublishedLease()
    {
        using var channel = new Channel();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cancelled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var lease = new Lease(1);
        await using var stream = new GpuStreamSession(Open, Pool, channel, async (time, seq, token) =>
        {
            if (seq == 1) return Frame(lease, time);
            started.SetResult();
            try { await Task.Delay(Timeout.Infinite, token); }
            catch (OperationCanceledException) { cancelled.SetResult(); throw; }
            throw new InvalidOperationException();
        }, false);
        channel.Control(1);
        var first = await channel.Wait("frame", 1);
        channel.Control(2, "seek", 500);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(3));
        var stopped = stream.StopAsync(CancellationToken.None);
        await cancelled.Task.WaitAsync(TimeSpan.FromSeconds(3));
        Assert.False(stopped.IsCompleted);
        Assert.False(lease.Released);
        channel.Release(first);
        Assert.True(await stopped.WaitAsync(TimeSpan.FromSeconds(3)));
        Assert.True(lease.Released);
    }

    [Fact]
    public async Task SwapDoesNotDisposeUnsentExportedLeaseAndCancelledSwapCannotPublish()
    {
        using var channel = new Channel { BlockFrames = true };
        var oldLease = new Lease(1);
        var newLease = new Lease(2);
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, _, _) =>
            ValueTask.FromResult(Frame(oldLease, time)), false);
        channel.Control(1);
        await channel.Blocked.Task.WaitAsync(TimeSpan.FromSeconds(3));

        using var token = new CancellationTokenSource();
        var cancelledSwap = stream.SwapInputAsync("2", (_, _) => throw new InvalidOperationException(), token.Token);
        token.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelledSwap);
        var swap = stream.SwapInputAsync("2", (_, _) => Task.FromResult<Func<long, ulong, CancellationToken, ValueTask<PreviewRenderFrame>>>(
            (time, _, _) => ValueTask.FromResult(new PreviewRenderFrame(
                new() { PixelWidth = 16, PixelHeight = 16 }, time,
                DmaBufPreviewPort.AdaptGpuLease(newLease), new PreviewFrameTimings(1, 0)))), CancellationToken.None);
        Assert.False(oldLease.Disposed);
        Assert.False(swap.IsCompleted);
        channel.BlockFrames = false;
        var oldPacket = await channel.Wait("frame", 1);
        await swap.WaitAsync(TimeSpan.FromSeconds(3));
        var newPacket = await channel.Wait("frame", 2);
        Assert.Equal("1", oldPacket.GetProperty("inputGeneration").GetString());
        Assert.Equal("2", newPacket.GetProperty("inputGeneration").GetString());
        Assert.False(oldLease.Released);
        channel.Release(oldPacket);
        channel.Release(newPacket);
        Assert.True(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(3)));
        Assert.True(oldLease.Released && newLease.Released);
    }

    [Fact]
    public async Task ClockCorrectionKeepsInflightFrameWithItsCapturedControl()
    {
        using var channel = new Channel { AutoReleaseFrames = true };
        var ready = new TaskCompletionSource<GpuRenderFrame>(TaskCreationOptions.RunContinuationsAsynchronously);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var lease = new Lease(1);
        CancellationToken firstToken = default;
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, seq, token) =>
        {
            if (seq == 1) { firstToken = token; started.TrySetResult(); return new(ready.Task); }
            return ValueTask.FromResult(Frame(new Lease(seq), time));
        }, false);
        channel.Control(1, mode: "playing");
        await started.Task.WaitAsync(TimeSpan.FromSeconds(3));
        channel.Control(2, time: 1000, mode: "playing");
        await channel.Wait("control-applied", 2);
        Assert.False(firstToken.IsCancellationRequested);
        ready.SetResult(Frame(lease, 0));
        var frame = await channel.Wait("frame", 1);
        Assert.Equal(1, frame.GetProperty("controlSeq").GetInt64());
        Assert.Equal("1", frame.GetProperty("timelineEpoch").GetString());
        Assert.True(lease.Exported);
        Assert.True(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(3)));
    }

    [Fact]
    public async Task SlowClockPongIsRetriedInsteadOfReportingUncalibrated()
    {
        using var channel = new Channel { AutoReleaseFrames = true, SlowPongs = 2 };
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, seq, _) => ValueTask.FromResult(Frame(new Lease(seq), time)), false);
        var calibrated = await channel.Wait("clock-calibrated", 1);
        Assert.True(calibrated.GetProperty("calibrated").GetBoolean());
        Assert.Equal(3, channel.Packets.Count(packet => packet.GetProperty("type").GetString() == "clock-ping"));
        channel.Control(1, mode: "playing");
        Assert.Equal(1, (await channel.Wait("frame", 1)).GetProperty("controlSeq").GetInt64());
        Assert.Equal(1, channel.Packets.Count(packet => packet.GetProperty("type").GetString() == "clock-calibrated"));
        Assert.True(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(3)));
    }

    [Fact]
    public async Task PauseDiscardsInflightPlayingFrameOnSameTimeline()
    {
        using var channel = new Channel { AutoReleaseFrames = true };
        var ready = new TaskCompletionSource<GpuRenderFrame>(TaskCreationOptions.RunContinuationsAsynchronously);
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var lease = new Lease(1);
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, seq, _) =>
        {
            if (seq == 1) { started.TrySetResult(); return new(ready.Task); }
            return ValueTask.FromResult(Frame(new Lease(seq), time));
        }, false);
        channel.Control(1, mode: "playing");
        await started.Task.WaitAsync(TimeSpan.FromSeconds(3));
        channel.Control(2, time: 100);
        await channel.Wait("control-applied", 2);
        ready.SetResult(Frame(lease));
        var frame = await channel.Wait("frame", 1);
        Assert.Equal(2, frame.GetProperty("controlSeq").GetInt64());
        Assert.Equal("1", frame.GetProperty("timelineEpoch").GetString());
        Assert.False(lease.Exported); Assert.True(lease.Disposed);
        Assert.True(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(3)));
    }

    [Fact]
    public async Task ErrorDiagnosticCancelsReadyBeforeExport()
    {
        using var channel = new Channel(); var lease = new Lease(1);
        var diagnostics = RuntimeDiagnosticSnapshot.FromArray([new(new("fixture-instance"), "artifact", "render", 0,
            new(DiagnosticSeverity.Error, "FixtureError", "author error"))]);
        await using var stream = new GpuStreamSession(Open, Pool, channel, (_, _, _) =>
            ValueTask.FromResult(new GpuRenderFrame(new() { PixelWidth = 16, PixelHeight = 16 }, 0, lease)
            { DiagnosticSnapshot = diagnostics }), false);
        channel.Control(1);
        await channel.Wait("failed", 1);
        Assert.True(await stream.StopAsync(CancellationToken.None));
        Assert.True(stream.ReadState().Drained);
        Assert.False(lease.Exported); Assert.True(lease.Disposed);
        Assert.DoesNotContain(channel.Packets, packet => packet.GetProperty("type").GetString() == "frame");
        Assert.Equal("WorkerRuntimeDiagnosticError", stream.ReadState().FailureCode);
    }

    [Fact]
    public async Task AuthorErrorDrainsEarlierLeaseWithoutQuarantine()
    {
        using var channel = new Channel(); var first = new Lease(1); var failed = new Lease(2);
        var actual = RuntimeDiagnosticSnapshot.FromArray([new(new("fixture-instance"), "artifact", "render", 0,
            new(DiagnosticSeverity.Error, "FixtureError", "author error"))]);
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, seq, _) => ValueTask.FromResult(
            seq == 1 ? Frame(first, time) : new GpuRenderFrame(new() { PixelWidth = 16, PixelHeight = 16 }, time, failed)
            { DiagnosticSnapshot = actual }), false);
        channel.Control(1); var frame = await channel.Wait("frame", 1);
        channel.Control(2, "seek", 100);
        await channel.Wait("control-applied", 2);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        while (stream.ReadState().FailureCode is null) await Task.Delay(2, timeout.Token);
        Assert.DoesNotContain(channel.Packets, packet => packet.GetProperty("type").GetString() == "failed");
        Assert.False(first.Released); Assert.False(first.Quarantined);
        channel.Release(frame);
        var failure = await channel.Wait("failed", 1);
        Assert.True(failure.GetProperty("drained").GetBoolean());
        Assert.Equal(1, failure.GetProperty("diagnostics").GetProperty("errorCount").GetInt32());
        Assert.True(await stream.StopAsync(timeout.Token));
        Assert.True(first.Released); Assert.False(first.Quarantined);
        Assert.False(failed.Exported); Assert.True(failed.Disposed);
        Assert.Equal("failed", stream.ReadState().State); Assert.True(stream.ReadState().Drained);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task SourceMaterialBudgetFailureWaitsForExactEarlierLeaseBeforeReportingDrain(bool earlierFrame)
    {
        using var channel = new Channel(); var first = new Lease(1);
        var budget = (ImageSurfaceBudgetException)Activator.CreateInstance(typeof(ImageSurfaceBudgetException),
            BindingFlags.Instance | BindingFlags.NonPublic, null,
            ["ExecuteImageGraphPeak", 62, 3, 64, 64879032L, 2073708L, 536870912L], null)!;
        var owner = new PreparedMaterialOwner.Source(new("templates.fixture.unsung.fill", "fill",
            new MaterialSpec.PackageMaterial("fixture", "sha256:" + new string('a', 64), "glass-media", EffectParameterOverrides.Empty)),
            PreparedMaterialSlot.UnsungFill);
        var sourceFailure = new SourceMaterialFailureException(owner, "RenderMaterials", 42866666, budget.Code, budget);
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, sequence, _) =>
            earlierFrame && sequence == 1 ? ValueTask.FromResult(Frame(first, time)) : throw sourceFailure, false);
        channel.Control(1);
        JsonElement? published = earlierFrame ? await channel.Wait("frame", 1) : null;
        if (earlierFrame) channel.Control(2, "seek", 42866666);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        while (stream.ReadState().FailureCode is null) await Task.Delay(2, timeout.Token);
        if (published is { } frame)
        {
            Assert.DoesNotContain(channel.Packets, packet => packet.GetProperty("type").GetString() == "failed");
            Assert.False(first.Released); Assert.False(first.Quarantined);
            channel.Release(frame);
        }
        var failure = await channel.Wait("failed", 1);
        Assert.True(failure.GetProperty("drained").GetBoolean());
        Assert.Equal("ImageSurfaceBudgetExceeded", failure.GetProperty("code").GetString());
        Assert.Equal("ImageSurfaceBudgetException", failure.GetProperty("failureType").GetString());
        Assert.Contains("62 + 申请 3 / 64", failure.GetProperty("failureDetail").GetString());
        Assert.True(await stream.StopAsync(timeout.Token));
        Assert.True(stream.ReadState().Drained); Assert.False(first.Quarantined);
        Assert.Equal(earlierFrame, first.Released);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task EffectFailureWithoutDiagnosticSnapshotDrainsEarlierLeaseWithoutQuarantine(bool earlierFrame)
    {
        using var channel = new Channel(); var first = new Lease(1);
        var effectFailure = new EffectFailureException(
            new EffectInstanceId("echo"), "artifact-echo", "RenderImageEffects", 1_000_000,
            "ImageEffectPartialFusion",
            new PreparedFrameException("ImageEffectPartialFusion", "后续捕获只选择已融合图片的一部分；请调整效果顺序或捕获范围。"));
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, sequence, _) =>
            earlierFrame && sequence == 1 ? ValueTask.FromResult(Frame(first, time)) : throw effectFailure, false);
        channel.Control(1);
        JsonElement? published = earlierFrame ? await channel.Wait("frame", 1) : null;
        if (earlierFrame) channel.Control(2, "seek", 1_000_000);
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(3));
        while (stream.ReadState().FailureCode is null) await Task.Delay(2, timeout.Token);
        if (published is { } frame)
        {
            Assert.DoesNotContain(channel.Packets, packet => packet.GetProperty("type").GetString() == "failed");
            Assert.False(first.Released); Assert.False(first.Quarantined);
            channel.Release(frame);
        }
        var failure = await channel.Wait("failed", 1);
        Assert.True(failure.GetProperty("drained").GetBoolean());
        Assert.Equal("ImageEffectPartialFusion", failure.GetProperty("code").GetString());
        Assert.Equal("PreparedFrameException", failure.GetProperty("failureType").GetString());
        Assert.True(await stream.StopAsync(timeout.Token));
        Assert.True(stream.ReadState().Drained); Assert.False(first.Quarantined);
        Assert.Equal(earlierFrame, first.Released);
    }

    [Fact]
    public async Task GraphBudgetFailurePrecedesWarningsAndPreservesItsOwnerDuringDrain()
    {
        using var channel = new Channel();
        const string code = "GraphOutputBudgetExceeded";
        const string detail = "单目标材质写入次数超限，已用 256，本次申请 1，上限 256。操作 SetFill。";
        var prior = RuntimeDiagnosticSnapshot.FromArray([.. Enumerable.Range(0, 4).Select(i =>
            new RuntimeDiagnostic(new("earlier"), "artifact", "Evaluate", i, new(DiagnosticSeverity.Warning, "Earlier", "warning")))]);
        var failure = new EffectFailureException(new("fx-1"), "artifact", "ComposeOutputs", 37_333_333,
            code, new PreparedFrameException(code, detail), new("fixture", "sha256:" + new string('a', 64), "controller"))
            { DiagnosticSnapshot = prior };
        await using var stream = new GpuStreamSession(Open, Pool, channel, (_, _, _) => throw failure, false);
        channel.Control(1);
        var packet = await channel.Wait("failed", 1);
        Assert.True(packet.GetProperty("drained").GetBoolean());
        Assert.Equal(code, packet.GetProperty("code").GetString());
        Assert.Equal(detail, packet.GetProperty("failureDetail").GetString());
        var diagnostics = packet.GetProperty("diagnostics");
        Assert.Equal(5, diagnostics.GetProperty("total").GetInt32());
        Assert.Equal(4, diagnostics.GetProperty("warningCount").GetInt32());
        Assert.Equal(1, diagnostics.GetProperty("errorCount").GetInt32());
        Assert.True(diagnostics.GetProperty("truncated").GetBoolean());
        Assert.Equal(4, diagnostics.GetProperty("items").GetArrayLength());
        var item = diagnostics.GetProperty("items")[0];
        Assert.Equal("fx-1", item.GetProperty("sourceId").GetString());
        Assert.Equal("ComposeOutputs", item.GetProperty("stage").GetString());
        Assert.Equal(code, item.GetProperty("code").GetString());
        Assert.Equal($"37.333333 s · fixture · {detail}", item.GetProperty("message").GetString());
        Assert.True(await stream.StopAsync(CancellationToken.None));
    }

    [Fact]
    public void AuthorExceptionWithBudgetCodeCannotPublishPrivateDetails()
    {
        const string code = "GraphOutputBudgetExceeded";
        var failure = new EffectFailureException(new("fx-1"), "artifact", "Evaluate", 1,
            code, new EffectOutputException(code, "private script exception"));
        Assert.Null(GpuStreamFailure.From(failure).Detail);
        Assert.Null(GpuStreamDiagnostics.SummarizeFailure(failure, null));
        Assert.Null(GraphOutputFailure.Snapshot(failure));
        Assert.Null(StaticExportTask.ClassifyFailure(failure, "fallback").Diagnostics);
    }

    [Fact]
    public async Task PendingExportHasDeadlineAndIsQuarantined()
    {
        using var channel = new Channel { BlockFrames = true }; var lease = new Lease(1);
        await using var stream = new GpuStreamSession(Open, Pool, channel,
            (_, _, _) => ValueTask.FromResult(Frame(lease)), false, TimeSpan.FromMilliseconds(30));
        channel.Control(1);
        await channel.Wait("failed", 1);
        Assert.False(await stream.StopAsync(CancellationToken.None));
        Assert.True(lease.Exported); Assert.True(lease.Quarantined); Assert.False(lease.Released);
        Assert.True(lease.ExportedHandle!.IsClosed);
        Assert.Equal("WorkerGpuConsumerTimeout", stream.ReadState().FailureCode);
        Assert.False(stream.ReadState().Drained);
    }

    [Fact]
    public async Task HardRenderFailureReportsWrappedEngineCodeAndRootType()
    {
        // 桌面日志此前只能看到笼统 WorkerGpuStreamFailed；包装内的引擎代码、根异常类型与引擎文本必须随 failed 送出。
        using var channel = new Channel();
        await using var stream = new GpuStreamSession(Open, Pool, channel, (_, _, _) => throw new InvalidOperationException("wrapper",
            new ImageGraphException("GraphRequiredInputUnavailable", "glass-media", "background", "missing")), false);
        channel.Control(1);
        var failure = await channel.Wait("failed", 1);
        Assert.False(failure.GetProperty("drained").GetBoolean());
        Assert.Equal("GraphRequiredInputUnavailable", failure.GetProperty("code").GetString());
        Assert.Equal("ImageGraphException", failure.GetProperty("failureType").GetString());
        Assert.Contains("glass-media background", failure.GetProperty("failureDetail").GetString());
        Assert.False(await stream.StopAsync(CancellationToken.None));
        Assert.Equal("GraphRequiredInputUnavailable", stream.ReadState().FailureCode);
    }

    [Fact]
    public async Task ProtocolFailureCancelsInflightRender()
    {
        using var channel = new Channel();
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cancelled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var stream = new GpuStreamSession(Open, Pool, channel, async (_, _, token) =>
        {
            started.SetResult();
            try { await Task.Delay(Timeout.Infinite, token); }
            catch (OperationCanceledException) { cancelled.SetResult(); throw; }
            throw new InvalidOperationException();
        }, false);
        channel.Control(1);
        await started.Task.WaitAsync(TimeSpan.FromSeconds(15));
        channel.Incoming.Enqueue("{}"u8.ToArray());
        await cancelled.Task.WaitAsync(TimeSpan.FromSeconds(15));
        Assert.False(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(15)));
    }

    [Fact]
    public async Task PausedLatestFrameRetriesWhenNoSlotWasTemporarilyFree()
    {
        using var channel = new Channel(); int attempts = 0; var lease = new Lease(1);
        await using var stream = new GpuStreamSession(Open, Pool, channel, (time, _, _) =>
        {
            if (Interlocked.Increment(ref attempts) == 1) throw new GpuPreviewException("GpuPreviewNoFreeSlot", "busy");
            return ValueTask.FromResult(Frame(lease, time));
        }, false);
        channel.Control(1, time: 500);
        var frame = await channel.Wait("frame", 1);
        Assert.Equal(500, frame.GetProperty("timeUs").GetInt64());
        Assert.Equal(2, attempts);
        channel.Release(frame);
        Assert.True(await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(3)));
    }

    [Fact]
    public async Task MismatchedReleaseFailsWithoutReturningSlotToProducer()
    {
        using var channel = new Channel(); var lease = new Lease(1);
        await using var stream = new GpuStreamSession(Open, Pool, channel, (_, _, _) => ValueTask.FromResult(Frame(lease)), false);
        channel.Control(1); var frame = await channel.Wait("frame", 1);
        channel.Release(frame, slotEpoch: "999");
        await channel.Wait("failed", 1);
        Assert.False(await stream.StopAsync(CancellationToken.None));
        Assert.True(lease.Quarantined); Assert.False(lease.Released);
    }

    [Fact]
    public async Task PausedSessionStaysIdleUnderTenIterationsAndWakesPromptlyOnControlAndStop()
    {
        using var channel = new Channel { AutoReleaseFrames = true };
        await using var stream = new GpuStreamSession(Open, Pool, channel,
            (time, seq, _) => ValueTask.FromResult(Frame(new Lease(seq), time)), false);

        // Wait for handshake + clock calibration + initial paused frame to settle.
        await channel.Wait("clock-calibrated", 1);
        channel.Control(1, time: 100);
        await channel.Wait("frame", 1);
        // Allow release packet to be processed and session to enter idle wait.
        await Task.Delay(50);

        long beforeIterations = stream.LoopIterations;
        await Task.Delay(500);
        long idleIterations = stream.LoopIterations - beforeIterations;
        Assert.True(idleIterations < 10, $"Expected < 10 idle loop iterations in 500 ms, got {idleIterations}.");

        // Control packet arrival must wake the paused session promptly without waiting for any polling timer.
        var sw = System.Diagnostics.Stopwatch.StartNew();
        channel.Control(2, "seek", 200);
        await channel.Wait("control-applied", 2);
        sw.Stop();
        Assert.True(sw.ElapsedMilliseconds < 500, $"Expected control wakeup < 500 ms, got {sw.ElapsedMilliseconds} ms.");

        await channel.Wait("frame", 2);
        await Task.Delay(50);

        // StopAsync must wake the paused session promptly without waiting for any polling timer.
        sw.Restart();
        bool stopped = await stream.StopAsync(CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(1));
        sw.Stop();
        Assert.True(stopped);
        Assert.True(sw.ElapsedMilliseconds < 500, $"Expected StopAsync wakeup < 500 ms, got {sw.ElapsedMilliseconds} ms.");
    }

    [Fact]
    public async Task LeaseTimeoutFiresWithoutIncomingPacketsOnAsyncChannel()
    {
        using var channel = new Channel();
        var lease = new Lease(1);
        await using var stream = new GpuStreamSession(Open, Pool, channel,
            (time, _, _) => ValueTask.FromResult(Frame(lease, time)), false, TimeSpan.FromMilliseconds(40));

        channel.Control(1, time: 0);
        await channel.Wait("frame", 1);
        // Never release the frame and send no further packets; lease timeout must still fire promptly.
        var failed = await channel.Wait("failed", 1).WaitAsync(TimeSpan.FromSeconds(2));
        Assert.Equal("WorkerGpuConsumerTimeout", failed.GetProperty("code").GetString());
        Assert.False(await stream.StopAsync(CancellationToken.None));
        Assert.True(lease.Quarantined);
    }

    private sealed class Lease(ulong sequence) : GpuFrameLease(new(1, 2, sequence, sequence, (uint)((sequence - 1) % 3)))
    {
        internal bool Exported, Released, Quarantined, Disposed;
        internal SafeFileHandle? ExportedHandle;
        public override GpuFrameExport ExportForDelivery()
        {
            if (Exported) throw new InvalidOperationException();
            Exported = true; ExportedHandle = new SafeFileHandle(new IntPtr(123), ownsHandle: false);
            return new(new(Token, 16, 16, 64, 0, 4096, 1024, 0, Device, 1, 0, 1), ExportedHandle);
        }
        public override void ReleaseAfterConsumerCompletion(GpuFrameToken token)
        { Assert.Equal(Token, token); Assert.True(Exported); Assert.False(Released); Released = true; }
        public override void Quarantine() => Quarantined = true;
        public override void Dispose() => Disposed = true;
    }
    private sealed class Channel : IGpuStreamChannel
    {
        private readonly object _receiveGate = new();
        private readonly object _packetGate = new();
        internal readonly NotifyingQueue Incoming;
        private readonly Queue<(long DueNs, byte[] Packet)> _delayed = new();
        internal readonly ConcurrentQueue<JsonElement> Packets = new();
        private TaskCompletionSource _activity = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private TaskCompletionSource _packetArrived = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal volatile bool BlockFrames;
        internal bool BlockUpdates;
        internal bool AutoReleaseFrames;
        internal readonly TaskCompletionSource Blocked = new(TaskCreationOptions.RunContinuationsAsynchronously);
        /// <summary>前若干次 clock-ping 的回应延后 60 ms 送达，模拟对端一时繁忙（不确定度超过 25 ms）。</summary>
        internal int SlowPongs;
        public Channel()
        {
            Incoming = new NotifyingQueue(SignalActivity);
            Incoming.Enqueue(GpuStreamWorkerContract.Encode(new
            {
                type = "hello", protocolVersion = 1, consumerId = "fixture", consumerEpoch = "1", Open.StreamId,
                Open.HostInstanceId, producerEpoch = "1", Open.Handshake, senderMonotonicNs = "1",
            }));
        }
        private void SignalActivity()
        {
            lock (_receiveGate)
            {
                _activity.TrySetResult();
            }
        }
        public bool TryAccept(int expectedPid) => expectedPid == 123;
        public byte[]? TryReceive()
        {
            lock (_receiveGate)
            {
                if (Incoming.TryDequeue(out var bytes)) return bytes;
                if (_delayed.Count > 0 && GpuStreamProtocol.MonotonicNs() >= _delayed.Peek().DueNs)
                    return _delayed.Dequeue().Packet;
                return null;
            }
        }
        public Task WaitForActivityAsync(CancellationToken cancellationToken)
        {
            Task signalTask;
            long delayedDueNs = 0;
            lock (_receiveGate)
            {
                if (!Incoming.IsEmpty) return Task.CompletedTask;
                if (_delayed.Count > 0)
                {
                    long now = GpuStreamProtocol.MonotonicNs();
                    delayedDueNs = _delayed.Peek().DueNs;
                    if (now >= delayedDueNs) return Task.CompletedTask;
                }
                if (_activity.Task.IsCompleted)
                    _activity = new(TaskCreationOptions.RunContinuationsAsynchronously);
                signalTask = _activity.Task;
            }

            if (delayedDueNs > 0)
            {
                long remainingMs = Math.Max(1, (delayedDueNs - GpuStreamProtocol.MonotonicNs() + 999_999) / 1_000_000);
                return WaitSignalOrDelayAsync(signalTask, (int)Math.Min(remainingMs, int.MaxValue), cancellationToken);
            }
            return signalTask.WaitAsync(cancellationToken);
        }
        private static async Task WaitSignalOrDelayAsync(Task signalTask, int delayMs, CancellationToken cancellationToken)
        {
            using var delayCts = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            Task delayTask = Task.Delay(delayMs, delayCts.Token);
            await Task.WhenAny(signalTask, delayTask).ConfigureAwait(false);
            delayCts.Cancel();
            cancellationToken.ThrowIfCancellationRequested();
        }
        public bool TrySend(byte[] packet, System.Runtime.InteropServices.SafeHandle? descriptor = null)
        {
            using var document = JsonDocument.Parse(packet);
            if (descriptor is not null && BlockFrames) { Blocked.TrySetResult(); return false; }
            if (BlockUpdates && document.RootElement.GetProperty("type").GetString() == "input-updated") return false;
            JsonElement outgoing = document.RootElement.Clone();
            lock (_packetGate)
            {
                Packets.Enqueue(outgoing);
                _packetArrived.TrySetResult();
            }
            if (outgoing.GetProperty("type").GetString() == "clock-ping")
            {
                string sender = GpuStreamProtocol.Decimal(GpuStreamProtocol.MonotonicNs());
                byte[] pong = GpuStreamWorkerContract.Encode(new { type = "clock-pong",
                    echoWorkerMonotonicNs = outgoing.GetProperty("workerMonotonicNs").GetString(),
                    senderReceiveMonotonicNs = sender, senderMonotonicNs = sender });
                if (Interlocked.Decrement(ref SlowPongs) >= 0)
                {
                    lock (_receiveGate)
                    {
                        _delayed.Enqueue((GpuStreamProtocol.MonotonicNs() + 60_000_000, pong));
                        _activity.TrySetResult();
                    }
                }
                else Incoming.Enqueue(pong);
            }
            if (descriptor is not null && AutoReleaseFrames) Release(outgoing);
            return true;
        }
        public void Dispose() { }
        internal sealed class NotifyingQueue(Action onEnqueue)
        {
            private readonly ConcurrentQueue<byte[]> _inner = new();
            internal bool IsEmpty => _inner.IsEmpty;
            internal void Enqueue(byte[] item) { _inner.Enqueue(item); onEnqueue(); }
            internal bool TryDequeue(out byte[]? item) => _inner.TryDequeue(out item);
        }
        internal void SeekBurst()
        {
            lock (_receiveGate)
            {
                Control(2, time: 200);
                Control(3, time: 300);
                Control(4, time: 400);
            }
        }
        internal void ControlAndReadState(long seq, string reset, long time)
        {
            lock (_receiveGate) { Control(seq, reset, time); ReadState(); }
        }
        internal void ReadState() => Incoming.Enqueue(GpuStreamWorkerContract.Encode(new
        {
            type = "read-state", protocolVersion = 1, Open.StreamId, Open.HostInstanceId,
            producerEpoch = "1", Open.InputGeneration, consumerEpoch = "1",
        }));
        internal void Control(long seq, string reset = "initial", long time = 0, string mode = "paused") => Incoming.Enqueue(GpuStreamWorkerContract.Encode(new
        {
            type = "set-playback-state", protocolVersion = 1, Open.StreamId, Open.HostInstanceId, producerEpoch = "1",
            Open.InputGeneration, consumerEpoch = "1", controlSeq = seq, mode, mediaTimeUs = time, rate = 1,
            targetFps = 30, timelineResetId = reset, clockSample = new { mediaTimeUs = time, senderMonotonicNs = GpuStreamProtocol.Decimal(GpuStreamProtocol.MonotonicNs()) },
        }));
        internal void Release(JsonElement frame, string? slotEpoch = null) => Incoming.Enqueue(GpuStreamWorkerContract.Encode(new
        {
            type = "release", protocolVersion = 1, Open.StreamId, Open.HostInstanceId, producerEpoch = "1",
            inputGeneration = frame.GetProperty("inputGeneration").GetString(), consumerEpoch = "1",
            timelineEpoch = frame.GetProperty("timelineEpoch").GetString(),
            poolGeneration = "2", slotId = frame.GetProperty("slotId").GetUInt32(),
            slotEpoch = slotEpoch ?? frame.GetProperty("slotEpoch").GetString(), frameSeq = frame.GetProperty("frameSeq").GetInt64(),
        }));
        internal async Task<JsonElement> Wait(string type, int count)
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
            while (true)
            {
                Task waitTask;
                lock (_packetGate)
                {
                    var matching = Packets.Where(packet => packet.GetProperty("type").GetString() == type).ToArray();
                    if (matching.Length >= count) return matching[count - 1];
                    if (_packetArrived.Task.IsCompleted)
                        _packetArrived = new(TaskCreationOptions.RunContinuationsAsynchronously);
                    waitTask = _packetArrived.Task;
                }
                await waitTask.WaitAsync(timeout.Token).ConfigureAwait(false);
            }
        }
    }
}
