using System.Net.Http.Json;
using System.Reflection;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Rendering;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class PreviewShutdownTests : PreviewTransportTestBase
{
    private const BindingFlags Instance = BindingFlags.NonPublic | BindingFlags.Instance;
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(5);

    [Fact]
    public async Task Shutdown_does_not_wait_for_an_unrelated_project_writer()
    {
        await using Fixture fixture = await Fixture.Create();
        var writer = (SemaphoreSlim)typeof(ProjectSession).GetProperty("Writer", Instance)!.GetValue(fixture.Project)!;
        await writer.WaitAsync();
        try
        {
            var pending = fixture.Service.CreateAsync(fixture.Client.ClientId, fixture.CreateRequest());
            Assert.False(pending.IsCompleted);
            // ApplicationStopping 先停止接单，已受理请求排空后才会调用 DisposeAsync。
            fixture.Service.StopAccepting();
            Assert.Equal(BackendErrorCode.SessionClosing, (await pending.WaitAsync(Timeout)).Error?.Code);
            await fixture.Service.DisposeAsync().AsTask().WaitAsync(Timeout);
            Assert.Equal(0, fixture.Factory.ProfileChecks);
        }
        finally { writer.Release(); }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Shutdown_releases_membership_and_pinned_input_while_preparing(bool profileCheck)
    {
        var barrier = new PreparationBarrier();
        await using Fixture fixture = await Fixture.Create(injectedFactory: profileCheck ? barrier : null);
        if (!profileCheck) barrier.BlockRuntimeInput(fixture.Project);
        try
        {
            var pending = fixture.Service.CreateAsync(fixture.Client.ClientId, fixture.CreateRequest());
            CancellationToken token = await barrier.Entered.Task.WaitAsync(Timeout);
            var queued = fixture.Service.CreateAsync(fixture.Client.ClientId, fixture.CreateRequest());
            Assert.False(queued.IsCompleted);
            Task stop = fixture.Service.DisposeAsync().AsTask();
            Assert.True(token.IsCancellationRequested);
            Assert.Equal(BackendErrorCode.SessionClosing, (await pending.WaitAsync(Timeout)).Error?.Code);
            Assert.Equal(BackendErrorCode.SessionClosing, (await queued.WaitAsync(Timeout)).Error?.Code);
            await stop.WaitAsync(Timeout);
            Assert.Equal(0, typeof(ProjectSession).GetField("_pinnedInputReaders", Instance)!.GetValue(fixture.Project));
            Assert.Equal(0, fixture.Factory.ProfileChecks);
        }
        finally { barrier.Release.TrySetResult(); }
    }

    [Fact]
    public async Task Shutdown_rejects_the_queue_before_a_non_cancellable_profile_check_finishes()
    {
        var barrier = new PreparationBarrier(ignoreCancellation: true);
        await using Fixture fixture = await Fixture.Create(injectedFactory: barrier);
        try
        {
            var pending = fixture.Service.CreateAsync(fixture.Client.ClientId, fixture.CreateRequest());
            await barrier.Entered.Task.WaitAsync(Timeout);
            var queued = fixture.Service.CreateAsync(fixture.Client.ClientId, fixture.CreateRequest());
            Task stop = fixture.Service.DisposeAsync().AsTask();
            Assert.Equal(BackendErrorCode.SessionClosing, (await queued.WaitAsync(Timeout)).Error?.Code);
            Assert.False(stop.IsCompleted);
            barrier.Release.TrySetResult();
            Assert.Equal(BackendErrorCode.SessionClosing, (await pending.WaitAsync(Timeout)).Error?.Code);
            await stop.WaitAsync(Timeout);
        }
        finally { barrier.Release.TrySetResult(); }
    }

    [Fact]
    public async Task Client_disconnect_keeps_the_accepted_preview_and_its_receipt()
    {
        var barrier = new PreparationBarrier();
        await using Fixture fixture = await Fixture.Create();
        barrier.BlockRuntimeInput(fixture.Project);
        PreviewSessionRequest request = fixture.CreateRequest();
        using var client = new CancellationTokenSource();
        try
        {
            var pending = fixture.Http.PostAsJsonAsync("/api/v1/preview-sessions", request, Json, client.Token);
            CancellationToken token = await barrier.Entered.Task.WaitAsync(Timeout);
            client.Cancel();
            await Assert.ThrowsAnyAsync<OperationCanceledException>(() => pending);
            Assert.False(token.IsCancellationRequested);
            var retry = fixture.Service.CreateAsync(fixture.Client.ClientId, request);
            Assert.False(retry.IsCompleted);
            barrier.Release.TrySetResult();
            Assert.True((await retry.WaitAsync(Timeout)).Accepted);
            Assert.Equal(1, fixture.Factory.ProfileChecks);
        }
        finally { barrier.Release.TrySetResult(); }
    }

    private sealed class PreparationBarrier(bool ignoreCancellation = false) : IRenderFrameSessionFactory, IBackendPreviewProfileCapability
    {
        internal readonly TaskCompletionSource<CancellationToken> Entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        internal readonly TaskCompletionSource Release = new(TaskCreationOptions.RunContinuationsAsynchronously);

        internal void BlockRuntimeInput(ProjectSession project) =>
            typeof(ProjectSession).GetProperty("PrepareBarrierForTests", Instance)!
                .SetValue(project, (Func<CancellationToken, Task>)WaitAsync);

        private Task WaitAsync(CancellationToken token)
        {
            Entered.TrySetResult(token);
            return ignoreCancellation ? Release.Task : Release.Task.WaitAsync(token);
        }

        public async ValueTask<BackendErrorResponse?> EnsureProfileAsync(string profile, CancellationToken cancellationToken = default)
        {
            await WaitAsync(cancellationToken);
            return null;
        }

        public ValueTask<IRenderFrameSession> CreateAsync(ProjectSnapshot snapshot, CancellationToken cancellationToken = default) =>
            throw new InvalidOperationException("未完成预览准备时不应创建渲染会话。");
    }
}
