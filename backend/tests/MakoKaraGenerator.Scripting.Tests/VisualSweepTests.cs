using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class VisualSweepTests
{
    internal static VisualFrame Create(bool grant = true)
    {
        var text = V23SweepFieldTests.Create(grant);
        FinalSceneGeometry scene = new() { TimeUs = text.TimeUs, Tokens = text.Geometry, Presentations = text.Presentations };
        return new(text.Source, text.TimeUs, text.Binding, text.OutputMode, scene,
            new(new("sweep"), text.TimeUs, [], new(new(0, text.TimeUs), [])));
    }

    [Fact]
    public void 晚期分段继承真实进度且不能跨阶段读取()
    {
        var visual = Create();
        var unit = visual.FinalGeometry.Tokens[0].Clusters[0].Target;
        var field = visual.Sweep.Get(unit);
        Assert.True(field.InGap);
        Assert.Equal(.25, field.Progress);
        Assert.Equal(.5, field.ProjectTo(new(5, 0, 15, 10)));
        Assert.Equal(0, field.ProjectTo(new(15, 0, 35, 10)));
        Assert.Equal(1, field.ProjectTo(new(0, 0, 10, 10)));
        Assert.Equal(1, field.RegionCoverage(new(9, 0), SweepRegion.BehindFront));
        Assert.Equal(0, field.RegionCoverage(new(9, 0), SweepRegion.AheadOfFront));
        Assert.Equal(.5, field.RegionCoverage(new(11, 0), SweepRegion.Front, 2, 2));
        Assert.Equal(2, field.GetInkSpans(unit).Length);
        Assert.Equal("UndeclaredCapability", Assert.Throws<EffectOutputException>(() => Create(false).Sweep.Get(unit).Progress).Code);
        visual.Particles.Invalidate();
        Assert.Equal("InvalidVisualOutputStage", Assert.Throws<EffectOutputException>(() => visual.Sweep.Get(unit).Progress).Code);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 区域沿实际演唱方向且起止时无亮带(bool rtl)
    {
        var path = new TextProgressPath(rtl ? 20 : 0, rtl ? 0 : 20, 5, 5);
        SweepMask Mask(SweepRegion region, long t = 50)
            => SweepMask.Create(SweepSample.At(path, [new(new(10, 90), 0, 1)], t), region, 4, 2);
        int x = rtl ? 12 : 8;
        Assert.Equal(1, Mask(SweepRegion.BehindFront).At(x));
        Assert.Equal(0, Mask(SweepRegion.AheadOfFront).At(x));
        Assert.Equal(.5, Mask(SweepRegion.Front).At(x));
        Assert.Equal(1, Mask(SweepRegion.Sung).At(x));
        Assert.Equal(0, Mask(SweepRegion.Unsung).At(x));
        Assert.Equal(1, Mask(SweepRegion.Sung, 90).At(-99));
        Assert.Equal(1, Mask(SweepRegion.Unsung, 9).At(-99));
        Assert.True(Mask(SweepRegion.Front, 90).IsEmpty);
        Assert.True(Mask(SweepRegion.Front, 9).IsEmpty);
    }
}
