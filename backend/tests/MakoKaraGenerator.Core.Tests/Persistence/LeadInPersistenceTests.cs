using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Tests.Projects;

namespace MakoKaraGenerator.Core.Tests.Persistence;

public sealed class LeadInPersistenceTests
{
    [Fact]
    public void 程序样式及单条覆盖的全部参数按值往返()
    {
        using TemporaryDirectory directory = new();
        var project = LeadInTests.Create();
        var program = project.LyricPresentation.Programs[0];
        var style = new LeadInStyleSpec
        {
            Placement = new() { Position = LeadInPosition.AboveCenter, GapMode = LeadInSizeMode.FixedPx,
                GapPx = 12, OffsetXPx = -7, OffsetYPx = 14 },
            Retention = LeadInRetentionMode.DismissAtStart,
            Shape = new() { Kind = LeadInShapeKind.CustomSvg, Count = 7, SizeMode = LeadInSizeMode.FixedPx,
                SizeRatio = 1.2, FixedSizePx = 40, SpacingRatio = .3, HeightRatio = 2.5, ColumnWidthRatio = .4,
                VerticalAlign = LeadInVerticalAlign.Bottom, CornerRadiusRatio = .15, SvgColorMode = LeadInSvgColorMode.OriginalColor,
                SvgXml = """<svg><defs><linearGradient id="ink"/></defs><circle r="5" fill="url(#ink)"/></svg>""" },
            Animation = new() { Mode = LeadInAnimationMode.BlinkThenErase, Direction = LeadInDirection.RightToLeft,
                FlashCount = 0, FlashDurationRatio = .6, FlashMinOpacity = .2, FlashTransitionRatio = .8, FeatherRatio = .1,
                ExtinguishTransitionRatio = .4, SlideAngleDeg = -90, SlideDistancePx = 27, WaitingTimeUs = 500, TimeOffsetUs = -10 },
            Appearance = new() { Mode = LeadInAppearanceMode.Custom, Custom = SceneTextAppearance.Default with { Opacity = .5f }, Opacity = .75f },
            Effects = new() { ParticipateInTextEffects = false, SyncSingingEmphasis = true },
        };
        Assert.True(LeadInEditor.TrySetProgramLeadInStyle(project, program.Id, style, out project, out var report), report.ToSummary());
        Assert.True(LeadInGeneration.TryApply(project, program.Id, new(), ["first", "chorus"], out project, out report), report.ToSummary());
        var inherited = project.LyricPresentation.Programs[0].LeadIns[0];
        var cue = project.LyricPresentation.Programs[0].LeadIns[1] with { StyleOverride = LeadInStyleSpec.InlineCountdownText };
        Assert.True(LeadInEditor.TrySetLeadIn(project, program.Id, cue, out project, out report), report.ToSummary());
        ProjectStore.Save(project, directory.Path);
        var json = JsonNode.Parse(File.ReadAllText(Path.Combine(directory.Path, ProjectJson.ProjectFileName)))!;
        Assert.Equal(36, json["schemaVersion"]!.GetValue<int>());
        var saved = json["lyricPresentation"]!["programs"]![0]!;
        Assert.Equal("CustomSvg", saved["leadInStyle"]!["shape"]!["kind"]!.GetValue<string>());
        Assert.Null(saved["leadIns"]![0]!["styleOverride"]);
        Assert.DoesNotContain("leadIn", ProjectFileFixture.ReadLyrics(directory.Path));
        var loaded = ProjectStore.Load(directory.Path);
        Assert.False(loaded.Report.HasErrors, loaded.Report.ToSummary());
        Assert.Equal(project, loaded.Project);
        Assert.Equal(project.GetHashCode(), loaded.Project!.GetHashCode());
        var restored = loaded.Project.LyricPresentation.Programs[0];
        Assert.Same(restored.LeadInStyle, inherited.ResolveStyle(restored));
        Assert.Equal(LeadInStyleSpec.InlineCountdownText, restored.LeadIns[1].ResolveStyle(restored));
    }

    [Theory]
    [InlineData(35, "node", "content")]
    [InlineData(35, "node", "attachment")]
    [InlineData(35, "cue", "indicatorContainerId")]
    [InlineData(35, "generation", "indicatorContainerId")]
    [InlineData(36, "node", "content")]
    [InlineData(36, "node", "attachment")]
    [InlineData(36, "cue", "indicatorContainerId")]
    [InlineData(36, "generation", "indicatorContainerId")]
    [InlineData(36, "shape", "barMinHeightRatio")]
    public void 已废弃成员严格拒绝且保留磁盘数据(int version, string owner, string field)
    {
        using TemporaryDirectory directory = new();
        var project = LeadInTests.Create();
        Assert.True(LeadInGeneration.TryApply(project, project.LyricPresentation.Programs[0].Id, new(), ["first"], out project, out _));
        ProjectStore.Save(project, directory.Path);
        string path = Path.Combine(directory.Path, ProjectJson.ProjectFileName);
        var json = JsonNode.Parse(File.ReadAllText(path))!;
        json["schemaVersion"] = version;
        var tree = json["lyricPresentation"]!;
        var program = tree["programs"]![0]!;
        var target = owner switch
        {
            "node" => tree["nodes"]![0],
            "cue" => program["leadIns"]![0],
            "generation" => program["leadInGeneration"],
            "shape" => program["leadInStyle"]!["shape"],
            _ => throw new ArgumentOutOfRangeException(nameof(owner)),
        };
        target![field] = null;
        string input = json.ToJsonString();
        File.WriteAllText(path, input);
        var loaded = ProjectStore.Load(directory.Path);
        Assert.Null(loaded.Project);
        Assert.True(loaded.Report.HasErrors);
        Assert.Equal(input, File.ReadAllText(path));
    }

    [Theory]
    [InlineData("Other")]
    [InlineData("1")]
    [InlineData("VolumeBars, Circle")]
    public void 新格式枚举必须是单个已知名称(string kind)
    {
        using TemporaryDirectory directory = new();
        ProjectStore.Save(LeadInTests.Create(), directory.Path);
        string path = Path.Combine(directory.Path, ProjectJson.ProjectFileName);
        var json = JsonNode.Parse(File.ReadAllText(path))!;
        json["lyricPresentation"]!["programs"]![0]!["leadInStyle"]!["shape"]!["kind"] = kind;
        File.WriteAllText(path, json.ToJsonString());
        var loaded = ProjectStore.Load(directory.Path);
        Assert.True(loaded.Report.HasErrors);
        Assert.Null(loaded.Project);
    }

    [Fact]
    public void 缺省程序样式回退默认但明确写入的样式须完整()
    {
        using TemporaryDirectory directory = new();
        ProjectStore.Save(LeadInTests.Create(), directory.Path);
        string path = Path.Combine(directory.Path, ProjectJson.ProjectFileName);
        var json = JsonNode.Parse(File.ReadAllText(path))!;
        var program = json["lyricPresentation"]!["programs"]![0]!.AsObject();
        Assert.True(program.Remove("leadInStyle"));
        File.WriteAllText(path, json.ToJsonString());
        var loaded = ProjectStore.Load(directory.Path);
        Assert.False(loaded.Report.HasErrors);
        Assert.Equal(LeadInStyleSpec.Default, loaded.Project!.LyricPresentation.Programs[0].LeadInStyle);
        program["leadInStyle"] = new JsonObject { ["retention"] = "StayWithLine" };
        File.WriteAllText(path, json.ToJsonString());
        Assert.True(ProjectStore.Load(directory.Path).Report.HasErrors);
        program.Remove("leadInStyle");
        json["schemaVersion"] = 35;
        File.WriteAllText(path, json.ToJsonString());
        var old = ProjectStore.Load(directory.Path);
        Assert.True(old.Report.HasErrors);
        Assert.Null(old.Project);
    }
}
