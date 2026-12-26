using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class WarpPixelRenderingTests
{
    [Fact]
    public void ProjectionSortIsStableWithinCameraDomains()
    {
        var a = new GroupTarget(new("a"));
        var b = new GroupTarget(new("b"));
        var order = SkiaRenderPipeline.StablePlaneOrder([(a, 3), (null, 1), (b, 2), (a, -2), (b, 2), (null, 0), (a, 3)]);
        Assert.Equal([3, 5, 2, 0, 4, 1, 6], order);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void ProjectionOverlappingFamiliesHonorDepthAndRestoreEqualDepthOrder(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var line = LyricLine.Create("line", "MM", new(0, 4_000_000), TimingStatus.Edited,
            [LyricToken.Create("a", "M", new(1_000_000, 2_000_000), TimingStatus.Edited,
                styleOverride: new LyricStyleOverride { UnsungColor = new RgbaColor(255, 0, 0, 255) }),
             LyricToken.Create("b", "M", new(2_000_000, 3_000_000), TimingStatus.Edited)]);
        var snapshot = ProjectSnapshot.FromProject(Project.Create("depth", Composition.Create(640, 360, FrameRate.Fps30,
            outputDurationUs: 5_000_000), LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(
                LyricStyle.Default with { FontFamilyName = "DejaVu Sans", FontSizePx = 96, Stroke = null, Glow = null,
                    Shadow = null, UnsungColor = new RgbaColor(0, 0, 255, 255) })));
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var scene = renderer.GetSceneFrame(snapshot, 500_000);
        var a = scene.TokenGeometries.Single(t => t.WithRuby.TokenId.Value == "a");
        var b = scene.TokenGeometries.Single(t => t.WithRuby.TokenId.Value == "b");
        double dx = b.BaseGeometry.AdvanceBounds.Left - a.BaseGeometry.AdvanceBounds.Left;
        var basis = Prepared(snapshot, scene);
        RenderFrame At(double z) => Render(renderer, snapshot, scene.TimeUs, basis.WithProjections(
            [PlaneBinding(new TextTarget.Family(a.WithRuby), Transform3D.Translate(dx, 0, z))]));
        using var equal = At(0);
        using var near = At(2);
        using var far = At(-2);
        using var replay = At(0);
        Assert.True(ColorSignal(near, 2) > ColorSignal(near, 0));
        Assert.True(ColorSignal(far, 0) > ColorSignal(far, 2));
        Assert.Equal(far.PixelMemory.ToArray(), equal.PixelMemory.ToArray());
        Assert.Equal(replay.PixelMemory.ToArray(), equal.PixelMemory.ToArray());
    }
}
