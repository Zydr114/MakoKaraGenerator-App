using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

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
