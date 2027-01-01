using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    private static string Field(JsonElement item, string name) => item.GetProperty(name).GetString()!;

    [Theory]
    [InlineData("controller", true)]
    [InlineData("visual", true)]
    [InlineData("hybrid", true)]
    [InlineData("graph", false)]
    [InlineData("material", false)]
    public async Task DraftScaffoldsExportTheExactArchiveAndCreateAnAuthorizedTemplateAsset(string template, bool csharp)
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        const string write = "mako_draft_write", read = "mako_draft_read";
        var scaffold = new { bindingId, roundId, expectedRevision = "0", operationId = "new", action = "scaffold",
            name = "DemoMcp", template, packageId = "local.demo" };
        var created = Data(await Invoke(agent, write, scaffold));
        Assert.Equal(created.GetRawText(), Data(await Invoke(agent, write, scaffold)).GetRawText());
        ToolError(await Invoke(agent, write, scaffold with { name = "Other" }), "requestIdReuse");
        Assert.Equal("demo-mcp", Field(created, "exportId"));
        Assert.Equal(csharp, created.GetProperty("canCompile").GetBoolean());
        string draftId = Field(created, "draftId"), expectedDraftRevision = Field(created, "draftRevision"),
            sourceRevision = Field(created, "sourceRevision");
        var exact = new { bindingId, draftId, expectedDraftRevision, sourceRevision, view = "inspect" };
        var definition = Data(await Invoke(agent, read, exact));
        Assert.True(definition.GetProperty("structureValid").GetBoolean());
        var save = new { bindingId, roundId, expectedRevision = "0", draftId, expectedDraftRevision, sourceRevision,
            action = "export", operationId = "save" };
        if (csharp)
        {
            ToolError(await Invoke(agent, write, save with { operationId = "uncompiled" }), "commandRejected");
            var compiled = Data(await Invoke(agent, write, save with { operationId = "build", action = "compile" }));
            Assert.True(compiled.GetProperty("succeeded").GetBoolean(), compiled.GetRawText());
            Assert.False(compiled.GetProperty("stale").GetBoolean());
        }
        var asset = Data(await Invoke(agent, write, save));
        Assert.Equal(asset.GetRawText(), Data(await Invoke(agent, write, save)).GetRawText());
        var package = Data(await Invoke(agent, read, exact with { view = "package" }));
        Assert.True(package.GetProperty("final").GetBoolean());
        byte[] bytes = Convert.FromBase64String(Field(package, "base64"));
        Assert.Equal(bytes.Length, package.GetProperty("nextOffset").GetInt32());
        Assert.Equal(Field(asset, "sha256"), Convert.ToHexStringLower(SHA256.HashData(bytes)));
        Assert.Equal(Field(package, "sha256"), Field(asset, "sha256"));
        var metadata = Data(await Invoke(agent, "mako_mkfx_inspect", new { bindingId, packageAssetId = Field(asset, "assetId") }));
        Assert.Equal(sourceRevision, Field(metadata, "packageRevision"));
        Assert.Equal(Field(asset, "assetId"), Field(metadata.GetProperty("reference"), "packageAssetId"));
        Assert.Single((await f.Projects.ReadAuthorDraftsAsync(f.Client.ClientId)).Response!.Drafts);
        Assert.Equal("0", (await f.Projects.ReadSummaryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.ProjectRevision);
    }

    [Fact]
    public async Task DraftUpdatesRecompileOnlyTheExactNewSourceAndExposeDiagnosticsWithoutImplicitAdoption()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        const string write = "mako_draft_write", read = "mako_draft_read";
        var created = Data(await Invoke(agent, write, new { bindingId, roundId, expectedRevision = "0", operationId = "new",
            action = "scaffold", name = "FromScratch", template = "visual" }));
        string draftId = Field(created, "draftId"), expectedDraftRevision = Field(created, "draftRevision"),
            sourceRevision = Field(created, "sourceRevision");
        var exact = new { bindingId, draftId, expectedDraftRevision, sourceRevision, view = "files" };
        var package = Data(await Invoke(agent, read, exact));
        var file = Assert.Single(package.GetProperty("files").EnumerateArray(), f => Field(f, "role") == "csharp");
        var source = new { path = Field(file, "path"), text = Field(file, "text") };
        var update = new { bindingId, roundId, expectedRevision = "0", operationId = "broken", action = "update", draftId,
            expectedDraftRevision, sourceRevision, files = new[] { source with { text = "namespace syntax error;" } } };
        ToolError(await Invoke(agent, write, update with { operationId = "path", files = [source with { path = "../x.cs" }] }), "invalidRequest");
        ToolError(await Invoke(agent, write, update with { operationId = "repeat", files = [source, source] }), "invalidRequest");
        ToolError(await Invoke(agent, write, update with { operationId = "old", sourceRevision = new string('0', 64) }), "revisionConflict");
        var broken = Data(await Invoke(agent, write, update));
        Assert.Equal(broken.GetRawText(), Data(await Invoke(agent, write, update)).GetRawText());
        ToolError(await Invoke(agent, write, update with { operationId = "stale" }), "revisionConflict");
        var compile = new { bindingId, roundId, expectedRevision = "0", draftId, operationId = "build", action = "compile",
            expectedDraftRevision = Field(broken, "draftRevision"), sourceRevision = Field(broken, "sourceRevision") };
        var diagnostics = Data(await Invoke(agent, write, compile));
        Assert.False(diagnostics.GetProperty("succeeded").GetBoolean());
        Assert.NotEmpty(diagnostics.GetProperty("diagnostics").EnumerateArray());
        Assert.Equal(diagnostics.GetRawText(), Data(await Invoke(agent, read, new { bindingId, draftId, view = "compilation" })).GetRawText());
        ToolError(await Invoke(agent, write, compile with { action = "export", operationId = "bad" }), "commandRejected");
        var repaired = Data(await Invoke(agent, write, update with { operationId = "fixed", files = [source with { text = source.text + "\n// revision 3" }],
            expectedDraftRevision = compile.expectedDraftRevision, sourceRevision = compile.sourceRevision }));
        var current = compile with { operationId = "rebuild", expectedDraftRevision = Field(repaired, "draftRevision"),
            sourceRevision = Field(repaired, "sourceRevision") };
        Assert.True(Data(await Invoke(agent, write, current)).GetProperty("succeeded").GetBoolean());
        Assert.Equal(current.sourceRevision, Field(Data(await Invoke(agent, read, new { bindingId, draftId })), "sourceRevision"));
        Assert.Null((await f.Projects.ReadAuthorDraftAsync(f.Client.ClientId, draftId)).Response!.AdoptedSourceRevision);
        var history = Data(await Invoke(agent, read, new { bindingId, draftId, view = "history", current.expectedDraftRevision }));
        Assert.Equal(3, history.GetProperty("revisions").GetArrayLength());
        var adopted = Data(await Invoke(agent, write, current with { operationId = "adopt", action = "adopt" }));
        Assert.Equal(current.sourceRevision, Field(adopted, "adoptedSourceRevision"));
    }

    [Fact]
    public async Task DraftGraphPatchReusesUnchangedFilesAndRecomputesManifestHashes()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        const string write = "mako_draft_write", read = "mako_draft_read";
        var draft = Data(await Invoke(agent, write, new { bindingId, roundId, expectedRevision = "0", operationId = "new",
            action = "scaffold", name = "Bloom", template = "graph" }));
        string draftId = Field(draft, "draftId"), expectedDraftRevision = Field(draft, "draftRevision"),
            sourceRevision = Field(draft, "sourceRevision");
        var exact = new { bindingId, draftId, expectedDraftRevision, sourceRevision, view = "files" };
        var package = Data(await Invoke(agent, read, exact));
        var files = package.GetProperty("files").EnumerateArray().ToDictionary(f => Field(f, "role"));
        var shader = files["shader"];
        var patch = new { path = Field(shader, "path"), text = Field(shader, "text") + "\n// Adjusted shader\n" };
        var update = new { bindingId, roundId, expectedRevision = "0", operationId = "shader", action = "update",
            draftId, expectedDraftRevision, sourceRevision, files = new[] { patch }, manifestJson = Field(package, "manifestJson") };
        ToolError(await Invoke(agent, write, update with { operationId = "binary", files = [patch with { path = Field(files["asset"], "path") }] }),
            "invalidRequest");
        var saved = Data(await Invoke(agent, write, update));
        Assert.NotEqual(sourceRevision, Field(saved, "sourceRevision"));
        var now = exact with { expectedDraftRevision = Field(saved, "draftRevision"), sourceRevision = Field(saved, "sourceRevision") };
        var refreshed = Data(await Invoke(agent, read, now));
        var current = refreshed.GetProperty("files").EnumerateArray().ToDictionary(f => Field(f, "role"));
        Assert.Equal(patch.text, Field(current["shader"], "text"));
        Assert.NotEqual(Field(shader, "sha256"), Field(current["shader"], "sha256"));
        Assert.Equal(Field(files["asset"], "sha256"), Field(current["asset"], "sha256"));
        Assert.Equal(Field(files["graph"], "text"), Field(current["graph"], "text"));
        Assert.True(Data(await Invoke(agent, read, now with { view = "inspect" })).GetProperty("structureValid").GetBoolean());
        var original = Data(await Invoke(agent, read, now with { sourceRevision = sourceRevision }));
        Assert.Equal(Field(package, "manifestJson"), Field(original, "manifestJson"));
    }

    [Fact]
    public async Task DraftCreationAndReadbackNeverCrossTheLibraryGrantOrPausedWriter()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        const string write = "mako_draft_write", read = "mako_draft_read";
        var grant = await Issue(f, true, true);
        await using var agent = await Connect(grant);
        var (bindingId, roundId) = await StartPackageRound(agent);
        var request = new { bindingId, roundId, operationId = "asset", expectedRevision = "0",
            action = "create", name = "Scale", exportId = "scale", packageAssetId = "asset-unrelated" };
        ToolError(await Invoke(agent, write, request), "resourceUnauthorized");
        var asset = Data(await Invoke(agent, "mako_asset_import", new { bindingId, roundId, operationId = "import",
            expectedRevision = "0", fileName = "demo.mkfx", base64 = Convert.ToBase64String(await PackageBytes(f)) }));
        request = request with { operationId = "create", packageAssetId = Field(asset, "assetId") };
        ToolError(await Invoke(agent, write, request with { operationId = "old", expectedRevision = "1" }), "revisionConflict");
        var created = Data(await Invoke(agent, write, request));
        string draftId = Field(created, "draftId");
        using var paused = await f.Http.PostAsJsonAsync(GrantsPath + "/" + grant.Grant.GrantId + "/pause",
            new McpPauseRequest(true, f.Metadata()));
        paused.EnsureSuccessStatusCode();
        ToolError(await Invoke(agent, write, request with { operationId = "paused" }), "readOnlySession");
        Assert.Equal(draftId, Field(Data(await Invoke(agent, read, new { bindingId, draftId })), "draftId"));
        Data(await Invoke(agent, "mako_detach", new { bindingId }));

        await using var other = await Connect(await Issue(f, true, true));
        var otherId = Field(Data(await other.CallToolAsync("mako_attach")), "bindingId");
        ToolError(await Invoke(other, read, new { bindingId = otherId, draftId }), "resourceUnauthorized");
        Data(await Invoke(other, "mako_detach", new { bindingId = otherId }));

        await using var limited = await Connect(await Issue(f, true));
        (bindingId, roundId) = await StartPackageRound(limited);
        ToolError(await Invoke(limited, read, new { bindingId, draftId }), "resourceUnauthorized");
        ToolError(await Invoke(limited, write, new { bindingId, roundId, expectedRevision = "0", operationId = "limited",
            action = "scaffold", template = "controller", name = "NoGrant" }), "resourceUnauthorized");
    }
}
