using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class V2AuthorEaseTests
{
    [Fact]
    public void 缓动固定端点复用已发布曲线并允许过冲()
    {
        Func<double, double>[] curves = [Ease.InQuad, Ease.OutCubic, Ease.InOutExpo, Ease.OutBack,
            Ease.Elastic, Ease.Bounce, static t => Ease.Spring(t)];
        foreach (var curve in curves)
        {
            Assert.Equal(0, curve(0));
            Assert.Equal(1, curve(1));
            Assert.Throws<ArgumentOutOfRangeException>(() => curve(double.NaN));
            Assert.Throws<ArgumentOutOfRangeException>(() => curve(1.1));
        }
        Assert.Equal(.25, Ease.InQuad(.5));
        Assert.Equal(.5, Ease.InOutExpo(.5));
        Assert.Equal(Curves.EaseOut(.2), Ease.OutCubic(.2));
        Point2 first = new(.1, 1.2), second = new(.9, 1.5);
        Assert.Equal(new CurveValue.CubicBezier(first, second).Evaluate(.4), Ease.CubicBezier(.4, first, second));
        Assert.True(Ease.OutBack(.7) > 1);
        Assert.True(Ease.Elastic(.15) > 1);
        Assert.True(Ease.Spring(.25) > 1);
        Assert.Throws<ArgumentOutOfRangeException>(() => Ease.Spring(.2, 0));
    }

    [Fact]
    public void 数学支持外推反向区间负周期位置与占空比边界()
    {
        Assert.Equal(30, MathEx.Lerp(10, 20, 2));
        Assert.Equal(.5, MathEx.InverseLerp(-double.MaxValue, double.MaxValue, 0));
        Assert.Equal(3, MathEx.Remap(.25, 1, 0, 0, 4));
        Assert.Equal(.15625, MathEx.SmoothStep(0, 4, 1));
        Assert.Equal(.103515625, MathEx.SmootherStep(0, 4, 1));
        Assert.Equal(1, MathEx.SmootherStep(1, 0, -1));
        Assert.Equal(.75, MathEx.Repeat(-.25));
        Assert.Equal(.25, MathEx.PingPong(-.25));
        Assert.Equal(1, MathEx.PingPong(3));
        Assert.Equal(0, MathEx.Pulse(.5));
        Assert.Equal(1, MathEx.Pulse(1));
        Assert.Equal(0, MathEx.Pulse(1, 1, 0));
        Assert.Equal(1, MathEx.Pulse(-1, 1, 1));
        Assert.Throws<ArgumentException>(() => MathEx.InverseLerp(1, 1, 1));
        Assert.Throws<ArgumentOutOfRangeException>(() => MathEx.Repeat(1, 0));
        Assert.Throws<ArgumentOutOfRangeException>(() => MathEx.Pulse(0, 1, -1));
        Assert.Throws<ArgumentOutOfRangeException>(() => MathEx.Lerp(0, 1, double.PositiveInfinity));
    }
}
