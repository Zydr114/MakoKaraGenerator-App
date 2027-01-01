using System.Net.Http.Json;
using System.Net;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    private static ValueTask<CallToolResult> Invoke(McpClient agent, string name, object payload) =>
        agent.CallToolAsync(name, JsonSerializer.Deserialize<Dictionary<string, object?>>(JsonSerializer.Serialize(payload, Json)));

    private static void ToolError(CallToolResult result, string code)
    {
        Assert.True(result.IsError, "Expected " + code + ", got " + result.StructuredContent);
        Assert.Equal(code, result.StructuredContent!.Value.GetProperty("code").GetString());
    }

    [Fact]
    public async Task RoundCheckpointAndEditRetriesAreStableAndOneGuiUndoRevertsTheBatch()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, true));
        string bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
        string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        var lyrics = await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>(path + "/lyrics/window?branchId=primary&expectedRevision=0", Json);
        var lineId = Assert.Single(lyrics!.Lines).Id;
        var start = new { bindingId, expectedRevision = "0", operationId = "before" };
        var round = Data(await Invoke(agent, "mako_round_begin", start));
        Assert.StartsWith("recovery-mcp-", round.GetProperty("checkpointId").GetString(), StringComparison.Ordinal);
        string roundId = round.GetProperty("roundId").GetString()!;
        Assert.Equal(roundId, Data(await Invoke(agent, "mako_round_begin", start)).GetProperty("roundId").GetString());
        Assert.Equal(1, Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).CheckpointCount);

        var transform = new ProjectLineLocalTransformDto(0, -.04, 0, 1);
        var change = new
        {
            bindingId, roundId, operationId = "edit-1", expectedRevision = "0",
            edits = new object[]
            {
                new { type = "orchestration.setLineLocalTransform", branchId = "primary", lineId, transform },
                new { type = "project.rename", name = "with transform" },
            },
        };
        var receipt = Data(await Invoke(agent, "mako_edit", change));
        Assert.Equal("1", receipt.GetProperty("projectRevision").GetString());
        Assert.Equal("1", Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).LastEditRevision);
        Assert.Equal(2, receipt.GetProperty("editResults").GetArrayLength());
        Assert.Equal("1", Data(await Invoke(agent, "mako_edit", change)).GetProperty("projectRevision").GetString());
        ToolError(await Invoke(agent, "mako_edit", change with { edits = [new { type = "project.rename", name = "other" }] }), "requestIdReuse");

        string read = path + "/orchestration/line-local-transform?branchId=primary&lineId=" + Uri.EscapeDataString(lineId) + "&expectedRevision=";
        Assert.Equal(transform, (await f.Http.GetFromJsonAsync<ProjectLineLocalTransformResponse>(read + "1", Json))!.Transform);
        using var undo = await f.Http.PostAsJsonAsync(path + "/commands", new
        {
            expectedRevision = "1", requestId = "user-undo", hostInstanceId = "host", validUntilUtc = f.Metadata().ValidUntilUtc,
            command = new { type = "history.undo" },
        });
        undo.EnsureSuccessStatusCode();
        Assert.Null((await f.Http.GetFromJsonAsync<ProjectLineLocalTransformResponse>(read + "2", Json))!.Transform);
        var status = Data(await Invoke(agent, "mako_status", new { bindingId })).GetProperty("project");
        Assert.Equal("preview", status.GetProperty("name").GetString());
        Assert.False(status.GetProperty("canUndo").GetBoolean());
        ToolError(await Invoke(agent, "mako_edit", change with { operationId = "stale", expectedRevision = "1" }), "revisionConflict");
        ToolError(await Invoke(agent, "mako_edit", change with { operationId = "skip-ahead", expectedRevision = "2" }), "revisionConflict");

        var end = new { bindingId, roundId, operationId = "end" };
        Assert.True(Data(await Invoke(agent, "mako_round_end", end)).GetProperty("ended").GetBoolean());
        Assert.True(Data(await Invoke(agent, "mako_round_end", end)).GetProperty("ended").GetBoolean());
        var next = Data(await Invoke(agent, "mako_round_begin", start with { operationId = "next", expectedRevision = "2" }));
        Assert.NotEqual(roundId, next.GetProperty("roundId").GetString());
        ToolError(await Invoke(agent, "mako_edit", change), "sessionConflict");
    }

    [Fact]
    public async Task PausingKeepsReadsAndBindingAndOldPauseRetryCannotOverrideResume()
    {
        await using var f = await Fixture.Create();
        var writer = await Issue(f, true);
        var reader = await Issue(f);
        await using var agent = await Connect(writer);
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var begin = new { bindingId, operationId = "a", expectedRevision = "0" };
        var pause = new McpPauseRequest(true, f.Metadata());
        var path = GrantsPath + "/" + writer.Grant.GrantId + "/pause";
        using var stopped = await f.Http.PostAsJsonAsync(path, pause);
        stopped.EnsureSuccessStatusCode();
        var status = Data(await Invoke(agent, "mako_status", new { bindingId }));
        Assert.True(status.GetProperty("paused").GetBoolean());
        ToolError(await Invoke(agent, "mako_round_begin", begin), "readOnlySession");
        using var readOnly = await f.Http.PostAsJsonAsync(GrantsPath + "/" + reader.Grant.GrantId + "/pause",
            new McpPauseRequest(true, f.Metadata()));
        Assert.Equal(HttpStatusCode.Forbidden, readOnly.StatusCode);
        using var resumed = await f.Http.PostAsJsonAsync(path, new McpPauseRequest(false, f.Metadata()));
        resumed.EnsureSuccessStatusCode();
        using var retry = await f.Http.PostAsJsonAsync(path, pause);
        retry.EnsureSuccessStatusCode();
        Assert.False(Data(await Invoke(agent, "mako_status", new { bindingId })).GetProperty("paused").GetBoolean());
        Data(await Invoke(agent, "mako_round_begin", begin));
    }

    [Fact]
    public async Task RequiresEditableGrantAndFreshCheckpointAndRejectsInvalidBatchAtomically()
    {
        await using var f = await Fixture.Create();
        await using var reader = await Connect(await Issue(f));
        var readId = Data(await reader.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        ToolError(await Invoke(reader, "mako_round_begin", new { bindingId = readId, operationId = "a", expectedRevision = "0" }), "readOnlySession");

        await using var agent = await Connect(await Issue(f, true));
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var edit = new { bindingId, operationId = "b", expectedRevision = "0", roundId = "missing", edits = new object[] { new { type = "project.rename", name = "bad" } } };
        ToolError(await Invoke(agent, "mako_edit", edit), "sessionConflict");
        var begin = new { bindingId, operationId = "a", expectedRevision = "1" };
        ToolError(await Invoke(agent, "mako_round_begin", begin), "revisionConflict");
        var round = Data(await Invoke(agent, "mako_round_begin", begin with { expectedRevision = "0", operationId = "c" }));
        var active = edit with { roundId = round.GetProperty("roundId").GetString()!, operationId = "d" };
        ToolError(await Invoke(agent, "mako_edit", active with { edits = [new { type = "history.undo" }] }), "commandNotSupported");
        ToolError(await Invoke(agent, "mako_edit", active with { edits = [new { type = "project.rename", name = "X", unknown = 1 }] }), "invalidRequest");
        var invalid = await Invoke(agent, "mako_edit", active with
        {
            edits = [edit.edits[0], new { type = "lyrics.setLineText", target = new { branchId = "primary", lineId = "absent" }, text = "?" }],
        });
        Assert.True(invalid.IsError);
        var status = Data(await Invoke(agent, "mako_status", new { bindingId }));
        Assert.Equal("0", status.GetProperty("project").GetProperty("projectRevision").GetString());
        Assert.Equal("preview", status.GetProperty("project").GetProperty("name").GetString());
        Assert.Equal(1, status.GetProperty("checkpointCount").GetInt32());
    }
}
