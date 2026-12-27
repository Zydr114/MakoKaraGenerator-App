using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Text;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V23RtlSweepTests
{
    [Fact]
    public void 完整反向整形行右端起扫且硬裁切与羽化同向()
    {
        ShapedLine shaped = new("אב", [new(0, 1, "א", 10, 10, "fixture", false, 1),
            new(1, 1, "ב", 0, 10, "fixture", false, 1)], 20, true);
        Assert.Equal((20f, 0f), SkiaSceneGeometry.SweepAdvance(shaped, 0, 2));
        Assert.Equal((10f, 0f), SkiaSceneGeometry.SweepAdvance(shaped, 0, 1));
        var token = LyricToken.Create("token", shaped.Text, new(0, 1000), TimingStatus.Edited);
        var lyric = LyricLine.Create("line", shaped.Text, new(0, 1000), TimingStatus.Edited, [token]);
        var sample = LyricSampler.SampleLine(lyric, 250);
        foreach (double feather in new[] { 0d, .1d })
        {
            using var wipe = SkiaWipeRenderer.BuildWipe(sample, shaped, 0, new SKRect(-1, -10, 21, 10), false, _ => feather, 10);
            Assert.True(wipe.Sung.Contains(17, 1));
            Assert.False(wipe.Sung.Contains(12, 1));
        }
    }
}
