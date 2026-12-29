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
    private static Project ProjectWithMaterials(bool background = false, EffectPackageContents? materialPackage = null)
    {
        // 由参数选择纯红或纯绿。作者 shader 和白色基础外观有意不同，避免仅画几何种子也通过。
        var package = materialPackage ?? MixedEffectPackageFixture.Contents(pure: true, background: background, backgroundColor: background,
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
    [InlineData(false, false, 200)]
    [InlineData(true, false, 200)]
    [InlineData(false, true, 10)]
    [InlineData(false, true, 200)]
    [InlineData(true, true, 64)]
    [InlineData(false, true, 2, 20)]
    public async Task 长行保留逐字材质绑定且完成合成后释放中间表面(bool replace, bool group, int count, int rows = 1)
    {
        var project = ProjectWithMaterials(materialPackage: replace ? ReplacementMaterial(false) : null);
        var inkPackage = Assert.Single(project.Effects.Packages);
        var graph = V2GroupGraphPackageFixture.Package(true);
        if (group)
        {
            var instance = V2GroupGraphPackageFixture.Instance(graph, true, amount: 1,
                binding: new(ProjectEffectBindingKind.Node, "credit"));
            project = project with { Effects = new([inkPackage, graph], [instance]) };
        }
        var tree = project.LyricPresentation;
        var node = tree.FindNode("credit")!;
        var block = node.TextBlock!;
        block = block with
        {
            Layout = block.Layout with { GapPx = 0 },
            Rows = [.. Enumerable.Range(0, rows).Select(i => new TextBlockRow
                { Id = $"row{i}", Spans = [new() { Id = $"span{i}", Text = new string('H', count) }] })],
        };
        project = project with { LyricPresentation = tree with { Nodes = tree.Nodes.Replace(node, node with { TextBlock = block }) } };
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await SourceMaterialRuntimeTests.Compile(project);
        Assert.True(compiled.Succeeded);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(500_000, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        Assert.Equal(count * rows, frame.FinalGeometry.Length);
        Assert.Equal(count * rows, frame.Materials.Select(binding => binding.Target).Distinct().Count());
        Assert.Equal(group ? 1 : 0, frame.ImageEffects.Length);
        using var native = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(inkPackage));
        using var tint = group ? CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(graph)) : null;
        var canvas = new GraphRect(0, 0, 640, 360);
        using var resources = new SceneImageEffectResources(tint is null ? [] : [tint.CreateProgram(tint.Resources.GetGraph("tint"), canvas)],
            null, [native.CreateMaterialProgram(native.Resources.GetMaterial("ink"), canvas)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var pipeline = new SkiaRenderPipeline(null, null, budget, resources);
        var request = RenderRequest.At(snapshot, 500_000) with { TransparentBackground = true, PreparedFrame = frame };
        using var image = pipeline.Render(request);
        Assert.Empty(image.MaterialDiagnostics);
        Assert.Contains(image.PixelMemory.ToArray(), value => value != 0);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        Assert.Equal(0, budget.Usage.EstimatedBytes);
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
        Assert.Equal(2, frame.FinalLineGeometry.Length);
        Assert.Equal(9, frame.FinalGeometry.Length);
        Assert.All(frame.Scene.Lines, line => Assert.Null(line.Content.Lyric));
        Assert.All(frame.Materials, binding => Assert.IsType<ImageEffectTarget.Token>(binding.Target));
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
        var isolated = frame.WithGroupOpacities([new(new("fade"), "fade-hash", new(new(new("credit")), .5))]);
        var groupError = Assert.Throws<SourceMaterialFailureException>(() => missing.Render(request with { PreparedFrame = isolated }));
        Assert.Equal(error.Code, groupError.Code);
        Assert.Equal(error.Owner, groupError.Owner);
    }

    [Fact]
    public async Task 展示行使用固定模板材质且实际经过行后处理()
    {
        var source = ProjectWithMaterials();
        var graph = V2DirectAndMaterialPackageFixture.Package(direct: true);
        var instance = V2DirectAndMaterialPackageFixture.Instance(graph, direct: true, amount: 1)
            with { Binding = new(ProjectEffectBindingKind.Node, "credit") };
        var project = source with { Effects = new([.. source.Effects.Packages, graph], [instance]) };
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await SourceMaterialRuntimeTests.Compile(project);
        Assert.True(compiled.Succeeded);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(500_000, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        Assert.Equal(2, frame.ImageEffects.Length);
        Assert.All(frame.ImageEffects, output => Assert.IsType<ImageEffectTarget.Line>(output.Binding.Target));
        Assert.NotEmpty(frame.Materials);
        Assert.Equal(2, frame.Scene.Lines.Length);
        using var ink = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(source.Effects.Packages[0]));
        using var tint = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(graph));
        var canvas = new GraphRect(0, 0, 640, 360);
        using var resources = new SceneImageEffectResources([tint.CreateProgram(tint.Resources.GetGraph("tint"), canvas)], null,
            [ink.CreateMaterialProgram(ink.Resources.GetMaterial("ink"), canvas)]);
        using var pipeline = new SkiaRenderPipeline(null, null, null, resources);
        using var image = pipeline.Render(RenderRequest.At(snapshot, 500_000) with { TransparentBackground = true, PreparedFrame = frame });
        Assert.Empty(image.MaterialDiagnostics);
        Assert.True(Count(image, 2, top: true) > 150);
        Assert.True(Count(image, 1, top: true) > 150);
        Assert.Equal(0, Count(image, 0, top: true));
        Assert.True(Count(image, 1, top: false) > 300);
        Assert.True(Count(image, 2, top: false) > 80);
        Assert.True(Count(image, 0, top: false) > 80);
    }

    [Theory]
    [InlineData("line", 2)]
    [InlineData("token", 0)]
    public async Task 混排材质以声明空间计算局部坐标并读取真实单元字号(string space, int channel)
    {
        // 行空间的 localUV 与 lineUV 相同（红），逐单元空间在每个字起点重置（蓝）。
        // 同一行中小字号的片段另画成绿色，用以排除沿用整行字号的错误。
        var package = MixedEffectPackageFixture.Contents(pure: true,
            fallback: new JsonObject { ["kind"] = "solid", ["color"] = "#FFFFFFFF" },
            manifestChange: manifest =>
            {
                manifest["requires"] = new JsonArray("shader.stdlib.v1", "material.localUV");
                manifest["exports"]!.AsArray().RemoveAt(1);
            },
            graphChange: graph =>
            {
                graph["bounds"]!["space"] = space;
                graph["inputs"]![0]!["space"] = space;
            },
            shaderSource: """
                uniform float amount;
                uniform shader original;
                half4 main(float2 p) {
                    half a = original.eval(p).a;
                    if (mako.fontSize < 54.0 + amount) return half4(0, a, 0, a);
                    return abs(mako.localUV.x - mako.lineUV.x) < 0.0001 ? half4(a, 0, 0, a) : half4(0, 0, a, a);
                }
                """);
        var project = ProjectWithMaterials(materialPackage: package);
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await SourceMaterialRuntimeTests.Compile(project);
        Assert.True(compiled.Succeeded);
        var source = Assert.Single(compiled.Packages);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(500_000, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        using var native = CompiledPackageGraphExports.Compile(source.Definition);
        using var resources = SourceMaterialRuntimeTests.Resources(native, source);
        using var pipeline = new SkiaRenderPipeline(null, null, null, resources);
        using var image = pipeline.Render(RenderRequest.At(snapshot, 500_000) with { TransparentBackground = true, PreparedFrame = frame });
        Assert.Empty(image.MaterialDiagnostics);
        Assert.True(Count(image, channel, top: true) > 150);
        Assert.Equal(0, Count(image, 1, top: true));
        Assert.True(Count(image, 1, top: false) > 80);
    }

    [Fact]
    public async Task 恒等组图捕获保持相邻混排片段的材质及描边层序()
    {
        var source = ProjectWithMaterials();
        var graph = V2GroupGraphPackageFixture.Package(true);
        var instance = V2GroupGraphPackageFixture.Instance(graph, true, amount: 1,
            binding: new(ProjectEffectBindingKind.Node, "credit"));
        var tree = source.LyricPresentation;
        var node = tree.FindNode("credit")!;
        var block = node.TextBlock!;
        var row = block.Rows[1] with { StyleOverride = new()
        {
            UnsungStrokes = [new() { Material = new MaterialSpec.Solid(new(255, 255, 0)), WidthPx = 18 }],
        } };
        var project = source with
        {
            Effects = new([.. source.Effects.Packages, graph], [instance]),
            LyricPresentation = tree with { Nodes = tree.Nodes.Replace(node, node with { TextBlock = block with { Rows = [row] } }) },
        };
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await SourceMaterialRuntimeTests.Compile(project);
        Assert.True(compiled.Succeeded);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(500_000, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        Assert.Single(frame.ImageEffects);
        using var ink = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(source.Effects.Packages[0]));
        using var tint = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(graph));
        var canvas = new GraphRect(0, 0, 640, 360);
        using var resources = new SceneImageEffectResources([tint.CreateProgram(tint.Resources.GetGraph("tint"), canvas)], null,
            [ink.CreateMaterialProgram(ink.Resources.GetMaterial("ink"), canvas)]);
        // 让组捕获和直接绘制使用同一栅格原点，单独验证片段与部件的层序。
        using var pipeline = new SkiaRenderPipeline(null, null, null, resources) { TightObjectRegions = false };
        var actual = V2GroupGraphPackageFixture.Pixels(snapshot, frame, pipeline);
        var direct = V2GroupGraphPackageFixture.Pixels(snapshot, frame.WithImageEffects([]), pipeline);
        SkiaTestReadback.AssertComposite(direct, actual, tolerance: 2);
    }

    private static EffectPackageContents ReplacementMaterial(bool readBelow) =>
        MixedEffectPackageFixture.Contents(pure: true,
            fallback: new JsonObject { ["kind"] = "solid", ["color"] = "#FFFFFFFF" },
            shaderSource: readBelow
                ? "uniform float amount; uniform shader original; uniform shader below; half4 main(float2 p) { return below.eval(p) * original.eval(p).a * half(amount); }"
                : "uniform float amount; uniform shader original; half4 main(float2 p) { return original.eval(p) * half(amount); }",
            programChange: program =>
            {
                if (readBelow) program["children"]!.AsArray().Add(new JsonObject { ["name"] = "below", ["type"] = "color" });
            },
            graphChange: graph =>
            {
                graph["inputs"]!.AsArray().Add(EffectPackageGraphFixture.Input("region", "TargetRegionCoverage", "coverage"));
                graph["composite"] = new JsonObject { ["mode"] = "replaceCoveredBackdrop", ["coverage"] = "input:region" };
                if (!readBelow) return;
                var below = EffectPackageGraphFixture.Input("below", "BackdropBelow");
                below.Remove("capture");
                graph["inputs"]!.AsArray().Add(below);
                graph["nodes"]![0]!["children"]!["below"] = "input:below";
            });

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 透明帧的替换材质与多圈描边通过组图后仍按实际覆盖读取并擦除下层(bool readBelow)
    {
        var package = ReplacementMaterial(readBelow);
        var ink = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "ink",
            EffectParameterOverrides.Parse("""{"amount":0.25}"""));
        var graph = V2GroupGraphPackageFixture.Package(true);
        var instance = V2GroupGraphPackageFixture.Instance(graph, true, amount: 1,
            binding: new(ProjectEffectBindingKind.Node, "credit"));
        var project = Project.Create("替换材质", new() { CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 5_000_000 });
        var tree = project.LyricPresentation;
        SceneContainerDefinition Block(string id, MaterialSpec fill) => new()
        {
            Id = id,
            StyleOverride = new()
            {
                FontSizePx = 80, UnsungFill = new FillSpecOverride { Material = fill },
                UnsungStrokes = [new() { Material = fill, WidthPx = 5 }, StrokeSpec.Create(RgbaColor.White, 3)],
            },
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.FullDuration },
                Rows = [new() { Id = "title", Spans = [new() { Id = "value", Text = "HHH" }] }],
            },
        };
        project = project with
        {
            Effects = new([package, graph], [instance]),
            LyricPresentation = tree with { Nodes = [.. tree.Nodes, Block("base", new MaterialSpec.Solid(new(255, 0, 0))), Block("credit", ink)] },
        };
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await SourceMaterialRuntimeTests.Compile(project);
        Assert.True(compiled.Succeeded);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(500_000, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        using var native = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(package));
        using var tint = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(graph));
        var canvas = new GraphRect(0, 0, 640, 360);
        using var resources = new SceneImageEffectResources([tint.CreateProgram(tint.Resources.GetGraph("tint"), canvas)], null,
            [native.CreateMaterialProgram(native.Resources.GetMaterial("ink"), canvas)]);
        using var budget = new ImageSurfaceBudgetSession();
        using var pipeline = new SkiaRenderPipeline(null, null, budget, resources) { TightObjectRegions = false };
        var actual = V2GroupGraphPackageFixture.Pixels(snapshot, frame, pipeline);
        var direct = V2GroupGraphPackageFixture.Pixels(snapshot, frame.WithImageEffects([]), pipeline);
        Assert.True(Enumerable.Range(0, 640 * 360).Count(i => actual[i * 4 + 3] is >= 63 and <= 65) > 400);
        if (readBelow) Assert.True(Enumerable.Range(0, 640 * 360).Count(i =>
            actual[i * 4 + 2] is >= 63 and <= 65 && actual[i * 4 + 1] == 0 && actual[i * 4] == 0) > 400);
        SkiaTestReadback.AssertComposite(direct, actual, tolerance: 2);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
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
