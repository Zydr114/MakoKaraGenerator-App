using System.Collections.Immutable;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using static MakoKaraGenerator.Rendering.Tests.TextSurfaceRenderingTests;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class PaddedTextReplacementTests
{
    [SkippableTheory]
    [InlineData(false, false, true, 8)]
    [InlineData(true, false, true, 8)]
    [InlineData(false, true, true, .01)]
    [InlineData(true, true, true, .01)]
    [InlineData(false, false, false, 8)]
    [InlineData(true, false, false, 8)]
    public void 弯曲切片外扩后保留注音和墨迹框外的描边阴影辉光(bool gpu, bool half, bool transparent, double bend)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false);
        var seed = Prepare(renderer, half, glow: true);
        var style = seed.Snapshot.LyricStyle with
        {
            Stroke = StrokeSpec.Create(new(0, 0, 255, 200), 8),
            Shadow = ShadowSpec.Create(new(0, 255, 0, 200), angleDegrees: 45, distancePx: 32, blurRadiusPx: 3),
        };
        var snapshot = seed.Snapshot with { StyleOverride = LyricStyleOverride.FromStyle(style) };
        var scene = renderer.GetSceneFrame(snapshot, seed.TimeUs);
        var frame = new PreparedRenderFrame(snapshot, seed.TimeUs, transparent ? OutputMode.Transparent : OutputMode.Opaque,
            seed.Target, scene, []);
        var token = Assert.Single(frame.FinalGeometry);
        Assert.Contains(token.Clusters, unit => unit.Target.RubyId is not null);
        TextTarget line = Assert.Single(frame.FinalLineGeometry).Target;
        var selection = new ReplacementGeometry(frame.FinalLineGeometry, frame.FinalGeometry).Get(line);
        var ink = Bounds(token.FamilyGeometry);
        Rect2 sample = new(ink.Left - 72, ink.Top - 72, ink.Right + 72, ink.Bottom + 72);
        // 两片在中心线上连续，均只沿 Y 方向剪切，因此每一列的颜色和透明度总量应基本不变。
        double slope = 2 * bend / ink.Width;
        ImmutableArray<Affine2> moves = [new(1, -slope, 0, 1, 0, slope * ink.Left), new(1, slope, 0, 1, 0, -slope * ink.Right)];
        var request = RenderRequest.At(snapshot, frame.TimeUs) with { Target = frame.Target, TransparentBackground = transparent };
        RenderFrame Replace(Mesh2D mesh) => renderer.Render(request with
        {
            PreparedFrame = frame.WithReplacements([new(new("slices"), "artifact", null, line, selection.BindingId,
                selection.DrawUnits, selection.Clusters, TextSurfaceParts.All, ink, mesh)]),
        });
        using var original = renderer.Render(request with { PreparedFrame = frame });
        using var identity = Replace(Mesh.FragmentsPadded(ink, ink, 2, 1, [Affine2.Identity, Affine2.Identity]));
        BaseMaterialRuntimeTests.Compare(original, identity, 0);
        using var clipped = Replace(Mesh.FragmentsPadded(ink, ink, 2, 1, moves));
        using var padded = Replace(Mesh.FragmentsPadded(ink, sample, 2, 1, moves));
        int right = (int)Math.Ceiling(ink.Right * original.Width / snapshot.Composition.CanvasWidth) + 1;
        Assert.Equal(0, Alpha(clipped, right, clipped.Width, 1));
        Assert.True(Alpha(padded, right, padded.Width, 1) > 0);
        for (int channel = 0; channel < (transparent ? 4 : 3); channel++)
        {
            long expected = Alpha(original, 0, original.Width, channel);
            Assert.True(expected > 0);
            Assert.InRange(Alpha(padded, 0, padded.Width, channel) / (double)expected, .96, 1.04);
        }
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }
}
