namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task DraftRemovalRequiresExactRevisionAndRestoresOriginalHistory()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(null);
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var draft = Data(await Invoke(agent, "mako_draft_write", new { bindingId, roundId, expectedRevision = "0",
            operationId = "new", name = "Archive", action = "scaffold", template = "graph" }));
        var draftId = Field(draft, "draftId");
        var read = new { bindingId, draftId, expectedDraftRevision = Field(draft, "draftRevision"), view = "files",
            sourceRevision = Field(draft, "sourceRevision") };
        var original = Data(await Invoke(agent, "mako_draft_read", read));
        var shader = original.GetProperty("files").EnumerateArray().Single(item => Field(item, "role") == "shader");
        var updated = Data(await Invoke(agent, "mako_draft_write", new
        {
            bindingId, roundId, draftId, expectedRevision = "0", operationId = "update", action = "update",
            read.expectedDraftRevision, read.sourceRevision, files = new[] { new { path = Field(shader, "path"), text = Field(shader, "text") + "\n" } },
        }));
        var remove = new { bindingId, roundId, expectedRevision = "0", operationId = "remove", draftId, restore = false,
            expectedDraftRevision = Field(updated, "draftRevision") };
        const string tool = "mako_draft_delete";
        ToolError(await Invoke(agent, tool, remove with { draftId = "other", operationId = "other" }), "resourceUnauthorized");
        ToolError(await Invoke(agent, tool, remove with { expectedDraftRevision = read.expectedDraftRevision, operationId = "stale" }), "revisionConflict");
        var archived = Data(await Invoke(agent, tool, remove));
        Assert.Equal(archived.GetRawText(), Data(await Invoke(agent, tool, remove)).GetRawText());
        Assert.Empty((await f.Projects.ReadAuthorDraftsAsync(f.Client.ClientId)).Response!.Drafts);
        ToolError(await Invoke(agent, "mako_draft_read", new { bindingId, draftId }), "resourceUnauthorized");
        var restore = remove with { restore = true, operationId = "restore" };
        ToolError(await Invoke(agent, tool, restore with { expectedDraftRevision = read.expectedDraftRevision, operationId = "old" }), "revisionConflict");
        var restored = Data(await Invoke(agent, tool, restore));
        Assert.True(restored.GetProperty("restored").GetBoolean());
        Assert.Equal(restored.GetRawText(), Data(await Invoke(agent, tool, restore)).GetRawText());
        var prior = Data(await Invoke(agent, "mako_draft_read", read with { expectedDraftRevision = remove.expectedDraftRevision }));
        Assert.Equal(Field(original, "manifestJson"), Field(prior, "manifestJson"));
        Assert.Equal(Field(updated, "sourceRevision"), Field(Data(await Invoke(agent, "mako_draft_read", new { bindingId, draftId })), "sourceRevision"));
    }
}
