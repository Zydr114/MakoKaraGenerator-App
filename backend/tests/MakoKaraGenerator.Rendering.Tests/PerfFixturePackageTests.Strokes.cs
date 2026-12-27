using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Execution;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>真实包材质与普通描边的分层像素对照。</summary>
public sealed class PerfFixturePackageStrokesTests : PerfFixturePackageTestBase
{
    [Fact]
    public async Task 最内层包材质与普通外圈分别绘制()
    {
        var package = await Read("MaterialConstant");
        var material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "constant", EffectParameterOverrides.Parse("{}"));
        var outer = StrokeSpec.Create(new(20, 20, 230), 5);
        byte[] actual = await RenderStrokes(package, [new StrokeSpec { Material = material, WidthPx = 5 }, outer]);
        // 对照：最内层换成材质的默认常量色 (0.95, 0.55, 0.2) 的纯色描边。
        byte[] expected = await RenderStrokes(package, [StrokeSpec.Create(new(242, 140, 51), 5), outer]);

        var (inner, outside) = Count(actual);
        var (innerExpected, outsideExpected) = Count(expected);
        Assert.True(innerExpected > 200 && outsideExpected > 200, $"对照：内圈 {innerExpected} 外圈 {outsideExpected}");
        // 两种颜色的内部像素一样多；只有内外圈交界的抗锯齿像素因分开合成而不同。
        Assert.InRange(inner, innerExpected * .95, innerExpected * 1.05);
        Assert.InRange(outside, outsideExpected * .95, outsideExpected * 1.05);

        static (int Inner, int Outer) Count(byte[] bgra)
        {
            int inner = 0, outer = 0;
            for (int i = 0; i < bgra.Length; i += 4)
            {
                if (bgra[i + 3] != 255) continue;
                if (bgra[i] is 50 or 51 && bgra[i + 1] == 140 && bgra[i + 2] == 242) inner++;
                else if (bgra[i] == 230 && bgra[i + 1] is >= 20 and <= 22 && bgra[i + 2] is >= 20 and <= 22) outer++;
            }
            return (inner, outer);
        }
    }

    [SkippableTheory]
    [InlineData(0, false, false)] [InlineData(0, false, true)]
    [InlineData(0, true, false)] [InlineData(0, true, true)]
    [InlineData(.25, true, false)] [InlineData(.25, true, true)]
    public async Task 四层材质与普通描边的内部像素一致且两态独立(double feather, bool independent, bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = await Read("MaterialConstant");
        StrokeSpec Layer(int r, int g, int b, int width, bool ink)
        {
            var solid = StrokeSpec.Create(new((byte)(r * 255), (byte)(g * 255), (byte)(b * 255)), width);
            if (!ink) return solid;
            var parameters = EffectParameterOverrides.Parse($$$"""{"color":{"r":{{{r}}},"g":{{{g}}},"b":{{{b}}},"a":1}}""");
            return solid with { Material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "constant", parameters) };
        }
        Task<byte[]> Draw(bool ink) => RenderStrokes(package,
            [Layer(1, 0, 0, 5, ink), Layer(0, 1, 0, 4, ink), Layer(0, 0, 1, 6, ink), Layer(1, 0, 1, 5, ink)],
            independent ? [Layer(0, 1, 1, 4, false), Layer(1, 1, 0, 7, ink), Layer(1, 0, 0, 4, false)] : null, feather, gpu);
        var expected = await Draw(false);
        var actual = await Draw(true);
        // 取对照图中上下左右均为相同实色的内部像素，避开抗锯齿边界。
        const int row = 640 * 4;
        HashSet<uint> colors = [];
        int samples = 0, different = 0;
        for (int i = row; i < expected.Length - row; i += 4)
        {
            uint color = BitConverter.ToUInt32(expected, i);
            if (color is 0 or uint.MaxValue || expected[i + 3] != 255
                || BitConverter.ToUInt32(expected, i - 4) != color || BitConverter.ToUInt32(expected, i + 4) != color
                || BitConverter.ToUInt32(expected, i - row) != color || BitConverter.ToUInt32(expected, i + row) != color) continue;
            colors.Add(color);
            samples++;
            if (color != BitConverter.ToUInt32(actual, i)) different++;
        }
        Assert.True(colors.Count >= (independent ? 6 : 4), $"对照色数 {colors.Count}");
        Assert.True(samples > 500 && different <= samples * .01, $"不同内部像素 {different}/{samples}");
    }

    [SkippableTheory]
    [InlineData(false, false)] [InlineData(true, false)]
    [InlineData(false, true)] [InlineData(true, true)]
    public async Task 相邻不透明材质之间没有透明接缝(bool gpu, bool nativeOuter)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = await Read("MaterialConstant");
        var ink = new StrokeSpec { WidthPx = 5, Material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "constant") };
        var outer = nativeOuter ? StrokeSpec.Create(RgbaColor.Black, 5) : ink;
        var actual = await RenderStrokes(package, [ink, outer, outer, outer], gpu: gpu);
        var expected = await RenderStrokes(package, [ink with { WidthPx = 20 }], gpu: gpu);
        int gaps = 0;
        for (int i = 3; i < expected.Length; i += 4)
            if (expected[i] == 255 && actual[i] < 250) gaps++;
        Assert.Equal(0, gaps);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 仅外圈使用背景材质时透明输出回退到对应层且保留半透明内圈(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = await Read("MaterialBackdrop");
        var inner = StrokeSpec.Create(new(255, 0, 0, 128), 5);
        var plain = StrokeSpec.Create(new(0, 255, 0), 5);
        var ink = new StrokeSpec { WidthPx = 5, Material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "backdrop") };
        var actual = await RenderStrokes(package, [inner, ink, plain, ink], gpu: gpu, export: "backdrop");
        var fallback = StrokeSpec.Create(new(51, 102, 204), 5);
        var expected = await RenderStrokes(package, [inner, fallback, plain, fallback], gpu: gpu);
        int samples = 0;
        for (int i = 0; i < actual.Length; i += 4)
        {
            if ((expected[i], expected[i + 1], expected[i + 2], expected[i + 3]) is not
                ((0, 0, 128, 128) or (0, 255, 0, 255) or (204, 102, 51, 255))) continue;
            samples++;
            for (int c = 0; c < 4; c++)
                Assert.True(Math.Abs(actual[i + c] - expected[i + c]) <= 2,
                    $"像素 {i / 4 % 640},{i / 4 / 640} 预期 {BitConverter.ToString(expected, i, 4)} 实际 {BitConverter.ToString(actual, i, 4)}");
        }
        Assert.True(samples > 500);
    }

    private static async Task<byte[]> RenderStrokes(EffectPackageContents package, StrokeLayers strokes,
        StrokeLayers? sung = null, double feather = 0, bool gpu = false, string export = "constant")
    {
        var project = Plain(package, []);
        var style = project.LyricStyle;
        project = project with { StyleOverride = LyricStyleOverride.FromStyle(style with
        {
            Unsung = style.Unsung with { Strokes = strokes },
            Sung = style.Sung with { Strokes = sung is null ? Followable.Follow<StrokeLayers>() : Followable.Set(sung) },
            Wipe = style.Wipe with { FeatherRatio = feather },
        }) };
        if (sung is not null)
        {
            var line = project.Lyrics.AllLines.Single();
            project = project with { Lyrics = MakoKaraGenerator.Core.Lyrics.LyricsDocument.Create(
                [line with { Tokens = [line.Tokens[0] with { Time = new(0, 2 * TimeUs) }] }]) };
        }
        var snapshot = ProjectSnapshot.FromProject(project);
        if (SourceMaterialCatalog.Collect(project).IsEmpty)
        {
            // 对照没有包材质：没有可准备的实例或源材质，直接绘制。
            using var plainDevice = BaseMaterialRuntimeTests.Device(gpu);
            using var direct = new SkiaRenderPipeline(null, null, null, null, false, plainDevice, false);
            using var plain = direct.Render(RenderRequest.At(snapshot, TimeUs) with { TransparentBackground = true });
            return plain.PixelMemory.ToArray();
        }
        var compiled = await Compile(project);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(TimeUs, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        var compiledPackage = Assert.Single(compiled.Packages);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var native = CompiledPackageGraphExports.CompileWithDevice(compiledPackage.Definition, null, device);
        using var resources = new SceneImageEffectResources([], null, [native.CreateMaterialProgram(compiledPackage.Resources.GetMaterial(export), Canvas)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources, false, device, false);
        using var image = renderer.Render(RenderRequest.At(snapshot, TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
        if (export == "backdrop")
        {
            Assert.NotEmpty(image.MaterialDiagnostics);
            Assert.All(image.MaterialDiagnostics, item => Assert.Equal("TransparentBackgroundDependency", item.Code));
        }
        else Assert.Empty(image.MaterialDiagnostics);
        return image.PixelMemory.ToArray();
    }
}
