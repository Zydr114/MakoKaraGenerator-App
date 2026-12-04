namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class KeyedAsyncLockTableTests
{
    [Fact]
    public async Task WaitersShareOneSemaphoreUntilTheLastLeaseLeaves()
    {
        using KeyedAsyncLockTable table = new();
        using var owner = await table.AcquireAsync("a", CancellationToken.None);
        using CancellationTokenSource cancellation = new();
        Task<IDisposable> cancelled = table.AcquireAsync("a", cancellation.Token);
        Task<IDisposable> next = table.AcquireAsync("a", CancellationToken.None);
        Assert.False(cancelled.IsCompleted);
        Assert.False(next.IsCompleted);
        using (await table.AcquireAsync("b", CancellationToken.None).WaitAsync(TimeSpan.FromSeconds(5)))
            Assert.Equal(2, table.ActiveKeyCount);

        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => cancelled);
        Assert.Equal(1, table.ActiveKeyCount);
        Assert.False(next.IsCompleted);
        owner.Dispose();
        using var second = await next.WaitAsync(TimeSpan.FromSeconds(5));
        Task<IDisposable> third = table.AcquireAsync("a", CancellationToken.None);
        owner.Dispose();
        Assert.False(third.IsCompleted);
        second.Dispose();
        (await third.WaitAsync(TimeSpan.FromSeconds(5))).Dispose();
        Assert.Equal(0, table.ActiveKeyCount);
    }

    [Fact]
    public async Task DisposingTheTableLetsExistingWaitersFinish()
    {
        using KeyedAsyncLockTable table = new();
        var owner = await table.AcquireAsync("a", CancellationToken.None);
        Task<IDisposable> waiter = table.AcquireAsync("a", CancellationToken.None);
        table.Dispose();
        await Assert.ThrowsAsync<ObjectDisposedException>(() => table.AcquireAsync("b", CancellationToken.None));
        owner.Dispose();
        (await waiter.WaitAsync(TimeSpan.FromSeconds(5))).Dispose();
        Assert.Equal(0, table.ActiveKeyCount);
    }
}
