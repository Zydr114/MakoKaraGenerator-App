using System.Net;
using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Theory]
    [InlineData("new")]
    [InlineData("open")]
    [InlineData("recover")]
    [InlineData("recent")]
    [InlineData("close")]
    public async Task UserRequestOnlyPausesAfterExplicitGuiAcceptanceAndDoesNotSwitchTheProject(string action)
    {
        await using var f = await Fixture.Create();
        var issued = await Issue(f, true);
        await using var agent = await Connect(issued);
        var bindingId = Field(Data(await agent.CallToolAsync("mako_attach")), "bindingId");
        var path = GrantsPath + "/" + issued.Grant.GrantId + "/respond";
        var ask = new { bindingId, action, operationId = "ask", expectedRevision = "0" };
        const string tool = "mako_request_user";
        ToolError(await Invoke(agent, tool, ask with { operationId = "bypass", action = "delete" }), "invalidRequest");
        ToolError(await Invoke(agent, tool, ask with { operationId = "share", action = "shareDraft" }), "resourceUnauthorized");
        ToolError(await Invoke(agent, tool, ask with { operationId = "stale", expectedRevision = "1" }), "revisionConflict");
        var first = Data(await Invoke(agent, tool, ask));
        string id = Field(first, "requestId");
        Assert.Equal(first.GetRawText(), Data(await Invoke(agent, tool, ask)).GetRawText());
        ToolError(await Invoke(agent, tool, ask with { operationId = "concurrent" }), "sessionConflict");
        var before = Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants);
        Assert.Equal(new McpUserRequestDto(id, action, "0"), before.PendingRequest);
        Assert.False(before.Paused);
        using var wrong = await f.Http.PostAsJsonAsync(path, new McpUserResponseRequest("another", true, f.Metadata()));
        Assert.Equal(HttpStatusCode.Conflict, wrong.StatusCode);
        using var injected = await f.Http.PostAsJsonAsync(path, new { pendingRequestId = id, accept = true, metadata = f.Metadata(), action = "close" });
        Assert.Equal(HttpStatusCode.BadRequest, injected.StatusCode);
        using var extra = await f.Http.PostAsJsonAsync(path, new McpUserResponseRequest(id, true, f.Metadata(), "draft", "revision"));
        Assert.Equal(HttpStatusCode.BadRequest, extra.StatusCode);
        var decision = new McpUserResponseRequest(id, true, f.Metadata());
        using var answer = await f.Http.PostAsJsonAsync(path, decision);
        answer.EnsureSuccessStatusCode();
        var after = Assert.Single((await answer.Content.ReadFromJsonAsync<McpStatusResponse>())!.Grants);
        Assert.Null(after.PendingRequest);
        Assert.True(after.Paused);
        using var replay = await f.Http.PostAsJsonAsync(path, decision);
        replay.EnsureSuccessStatusCode();
        using var stale = await f.Http.PostAsJsonAsync(path, decision with { Metadata = f.Metadata() });
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        var current = Data(await Invoke(agent, "mako_status", new { bindingId }));
        Assert.Equal("0", Field(current.GetProperty("project"), "projectRevision"));
        Assert.Equal(id, Field(current.GetProperty("lastUserResponse"), "requestId"));
        Assert.True(current.GetProperty("lastUserResponse").GetProperty("accepted").GetBoolean());
        ToolError(await Invoke(agent, tool, ask with { operationId = "paused" }), "readOnlySession");
    }

    [Fact]
    public async Task UserRequestForAnOldProjectRevisionCanOnlyBeDeclined()
    {
        await using var f = await Fixture.Create();
        var issued = await Issue(f, true);
        await using var agent = await Connect(issued);
        var bindingId = Field(Data(await agent.CallToolAsync("mako_attach")), "bindingId");
        var path = GrantsPath + "/" + issued.Grant.GrantId + "/respond";
        var ask = new { bindingId, action = "open", operationId = "ask", expectedRevision = "0" };
        var id = Field(Data(await Invoke(agent, "mako_request_user", ask)), "requestId");
        using var edit = await f.Http.PostAsJsonAsync($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/commands",
            new { expectedRevision = "0", requestId = "human", hostInstanceId = "host", validUntilUtc = f.Metadata().ValidUntilUtc,
                command = new { type = "project.rename", name = "current" } });
        edit.EnsureSuccessStatusCode();
        using var accept = await f.Http.PostAsJsonAsync(path, new McpUserResponseRequest(id, true, f.Metadata()));
        Assert.Equal(HttpStatusCode.Conflict, accept.StatusCode);
        using var cancel = await f.Http.PostAsJsonAsync(path, new McpUserResponseRequest(id, false, f.Metadata()));
        cancel.EnsureSuccessStatusCode();
        Assert.Equal(id, Field(Data(await Invoke(agent, "mako_request_user", ask)), "requestId"));
        var current = Data(await Invoke(agent, "mako_status", new { bindingId }));
        Assert.False(current.GetProperty("paused").GetBoolean());
        Assert.False(current.TryGetProperty("pendingRequest", out var value) && value.ValueKind != System.Text.Json.JsonValueKind.Null);
        Assert.False(current.GetProperty("lastUserResponse").GetProperty("accepted").GetBoolean());
    }

    [Fact]
    public async Task UserSharesOneSpecificOwnedDraftAfterCheckingItsRevision()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var first = await Issue(f, true, true);
        await using var author = await Connect(first);
        var (authorBinding, roundId) = await StartPackageRound(author);
        var scaffold = new { bindingId = authorBinding, roundId, action = "scaffold", operationId = "new",
            expectedRevision = "0", template = "graph", name = "Example" };
        var draft = Data(await Invoke(author, "mako_draft_write", scaffold));
        string draftId = Field(draft, "draftId"), revision = Field(draft, "draftRevision");
        Data(await Invoke(author, "mako_detach", new { bindingId = authorBinding }));
        var issued = await Issue(f, true, true);
        await using var agent = await Connect(issued);
        var bindingId = Field(Data(await agent.CallToolAsync("mako_attach")), "bindingId");
        var ask = new { bindingId, action = "shareDraft", expectedRevision = "0", operationId = "share" };
        string request = Field(Data(await Invoke(agent, "mako_request_user", ask)), "requestId");
        var path = GrantsPath + "/" + issued.Grant.GrantId + "/respond";
        using var missing = await f.Http.PostAsJsonAsync(path, new McpUserResponseRequest(request, true, f.Metadata()));
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        using var stale = await f.Http.PostAsJsonAsync(path, new McpUserResponseRequest(request, true, f.Metadata(), draftId, "stale"));
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        ToolError(await Invoke(agent, "mako_draft_read", new { bindingId, draftId }), "resourceUnauthorized");
        using var shared = await f.Http.PostAsJsonAsync(path, new McpUserResponseRequest(request, true, f.Metadata(), draftId, revision));
        shared.EnsureSuccessStatusCode();
        var status = Data(await Invoke(agent, "mako_status", new { bindingId }));
        Assert.False(status.GetProperty("paused").GetBoolean());
        Assert.Equal(draftId, Field(status.GetProperty("lastUserResponse"), "draftId"));
        Assert.Equal(revision, Field(Data(await Invoke(agent, "mako_draft_read", new { bindingId, draftId })), "draftRevision"));
    }
}
