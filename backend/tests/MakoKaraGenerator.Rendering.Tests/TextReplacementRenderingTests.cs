using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;
using static MakoKaraGenerator.Rendering.Tests.TextSurfaceRenderingTests;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TextReplacementRenderingTests
{
    private static PreparedRenderFrame Replace(PreparedRenderFrame frame, TextTarget target, Rect2 bounds,
        TextSurfaceParts parts, Mesh2D mesh)
    {
        var s = new ReplacementGeometry(frame.FinalLineGeometry, frame.FinalGeometry).Get(target);
        return frame.WithReplacements([new(new("slices"), "artifact", null, target, s.BindingId,
            s.DrawUnits, s.Clusters, parts, bounds, mesh)]);
    }

    private static Mesh2D Shift(Rect2 bounds, double x)
        => Mesh.Grid(new(bounds.Left + x, bounds.Top, bounds.Right + x, bounds.Bottom), 2, 3);

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void 恒等替换逐像素保留原行透明度注音及共享辉光(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var frame = Prepare(renderer, glow: true);
        var line = Assert.Single(frame.FinalLineGeometry).Target;
        var cluster = Assert.Single(frame.FinalGeometry).Clusters.First(unit => unit.Target.RubyId is null);
        frame = frame.WithTextOpacities([(line, .75), (cluster.Target, .6)]);
        var bounds = Bounds(cluster.Geometry);
        using var original = Draw(renderer, frame);
        using var result = Draw(renderer, Replace(frame, cluster.Target, bounds, TextSurfaceParts.All, Shift(bounds, 0)));
        BaseMaterialRuntimeTests.Compare(original, result, 0);
    }

    [SkippableTheory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public void 移动独立字簇只抑制本体且保留邻字注音和只读副本(bool gpu, bool ruby)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false);
        var frame = Prepare(renderer);
        var token = Assert.Single(frame.FinalGeometry);
        var unit = token.Clusters.First(c => (c.Target.RubyId is not null) == ruby);
        var bounds = Bounds(unit.Geometry);
        frame = frame.WithTextOpacities([(unit.Target, .5)]);
        var moved = Replace(frame, unit.Target, bounds, TextSurfaceParts.Fill, Shift(bounds, -180));
        var copy = new TextSurfaceBatch(new("copies"), new("copy"), OverlayLayer.AboveText,
            new(unit.Target, TextSurfaceParts.Fill, bounds, frame.TimeUs), [Affine2.Translation(180, 0)], [], []);
        using var original = Draw(renderer, frame);
        using var reference = Draw(renderer, frame.WithTextOpacities([(unit.Target, 0)]));
        using var result = Draw(renderer, moved, copy);
        long remaining = Alpha(reference, 0, 640);
        long delta = Alpha(original, 0, 640) - remaining;
        Assert.True(remaining > 0 && delta > 0);
        Assert.InRange(Alpha(result, 210, 430) / (double)remaining, .99, 1.01);
        Assert.InRange(Alpha(result, 0, 210) / (double)delta, .97, 1.03);
        Assert.InRange(Alpha(result, 430, 640) / (double)delta, .97, 1.03);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void 整体和局部接管分离辉光与填充且不改变透明度(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var frame = Prepare(renderer, half: true, glow: true);
        var token = Assert.Single(frame.FinalGeometry);
        var bounds = Bounds(token.FamilyGeometry);
        var line = Assert.Single(frame.FinalLineGeometry).Target;
        frame = frame.WithTextOpacities([(line, .65)]);
        using var reference = Draw(renderer, frame);
        using var all = Draw(renderer, Replace(frame, line, bounds, TextSurfaceParts.All, Shift(bounds, -180)));
        using var fill = Draw(renderer, Replace(frame, token.WithRuby, bounds, TextSurfaceParts.Fill, Shift(bounds, -180)));
        // 半尺寸时移动 90 像素，辉光可超过填充右缘；只在原字中心区域断言完全透明。
        Assert.Equal(0, Alpha(all, 140, 320));
        Assert.InRange(Alpha(all, 0, 320) / (double)Alpha(reference, 0, 320), .96, 1.04);
        Assert.True(Alpha(fill, 110, 320) > 0);
        Assert.InRange(Alpha(fill, 0, 110), 1, Alpha(all, 0, 110) - 1);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void 真实碎片在两个目标区域保留上游临时材质(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var frame = Prepare(renderer);
        var token = Assert.Single(frame.FinalGeometry);
        frame = frame.WithMaterialLayers([new(new(new("paint"), "artifact"),
            new(token.BaseOnly, 0, TextState.Both, MaterialPart.Fill, MaterialValue.Solid(new(1, 0, 0, 1)), BlendMode.Normal, 1))]);
        var bounds = Bounds(token.BaseGeometry);
        var grid = Mesh.Grid(bounds, 2, 1);
        var pieces = new Mesh2D([.. grid.Indices.Select((index, i) =>
        {
            var vertex = grid.Vertices[index];
            return vertex with { Position = new(vertex.Position.X + (i < 6 ? -180 : 180), vertex.Position.Y) };
        })], [.. Enumerable.Range(0, grid.Indices.Length)]);
        using var result = Draw(renderer, Replace(frame, token.BaseOnly, bounds, TextSurfaceParts.FillAndStroke, pieces));
        using var original = Draw(renderer, frame);
        long left = Alpha(result, 0, 210), right = Alpha(result, 430, 640);
        Assert.True(left > 0 && right > 0 && Alpha(result, 210, 430) > 0);
        Assert.InRange(Alpha(result, 0, 640) / (double)Alpha(original, 0, 640), .96, 1.04);
        Assert.InRange(Alpha(result, 0, 210, 2) / (double)left, .97, 1.01);
        Assert.InRange(Alpha(result, 430, 640, 2) / (double)right, .97, 1.01);
    }

    [Fact]
    public void 替换超预算抛出真实作者且不保留临时表面()
    {
        using var budget = new ImageSurfaceBudgetSession(GraphExecutionBudget.Default with { MaximumBytes = 1024 });
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, null, false);
        var frame = Prepare(renderer);
        var token = Assert.Single(frame.FinalGeometry);
        var bounds = Bounds(token.BaseGeometry);
        var replacement = Replace(frame, token.BaseOnly, bounds, TextSurfaceParts.Fill, Shift(bounds, 180));
        var error = Assert.Throws<EffectFailureException>(() => Draw(renderer, replacement));
        Assert.Equal("slices", error.InstanceId.Value);
        Assert.Contains("BudgetExceeded", error.Code);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void 单簇独立移走描边阴影和辉光时不复制整行光源也不挖空邻字(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var seed = Prepare(renderer, glow: true);
        var style = seed.Snapshot.LyricStyle with
        {
            Stroke = StrokeSpec.Create(new(0, 0, 255, 175), 3),
            Shadow = ShadowSpec.Create(new(0, 255, 0, 175), angleDegrees: 0, distancePx: 10, blurRadiusPx: 2),
        };
        var snapshot = seed.Snapshot with { StyleOverride = LyricStyleOverride.FromStyle(style) };
        var scene = renderer.GetSceneFrame(snapshot, seed.TimeUs);
        var frame = new PreparedRenderFrame(snapshot, seed.TimeUs, OutputMode.Transparent, seed.Target, scene, []);
        var token = Assert.Single(frame.FinalGeometry);
        var selected = token.Clusters.First(unit => unit.Target.RubyId is null);
        var bounds = Bounds(selected.Geometry);
        var moved = Replace(frame, selected.Target, bounds, TextSurfaceParts.All, Shift(bounds, -180));
        using var pixels = Draw(renderer, moved);
        using var rest = Draw(renderer, frame.WithTextOpacities([(selected.Target, 0)]));
        using var part = Draw(renderer, frame.WithTextOpacities([.. token.Clusters.Where(c => c != selected)
            .Select(c => ((TextTarget)c.Target, 0d))]));
        for (int channel = 0; channel < 4; channel++)
        {
            long expected = Alpha(part, 0, 640, channel);
            long remaining = Alpha(rest, 0, 640, channel);
            Assert.True(expected > 0 && remaining > 0);
            Assert.InRange(Alpha(pixels, 0, 210, channel) / (double)expected, .97, 1.03);
            Assert.InRange(Alpha(pixels, 210, 640, channel) / (double)remaining, .97, 1.03);
        }
    }
}
