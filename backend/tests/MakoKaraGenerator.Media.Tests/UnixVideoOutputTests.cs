using System.Net.Sockets;

namespace MakoKaraGenerator.Media.Tests;

public sealed class UnixVideoOutputTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 仅接受指定生产进程并在握手后移除端点(bool trusted)
    {
        if (!OperatingSystem.IsLinux()) return;
        using var output = UnixVideoOutput.TryCreate();
        Assert.NotNull(output);
        string directory = Path.GetDirectoryName(output.Path)!;
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute,
            File.GetUnixFileMode(directory));
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        using var producer = new Socket(AddressFamily.Unix, SocketType.Stream, ProtocolType.Unspecified);
        await producer.ConnectAsync(new UnixDomainSocketEndPoint(output.Path), cancellation.Token);
        using var stream = await output.AcceptAsync(trusted ? Environment.ProcessId : -1, Task.Delay(Timeout.Infinite, cancellation.Token),
            cancellation.Token);
        output.Dispose();
        Assert.False(Directory.Exists(directory));
        if (!trusted) { Assert.Null(stream); return; }
        Assert.NotNull(stream);
        byte[] frame = [1, 2, 3, 4];
        Assert.Equal(frame.Length, await producer.SendAsync(frame, SocketFlags.None, cancellation.Token));
        var received = new byte[frame.Length];
        await stream.ReadExactlyAsync(received, cancellation.Token);
        Assert.Equal(frame, received);
    }

    [Fact]
    public async Task 生产端提前退出立即回退且用户取消按原请求抛出()
    {
        if (!OperatingSystem.IsLinux()) return;
        using var output = UnixVideoOutput.TryCreate();
        Assert.NotNull(output);
        using var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        Assert.Null(await output.AcceptAsync(-1, Task.CompletedTask, cancellation.Token));
        await cancellation.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () =>
            await output.AcceptAsync(-1, Task.CompletedTask, cancellation.Token));
    }
}
