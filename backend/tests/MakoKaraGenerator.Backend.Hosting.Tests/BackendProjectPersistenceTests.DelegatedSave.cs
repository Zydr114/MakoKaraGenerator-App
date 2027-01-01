using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed partial class BackendProjectPersistenceTests
{
    [Fact]
    public async Task 委托保存固定用户选择的目标且在单写者内重查授权()
    {
        using Fixture f = await Fixture.CreateAsync();
        var registry = f.Registry;
        Assert.NotNull((await registry.BindSaveTargetAsync("client", f.SessionId, null)).Error);
        Assert.NotNull((await registry.BindSaveTargetAsync("client", f.SessionId, "forged")).Error);
        var handle = await f.HandleAsync("first.mkgproj");
        var other = await f.HandleAsync("other.mkgproj");
        var target = (await registry.BindSaveTargetAsync("client", f.SessionId, handle)).Response!;
        Task<BackendOperationResult<JobResponse>> Save(DelegatedSaveTarget bound, Func<bool> canWrite, string? replacement = null) =>
            registry.StartDelegatedSaveAsync("client", f.SessionId, new("0", replacement, f.Meta()), bound, canWrite);
        Assert.Equal(BackendErrorCode.ResourceUnauthorized, (await Save(target, () => true, other)).Error!.Code);
        Assert.True(registry.TryGet("client", f.SessionId, out var session));
        bool allowed = true;
        await session.Writer.WaitAsync();
        Task<BackendOperationResult<JobResponse>> pending;
        try
        {
            pending = Save(target, () => allowed);
            allowed = false;
        }
        finally { session.Writer.Release(); }
        Assert.Equal(BackendErrorCode.ResourceUnauthorized, (await pending).Error!.Code);
        Assert.False(Directory.Exists(Path.Combine(f.Root, "first.mkgproj")));
        var request = new SaveProjectRequest("0", Metadata: f.Meta());
        var started = await registry.StartDelegatedSaveAsync("client", f.SessionId, request, target, () => true);
        Assert.Equal("succeeded", (await f.WaitAsync(started.Response!)).State);
        Assert.Equal(started.Response!.JobId, (await registry.StartDelegatedSaveAsync("client", f.SessionId,
            request, target, () => true)).Response!.JobId);
        var current = (await registry.BindSaveTargetAsync("client", f.SessionId, null)).Response!;
        Assert.Equal("succeeded", (await f.WaitAsync((await Save(current, () => true)).Response!)).State);
        Assert.Equal("succeeded", (await f.WaitAsync((await registry.StartSaveAsync("client", f.SessionId,
            new("0", other, f.Meta()))).Response!)).State);
        Assert.Equal(BackendErrorCode.ResourceUnauthorized, (await Save(current, () => true)).Error!.Code);
        Assert.Equal(BackendErrorCode.ResourceUnauthorized, (await Save(target, () => true)).Error!.Code);
    }
}
