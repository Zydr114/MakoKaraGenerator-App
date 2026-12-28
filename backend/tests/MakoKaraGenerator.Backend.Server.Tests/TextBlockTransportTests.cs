using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class TextBlockTransportTests : PreviewTransportTestBase
{
    private static readonly StackLayoutSpecDto Layout = new("Vertical", "Start", "End", 8, 14);

    private static TextBlockEditDto Edit(string id, string? parentId) => new(id, "字幕", parentId,
        new(.5, .3, "Center", 0, 1), new(.5, .2),
        new(true, new("Custom", "1000000", "2000000", "-500000", "0"), Layout,
            [new("row", true, 12,
                [new("label", null, "歌曲：", []), new("title", "title", null, [new StyleBoldChangeDto(true)])],
                [new StyleFontSizeChangeDto(30)])],
            [new StyleUnsungShadowChangeDto(new(new(40, 20, 0, 255), .8f, 45, 3, 4, 0, null)),
                new StyleUnsungGlowChangeDto(new(new(128, 20, 0, 255), .4f, 12, 2))]));

    [Fact]
    public async Task 初始模板与节点同次撤销且手动字号和阴影叶在两入口间无损往返()
    {
        await using Fixture f = await Fixture.Create();
        var session = await f.OpenNoAudioProject();
        NodeHttpHarness http = new(f, session.ProjectSessionId);
        const string id = "node/intro";
        const string target = "&targetKind=node&nodeId=node%2Fintro";
        async Task<ProjectResolvedStyleResponse> Resolved() => (await f.Http.GetFromJsonAsync<ProjectResolvedStyleResponse>(
            http.Path + "/resolved-style?expectedRevision=" + http.Revision + target, Json))!;
        async Task<ProjectPresetApplicationDto[]> Applications() => (await f.Http.GetFromJsonAsync<ProjectPresetApplicationsResponse>(
            http.Path + "/preset-applications?expectedRevision=" + http.Revision, Json))!.Applications;

        var projectChange = await http.Send(new PatchStylesCommandDto([new ProjectStyleTargetDto()], [new StyleOpacityChangeDto(.63f)]));
        Assert.Contains("orchestration", projectChange.ChangeSet.Areas);
        Assert.Contains("orchestration", (await http.Send(new ProjectCommandDto("history.undo"))).ChangeSet.Areas);
        Assert.Contains("orchestration", (await http.Send(new ProjectCommandDto("history.redo"))).ChangeSet.Areas);
        var draft = Edit(id, null);
        var edit = draft with { InitialPreset = "intro", TextBlock = draft.TextBlock with { Style = [] } };
        var command = new SetTextBlocksCommandDto([new("title", "歌名", "试唱")], [edit]);
        var created = await http.Send(command);
        Assert.Contains("presetApplications", created.ChangeSet.Areas);
        var app = Assert.Single(await Applications());
        Assert.Equal(id, app.Target.NodeId);
        Assert.Equal("builtin:text-block-intro", app.Snapshot.TemplateId);
        Assert.True(app.TargetValid);
        var model = await http.Read();
        var node = Assert.Single(model.Nodes, n => n.Id == id);
        var baseline = model.TextBlockPresetStyles.Intro;
        Assert.Equal(.63f, baseline.Opacity);
        Assert.Equal(baseline.Opacity, node.TextBlockBaseStyle!.Opacity);
        Assert.Equal(baseline.Typography.FontSizePx, node.TextBlockBaseStyle!.Typography.FontSizePx);
        Assert.Empty(node.TextBlock!.Style);
        var resolved = await Resolved();
        Assert.Null(resolved.Context.BranchId);
        Assert.Equal(baseline.Typography.FontSizePx, resolved.Style.Typography.FontSizePx);
        Assert.Contains(app.ApplicationId, resolved.Sources.Single(s => s.Property == "typography.fontSizePx").SourcePath);
        await http.Reject(command, HttpStatusCode.BadRequest, BackendErrorCode.InvalidRequest);
        await http.Send(new ProjectCommandDto("history.undo"));
        Assert.Empty(await Applications());
        Assert.DoesNotContain((await http.Read()).Nodes, n => n.Id == id);
        await http.Send(new ProjectCommandDto("history.redo"));
        Assert.Equal(app.ApplicationId, Assert.Single(await Applications()).ApplicationId);

        NodeStyleTargetDto styleTarget = new(id);
        await http.Reject(new PatchStylesCommandDto([styleTarget], [new StyleScaleChangeDto(2)]),
            HttpStatusCode.UnprocessableEntity, BackendErrorCode.CommandRejected, "UnsupportedProperty");
        await http.Reject(new RestoreStylesCommandDto([styleTarget], ["sung.fill"]),
            HttpStatusCode.UnprocessableEntity, BackendErrorCode.CommandRejected, "UnsupportedProperty");
        await http.Send(new PatchStylesCommandDto([styleTarget], [
            new StyleFontSizeChangeDto(90), new StyleUnsungShadowOpacityChangeDto(.3f), new StyleUnsungGlowSpreadChangeDto(2)]));
        var changed = (await http.Read()).Nodes.Single(n => n.Id == id);
        Assert.Equal(baseline.Typography.FontSizePx, changed.TextBlockBaseStyle!.Typography.FontSizePx);
        var local = (await f.Http.GetFromJsonAsync<ProjectStyleResponse>(
            http.Path + "/style?expectedRevision=" + http.Revision + target, Json))!.Local;
        Assert.Equal(["typography.fontSizePx", "unsung.shadow.opacity", "unsung.glow.spreadPx"], local.Select(c => c.Property));
        Assert.Equal(local, changed.TextBlock!.Style);
        Assert.False((await http.Send(command with { Blocks = [draft with { TextBlock = changed.TextBlock }] })).Changed);
        var row = Assert.Single(changed.TextBlock.Rows);
        var mixed = row with { Spans = [row.Spans[0] with { Text = "曲名：", Style = [new StyleFontSizeChangeDto(24)] }, row.Spans[1]] };
        await http.Send(command with { Blocks = [draft with { TextBlock = changed.TextBlock with { Rows = [mixed] } }] });
        resolved = await Resolved();
        Assert.Equal(90, resolved.Style.Typography.FontSizePx);
        Assert.Equal(.3f, resolved.Style.Unsung.Shadow!.Opacity);
        Assert.Equal(baseline.Unsung.Shadow!.BlurRadiusPx, resolved.Style.Unsung.Shadow.BlurRadiusPx);
        await http.Send(new RestoreStylesCommandDto([styleTarget], ["typography.fontSizePx", "unsung.shadow.opacity", "unsung.glow"]));
        Assert.Equal(baseline.Typography.FontSizePx, (await Resolved()).Style.Typography.FontSizePx);
        var content = (await http.Read()).Nodes.Single(n => n.Id == id).TextBlock!;
        Assert.Empty(content.Style);
        Assert.Equal(JsonSerializer.Serialize(mixed, Json), JsonSerializer.Serialize(Assert.Single(content.Rows), Json));
    }

    [Fact]
    public async Task 堆叠组子字幕四种预设预览与实际继承一致且省略重复的根级基线()
    {
        await using Fixture f = await Fixture.Create();
        NodeHttpHarness http = new(f, (await f.OpenNoAudioProject()).ProjectSessionId);
        string group = (await http.Send(new CreateOrchestrationNodeCommandDto("group", null, "外层", null))).StructureResult!.NodeId!;
        string stack = (await http.Send(new CreateOrchestrationNodeCommandDto("stack", group, "署名", null))).StructureResult!.NodeId!;
        Assert.All((await http.Read()).Nodes, node => Assert.Null(node.NewTextBlockPresetStyles));
        // 模板已指定字号，单改上层字号不应重复返回四份完整样式。
        await http.Send(new PatchStylesCommandDto([new NodeStyleTargetDto(group)], [new StyleFontSizeChangeDto(105)]));
        Assert.Null((await http.Read()).Nodes.Single(n => n.Id == stack).NewTextBlockPresetStyles);
        await http.Send(new PatchStylesCommandDto([new NodeStyleTargetDto(group)], [new StyleOpacityChangeDto(.45f)]));
        await http.Send(new PatchStylesCommandDto([new NodeStyleTargetDto(stack)], [new StyleItalicChangeDto(true)]));
        var model = await http.Read();
        var preview = Assert.Single(model.Nodes, n => n.NewTextBlockPresetStyles is not null);
        Assert.Equal(stack, preview.Id);
        Assert.Null(preview.TextBlockBaseStyle);
        var presets = preview.NewTextBlockPresetStyles!;
        var cases = new[] { ("intro", presets.Intro), ("corner", presets.Corner), ("credits", presets.Credits), ("blank", presets.Blank) };
        await http.Send(new SetTextBlocksCommandDto([new("title", "歌名", "试唱")],
            [.. cases.Select(pair => Edit("node/" + pair.Item1, stack) with { InitialPreset = pair.Item1 })]));
        var saved = await http.Read();
        foreach (var (key, style) in cases)
        {
            Assert.True(style.Typography.IsItalic);
            Assert.Equal(.45f, style.Opacity);
            var node = saved.Nodes.Single(n => n.Id == "node/" + key);
            Assert.Null(node.NewTextBlockPresetStyles);
            Assert.Equal(JsonSerializer.Serialize(style, Json), JsonSerializer.Serialize(node.TextBlockBaseStyle, Json));
        }
    }

    [Fact]
    public async Task 文本块包材质与稀疏颜色表达式按原定义回写且拒绝缺失导出()
    {
        await using Fixture f = await Fixture.Create();
        var package = MixedEffectPackageFixture.MaterialContents();
        var project = Project.Create("片尾") with { Effects = new([package], []) };
        NodeHttpHarness http = new(f, (await f.OpenNoAudioProject(project)).ProjectSessionId);
        var draft = Edit("node/credits", null);
        var row = draft.TextBlock.Rows[0];
        var material = new PackageStyleMaterialDto(package.PackageId, package.Revision, "ink", "{}");
        var expression = new StyleUnsungGlowColorExpressionChangeDto("performer.color ?? #fff");
        var color = new StyleUnsungGlowColorChangeDto(new(10, 20, 30, 255));
        var block = draft.TextBlock with
        {
            Style = [expression, color],
            Rows = [row with { Spans = [row.Spans[0], row.Spans[1] with { Style = [new StyleUnsungFillChangeDto(material)] }] }],
        };
        SetTextBlocksCommandDto Command(SceneTextBlockDto value) => new([new("title", "歌名", "试唱")], [draft with { TextBlock = value }]);
        var invalid = new StyleUnsungGlowColorExpressionChangeDto("lighten(#112233, 1 / performer.count)");
        await http.Reject(Command(block with { Rows = [row with { Spans = [row.Spans[0] with { Style = [invalid] }] }] }),
            HttpStatusCode.UnprocessableEntity, BackendErrorCode.CommandRejected, "InvalidValue");
        await http.Reject(Command(block with { Style = [new StyleUnsungFillChangeDto(material with { ExportId = "missing" })] }),
            HttpStatusCode.UnprocessableEntity, BackendErrorCode.CommandRejected, "PresentationInvalid");
        await http.Send(Command(block));
        var read = (await http.Read()).Nodes.Single(n => n.Id == draft.Id).TextBlock!;
        Assert.Contains(expression, read.Style);
        Assert.Contains(color, read.Style);
        Assert.Equal(new StyleUnsungFillChangeDto(material), Assert.Single(read.Rows[0].Spans[1].Style));
        Assert.False((await http.Send(Command(read))).Changed);
    }

    [Fact]
    public async Task 堆叠与独立字幕通过真实HTTP原子新增更新撤销并拒绝悬空引用()
    {
        await using Fixture f = await Fixture.Create();
        var session = await f.OpenNoAudioProject();
        string path = $"/api/v1/project-sessions/{session.ProjectSessionId}";
        string revision = "0";
        async Task<ProjectCommandResponse?> Send(ProjectCommandDto command, HttpStatusCode status = HttpStatusCode.OK)
        {
            var metadata = f.Metadata();
            using var response = await f.Http.PostAsJsonAsync(path + "/commands", new ProjectCommandRequest(revision, command,
                metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc), Json);
            Assert.True(response.StatusCode == status, await response.Content.ReadAsStringAsync());
            if (status != HttpStatusCode.OK) return null;
            var result = (await response.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!;
            revision = result.ProjectRevision;
            return result;
        }
        async Task<ProjectOrchestrationResponse> Read() =>
            (await f.Http.GetFromJsonAsync<ProjectOrchestrationResponse>(path + "/orchestration?expectedRevision=" + revision, Json))!;

        var original = await Read();
        string group = (await Send(new CreateOrchestrationNodeCommandDto("stack", null, "署名", null)))!.StructureResult!.CreatedNodeIds![0];
        var horizontal = Layout with { Direction = "Horizontal" };
        await Send(new SetStackCommandDto(group, horizontal));
        Assert.Equal(horizontal, (await Read()).Nodes.Single(node => node.Id == group).Layout!.Stack);
        var edit = new SetTextBlocksCommandDto([new("title", "歌名", "试唱")], [Edit("node/intro", group), Edit("node/corner", null)]);
        var changed = await Send(edit);
        Assert.True(changed!.Changed);
        Assert.Equal("setTextBlocks", changed.PropertiesResult!.Operation);
        var model = await Read();
        Assert.Equal(original.Programs.Length, model.Programs.Length);
        var intro = model.Nodes.Single(node => node.Id == "node/intro");
        Assert.Equal(group, intro.ParentId);
        Assert.Equal(new TextBlockRangeDto("500000", "2000000", null), intro.TextBlockRange);
        Assert.Equal(JsonSerializer.Serialize(edit.Blocks[0].TextBlock, Json), JsonSerializer.Serialize(intro.TextBlock, Json));
        Assert.False((await Send(edit))!.Changed);

        await Send(new ProjectCommandDto("history.undo"));
        var undone = await Read();
        Assert.Empty(undone.SongFields);
        Assert.DoesNotContain(undone.Nodes, n => n.TextBlock is not null);
        await Send(new ProjectCommandDto("history.redo"));
        await Send(new SetTextBlocksCommandDto([], []), HttpStatusCode.UnprocessableEntity);
        await Send(edit with { Blocks = [edit.Blocks[0], edit.Blocks[0]] }, HttpStatusCode.BadRequest);
        await Send(edit with { Blocks = [Edit("node/invalid", "node/intro")] }, HttpStatusCode.UnprocessableEntity);
        await Send(new SetStackCommandDto("node/intro", Layout), HttpStatusCode.UnprocessableEntity);
        await Send(new SetStackCommandDto(original.Programs[0].DefaultContainerId, Layout), HttpStatusCode.UnprocessableEntity);
        Assert.Equal("试唱", Assert.Single((await Read()).SongFields).Value);
        await Send(new SetTextBlocksCommandDto([new("title", "歌曲", "新名")], []));
        var renamed = await Read();
        Assert.Equal("新名", Assert.Single(renamed.SongFields).Value);
        Assert.Equal(2, renamed.Nodes.Count(node => node.TextBlock is not null));
        await Send(new SetStackCommandDto(group, null));
        Assert.Null((await Read()).Nodes.Single(node => node.Id == group).Layout);
    }

    [Fact]
    public async Task 首句在零点的基准仍能应用正偏移且实际区间保留警告()
    {
        await using Fixture f = await Fixture.Create();
        var project = Project.Create("零点起唱", new() { OutputDurationUs = 5_000_000 },
            LyricsDocument.Create([LyricLine.Create("first", "起唱", new(0, 2_000_000), TimingStatus.Edited)]));
        var session = await f.OpenNoAudioProject(project);
        string path = $"/api/v1/project-sessions/{session.ProjectSessionId}";
        var edit = Edit("node/intro", null);
        var timing = new TextBlockTimingDto("BeforeFirstVisible", "0", "0", "0", "0");
        var command = new SetTextBlocksCommandDto([new("title", "歌名", "试唱")], [
            edit with { TextBlock = edit.TextBlock with { Timing = timing } },
            edit with { Id = "node/shifted", TextBlock = edit.TextBlock with { Timing = timing with { EndOffsetUs = "200000" } } },
        ]);
        var metadata = f.Metadata();
        using var response = await f.Http.PostAsJsonAsync(path + "/commands", new ProjectCommandRequest("0", command,
            metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc), Json);
        Assert.True(response.StatusCode == HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        var model = (await f.Http.GetFromJsonAsync<ProjectOrchestrationResponse>(path + "/orchestration?expectedRevision=1", Json))!;
        Assert.Equal(new TextBlockRangeDto("0", "0", null), model.TextBlockTimingDefaults.BeforeFirstVisible);
        Assert.NotNull(model.Nodes.Single(n => n.Id == "node/intro").TextBlockRange!.Warning);
        Assert.Equal(new TextBlockRangeDto("0", "200000", null), model.Nodes.Single(n => n.Id == "node/shifted").TextBlockRange);
    }

    [Theory]
    [InlineData("""{"type":"orchestration.setStack","containerId":"g"}""")]
    [InlineData("""{"type":"orchestration.setStack","containerId":"g","stack":null,"stack":null}""")]
    [InlineData("""{"type":"orchestration.setTextBlocks","songFields":[],"blocks":[],"extra":1}""")]
    [InlineData("""{"type":"orchestration.setTextBlocks","songFields":[{"id":"a","name":"a","value":"v","value":"v"}],"blocks":[]}""")]
    public void 拒绝缺失重复或未知字段(string json) =>
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<ProjectCommandDto>(json, Json));
}
