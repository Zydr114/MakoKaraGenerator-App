using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class WarpPixelRenderingTests
{
    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void ProjectionPixelsMatchAffineAndCullClippedPlanes(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var snapshot = PartitionSnapshot();
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var scene = renderer.GetSceneFrame(snapshot, TimeUs);
        var token = Assert.Single(scene.TokenGeometries);
        var flat = Prepared(snapshot, scene);
        var root = scene.GroupGeometries.First(g => scene.Elements.Single(e => e.Id == g.Target.NodeId.Value).ParentId is null);
        var line = new TextTarget.Line(Assert.Single(scene.LineGeometries).Target);
        var family = new TextTarget.Family(token.WithRuby);
        var camera = Camera(root.Target, Camera25D.Perspective(Math.PI / 2));
        using var baseline = Render(renderer, snapshot, TimeUs, flat);
        using var moved = Render(renderer, snapshot, TimeUs,
            flat.WithProjections([PlaneBinding(family, Transform3D.Translate(24, -8, 4))]));
        using var expected = Render(renderer, snapshot, TimeUs,
            Prepared(snapshot, scene, [new(token.WithRuby, Affine2.Translation(24, -8))]));
        Assert.True(Difference(moved, baseline).DifferentPixels > 100);
        Assert.Equal(expected.PixelMemory.ToArray(), moved.PixelMemory.ToArray());
        using var clipped = Render(renderer, snapshot, TimeUs, flat.WithProjections([
            camera, PlaneBinding(line, Transform3D.Translate(0, 0, 200))]));
        Assert.Equal(0, AlphaSum(clipped));
        using var side = Render(renderer, snapshot, TimeUs, flat.WithProjections([
            PlaneBinding(line, Transform3D.RotateY(Math.PI / 2))]));
        Assert.Equal(0, AlphaSum(side));
        using var replay = Render(renderer, snapshot, TimeUs, flat);
        Assert.Equal(baseline.PixelMemory.ToArray(), replay.PixelMemory.ToArray());
    }

    [SkippableTheory]
    [InlineData(false, false)]
    [InlineData(false, true)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public void ProjectionPixelsFollowTiltedGlyphsAndPreserveTransparency(bool gpu, bool warp)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var snapshot = PartitionSnapshot();
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var scene = renderer.GetSceneFrame(snapshot, TimeUs);
        var token = Assert.Single(scene.TokenGeometries);
        var family = new TextTarget.Family(token.WithRuby);
        var root = scene.GroupGeometries.First(g => scene.Elements.Single(e => e.Id == g.Target.NodeId.Value).ParentId is null);
        var before = Prepared(snapshot, scene);
        if (warp) before = before.WithTextWarps([Binding(family, NonLinearWarp(token))]);
        var tilt = Transform3D.Around(token.BaseGeometry.AdvanceBounds.Center, Transform3D.RotateY(.77));
        var frame = before.WithProjections([Camera(root.Target, Camera25D.Perspective(Math.PI / 2)), PlaneBinding(family, tilt)]);
        if (!warp)
        {
            var mapping = Assert.Single(frame.FinalGeometry).FamilyGeometry.Mapping!;
            var bounds = token.BaseGeometry.AdvanceBounds;
            Assert.True(SkiaTextWarpRenderer.TryPlaneDensity(mapping, bounds, SkiaSharp.SKMatrix.Identity, out double density));
            // 直接投影原生平面不应为计算密度耗尽多次曝光共用的三角预算。
            for (int x = 0; x <= 8; x++)
            for (int y = 0; y <= 4; y++)
            {
                var p = new Point2(bounds.Left + x * bounds.Width / 8, bounds.Top + y * bounds.Height / 4);
                var a = mapping.MapPoint(p);
                var b = mapping.MapPoint(new(p.X + .0006, p.Y + .0008));
                Assert.InRange(Math.Sqrt(Math.Pow(b.X - a.X, 2) + Math.Pow(b.Y - a.Y, 2)), 0, .001001 * density);
            }
        }
        using var pixels = Render(renderer, snapshot, TimeUs, frame);
        using var plain = Render(renderer, snapshot, TimeUs, before);
        Assert.True(Difference(plain, pixels).DifferentPixels > 100);
        Assert.True(AlphaSum(pixels) > 10000);
        var points = Assert.Single(frame.FinalGeometry).FamilyGeometry.WorldInkCorners;
        double left = points.Min(p => p.X), right = points.Max(p => p.X);
        double top = points.Min(p => p.Y), bottom = points.Max(p => p.Y);
        for (int y = 0; y < pixels.Height; y++)
        for (int x = 0; x < pixels.Width; x++)
            if (AlphaAt(pixels, x, y) > 30)
            {
                Assert.InRange(x, left - 3, right + 3);
                Assert.InRange(y, top - 3, bottom + 3);
            }
        using var replay = Render(renderer, snapshot, TimeUs, frame);
        Assert.Equal(pixels.PixelMemory.ToArray(), replay.PixelMemory.ToArray());
    }

    private static long AlphaSum(RenderFrame frame)
    {
        long total = 0;
        for (int y = 0; y < frame.Height; y++)
        for (int x = 0; x < frame.Width; x++) total += AlphaAt(frame, x, y);
        return total;
    }
}
