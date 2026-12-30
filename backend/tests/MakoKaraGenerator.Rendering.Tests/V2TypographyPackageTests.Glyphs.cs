using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed partial class V2TypographyPackageTests
{
    private const string DrawGlyph = """
        if (frame.TimeUs >= 1500000)
        {
            var path = new Path2Builder().MoveTo(new(0, 0)).LineTo(new(100, 0))
                .LineTo(new(100, 100)).LineTo(new(0, 100)).Close().Build();
            var shape = GlyphShape.FromPath(path, unitsPerEm: 100, baseline: 80);
            output.SetGlyphShape(frame.Clusters[1].Target, shape);
        }
        """;

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 方框替换保留原基线字距并可在晚期查询及倒拖恢复(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var snapshot = Snapshot(Package("demo.glyph", DrawGlyph, visual: """
            var unit = frame.FinalGeometry.Tokens[1].Clusters[0];
            if (frame.TimeUs >= 1500000 &&
                (!frame.TryGetDrawnOutline(unit.Target, out var outline) ||
                System.Math.Abs(outline.Bounds.Width - 64) > .001 ||
                System.Math.Abs(outline.Bounds.Bottom - unit.Geometry.Baseline.Y - 12.8) > .001))
                throw new System.InvalidOperationException("Wrong glyph placement");
            """, capability: "cluster.glyph"));
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(p => p.Artifact.Diagnostics)));
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false);
        var before = await BaseMaterialPackageFixture.Prepare(source, snapshot, 1_000_000);
        var after = await BaseMaterialPackageFixture.Prepare(source, snapshot, 2_000_000);
        var restored = await BaseMaterialPackageFixture.Prepare(source, snapshot, 1_000_000);
        Assert.Single(after.GlyphFaces);
        Assert.Empty(restored.GlyphFaces);
        Assert.Equal(before.FinalGeometry.Select(t => t.BaseGeometry.AdvanceBounds),
            after.FinalGeometry.Select(t => t.BaseGeometry.AdvanceBounds));
        var normal = Pixels(before);
        Assert.True(Pixels(after).Count(x => x != 0) > normal.Count(x => x != 0));
        Assert.Equal(normal, Pixels(restored));
        byte[] Pixels(PreparedRenderFrame frame)
        {
            using var pixels = renderer.Render(RenderRequest.At(snapshot, frame.TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
            return pixels.PixelMemory.ToArray();
        }
    }

    [Theory]
    [InlineData("cluster.font", false, "UndeclaredCapability")]
    [InlineData("cluster.glyph", true, "UndeclaredPackageOutput")]
    public async Task 字形权限独立于字体且须显式声明输出(string capability, bool omit, string code)
    {
        var snapshot = Snapshot(Package("demo.unauthorized", DrawGlyph, capability: capability, omitOutput: omit));
        var compiled = await BaseMaterialPackageFixture.Compile(snapshot);
        Assert.True(compiled.Succeeded);
        await using var source = await BaseMaterialPackageFixture.Factory(snapshot, compiled).CreateAsync(snapshot);
        var error = await Assert.ThrowsAsync<EffectFailureException>(async () =>
            await BaseMaterialPackageFixture.Prepare(source, snapshot, 2_000_000));
        Assert.Equal(code, error.Code);
    }

    [Fact]
    public void 字形仅接受有效闭合轮廓与有界设计坐标()
    {
        var path = new Path2Builder().MoveTo(new(0, 0)).LineTo(new(1, 0)).LineTo(new(0, 1));
        Assert.Throws<ArgumentException>(() => GlyphShape.FromPath(path.Build()));
        var closed = path.Close().Build();
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphShape.FromPath(closed, scale: double.NaN));
        Assert.Throws<ArgumentOutOfRangeException>(() => GlyphShape.FromPath(closed, offsetX: 200));
        Assert.Equal(PathFillRule.EvenOdd, GlyphShape.FromPath(closed, fillRule: PathFillRule.EvenOdd).FillRule);
    }
}
