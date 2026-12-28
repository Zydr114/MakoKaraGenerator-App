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
    public void 只含演唱属性或只写逐字的模板不扩大作用域()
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
        Assert.False(PresetApplicationsEditor.TryApply(source, template, [Target], null, out var unchanged, out _));
        Assert.Same(source, unchanged);
    }
}
