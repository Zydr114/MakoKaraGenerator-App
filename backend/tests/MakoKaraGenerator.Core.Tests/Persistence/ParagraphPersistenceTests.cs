using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Persistence;

public sealed class ParagraphPersistenceTests
{
    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 自动分段只保存规则并保留显式关闭状态(bool enabled)
    {
        using TemporaryDirectory directory = new();
        var source = Project.Create("分段");
        var tree = source.LyricPresentation;
        var program = Assert.Single(tree.Programs);
        Assert.Equal(8_000_000, program.Paragraphs!.GapThresholdUs);
        Assert.Equal(0, program.Paragraphs.LeadUs);
        var changed = program with { Paragraphs = enabled ? new() { GapThresholdUs = 3_000_001, LeadUs = 650_099 } : null };
        Assert.NotEqual(program, changed);
        var project = source with { LyricPresentation = tree with { Programs = [changed] } };
        ProjectStore.Save(project, directory.Path);
        var root = JsonNode.Parse(File.ReadAllText(directory.FilePath(ProjectJson.ProjectFileName)))!;
        Assert.Equal(42, root["schemaVersion"]!.GetValue<int>());
        var saved = root["lyricPresentation"]!["programs"]![0]!;
        if (enabled)
        {
            Assert.Equal(2, saved["paragraphs"]!.AsObject().Count);
            Assert.Equal(3_000_001, saved["paragraphs"]!["gapThresholdUs"]!.GetValue<long>());
            Assert.Equal(650_099, saved["paragraphs"]!["leadUs"]!.GetValue<long>());
        }
        else Assert.Null(saved["paragraphs"]);
        Assert.Empty(saved["clips"]!.AsArray());
        Assert.DoesNotContain("paragraphs", ProjectFileFixture.ReadLyrics(directory.Path));
        var loaded = ProjectStore.Load(directory.Path);
        Assert.Equal(project, loaded.Project);
        Assert.Equal(project.GetHashCode(), loaded.Project!.GetHashCode());
    }

    [Theory]
    [InlineData("legacy")]
    [InlineData("gapThresholdUs")]
    [InlineData("leadUs")]
    [InlineData("extra")]
    [InlineData("missing")]
    public void 严格拒绝旧格式或非法分段规则且不改写工程(string field)
    {
        using TemporaryDirectory directory = new();
        ProjectStore.Save(Project.Create("分段"), directory.Path);
        string path = directory.FilePath(ProjectJson.ProjectFileName);
        var root = JsonNode.Parse(File.ReadAllText(path))!;
        var settings = root["lyricPresentation"]!["programs"]![0]!["paragraphs"]!.AsObject();
        if (field == "legacy") root["schemaVersion"] = 39;
        else if (field == "missing") settings.Remove("leadUs");
        else settings[field] = field == "gapThresholdUs" ? 0 : -1;
        string changed = root.ToJsonString();
        File.WriteAllText(path, changed);
        var loaded = ProjectStore.Load(directory.Path);
        Assert.False(loaded.Loaded);
        Assert.True(loaded.Report.HasErrors);
        Assert.Equal(changed, File.ReadAllText(path));
    }

    [Fact]
    public void 非法分段配置不能通过编辑校验或写盘()
    {
        using TemporaryDirectory directory = new();
        var source = Project.Create("分段");
        var tree = source.LyricPresentation;
        var program = Assert.Single(tree.Programs) with { Paragraphs = new() { GapThresholdUs = 0 } };
        var invalid = source with { LyricPresentation = tree with { Programs = [program] } };
        Assert.True(PresentationValidator.Validate(invalid).Contains(DiagnosticCode.InvalidDisplayProgram));
        Assert.Throws<EffectPackageException>(() => ProjectStore.Save(invalid, directory.Path));
        Assert.Empty(Directory.EnumerateFileSystemEntries(directory.Path));
    }
}
