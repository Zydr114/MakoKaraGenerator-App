namespace MakoKaraGenerator.Media.Tests;

public sealed partial class VideoProcessDeadlineTests
{
    [Fact]
    public void 缓存同帧及近距回看不重启超出窗口和远跳才重启()
    {
        using var child = new MediaChild("normal"); using var provider = Bounded(); using var source = provider.Open(child.Input, out _)!;
        foreach (long time in new[] { 0L, 16_666L, 33_333L, 50_000L, 66_666L, 83_333L, 100_000L })
            Assert.True(source.TryGetFrame(time, out _), source.LastError);
        Assert.Single(File.ReadAllLines(child.Input + ".decoder.starts"));
        Assert.True(source.TryGetFrame(0, out var backward)); Assert.Equal(0, backward!.Pixels[0]);
        Assert.True(source.TryGetFrame(100_000, out var backToHead)); Assert.Equal(3, backToHead!.Pixels[0]);
        Assert.True(source.TryGetFrame(200_000, out var sixth)); Assert.Equal(6, sixth!.Pixels[0]);
        Assert.True(source.TryGetFrame(150_000, out var skipped)); Assert.Equal(4, skipped!.Pixels[0]);
        Assert.Single(File.ReadAllLines(child.Input + ".decoder.starts"));
        Assert.True(source.TryGetFrame(0, out var evicted)); Assert.Equal(0, evicted!.Pixels[0]);
        Assert.Equal(2, File.ReadAllLines(child.Input + ".decoder.starts").Length);
        Assert.True(source.TryGetFrame(1_500_000, out var far)); Assert.Equal(45, far!.Pixels[0]);
        Assert.Equal(3, File.ReadAllLines(child.Input + ".decoder.starts").Length);
        Assert.True(source.TryGetFrame(1_500_000, out _)); Assert.Equal(3, File.ReadAllLines(child.Input + ".decoder.starts").Length);
    }

    [Fact]
    public async Task 远跳取消回收阻塞的旧解码器和新解码器并允许再次定位()
    {
        using var child = new MediaChild("one-frame-then-half");
        using var provider = Bounded();
        using var source = provider.Open(child.Input, out _)!;
        Assert.True(source.TryGetFrame(0, out var first));
        Assert.Equal(0, first!.Pixels[0]);
        int oldPid = child.Pid("decoder");
        child.SetMode("half-frame");
        using var cancellation = new CancellationTokenSource();
        var jump = Task.Run(() => source.TryGetFrame(1_500_000, out _, cancellation.Token));
        await Until(() => File.ReadAllLines(child.Input + ".decoder.starts").Length >= 2);
        cancellation.Cancel();
        var error = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => jump.WaitAsync(TimeSpan.FromSeconds(3)));
        Assert.Equal(cancellation.Token, error.CancellationToken);
        Assert.NotEqual(oldPid, child.Pid("decoder"));
        Assert.False(MediaChild.Alive(oldPid));
        await child.AssertExited("decoder");

        child.SetMode("normal");
        Assert.True(source.TryGetFrame(1_500_000, out var retried));
        Assert.Equal(45, retried!.Pixels[0]);
        Assert.Null(source.LastError);
    }

    [Theory]
    [InlineData(320, 180, 4, 6)]
    [InlineData(1280, 720, 4, 6)]
    [InlineData(1920, 1080, 4, 4)]
    [InlineData(3840, 2160, 1, 1)]
    [InlineData(7680, 4320, 1, 1)]
    public void 回看和预取共享解码字节预算且至少容纳当前和下一帧(int width, int height, int recent, int prefetch)
    {
        int bytes = checked(width * height * 4);
        var plan = FfmpegVideoFrameProvider.FrameBufferPlan.ForFrame(bytes);
        Assert.Equal(recent, plan.Recent);
        Assert.Equal(prefetch, plan.Prefetch);
        Assert.True((long)bytes * (plan.Recent + plan.Prefetch)
            <= Math.Max(FfmpegVideoFrameProvider.FrameBufferPlan.ByteBudget, 2L * bytes));
    }

    [Fact]
    public void 缓存命中仍检查调用者取消并使后续重试拥有新解码器()
    {
        using var child = new MediaChild("normal"); using var provider = Bounded(); using var source = provider.Open(child.Input, out _)!;
        Assert.True(source.TryGetFrame(0, out _)); using var cancellation = new CancellationTokenSource(); cancellation.Cancel();
        Assert.ThrowsAny<OperationCanceledException>(() => source.TryGetFrame(0, out _, cancellation.Token));
        Assert.True(source.TryGetFrame(0, out var recovered)); Assert.Equal(0, recovered!.Pixels[0]);
        Assert.Equal(2, File.ReadAllLines(child.Input + ".decoder.starts").Length);
    }

    [Fact]
    public void 缓存释放后不返回旧帧且不启动解码器()
    {
        using var child = new MediaChild("normal"); using var provider = Bounded(); using var source = provider.Open(child.Input, out _)!;
        Assert.True(source.TryGetFrame(0, out _)); source.Dispose(); source.Dispose();
        Assert.False(source.TryGetFrame(0, out var after)); Assert.Null(after);
        Assert.Contains("释放", source.LastError, StringComparison.Ordinal); Assert.Single(File.ReadAllLines(child.Input + ".decoder.starts"));
    }

    [Fact]
    public void 缓存保持原像素借用合同及同提供者各来源缓冲隔离()
    {
        using var child = new MediaChild("normal"); using var provider = Bounded();
        using var first = provider.Open(child.Input, out _)!; using var second = provider.Open(child.Input, out _)!;
        Assert.True(first.TryGetFrame(0, out var borrowed)); byte[] copied = [.. borrowed!.Pixels];
        Assert.True(first.TryGetFrame(50_000, out var next)); Assert.Equal(1, next!.Pixels[0]); Assert.Equal(0, copied[0]);
        Assert.True(second.TryGetFrame(100_000, out var other)); Assert.NotSame(next!.Pixels, other!.Pixels); Assert.Equal(3, other.Pixels[0]);
        Assert.True(first.TryGetFrame(50_000, out var retained)); Assert.Same(next, retained); Assert.Equal(1, retained!.Pixels[0]);
        Assert.Equal(2, File.ReadAllLines(child.Input + ".decoder.starts").Length);
    }

    [Fact]
    public void 共享缓存按实际池大小淘汰同时保留借出帧与单张超大帧()
    {
        using var child = new MediaChild("normal");
        // Each frame is 4 bytes. The pool supplies at least 16, so even two tiny frames cannot coexist.
        using var provider = new SharedVideoFrameProvider(Bounded(), ownsInner: true, cacheByteBudget: 8);
        using var behind = provider.Open(child.Input, out _)!;
        using var ahead = provider.Open(child.Input, out _)!;
        Assert.True(behind.TryGetFrame(0, out var pinned));
        Assert.True(ahead.TryGetFrame(0, out var same));
        Assert.Same(pinned, same);
        Assert.True(ahead.TryGetFrame(50_000, out var newer));
        Assert.Equal(1, newer!.Pixels[0]);
        Assert.Equal(0, pinned!.Pixels[0]);
        Assert.True(ahead.TryGetFrame(0, out var reloaded));
        Assert.NotSame(pinned, reloaded);
        Assert.NotSame(pinned.Pixels, reloaded!.Pixels);
        Assert.Equal(0, reloaded.Pixels[0]);
        Assert.Single(File.ReadAllLines(child.Input + ".decoder.starts"));
    }

    [Fact]
    public void 共享导出来源复用跳过的帧且淘汰不覆盖其他通道借用的像素()
    {
        using var child = new MediaChild("normal");
        using var provider = new SharedVideoFrameProvider(Bounded());
        using var ahead = provider.Open(child.Input, out _)!;
        using var behind = provider.Open(child.Input, out _)!;

        Assert.True(ahead.TryGetFrame(0, out _));
        Assert.True(ahead.TryGetFrame(100_000, out var third));
        Assert.True(behind.TryGetFrame(100_001, out var same));
        Assert.Same(third, same);
        Assert.True(behind.TryGetFrame(50_000, out var pinned));
        Assert.Equal(1, pinned!.Pixels[0]);
        for (int index = 4; index < 24; index++)
        {
            Assert.True(ahead.TryGetFrame((index * 1_000_000L + 29) / 30, out var frame));
            Assert.Equal(index, frame!.Pixels[0]);
        }
        Assert.Equal(1, pinned.Pixels[0]);
        behind.Dispose();
        Assert.True(ahead.TryGetFrame(800_000, out _));
        Assert.Single(File.ReadAllLines(child.Input + ".decoder.starts"));
        provider.Dispose();
        Assert.False(ahead.TryGetFrame(800_000, out _));
    }
}
