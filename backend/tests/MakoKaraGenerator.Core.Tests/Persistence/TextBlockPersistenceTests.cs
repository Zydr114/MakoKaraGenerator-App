using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Validation;

namespace MakoKaraGenerator.Core.Tests.Persistence;

public sealed class TextBlockPersistenceTests
{
    private static Project Example()
    {
        var project = Project.Create("署名", new() { OutputDurationUs = 30_000_000 },
            LyricsDocument.Create([LyricLine.Create("verse", "歌词", new(8_000_000, 12_000_000), TimingStatus.Edited)]));
        var tree = project.LyricPresentation;
        var program = tree.Programs[0] with { LeadIns = [new() { Id = "lead", TargetLineId = "verse", DurationUs = 2_000_000 }] };
        SceneContainerDefinition parent = new()
        {
            Id = "stack", Layout = new() { Kind = LyricContainerLayoutKind.Stack,
                Stack = new() { Direction = StackDirection.Horizontal, GapPx = 4, PaddingPx = 14, CrossAlign = StackAlignment.Start } },
        };
        SceneContainerDefinition title = new()
        {
            StyleOverride = new() { FontSizePx = 32, UnsungColor = RgbaColor.White },
            Id = "intro", ParentId = parent.Id, TextBlock = new()
            {
                Timing = new() { EndOffsetUs = -500_000 }, Layout = new() { CrossAlign = StackAlignment.End, GapPx = 7 },
                Rows = [new()
                {
                    Id = "credit", SpaceAfterPx = 16, StyleOverride = new() { FontWeight = 700 },
                    Spans = [new() { Id = "label", Text = "演唱：" },
                        new() { Id = "name", FieldId = "artist", StyleOverride = new() { IsItalic = true } }],
                }],
            },
        };
        return project with { LyricPresentation = tree with { Programs = [program], Nodes = tree.Nodes.Add(parent).Add(title),
            SongFields = [new("artist", "演唱", "歌手甲"), new("extra", "制作", "")] } };
    }

    [Fact]
    public void 重开保留稳定字段引用和各级外观且不写入歌词()
    {
        using TemporaryDirectory dir = new();
        Project project = Example();
        ProjectStore.Save(project, dir.Path);
        var stored = ProjectStore.Load(dir.Path);
        Assert.Equal(project, stored.Project);
        Assert.Equal(project.GetHashCode(), stored.Project!.GetHashCode());
        Assert.DoesNotContain("歌手甲", ProjectFileFixture.ReadLyrics(dir.Path));
        var block = project.LyricPresentation.FindNode("intro")!.TextBlock!;
        var row = Assert.Single(TextBlockResolver.ResolveRows(block, [new("artist", "歌手", "歌手乙")]));
        Assert.Equal("演唱：歌手乙", string.Concat(row.Spans.Select(span => span.Text)));
        Assert.Empty(TextBlockResolver.ResolveRows(block, [new("artist", "演唱", " ")]));
        Assert.Equal("artist", block.Rows[0].Spans[1].FieldId);
    }

    [Fact]
    public void 相对时间区分预显和演唱且偏移后裁切成片()
    {
        var project = Example();
        var tree = project.LyricPresentation;
        var timing = tree.FindNode("intro")!.TextBlock!.Timing;
        TextBlockRange Resolve(TextBlockTiming value) => TextBlockResolver.ResolveTime(value, project.Lyrics, tree, project.Composition);
        var intro = Resolve(timing);
        Assert.Equal(new(0, 5_500_000, null), intro);
        Assert.True(intro.IsVisible(intro.EndUs - 1));
        Assert.False(intro.IsVisible(intro.EndUs));
        Assert.Equal(7_500_000, Resolve(timing with { Mode = TextBlockTimeMode.BeforeFirstSung }).EndUs);
        Assert.Equal(new(12_000_000, 30_000_000, null), Resolve(new() { Mode = TextBlockTimeMode.AfterLastSung }));
        Assert.Equal(new(0, 30_000_000, null), Resolve(new() { Mode = TextBlockTimeMode.FullDuration, EndOffsetUs = long.MaxValue }));
        Assert.Equal(new(0, 97, null), Resolve(new() { Mode = TextBlockTimeMode.Custom, StartUs = 3, EndUs = 100, StartOffsetUs = -9, EndOffsetUs = -3 }));
        Assert.NotNull(Resolve(timing with { EndOffsetUs = long.MinValue }).Warning);
        Assert.NotNull(TextBlockResolver.ResolveTime(timing, LyricsDocument.Create(), tree, project.Composition).Warning);
        Assert.NotNull(TextBlockResolver.ResolveTime(new() { Mode = TextBlockTimeMode.FullDuration }, project.Lyrics, tree, new()).Warning);
    }

    [Fact]
    public void 零点起唱与缺失歌词时间的偏移提示不同()
    {
        var project = Project.Create("测试", lyrics: LyricsDocument.Create([
            LyricLine.Create("start", "开始", new(0, 4_000_000), TimingStatus.Edited)]));
        var tree = project.LyricPresentation;
        var timing = new TextBlockTiming { EndOffsetUs = 500_000 };
        Assert.Equal(new(0, 0, null), TextBlockResolver.ResolveBaseTime(timing, project.Lyrics, tree, new()));
        Assert.Equal(new(0, 500_000, null), TextBlockResolver.ResolveTime(timing, project.Lyrics, tree, new()));
        Assert.NotNull(TextBlockResolver.ResolveTime(new(), project.Lyrics, tree, new()).Warning);
        Assert.NotNull(TextBlockResolver.ResolveBaseTime(timing, LyricsDocument.Create(), tree, new()).Warning);
        var outro = new TextBlockTiming { Mode = TextBlockTimeMode.AfterLastSung, StartOffsetUs = -2_000_000 };
        var composition = new Composition { OutputDurationUs = 3_000_000 };
        Assert.Equal(new(4_000_000, 3_000_000, null), TextBlockResolver.ResolveBaseTime(outro, project.Lyrics, tree, composition));
        Assert.Equal(new(2_000_000, 3_000_000, null), TextBlockResolver.ResolveTime(outro, project.Lyrics, tree, composition));
    }

    [Theory]
    [InlineData("old")]
    [InlineData("future")]
    [InlineData("removed")]
    [InlineData("unknown")]
    [InlineData("missing")]
    [InlineData("badStyle")]
    [InlineData("dangling")]
    [InlineData("stack")]
    [InlineData("nullFields")]
    [InlineData("numericMode")]
    [InlineData("combinedDirection")]
    [InlineData("nullRow")]
    public void 拒绝旧结构和非法数据且不改写原文件(string kind)
    {
        using TemporaryDirectory dir = new();
        ProjectStore.Save(Example(), dir.Path);
        string path = dir.FilePath(ProjectJson.ProjectFileName);
        var json = JsonNode.Parse(File.ReadAllText(path))!;
        var tree = json["lyricPresentation"]!;
        var nodes = tree["nodes"]!.AsArray();
        var block = nodes[^1]!["textBlock"]!;
        switch (kind)
        {
            case "old": json["schemaVersion"] = 42; break;
            case "future": json["schemaVersion"] = 44; break;
            case "removed": block["styleOverride"] = new JsonObject(); break;
            case "unknown": block["animation"] = "fade"; break;
            case "missing": block["timing"]!.AsObject().Remove("mode"); break;
            case "badStyle": nodes[^1]!["styleOverride"]!["scale"] = 2; break;
            case "dangling": tree["songFields"]!.AsArray().Clear(); break;
            case "stack": nodes[^2]!["layout"]!["stack"]!["direction"] = "Unknown"; break;
            case "nullFields": tree["songFields"] = null; break;
            case "numericMode": block["timing"]!["mode"] = "1"; break;
            case "combinedDirection": nodes[^2]!["layout"]!["stack"]!["direction"] = "Horizontal,Vertical"; break;
            case "nullRow": block["rows"]![0] = null; break;
        }
        string edited = json.ToJsonString();
        File.WriteAllText(path, edited);
        var result = ProjectStore.Load(dir.Path);
        Assert.False(result.Loaded);
        Assert.True(result.Report.HasErrors);
        Assert.Equal(edited, File.ReadAllText(path));
    }

    private static Project SharedFieldProject(int extraCharacters, int references = 12)
    {
        var p = Project.Create("重复字段", new() { OutputDurationUs = 5_000_000 },
            LyricsDocument.Create([LyricLine.Create("verse", "A", new(0, 4_000_000), TimingStatus.Confirmed,
                [LyricToken.Create("token", "A", new(0, 4_000_000), TimingStatus.Confirmed)])]));
        // 4 个启用块各含 12 × 4000 + 2000 个 UTF-16 单元。第五个块停用，额外文字只放在第一块。
        var blocks = Enumerable.Range(0, 5).Select(i => new SceneContainerDefinition
        {
            Id = $"node/caption-{i}", TextBlock = new()
            {
                Enabled = i != 4, Timing = new() { Mode = TextBlockTimeMode.FullDuration },
                Rows = [new() { Id = "row", Spans = [
                    .. Enumerable.Range(0, references).Select(j => new TextBlockSpan { Id = $"s{j}", FieldId = "artist" }),
                    new() { Id = "label", Text = new string('a', 2000 + (i == 0 ? extraCharacters : 0)) },
                ] }],
            },
        });
        return p with { LyricPresentation = p.LyricPresentation with
        {
            Nodes = p.LyricPresentation.Nodes.AddRange(blocks),
            SongFields = [new("artist", "演唱", new string('x', 3998) + "𠀀")],
        } };
    }

    [Theory]
    [InlineData(0, 0)]
    [InlineData(1, 1)]
    public void 启用字幕累计长度只提示一次且不阻止保存重开和导出(int extraCharacters, int warnings)
    {
        var p = SharedFieldProject(extraCharacters);
        var report = ProjectValidator.Validate(p, ValidationContext.Export);
        Assert.False(report.HasErrors);
        Check(report.Issues);
        using TemporaryDirectory dir = new();
        List<ProjectIssue> saved = [];
        ProjectStore.Save(p, dir.Path, saved);
        Check(saved);
        var loaded = ProjectStore.Load(dir.Path);
        Assert.True(loaded.CanExport);
        Assert.Equal(p, loaded.Project);
        Check(loaded.Report.Issues);

        void Check(IEnumerable<ProjectIssue> issues)
        {
            var size = issues.Where(issue => issue.Code == DiagnosticCode.LargeTextBlockExpansion).ToArray();
            Assert.Equal(warnings, size.Length);
            Assert.All(size, issue => Assert.Equal(IssueSeverity.Warning, issue.Severity));
        }
    }

    [Fact]
    public void 字幕总长度提示不覆盖单块超限错误()
    {
        var p = SharedFieldProject(0, references: 16);
        var report = PresentationValidator.Validate(p);
        Assert.True(report.HasErrors);
        Assert.Contains(report.Issues, issue => issue.Code == DiagnosticCode.LargeTextBlockExpansion);
        Assert.Contains(report.Issues, issue => issue.Severity == IssueSeverity.Error && issue.Message.Contains("65536", StringComparison.Ordinal));
        using TemporaryDirectory dir = new();
        Assert.Throws<EffectPackageException>(() => ProjectStore.Save(p, dir.Path));
    }

    [Fact]
    public void 不能把文本块当做歌词布局或写入悬空引用()
    {
        var project = Example();
        var tree = project.LyricPresentation;
        var bad = project with { LyricPresentation = tree with { SongFields = [] } };
        Assert.True(PresentationValidator.Validate(bad).Contains(DiagnosticCode.InvalidDisplayProgram));
        using TemporaryDirectory dir = new();
        Assert.Throws<EffectPackageException>(() => ProjectStore.Save(bad, dir.Path));
        Assert.False(SceneTreeEditor.TrySetNode(project, tree.FindNode("intro")! with { Layout = new() }, out var original, out _));
        Assert.Same(project, original);
        Assert.False(SceneTreeEditor.TrySetNode(project, tree.FindNode(tree.Programs[0].DefaultContainerId)! with
            { Layout = tree.FindNode("stack")!.Layout }, out _, out _));
    }
}
