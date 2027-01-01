using System.Net.Http.Json;
using System.Text.Json;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task StandaloneCommandsAreDiscoverableAndCannotBeNestedOrRunReadOnly()
    {
        await using var f = await Fixture.Create();
        await using var reader = await Connect(await Issue(f));
        var readId = Data(await reader.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        ToolError(await Invoke(reader, "mako_command", new { bindingId = readId, roundId = "other", expectedRevision = "0",
            operationId = "undo", command = new { type = "history.undo" } }), "readOnlySession");
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var list = Data(await Invoke(agent, "mako_describe", new { bindingId }));
        var standalone = list.GetProperty("standaloneCommandTypes").EnumerateArray().Select(value => value.GetString()!).ToArray();
        Assert.Equal(["audio.analysis.apply", "audio.clear", "audio.replaceAsset", "composition.setBackgroundAsset",
            "history.redo", "history.undo", "lyrics.importAsset"], standalone);
        foreach (string commandType in standalone)
        {
            var detail = Data(await Invoke(agent, "mako_describe", new { bindingId, commandType }));
            Assert.Equal("mako_command", detail.GetProperty("tool").GetString());
            var fields = detail.GetProperty("schema").GetProperty("properties");
            Assert.Equal(commandType, fields.GetProperty("type").GetProperty("const").GetString());
            if (commandType == "lyrics.importAsset")
                Assert.True(detail.GetProperty("components").GetProperty("schemas").TryGetProperty("ImportLyricsDestinationInput", out _));
        }
        Assert.Equal("mako_edit", Data(await Invoke(agent, "mako_describe", new { bindingId, commandType = "project.rename" }))
            .GetProperty("tool").GetString());
        var args = new { bindingId, roundId, expectedRevision = "0", operationId = "nested",
            command = (object)new { type = "project.applyEdits", edits = new[] { new { type = "history.undo" } } } };
        ToolError(await Invoke(agent, "mako_command", args), "commandNotSupported");
        ToolError(await Invoke(agent, "mako_command", args with { command = new { type = "project.rename", name = "no" } }), "commandNotSupported");
        ToolError(await Invoke(agent, "mako_command", args with { command = new { type = "audio.clear", assetId = "extra" } }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_command", args with { command = new { type = "history.undo", unknown = 1 } }), "invalidRequest");
    }

    [Fact]
    public async Task UndoAndRedoStayWithinContiguousRoundHistoryAcrossNoOpsRetriesAndHumanEdits()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        async Task<JsonElement> Rename(string operationId, string expectedRevision, string name) =>
            Data(await Invoke(agent, "mako_edit", new { bindingId, roundId, operationId, expectedRevision,
                edits = new[] { new { type = "project.rename", name } } }));
        ValueTask<CallToolResult> Move(string operationId, string expectedRevision, string type) =>
            Invoke(agent, "mako_command", new { bindingId, roundId, operationId, expectedRevision, command = new { type } });
        async Task Position(string name, int undo, int redo)
        {
            var status = Data(await Invoke(agent, "mako_status", new { bindingId }));
            Assert.Equal(name, status.GetProperty("project").GetProperty("name").GetString());
            var round = status.GetProperty("round");
            Assert.Equal(undo, round.GetProperty("undoSteps").GetInt32());
            Assert.Equal(redo, round.GetProperty("redoSteps").GetInt32());
        }
        const string back = "history.undo", forward = "history.redo";
        ToolError(await Move("early", "0", back), "commandRejected");
        await Rename("first", "0", "one");
        await Rename("second", "1", "two");
        ToolError(await Move("early", "0", back), "commandRejected");
        ToolError(await Move("early", "2", back), "requestIdReuse");
        var undoReceipt = Data(await Move("undo", "2", back));
        await Position("one", 1, 1);
        Assert.False((await Rename("noop", "3", "one")).GetProperty("changed").GetBoolean());
        Data(await Move("redo", "3", forward));
        Assert.Equal(undoReceipt.GetRawText(), Data(await Move("undo", "2", back)).GetRawText());
        await Position("two", 2, 0);
        Data(await Move("undo-again", "4", back));
        Data(await Move("undo-first", "5", back));
        await Position("preview", 0, 2);
        ToolError(await Move("limit", "6", back), "commandRejected");
        await Rename("fork", "6", "fork");
        ToolError(await Move("fork-redo", "7", forward), "commandRejected");
        await Position("fork", 1, 0);

        using var gui = await f.Http.PostAsJsonAsync($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/commands",
            new { expectedRevision = "7", requestId = "human", hostInstanceId = "host", validUntilUtc = f.Metadata().ValidUntilUtc,
                command = new { type = "project.rename", name = "human" } });
        gui.EnsureSuccessStatusCode();
        ToolError(await Move("stale", "7", back), "revisionConflict");
        ToolError(await Move("skip", "8", back), "revisionConflict");
        Data(await Invoke(agent, "mako_round_end", new { bindingId, roundId, operationId = "end" }));
        var next = Data(await Invoke(agent, "mako_round_begin", new { bindingId, expectedRevision = "8", operationId = "next" }));
        roundId = next.GetProperty("roundId").GetString()!;
        await Rename("fresh", "8", "fresh");
        Data(await Move("undo-fresh", "9", back));
        ToolError(await Move("undo-human", "10", back), "commandRejected");
        await Position("human", 0, 1);
        Data(await Invoke(agent, "mako_round_end", new { bindingId, roundId, operationId = "second-end" }));
        var third = Data(await Invoke(agent, "mako_round_begin", new { bindingId, expectedRevision = "10", operationId = "third" }));
        roundId = third.GetProperty("roundId").GetString()!;
        ToolError(await Move("redo-previous-round", "10", forward), "commandRejected");
        await Position("human", 0, 0);
    }

    [Fact]
    public async Task AssetCommandsUseOnlyThisGrantsUploadsOfTheCorrectPurposeAndPublishRealChanges()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        async Task<string> Upload(string kind, string fileName, byte[] bytes) =>
            Data(await Invoke(agent, "mako_asset_import", new { bindingId, roundId, expectedRevision = "0", operationId = "upload-" + kind,
                kind, fileName, base64 = Convert.ToBase64String(bytes) })).GetProperty("assetId").GetString()!;
        ValueTask<CallToolResult> Run(string operationId, string expectedRevision, object command) =>
            Invoke(agent, "mako_command", new { bindingId, roundId, expectedRevision, operationId, command });
        var lyrics = await Upload("lyrics", "new.lrc", "[00:00.00]updated\n"u8.ToArray());
        var audio = await Upload("audio", "new.wav", AnalysisWave());
        var image = await Upload("image", "back.png", Convert.FromBase64String(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="));
        ToolError(await Run("foreign", "0", new { type = "audio.replaceAsset", assetId = f.Project.AudioAssetId }), "resourceUnauthorized");
        ToolError(await Run("mismatch", "0", new { type = "audio.replaceAsset", assetId = lyrics }), "resourceUnauthorized");
        ToolError(await Run("other", "0", new { type = "composition.setBackgroundAsset", assetId = image, kind = "video" }), "resourceUnauthorized");
        ToolError(await Run("wrong-job", "0", new { type = "audio.analysis.apply", analysisJobId = "other" }), "resourceUnauthorized");
        var import = new { type = "lyrics.importAsset", assetId = lyrics, destination = new { kind = "existing", branchId = "primary" } };
        ToolError(await Run("wrong-lyrics", "0", import with { assetId = audio }), "resourceUnauthorized");
        var receipt = Data(await Run("lyrics", "0", import));
        Assert.Equal(1, receipt.GetProperty("importResult").GetProperty("lineCount").GetInt32());
        var lines = Data(await Invoke(agent, "mako_project_read", new { bindingId, expectedRevision = "1", view = "lyrics", branchId = "primary" }));
        Assert.Equal("updated", lines.GetProperty("lines")[0].GetProperty("text").GetString());
        Data(await Run("background", "1", new { type = "composition.setBackgroundAsset", assetId = image, kind = "image" }));
        Data(await Run("clear", "2", new { type = "audio.clear" }));
        Assert.Empty(f.Project.AudioAssetId);
        Data(await Run("replace", "3", new { type = "audio.replaceAsset", assetId = audio }));
        Assert.Equal(audio, f.Project.AudioAssetId);
        Assert.Equal(receipt.GetRawText(), Data(await Run("lyrics", "0", import)).GetRawText());
        Data(await Run("undo", "4", new { type = "history.undo" }));
        Assert.Empty(f.Project.AudioAssetId);
        Data(await Run("redo", "5", new { type = "history.redo" }));
        Assert.Equal(audio, f.Project.AudioAssetId);
    }
}
