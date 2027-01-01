using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task LyricsImportPlanUsesTheUploadedSourceAndStrictOptionsWithoutEditing()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var input = new { bindingId, roundId, expectedRevision = "0", operationId = "send", kind = "lyrics", fileName = "demo.lrc",
            base64 = Convert.ToBase64String("[00:01.00]编辑器测试\n[00:02.00]abc\n"u8) };
        var asset = Data(await Invoke(agent, "mako_asset_import", input));
        var assetId = asset.GetProperty("assetId").GetString()!;
        var plan = Data(await Invoke(agent, "mako_lyrics_import_plan", new
        {
            bindingId, assetId, options = new { encodingName = "utf-8", splitRule = "mixed", estimateSplitTimes = true },
        }));
        Assert.Equal(assetId, plan.GetProperty("assetId").GetString());
        Assert.Equal(2, plan.GetProperty("previewLines").GetArrayLength());
        Assert.Equal("编辑器测试", plan.GetProperty("previewLines")[0].GetProperty("text").GetString());
        Assert.True(plan.GetProperty("report").GetProperty("tokenCount").GetInt32() > 2);
        Assert.False(plan.TryGetProperty("planId", out _));
        ToolError(await Invoke(agent, "mako_lyrics_import_plan", new { bindingId, assetId, options = new { unexpected = 1 } }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_lyrics_import_plan", new { bindingId, assetId, options = new { splitRule = 1 } }), "invalidRequest");
        var image = Data(await Invoke(agent, "mako_asset_import", input with { kind = "image", fileName = "demo.png", operationId = "image" }));
        ToolError(await Invoke(agent, "mako_lyrics_import_plan", new { bindingId, assetId = image.GetProperty("assetId") }), "resourceUnauthorized");
        var status = Data(await Invoke(agent, "mako_status", new { bindingId }));
        Assert.Equal("0", status.GetProperty("project").GetProperty("projectRevision").GetString());
        Assert.False(status.GetProperty("project").GetProperty("canUndo").GetBoolean());
    }

    [Fact]
    public async Task LyricsExportsRequireOwnPlanExplicitLossAcceptanceAndRetainExactBytes()
    {
        await using var f = await Fixture.Create(exportFixture: true);
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var request = new { bindingId, roundId, expectedRevision = "0", operationId = "plan",
            action = "plan", format = "lrc.plain", branchId = "primary", options = new { title = "demo", newLine = "\r\n" } };
        ToolError(await Invoke(agent, "mako_lyrics_export", request with { expectedRevision = "1", operationId = "stale" }), "revisionConflict");
        var plan = Data(await Invoke(agent, "mako_lyrics_export", request));
        Assert.True(plan.GetProperty("requiresLossAcceptance").GetBoolean());
        var planId = plan.GetProperty("planId").GetString()!;
        Assert.Equal(planId, Data(await Invoke(agent, "mako_lyrics_export", request)).GetProperty("planId").GetString());
        ToolError(await Invoke(agent, "mako_lyrics_export", request with { format = "lrc.enhanced" }), "requestIdReuse");
        var gui = await f.Projects.PlanLyricsExportAsync(f.Client.ClientId, f.Project.ProjectSessionId,
            new("0", "primary", "lrc.plain", new(), f.Metadata()));
        var send = new { bindingId, roundId, expectedRevision = "0", action = "export", planId, operationId = "export", acceptLosses = true };
        ToolError(await Invoke(agent, "mako_lyrics_export", send with { planId = gui.Response!.PlanId, operationId = "foreign" }), "resourceUnauthorized");
        ToolError(await Invoke(agent, "mako_lyrics_export", send with { acceptLosses = false, operationId = "refuse" }), "commandRejected");
        ToolError(await Invoke(agent, "mako_lyrics_export", new { bindingId, roundId, expectedRevision = "0", action = "export", planId, operationId = "omit" }), "invalidRequest");
        var exported = Data(await Invoke(agent, "mako_lyrics_export", send));
        var exportId = exported.GetProperty("exportId").GetString()!;
        Assert.False(exported.TryGetProperty("contentUrl", out _));
        Assert.Equal(exportId, Data(await Invoke(agent, "mako_lyrics_export", send)).GetProperty("exportId").GetString());
        var bytes = Data(await Invoke(agent, "mako_lyrics_export_read", new { bindingId, exportId }));
        Assert.True(bytes.GetProperty("final").GetBoolean());
        var raw = bytes.GetProperty("base64").GetBytesFromBase64();
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(raw)), exported.GetProperty("sha256").GetString());
        Assert.Contains("hello", Encoding.UTF8.GetString(raw), StringComparison.Ordinal);
        var suffix = Data(await Invoke(agent, "mako_lyrics_export_read", new { bindingId, exportId, offset = 2 }));
        Assert.Equal(raw[2..], suffix.GetProperty("base64").GetBytesFromBase64());
        await using var reader = await Connect(await Issue(f));
        var other = Data(await reader.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        ToolError(await Invoke(reader, "mako_lyrics_export_read", new { bindingId = other, exportId }), "resourceUnauthorized");
    }

    [Fact]
    public async Task LyricsDocumentDeliveryOutsideRoundRequiresCurrentApprovedRevisionAndActiveWriteGrant()
    {
        await using var f = await Fixture.Create(exportFixture: true);
        var writer = await Issue(f, true);
        await using var agent = await Connect(writer);
        var (bindingId, roundId) = await StartPackageRound(agent);
        var request = new { bindingId, expectedRevision = "0", operationId = "plan", action = "plan",
            scope = "document", format = "ttml.project" };
        ToolError(await Invoke(agent, "mako_lyrics_export", request with { operationId = "active" }), "sessionConflict");
        Data(await Invoke(agent, "mako_round_publish", new { bindingId, roundId, operationId = "publish", expectedRevision = "0" }));
        ToolError(await Invoke(agent, "mako_lyrics_export", request with { operationId = "pending" }), "sessionConflict");
        var path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}/collaboration";
        var pending = Assert.Single((await f.Http.GetFromJsonAsync<CollaborationResponse>(path, Json))!.Rounds);
        using var approved = await f.Http.PostAsJsonAsync(path, new ReviewChangeRequest(roundId, pending.ReviewRevision, "approve", f.Metadata()));
        approved.EnsureSuccessStatusCode();
        ToolError(await Invoke(agent, "mako_lyrics_export", request with { operationId = "stale", expectedRevision = "1" }), "sessionConflict");
        var plan = Data(await Invoke(agent, "mako_lyrics_export", request));
        Assert.Equal("document", plan.GetProperty("scope").GetString());
        var send = new { bindingId, expectedRevision = "0", action = "export", planId = plan.GetProperty("planId").GetString(),
            operationId = "send", acceptLosses = true };
        var pausePath = GrantsPath + "/" + writer.Grant.GrantId + "/pause";
        using var paused = await f.Http.PostAsJsonAsync(pausePath, new McpPauseRequest(true, f.Metadata()));
        paused.EnsureSuccessStatusCode();
        ToolError(await Invoke(agent, "mako_lyrics_export", send), "readOnlySession");
        using var resumed = await f.Http.PostAsJsonAsync(pausePath, new McpPauseRequest(false, f.Metadata()));
        resumed.EnsureSuccessStatusCode();
        var exported = Data(await Invoke(agent, "mako_lyrics_export", send));
        Assert.Equal("ttml.project", exported.GetProperty("format").GetString());
    }
}
