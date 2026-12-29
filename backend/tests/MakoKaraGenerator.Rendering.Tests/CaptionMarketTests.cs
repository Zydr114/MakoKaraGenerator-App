using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using Xunit.Abstractions;
using F = MakoKaraGenerator.Rendering.Tests.V2GroupGraphPackageFixture;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>仅在显式提供受信任的官方发布目录时运行，使用未修改的 .mkfx。</summary>
public sealed class CaptionMarketTests(ITestOutputHelper output)
{
    private static string Published()
    {
        var path = Environment.GetEnvironmentVariable("MAKO_TEST_OFFICIAL_MKFX");
        Skip.If(string.IsNullOrEmpty(path), "设置 MAKO_TEST_OFFICIAL_MKFX 指向官方样例的 published 目录。");
        return path!;
    }

    private static Project Apply(EffectPackageContents package, string exportId, bool material = false)
    {
        var source = TextPresentationTests.CaptionProject();
        if (material)
        {
            var tree = source.LyricPresentation;
            var node = tree.FindNode("title")!;
            source = source with { LyricPresentation = tree with { Nodes = tree.Nodes.Replace(node,
                node with { StyleOverride = new() { FontFamilyName = "DejaVu Sans", FontSizePx = 48 } }) } };
        }
        var template = material ? StyleTemplate.Create("caption", "材质", StyleTemplateKind.Composite,
            LyricStyle.Default with { UnsungFill = new() { Material = new MaterialSpec.PackageMaterial(
                package.PackageId, package.Revision, exportId, EffectParameterOverrides.Empty) } },
            [LyricStyleProperty.UnsungFill], packages: [package]) : StyleTemplate.Create("caption", "字幕", StyleTemplateKind.Composite, LyricStyle.Default, [],
            [new("effect", "效果", TemplateEffectTarget.Application, package.PackageId, package.Revision, exportId, fixedSeed: 42)], [package]);
        Assert.True(PresetApplicationsEditor.TryApply(source, template, [new(ProjectEffectBindingKind.Node, "title")],
            null, out var applied, out var reason), reason);
        return applied;
    }

    [SkippableTheory]
    [InlineData("AB")]
    [InlineData("office")]
    public async Task 琉璃碎散原包在重开的双行混排字幕上执行弹性入场和整行接管(string second)
    {
        const string name = "glass-shatter-exit";
        var package = await EffectPackageTransfer.ReadSupportedArchiveAsync(Path.Combine(Published(), name, name + ".mkfx"));
        using var directory = new TemporaryDirectory();
        var applied = Apply(package, name);
        var tree = applied.LyricPresentation;
        var node = tree.FindNode("title")!;
        var block = node.TextBlock!;
        var rows = block.Rows.SetItem(1, block.Rows[1] with { Spans = [new() { Id = "latin", Text = second }] });
        var mixed = node with { TextBlock = block with { Rows = rows },
            StyleOverride = node.StyleOverride! with { FontFamilyName = TestFonts.LigatureFfi } };
        ProjectStore.Save(applied with { LyricPresentation = tree with { Nodes = tree.Nodes.Replace(node, mixed) } }, directory.Path);
        var project = ProjectStore.Load(directory.Path).Project!;
        Assert.Empty(project.Lyrics.AllLines);
        Assert.Equal(package.Revision, Assert.Single(project.Effects.Packages).Revision);
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await F.Compile(snapshot);
        await using var session = await F.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
        foreach (long time in new long[] { 1_250_000, 300_000, 900_000, 1_000_000, 2_400_000, 1_350_000 })
        {
            var frame = await F.Prepare(session, snapshot, time);
            bool exiting = time is >= 1_000_000 and < 2_400_000;
            Assert.Equal(exiting ? 2 : 0, frame.Replacements.Length);
            Assert.Equal(time == 300_000, !frame.TokenTransforms.IsEmpty);
            Assert.Equal(time == 2_400_000 ? 0 : 2, frame.Scene.Lines.Length);
            Assert.All(frame.Scene.Lines, line => Assert.Equal(exiting, line.ExitReplica is not null));
            Assert.All(frame.Replacements, item => Assert.NotEmpty(item.DrawUnits));
            var pixels = F.Pixels(snapshot, frame, renderer);
            Assert.Equal(time != 2_400_000, pixels.AsSpan().ContainsAnyExcept((byte)0));
        }
    }

    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task 官方控制器与图及材质导出逐项套用并渲染混排字幕()
    {
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan");
        var failures = new List<string>();
        int count = 0;
        foreach (string path in Directory.EnumerateFiles(Published(), "*.mkfx", SearchOption.AllDirectories).Order())
        {
            var package = await EffectPackageTransfer.ReadSupportedArchiveAsync(path);
            foreach (var export in EffectPackageDefinition.Read(package).Exports)
            {
                count++;
                try
                {
                    var snapshot = ProjectSnapshot.FromProject(Apply(package, export.Id, export is EffectMaterialDefinition));
                    if (export is EffectMaterialDefinition)
                    {
                        var block = Assert.Single(TextBlockSchedule.For(snapshot));
                        Assert.All(block.SpanStyles.SelectMany(row => row), span =>
                            Assert.Equal(export.Id, span.MaterialReference(LyricStyleProperty.UnsungFill)?.Material.ExportId));
                    }
                    else
                    {
                        var effect = Assert.Single(snapshot.Effects.Instances);
                        Assert.True(effect.Enabled);
                        Assert.Equal(export.Id, effect.ExportId);
                        if (TextBlockStyleSupport.RequiresTextLines(export))
                            Assert.Equal(2, TextPresentationCatalog.For(snapshot).Rows.Length);
                    }
                    await using var session = await factory.CreateAsync(snapshot);
                    foreach (long time in new long[] { 300_000, 800_000, 1_150_000 })
                    {
                        using var frame = await session.RenderAsync(RenderRequest.At(snapshot, time) with
                            { TransparentBackground = time != 800_000, Inspect = true });
                        Assert.True(frame.Inspection?.Prepared);
                        Assert.Empty(frame.SceneDiagnostics);
                        if (time == 800_000) Assert.Empty(frame.MaterialDiagnostics);
                        else Assert.All(frame.MaterialDiagnostics, diagnostic =>
                            Assert.Equal("TransparentBackgroundDependency", diagnostic.Code));
                        Assert.Empty(frame.ImageEffectDiagnostics);
                    }
                    output.WriteLine("OK " + export.Id);
                }
                catch (Exception error)
                {
                    failures.Add(export.Id + " " + error.GetBaseException().Message);
                    output.WriteLine(export.Id + " " + error);
                }
            }
        }
        Assert.True(count > 0);
        Assert.True(failures.Count == 0, $"{failures.Count}/{count} 失败\n" + string.Join('\n', failures));
    }
}
