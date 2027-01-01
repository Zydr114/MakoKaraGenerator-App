using System.Text.Json;
using System.Text.Json.Nodes;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task PersonalConfigurationChecksAssetAndDraftOwnershipAndBacksUpBeforeMutation()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        f.Projects.ConfigureScriptConfigurations();
        const string read = "mako_configuration_read", write = "mako_configuration_write";
        await using var viewer = await Connect(await Issue(f));
        var viewId = Field(Data(await viewer.CallToolAsync("mako_attach")), "bindingId");
        ToolError(await Invoke(viewer, read, new { bindingId = viewId }), "resourceUnauthorized");

        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var revision = Field(Data(await Invoke(agent, read, new { bindingId })), "revision");
        var draft = Data(await Invoke(agent, "mako_draft_write", new { bindingId, roundId, expectedRevision = "0",
            operationId = "scaffold", action = "scaffold", template = "graph", name = "Config" }));
        string draftId = Field(draft, "draftId");
        var active = Data(await Invoke(agent, read, new { bindingId, draftId, view = "draft" }));
        var cfg = JsonNode.Parse(active.GetProperty("configuration").GetRawText())!.AsObject();
        foreach (var field in new[] { "kind", "bindingKinds", "packageRevision" }) cfg.Remove(field);
        cfg["name"] = "edited";
        var update = new { bindingId, roundId, expectedRevision = "0", operationId = "update",
            draftId, expectedDraftRevision = Field(draft, "draftRevision"), draftConfiguration = cfg };
        ToolError(await Invoke(agent, write, update with { draftId = "fake", operationId = "blocked" }), "resourceUnauthorized");
        var changed = Data(await Invoke(agent, write, update));
        Assert.NotEqual(update.expectedDraftRevision, Field(changed, "draftRevision"));
        cfg.Remove("packageId");
        cfg.Remove("sourceRevision");
        var source = new { draftId, expectedDraftRevision = Field(changed, "draftRevision"), sourceRevision = Field(draft, "sourceRevision") };
        cfg["source"] = JsonSerializer.SerializeToNode(source with { draftId = "foreign" });
        var create = new { bindingId, roundId, expectedRevision = "0", operationId = "create",
            libraryRevision = revision, command = new { type = "create", configuration = cfg } };
        ToolError(await Invoke(agent, write, create with { operationId = "invalid" }), "resourceUnauthorized");
        cfg["source"] = JsonSerializer.SerializeToNode(source);
        var saved = Data(await Invoke(agent, write, create));
        Assert.Equal(saved.GetRawText(), Data(await Invoke(agent, write, create)).GetRawText());
        ToolError(await Invoke(agent, write, create with { operationId = "stale" }), "revisionConflict");
        string configurationId = Field(saved, "configurationId");
        var lookup = new { bindingId, libraryRevision = Field(saved, "revision"), configurationId, view = "detail" };
        Assert.Equal("edited", Field(Data(await Invoke(agent, read, lookup)).GetProperty("configuration"), "name"));
        var archive = Data(await Invoke(agent, read, lookup with { view = "package" }));
        Assert.True(archive.GetProperty("final").GetBoolean());
        Assert.NotEmpty(Convert.FromBase64String(Field(archive, "base64")));
        async Task<JsonElement> Apply(string operationId, object command)
        {
            var receipt = Data(await Invoke(agent, write, new { bindingId, roundId, expectedRevision = "0", operationId,
                libraryRevision = revision, command }));
            revision = Field(receipt, "revision");
            return receipt;
        }
        revision = lookup.libraryRevision;
        await Apply("copy", new { type = "copy", configurationId, name = "copy" });
        var rename = await Apply("rename", new { type = "rename", configurationId, name = "renamed" });
        Assert.NotEmpty(Field(rename, "backupId"));
        var replace = await Apply("replace", new { type = "replace", configurationId, configuration = cfg });
        Assert.NotEmpty(Field(replace, "backupId"));
        var deleted = await Apply("delete", new { type = "delete", configurationId });
        var restored = Data(await Invoke(agent, write, new { bindingId, roundId, expectedRevision = "0", operationId = "restore",
            libraryRevision = revision, restoreBackupId = Field(deleted, "backupId") }));
        Assert.NotEqual(configurationId, Field(restored, "configurationId"));
        var recovered = Data(await Invoke(agent, read, lookup with
            { configurationId = Field(restored, "configurationId"), libraryRevision = Field(restored, "revision") }));
        Assert.Equal(source.sourceRevision, Field(recovered.GetProperty("configuration"), "packageRevision"));
    }
}
