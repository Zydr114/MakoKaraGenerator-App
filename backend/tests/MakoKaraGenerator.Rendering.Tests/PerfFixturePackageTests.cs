using System.Text.Json;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Execution;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>M12 测速用测试包（tests/Fixtures/ScriptEffectsV2Perf）：准入、原生编译与最小像素检查。</summary>
public sealed class PerfFixturePackageTests : PerfFixturePackageTestBase
{

    [Theory]
    [InlineData("MaterialConstant", "constant")]
    [InlineData("MaterialCoverage", "coverage")]
    [InlineData("MaterialBackdrop", "backdrop")]
    [InlineData("MaterialMediaRequired", "media-required")]
    [InlineData("MaterialMediaOptional", "media-optional")]
    [InlineData("GraphPassthrough", "passthrough")]
    [InlineData("GraphBlur", "blur")]
    public async Task 测试包按v2准入且唯一导出可原生编译(string name, string export)
    {
        var package = await Read(name);
        Assert.True(EffectPackageProfiles.IsSupported(package.Profile));
        Assert.DoesNotContain(package.Files, file => file.Role == "csharp");
        var definition = EffectPackageDefinition.Read(package);
        Assert.Equal(export, Assert.Single(definition.Exports).Id);
        var compiled = await CompiledEffectPackage.CompileAsync(definition, new NoCompiler(), new PackageImageValidator(),
            new PackageShaderValidator(), new PackageImageGraphValidator(), new PackageMaterialValidator());
        Assert.True(compiled.Succeeded);
        using var native = CompiledPackageGraphExports.Compile(definition);
        if (definition.Materials.Any(material => material.Id == export))
            Assert.NotNull(native.CreateMaterialProgram(native.Resources.GetMaterial(export), Canvas));
        else Assert.NotNull(native.CreateProgram(native.Resources.GetGraph(export), Canvas));
    }

    [Fact]
    public async Task 常量色材质把填充画成参数默认色()
    {
        var package = await Read("MaterialConstant");
        var material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "constant", EffectParameterOverrides.Parse("{}"));
        var project = Plain(package, []);
        project = project with { StyleOverride = LyricStyleOverride.FromStyle(project.LyricStyle with { UnsungFill = new() { Material = material }, SungFill = new() { Material = material } }) };
        var compiled = await Compile(project);
        var snapshot = ProjectSnapshot.FromProject(project);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(TimeUs, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        var compiledPackage = Assert.Single(compiled.Packages);
        using var native = CompiledPackageGraphExports.Compile(compiledPackage.Definition);
        using var resources = new SceneImageEffectResources([], null, [native.CreateMaterialProgram(compiledPackage.Resources.GetMaterial("constant"), Canvas)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources);
        using var image = renderer.Render(RenderRequest.At(snapshot, TimeUs) with { PreparedFrame = frame, TransparentBackground = true });
        var pixels = Pixels(image.PixelMemory.ToArray());
        // 默认色 (0.95, 0.55, 0.2, 1) 的 BGRA 预乘字节；原本的白色填充不应残留。
        Assert.Contains(((byte)51, (byte)140, (byte)242, (byte)255), pixels);
        Assert.DoesNotContain(((byte)255, (byte)255, (byte)255, (byte)255), pixels);
    }

    [SkippableTheory]
    [InlineData(false)] [InlineData(true)]
    public async Task 关闭像素检查时材质帧的场景表面只提交不逐张等待GPU(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var package = await Read("MaterialConstant");
        var material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "constant", EffectParameterOverrides.Parse("{}"));
        var project = Plain(package, []);
        project = project with { StyleOverride = LyricStyleOverride.FromStyle(project.LyricStyle with { UnsungFill = new() { Material = material }, SungFill = new() { Material = material } }) };
        var compiled = await Compile(project);
        var snapshot = ProjectSnapshot.FromProject(project);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(TimeUs, OutputMode.Opaque, RenderTarget.FromComposition(snapshot.Composition));
        var compiledPackage = Assert.Single(compiled.Packages);
        using var device = new GraphPixelCheckModeTests.CountingDevice(BaseMaterialRuntimeTests.Device(gpu));
        using var native = CompiledPackageGraphExports.CompileWithDevice(compiledPackage.Definition, null, device, pixelChecks: false);
        using var resources = new SceneImageEffectResources([], null, [native.CreateMaterialProgram(compiledPackage.Resources.GetMaterial("constant"), Canvas)]);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources, false, device, false, graphPixelChecks: false);
        using var image = renderer.Render(RenderRequest.At(snapshot, TimeUs) with { PreparedFrame = frame });
        // 中间快照由 Ganesh 跟踪依赖，最终 ReadPixels 直接完成一次 GPU 刷新与等待。
        Assert.Equal(0, device.Submits);
        Assert.True(device.SubmitsWithoutWait >= 5, $"不等待提交 {device.SubmitsWithoutWait} 次");
        Assert.Contains(((byte)51, (byte)140, (byte)242, (byte)255), Pixels(image.PixelMemory.ToArray()));
    }

    [Fact]
    public async Task 背景媒体材质每帧只向背景来源取一次帧()
    {
        var package = await Read("MaterialMediaRequired");
        var material = new MaterialSpec.PackageMaterial(package.PackageId, package.Revision, "media-required", EffectParameterOverrides.Parse("{}"));
        var project = Plain(package, []);
        project = project with
        {
            Background = BackgroundSource.ForVideo("/tmp/perf-fixture-background.mp4"),
            StyleOverride = LyricStyleOverride.FromStyle(project.LyricStyle with { UnsungFill = new() { Material = material }, SungFill = new() { Material = material } }),
        };
        var compiled = await Compile(project);
        var snapshot = ProjectSnapshot.FromProject(project);
        await using var session = await compiled.CreateFactory(static () => new SkiaRenderPipeline()).CreateAsync(snapshot);
        var frame = await session.PrepareAsync(TimeUs, OutputMode.Opaque, RenderTarget.FromComposition(snapshot.Composition));
        var compiledPackage = Assert.Single(compiled.Packages);
        using var native = CompiledPackageGraphExports.Compile(compiledPackage.Definition);
        using var resources = new SceneImageEffectResources([], null, [native.CreateMaterialProgram(compiledPackage.Resources.GetMaterial("media-required"), Canvas)]);
        var background = new CountingBackground(new SKColor(0, 224, 64));
        using var renderer = new SkiaRenderPipeline(null, background, null, resources);
        using var image = renderer.Render(RenderRequest.At(snapshot, TimeUs) with { PreparedFrame = frame });
        // 主画布背景与未唱／已唱、正文／注音四次材质执行共用同一帧；旧实现每次执行各取一次（共 5 次）。
        Assert.Equal(1, background.Calls);
        var pixels = Pixels(image.PixelMemory.ToArray());
        Assert.DoesNotContain(((byte)204, (byte)102, (byte)51, (byte)255), pixels); // 兜底色 #3366CC 不应出现
        Assert.DoesNotContain(((byte)255, (byte)255, (byte)255, (byte)255), pixels);
    }

    [Fact]
    public async Task 必需背景媒体缺失时材质退回包内兜底并说明原因()
    {
        // 设置了视频背景但该时刻无帧（文件丢失、解码失败同理）：旧实现报 GraphRequiredInputUnavailable 使整帧失败。
        var (image, diagnostics) = await RenderMediaMaterial("MaterialMediaRequired", "media-required",
            BackgroundSource.ForVideo("/tmp/perf-fixture-background.mp4"), new CountingBackground(null));
        using (image)
        {
            Assert.NotEmpty(diagnostics);
            Assert.All(diagnostics, diagnostic => Assert.Equal(("background", "BackgroundMediaUnavailable"), (diagnostic.InputId, diagnostic.Code)));
            Assert.Contains(((byte)204, (byte)102, (byte)51, (byte)255), Pixels(image.PixelMemory.ToArray())); // 兜底色 #3366CC
        }
    }

    [Fact]
    public async Task 可选背景媒体缺失时以工程底色代替且不报诊断()
    {
        // 没有背景媒体时画面背景就是底色：与「必需输入读到一张底色铺满的媒体」逐字节一致。
        var (optional, optionalDiagnostics) = await RenderMediaMaterial("MaterialMediaOptional", "media-optional", BackgroundSource.Color, null);
        var color = Composition.Create(640, 360, FrameRate.Fps30).BackgroundColor;
        var (required, requiredDiagnostics) = await RenderMediaMaterial("MaterialMediaRequired", "media-required",
            BackgroundSource.ForVideo("/tmp/perf-fixture-background.mp4"), new CountingBackground(new SKColor(color.Red, color.Green, color.Blue, color.Alpha)));
        using (optional) using (required)
        {
            Assert.Empty(optionalDiagnostics); Assert.Empty(requiredDiagnostics);
            Assert.Equal(required.PixelMemory.ToArray(), optional.PixelMemory.ToArray());
            Assert.DoesNotContain(((byte)204, (byte)102, (byte)51, (byte)255), Pixels(optional.PixelMemory.ToArray()));
        }
    }

    [Fact]
    public async Task 直通图与无效果逐字节一致且模糊图改变像素()
    {
        var passthrough = await Read("GraphPassthrough");
        byte[] plain = await RenderGraph(passthrough, null, null);
        Assert.Contains(plain, value => value != 0);
        Assert.Equal(plain, await RenderGraph(passthrough, "passthrough", new { }));
        Assert.NotEqual(plain, await RenderGraph(await Read("GraphBlur"), "blur", new { blurPx = 4 }));
    }

}
