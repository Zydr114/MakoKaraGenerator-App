using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Execution;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TextBlockMaterialTests
{
    private static Project ProjectWithMaterials(bool background = false)
    {
        // 由参数选择纯红或纯绿。作者 shader 和白色基础外观有意不同，避免仅画几何种子也通过。
        var package = MixedEffectPackageFixture.Contents(pure: true, background: background, backgroundColor: background,
            fallback: new JsonObject { ["kind"] = "solid", ["color"] = "#FFFFFFFF" },
            shaderSource: background ? null : """
                uniform float amount;
                uniform shader original;
                half4 main(float2 p) {
                    half a = original.eval(p).a;
                    return half4(a * amount, a * (1 - amount), 0, a);
                }
                """);
        MaterialSpec.PackageMaterial Ink(bool red) => new(package.PackageId, package.Revision, "ink",
            EffectParameterOverrides.Parse(red ? """{"amount":1}""" : """{"amount":0}"""));
        var style = LyricStyle.Default with
        {
            UnsungFill = new() { Material = Ink(true) },
            Stroke = new() { Material = Ink(false), WidthPx = 5 },
            FontSizePx = 72,
        };
        var preset = StyleTemplate.Create("material", "材质", StyleTemplateKind.Composite, style,
            [LyricStyleProperty.UnsungFill, LyricStyleProperty.UnsungStrokes, LyricStyleProperty.FontSizePx], packages: [package]);
        var project = Project.Create("署名", new() { CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 5_000_000,
            BackgroundColor = RgbaColor.Black });
        SceneContainerDefinition block = new()
        {
            Id = "credit",
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.FullDuration },
                Layout = new() { GapPx = 48 },
                Rows =
                [
                    new() { Id = "title", Spans = [new() { Id = "value", Text = "HHH" }] },
                    new()
                    {
                        Id = "cast",
                        StyleOverride = new() { UnsungFill = new FillSpecOverride { Material = Ink(false) }, UnsungStrokes = [] },
                        Spans =
                        [
                            new() { Id = "label", Text = "HH" },
                            new() { Id = "name", Text = "HH", StyleOverride = new()
                                { FontSizePx = 36, UnsungFill = new FillSpecOverride { Material = Ink(true) } } },
                            new() { Id = "suffix", Text = "HH", StyleOverride = new()
                                { FontSizePx = 36, UnsungColor = new(0, 0, 255) } },
                        ],
                    },
                ],
            },
        };
        var tree = project.LyricPresentation;
        project = project with { LyricPresentation = tree with { Nodes = tree.Nodes.Add(block) }, Effects = new([package], []) };
        Assert.True(PresetApplicationsEditor.TryApply(project, preset, [new(ProjectEffectBindingKind.Node, block.Id)],
            null, out var applied, out var reason), reason);
        return applied;
    }

    [Theory]
    [InlineData(true, 1)]
    [InlineData(false, 2)]
    public async Task 固定模板与行内材质渲染真实字形和外描边且不创建歌词目标(bool transparent, int density)
    {
        using TemporaryDirectory directory = new();
        ProjectStore.Save(ProjectWithMaterials(), directory.Path);
        var project = ProjectStore.Load(directory.Path).Project!;
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await SourceMaterialRuntimeTests.Compile(project);
        Assert.True(compiled.Succeeded); Assert.NotNull(compiled.SourceMaterials);
        var package = Assert.Single(compiled.Packages);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var output = new RenderTarget { PixelWidth = 640 * density, PixelHeight = 360 * density };
        var frame = await session.PrepareAsync(500_000, transparent ? OutputMode.Transparent : OutputMode.Opaque, output);
        Assert.Empty(frame.FinalGeometry); Assert.Empty(frame.FinalLineGeometry);
        using var native = CompiledPackageGraphExports.Compile(package.Definition);
        using var resources = SourceMaterialRuntimeTests.Resources(native, package);
        using var budget = new ImageSurfaceBudgetSession();
        using var pipeline = new SkiaRenderPipeline(null, null, budget, resources);
        var request = RenderRequest.At(snapshot, 500_000) with { Target = output, TransparentBackground = transparent, PreparedFrame = frame };
        using var image = pipeline.Render(request);
        Assert.Empty(image.MaterialDiagnostics);
        Assert.True(Count(image, 2, top: true) > 150);
        Assert.True(Count(image, 1, top: true) > 150);
        Assert.Equal(0, Count(image, 0, top: true));
        Assert.True(Count(image, 1, top: false) > 300);
        Assert.True(Count(image, 2, top: false) > 80);
        Assert.True(Count(image, 0, top: false) > 80);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        Assert.Equal(0, budget.Usage.EstimatedBytes);
        using var missing = new SkiaRenderPipeline();
        var error = Assert.Throws<SourceMaterialFailureException>(() => missing.Render(request));
        Assert.Equal("MaterialResourcesRequired", error.Code);
        Assert.StartsWith("presetApplications.", error.Owner.Reference.Path);
    }

    [Fact]
    public async Task 透明渲染的背景依赖走包内回退并保留行和片段来源()
    {
        var project = ProjectWithMaterials(background: true);
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await SourceMaterialRuntimeTests.Compile(project);
        Assert.True(compiled.Succeeded);
        var package = Assert.Single(compiled.Packages);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(500_000, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        using var native = CompiledPackageGraphExports.Compile(package.Definition);
        using var resources = SourceMaterialRuntimeTests.Resources(native, package);
        using var pipeline = new SkiaRenderPipeline(null, null, null, resources);
        using var image = pipeline.Render(RenderRequest.At(snapshot, 500_000) with { TransparentBackground = true, PreparedFrame = frame });
        Assert.Equal(4, image.MaterialDiagnostics.Length);
        var paths = image.MaterialDiagnostics.Select(d => Assert.IsType<PreparedMaterialOwner.Source>(d.Owner).Reference.Path).ToArray();
        Assert.Contains("lyricPresentation.nodes.credit.textBlock.rows.cast.styleOverride.unsung.fill", paths);
        Assert.Contains("lyricPresentation.nodes.credit.textBlock.rows.cast.spans.name.styleOverride.unsung.fill", paths);
        Assert.Equal(0, Count(image, 2, top: true));
        Assert.Contains((byte)255, image.PixelMemory.ToArray());
    }

    private static int Count(RenderFrame image, int channel, bool top)
    {
        int start = top ? 0 : image.Height / 2, end = top ? image.Height / 2 : image.Height;
        var bytes = image.PixelMemory.Span;
        int count = 0;
        for (int y = start; y < end; y++)
        for (int x = 0; x < image.Width; x++)
        {
            int offset = y * image.Stride + 4 * x;
            if (bytes[offset + channel] > 200 && bytes[offset + (channel + 1) % 3] < 30 && bytes[offset + (channel + 2) % 3] < 30)
                count++;
        }
        return count;
    }
}
