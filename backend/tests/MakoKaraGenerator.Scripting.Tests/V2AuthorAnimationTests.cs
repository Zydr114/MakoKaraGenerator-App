using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V2AuthorAnimationTests
{
    [Fact]
    public void 窗口按微秒半开采样并支持零时长阶跃()
    {
        var window = new Window(100, 2);
        Assert.Equal(new WindowSample(WindowPhase.Waiting, 0), window.Sample(99));
        Assert.Equal(new WindowSample(WindowPhase.Active, 0), window.Sample(100));
        Assert.Equal(new WindowSample(WindowPhase.Active, .5), window.Sample(101));
        Assert.Equal(new WindowSample(WindowPhase.Completed, 1), window.Sample(102));
        var step = new Window(100, 0);
        Assert.Equal(new WindowSample(WindowPhase.Waiting, 0), step.Sample(99));
        Assert.Equal(new WindowSample(WindowPhase.Completed, 1), step.Sample(100));
        Assert.Equal(1, step.Normalize(101));
        Assert.Equal(0, Animation.Since(0, 10));
        Assert.Equal(10, Animation.Since(20, 10));
        Assert.Equal(1, Animation.Progress(10, 10, 10));
        Assert.Equal(.5, Animation.Enter(290_100, 100, durationMs: 500, delayMs: 40));
        Assert.Equal(.75, Animation.Exit(125_100, 100, 500));
        Assert.Equal(0, Animation.Exit(100, 100, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => Animation.Enter(1, 0, double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() => Animation.Progress(0, 2, 1));
        Assert.Throws<OverflowException>(() => new Window(long.MaxValue, 1));
    }

    [Fact]
    public void 压缩窗口各边界由绝对起点独立推导且不拉长短序列()
    {
        var window = new Window(5, 10);
        Assert.Empty(window.Fit(Stagger.Forward(0), 100, 100));
        Assert.Equal<Window>([new Window(5, 3), new Window(8, 3), new Window(11, 4)], window.Fit(Stagger.Forward(3), 7, 7));
        Assert.Equal<Window>([new Window(8, 2), new Window(5, 2)], window.Fit(Stagger.Reverse(2), 2, 3));
        Assert.Equal<Window>([new Window(5, 0)], window.Fit([0], 0, 0));
        Assert.Equal<Window>([default(Window), default], default(Window).Fit([0, 1], 30, 1));
        Assert.Equal<Window>([window], window.Fit([0], long.MaxValue, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => window.Fit([1], 0, 0));
        Assert.Throws<OverflowException>(() => window.Fit([0, 1], 1, long.MaxValue));
    }

    [Fact]
    public void 错峰稳定处理奇偶中心同坐标与随机重放()
    {
        Assert.Equal<int>([3, 1, 0, 2, 4], Stagger.CenterOut(5));
        Assert.Equal<int>([2, 0, 1, 3], Stagger.CenterOut(4));
        Assert.Equal<int>([0, 2, 4, 3, 1], Stagger.EdgesIn(5));
        Assert.Equal<int>([0, 2, 3, 1], Stagger.EdgesIn(4));
        Assert.Equal<int>([3, 0, 1, 2], Stagger.ByPosition([5, -1, -1, 3]));
        var random = new DeterministicRandom(42, new("effect"));
        var ranks = Stagger.Random(64, random, "order");
        Assert.Equal(Enumerable.Range(0, 64), ranks.Order());
        _ = Stagger.Random(20, random, "other");
        Assert.Equal<int>(ranks, Stagger.Random(64, random, "order"));
        Assert.Throws<ArgumentOutOfRangeException>(() => Stagger.Forward(int.MaxValue));
        Assert.Throws<ArgumentOutOfRangeException>(() => Stagger.ByPosition([double.NaN]));
    }
}
