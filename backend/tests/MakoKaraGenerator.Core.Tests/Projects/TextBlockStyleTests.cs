using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Projects;

public sealed class TextBlockStyleTests
{
    private static readonly ProjectEffectBinding Target = new(ProjectEffectBindingKind.Node, "block");

    private static Project Apply(Project source, StyleTemplate template, ProjectEffectBinding target)
    {
        Assert.True(PresetApplicationsEditor.TryApply(source, template, [target], null, out var result, out var reason), reason);
        return result;
    }

    private static PresetStyleResolver Resolver(Project project)
        => new(project.StyleOverride, project.Lyrics, project.PresetApplications, project.LyricPresentation);

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void 节点应用和祖先作用域与行内覆写逐项继承(bool descendants)
    {
        TextBlockSpan span = new() { Id = "name", Text = "Artist", StyleOverride = new() { FontSizePx = 63 } };
        TextBlockRow row = new() { Id = "row", Spans = [span], StyleOverride = new() { IsItalic = true } };
        var source = Project.Create("字幕");
        var project = source with
        {
            StyleOverride = new() { FontWeight = 600, Opacity = .9f, Scale = 2 },
            LyricPresentation = source.LyricPresentation with { Nodes = [..source.LyricPresentation.Nodes,
                new() { Id = "stack", Layout = new() { Kind = LyricContainerLayoutKind.Stack, Stack = new() } },
                new() { Id = "block", ParentId = "stack", TextBlock = new() { Rows = [row] }, StyleOverride = new() { FontSizePx = 23 } }] },
        };
        project = Apply(project, StyleTemplate.Create("test", "共同样式", StyleTemplateKind.Line,
            LyricStyle.Default with { Opacity = .7f, SungColor = RgbaColor.Black },
            [LyricStyleProperty.Opacity, LyricStyleProperty.SungFill]), new(ProjectEffectBindingKind.Node, "stack", includeDescendants: descendants));
        project = Apply(project, TextBlockPresets.Create("corner", 1080), Target);
        string[] path = ["stack", "block"];
        var resolver = Resolver(project);
        var preview = resolver.ResolveTextBlockPreset(TextBlockPresets.Create("corner", 1080), ["stack"]);
        Assert.Equal(32, preview.Style.FontSizePx);
        Assert.Equal(resolver.ResolveTextBlock(path, includeNodeOverride: false).Style, preview.Style);
        var resolved = resolver.ResolveTextBlock(path, row);
        Assert.Equal(23, resolved.Style.FontSizePx);
        Assert.True(resolved.Style.IsItalic);
        Assert.Equal(600, resolved.Style.FontWeight);
        Assert.Equal(descendants ? .7f : .9f, resolved.Style.Opacity);
        Assert.Equal("default", resolved.Sources[LyricStyleProperty.SungFill]);
        Assert.Equal("default", resolved.Sources[LyricStyleProperty.Scale]);
        Assert.Equal("lyricPresentation.nodes.block.styleOverride", resolved.Sources[LyricStyleProperty.FontSizePx]);
        var local = resolver.ResolveTextBlockChild(resolved, "block", row, span);
        Assert.Equal(63, local.Style.FontSizePx);
        Assert.Equal("lyricPresentation.nodes.block.textBlock.rows.row.spans.name.styleOverride", local.Sources[LyricStyleProperty.FontSizePx]);
        Assert.Equal(resolver.ResolveTextBlock(path, row, span).Style, local.Style);
        project = Apply(project, TextBlockPresets.Create("intro", 1080), Target);
        using TemporaryDirectory directory = new();
        ProjectStore.Save(project, directory.Path);
        var reopened = ProjectStore.Load(directory.Path).Project!;
        Assert.Equal(42, Resolver(reopened).ResolveTextBlock(path, includeNodeOverride: false).Style.FontSizePx);
        Assert.Equal(63, Resolver(reopened).ResolveTextBlock(path, row, span).Style.FontSizePx);
        Assert.Same(row, project.LyricPresentation.FindNode("block")!.TextBlock!.Rows.Single());
    }

    [Fact]
    public void 字幕不接收纯演唱属性且逐字配方只保留原节点绑定()
    {
        var source = Project.Create("字幕");
        source = source with { LyricPresentation = source.LyricPresentation with { Nodes = [..source.LyricPresentation.Nodes,
            new() { Id = "block", TextBlock = new() }] } };
        var sungOnly = StyleTemplate.Create("test", "演唱", StyleTemplateKind.Line, LyricStyle.Default, [LyricStyleProperty.SungFill]);
        Assert.False(PresetApplicationTargets.CanApply(source, sungOnly, Target, out _));
        var invalid = source with { PresetApplications = new([new("orphan", Target, sungOnly)]) };
        Assert.Contains(ProjectValidator.Validate(invalid, ValidationContext.Export).Issues, issue =>
            issue.Message.Contains("没有可用于文本块的外观属性", StringComparison.Ordinal));
        var package = CompositePresetDefinitionTests.ScopedPackage();
        var template = StyleTemplate.Create("test", "逐字", StyleTemplateKind.Composite, LyricStyle.Default,
            [LyricStyleProperty.Opacity], [new("token", "逐字", TemplateEffectTarget.TokenFamily, package.PackageId, package.Revision, "scale")], [package]);
        var applied = Apply(source, template, Target);
        Assert.Equal(Target, Assert.Single(PresetApplicationsProjection.Effects(applied).Instances).Binding);
        Assert.Empty(applied.Lyrics.AllLines);
    }

    private static Project Caption()
    {
        var p = Project.Create("展示行");
        return p with { LyricPresentation = p.LyricPresentation with { Nodes = [..p.LyricPresentation.Nodes,
            new() { Id = "group" }, new() { Id = "block", ParentId = "group",
                TextBlock = new() { Rows = [new() { Id = "row", Spans = [new() { Id = "span", Text = "Hello" }] }] } }] } };
    }

    private static EffectPackageContents ForBinding(string kind)
    {
        var files = EffectPackageFixture.Files();
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["exports"]![0]!["bindingKinds"] = new JsonArray(kind);
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
    }

    private static EffectPackageContents TypographyPackage(string kind, string? baseStyle = null)
    {
        var files = EffectPackageFixture.Files();
        var manifest = EffectPackageFixture.Manifest(files);
        var declaration = manifest["exports"]![0]!;
        declaration["bindingKinds"] = new JsonArray(kind);
        manifest["requires"] = new JsonArray("token.typography", "typography.read");
        if (baseStyle is not null) manifest["requires"]!.AsArray().Add(baseStyle);
        declaration["outputs"] = new JsonArray(new JsonObject
        {
            ["id"] = "layout", ["target"] = "baseToken", ["kind"] = "StyleModulation",
            ["requires"] = new JsonArray("token.typography"), ["dependsOn"] = new JsonArray(),
        });
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
    }

    [Theory]
    [InlineData("node")]
    [InlineData("tokens")]
    [InlineData("lines")]
    public void 纯歌词排版不能绑定字幕也不能让空模板通过校验(string kind)
    {
        var p = Caption();
        var package = TypographyPackage(kind);
        var export = EffectPackageDefinition.Read(package).GetExport("scale");
        Assert.Null(TextEffectTargets.EffectBindingKind(export));
        var recipe = new TemplateEffectRecipe("layout", "排版", TemplateEffectTarget.Application, package.PackageId, package.Revision, "scale");
        var config = recipe.ToConfiguration(package);
        Assert.Throws<ArgumentException>(() => config.CreateInstance("test", Target, 42, presentation: p.LyricPresentation));
        var template = StyleTemplate.Create("test", "排版", StyleTemplateKind.Composite, LyricStyle.Default, [], [recipe], [package]);
        Assert.False(PresetApplicationsEditor.TryApply(p, template, [Target], null, out var unchanged, out var reason));
        Assert.Same(p, unchanged);
        Assert.Contains("没有可用于文本块", reason);

        var mixed = StyleTemplate.Create("test", "静态部分", StyleTemplateKind.Composite, LyricStyle.Default,
            [LyricStyleProperty.Opacity], [recipe], [package]);
        var applied = Apply(p, mixed, Target);
        Assert.Empty(PresetApplicationsProjection.Effects(applied).Instances);
        var identity = Assert.Single(Assert.Single(applied.PresetApplications.Items).Identities);
        Assert.Equal("layout", identity.RecipeId);
    }

    [Fact]
    public void 旧字幕实例仍可读回并报告不支持的排版绑定()
    {
        var p = Caption();
        var package = TypographyPackage("tokens");
        var recipe = new TemplateEffectRecipe("layout", "排版", TemplateEffectTarget.Application, package.PackageId, package.Revision, "scale");
        var lyric = recipe.ToConfiguration(package).CreateInstance("original", new(ProjectEffectBindingKind.Tokens, ids: ["token"]), 42);
        var previous = lyric with { Binding = Target };
        var error = Assert.Throws<EffectPackageException>(() => ProjectEffectsEditor.AddInstance(new([package]), previous, p.LyricPresentation));
        Assert.Equal("EffectBindingUnsupported", error.Code);
        using TemporaryDirectory directory = new();
        ProjectStore.Save(p with { Effects = new([package], [previous]) }, directory.Path);
        var reopened = ProjectStore.Load(directory.Path);
        Assert.Equal(previous, Assert.Single(reopened.Project!.Effects.Instances));
        Assert.Contains(reopened.Report.Issues, issue => issue.Message.Contains("不允许该绑定类型", StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("style.fill")]
    [InlineData("token.opacity")]
    public void 同一底字声明允许独立于歌词排版的逐帧外观写入(string capability)
    {
        var package = TypographyPackage("tokens", capability);
        var export = EffectPackageDefinition.Read(package).GetExport("scale");
        Assert.Equal(ProjectEffectBindingKind.Tokens, TextEffectTargets.EffectBindingKind(export));
    }

    [Fact]
    public void 同时允许多个绑定类别时保留原节点且投影真实文字()
    {
        var files = EffectPackageFixture.Files();
        var manifest = EffectPackageFixture.Manifest(files);
        var declaration = manifest["exports"]![0]!;
        declaration["bindingKinds"] = new JsonArray("tokens", "lines", "node");
        var package = EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));
        var export = EffectPackageDefinition.Read(package).GetExport("scale");
        Assert.Equal(ProjectEffectBindingKind.Node, TextEffectTargets.EffectBindingKind(export));
        Assert.False(TextEffectTargets.HasNonTextOutput(export));
    }

    [Theory]
    [InlineData("lines", ProjectEffectBindingKind.Lines, TemplateEffectTarget.Application, StyleTemplateKind.Composite)]
    [InlineData("lines", ProjectEffectBindingKind.Lines, TemplateEffectTarget.Line, StyleTemplateKind.Line)]
    [InlineData("tokens", ProjectEffectBindingKind.Tokens, TemplateEffectTarget.TokenFamily, StyleTemplateKind.Composite)]
    [InlineData("tokens", ProjectEffectBindingKind.Tokens, TemplateEffectTarget.Application, StyleTemplateKind.Token)]
    public void 不含节点绑定的文字导出经模板和直接应用保留固定身份(string kind, ProjectEffectBindingKind expected,
        TemplateEffectTarget relative, StyleTemplateKind templateKind)
    {
        var p = Caption();
        var package = ForBinding(kind);
        var export = EffectPackageDefinition.Read(package).GetExport("scale");
        Assert.Equal(expected, TextEffectTargets.EffectBindingKind(export));
        var recipe = new TemplateEffectRecipe("entry", "动效", relative, package.PackageId, package.Revision, "scale");
        var template = StyleTemplate.Create("test", "动效", templateKind, LyricStyle.Default, [], [recipe], [package]);
        var group = new ProjectEffectBinding(ProjectEffectBindingKind.Node, "group", includeDescendants: true);
        Assert.False(PresetApplicationTargets.CanApply(p, template, group, out _));
        var applied = Apply(p, template, Target);
        var app = Assert.Single(applied.PresetApplications.Items);
        var instance = Assert.Single(PresetApplicationsProjection.Effects(applied).Instances);
        Assert.Equal(Target, instance.Binding);
        Assert.Equal(Assert.Single(app.Identities).InstanceId, instance.Id);
        Assert.True(PresetApplicationsEditor.TryPatchRecipeOverride(applied, app.Id, "entry", new(false), out var disabled, out _));
        Assert.False(Assert.Single(PresetApplicationsProjection.Effects(disabled).Instances).Enabled);
        Assert.True(PresetApplicationsEditor.TryUpdate(disabled, app.Id, template, null, out var updated, out _));
        using TemporaryDirectory directory = new();
        ProjectStore.Save(updated, directory.Path);
        var restored = ProjectStore.Load(directory.Path).Project!;
        Assert.Equal(instance with { Enabled = false }, Assert.Single(PresetApplicationsProjection.Effects(restored).Instances));
        var config = recipe.ToConfiguration(package);
        var direct = config.CreateInstance("direct", Target, 42, presentation: p.LyricPresentation);
        Assert.Throws<ArgumentException>(() => config.CreateInstance("invalid", group, 42, presentation: p.LyricPresentation));
        var effects = ProjectEffectsEditor.AddInstance(new([package]), direct, p.LyricPresentation);
        var report = ProjectValidator.Validate(p with { Effects = effects }, ValidationContext.Export);
        Assert.DoesNotContain(report.Issues, issue => issue.Message.Contains("不允许该绑定类型", StringComparison.Ordinal));
        Assert.Throws<EffectPackageException>(() => ProjectEffectsEditor.ReplaceInstance(effects, direct with { Binding = group }, p.LyricPresentation));
    }

    [Fact]
    public void 仅支持来源的配方保留在字幕快照且不产生越权实例()
    {
        var p = Caption();
        var branch = ForBinding("branch");
        var lines = ForBinding("lines");
        var unsupported = new TemplateEffectRecipe("branch", "只适用来源", TemplateEffectTarget.Application, branch.PackageId, branch.Revision, "scale");
        var supported = new TemplateEffectRecipe("line", "行", TemplateEffectTarget.Line, lines.PackageId, lines.Revision, "scale");
        var pure = StyleTemplate.Create("test", "不适用", StyleTemplateKind.Composite, LyricStyle.Default, [], [unsupported], [branch]);
        Assert.False(PresetApplicationTargets.CanApply(p, pure, Target, out _));
        var mixed = StyleTemplate.Create("test", "部分适用", StyleTemplateKind.Composite, LyricStyle.Default, [], [unsupported, supported], [branch, lines]);
        var applied = Apply(p, mixed, Target);
        var app = Assert.Single(applied.PresetApplications.Items);
        Assert.Equal(2, app.Identities.Length);
        Assert.Equal(app.Identities[1].InstanceId, Assert.Single(PresetApplicationsProjection.Effects(applied).Instances).Id);
        using TemporaryDirectory directory = new();
        ProjectStore.Save(applied, directory.Path);
        var restored = ProjectStore.Load(directory.Path).Project!;
        Assert.Equal(app, Assert.Single(restored.PresetApplications.Items));
        Assert.Equal(app.Identities[1].InstanceId, Assert.Single(PresetApplicationsProjection.Effects(restored).Instances).Id);
        var fallback = StyleTemplate.Create("test", "静态部分", StyleTemplateKind.Composite, LyricStyle.Default,
            [LyricStyleProperty.Opacity], [unsupported], [branch]);
        var inactive = Apply(p, fallback, Target);
        Assert.Empty(PresetApplicationsProjection.Effects(inactive).Instances);
        Assert.Single(Assert.Single(inactive.PresetApplications.Items).Identities);
    }
}
