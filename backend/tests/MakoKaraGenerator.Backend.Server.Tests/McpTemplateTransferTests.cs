using System.Security.Cryptography;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task TemplateTransferRoundTripRequiresThisGrantAndSingleUsePreflight()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var builtin = Data(await Invoke(agent, "mako_template_read", new { bindingId, view = "list", libraryId = "builtin" }));
        string template = builtin.GetProperty("templates")[0].GetProperty("templateId").GetString()!;
        var export = new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "archive", action = "export", libraryId = "builtin",
            libraryRevision = builtin.GetProperty("revision").GetString(), templateIds = new[] { template },
        };
        var archived = Data(await Invoke(agent, "mako_template_transfer", export));
        Assert.False(archived.TryGetProperty("contentUrl", out _));
        Assert.Equal(archived.GetRawText(), Data(await Invoke(agent, "mako_template_transfer", export)).GetRawText());
        var read = new { bindingId, view = "archive", exportId = archived.GetProperty("exportId").GetString(), offset = 0 };
        ToolError(await Invoke(agent, "mako_template_read", read with { exportId = "foreign" }), "resourceUnauthorized");
        var body = Data(await Invoke(agent, "mako_template_read", read));
        Assert.True(body.GetProperty("final").GetBoolean());
        string base64 = body.GetProperty("base64").GetString()!;
        string sha = Convert.ToHexStringLower(SHA256.HashData(Convert.FromBase64String(base64)));
        Assert.Equal(sha, archived.GetProperty("sha256").GetString());
        ToolError(await Invoke(agent, "mako_template_read", read with { offset = body.GetProperty("nextOffset").GetInt32() }), "invalidRequest");

        var upload = Data(await Invoke(agent, "mako_asset_import", new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "upload", kind = "templateArchive", fileName = "demo.mktpl", base64,
        }));
        var check = new { bindingId, roundId, expectedRevision = "0", operationId = "check", action = "preflight",
            assetId = upload.GetProperty("assetId").GetString() };
        ToolError(await Invoke(agent, "mako_template_transfer", check with { assetId = "foreign", operationId = "foreign" }), "resourceUnauthorized");
        var checkedArchive = Data(await Invoke(agent, "mako_template_transfer", check));
        Assert.Equal(sha, checkedArchive.GetProperty("assetSha256").GetString());
        var import = new { bindingId, roundId, expectedRevision = "0", operationId = "import", action = "import",
            preflightId = checkedArchive.GetProperty("preflightId").GetString(), libraryRevision = "missing" };
        ToolError(await Invoke(agent, "mako_template_transfer", import with { operationId = "stale", libraryRevision = new string('f', 64) }), "revisionConflict");
        var result = Data(await Invoke(agent, "mako_template_transfer", import));
        Assert.Equal(result.GetRawText(), Data(await Invoke(agent, "mako_template_transfer", import)).GetRawText());
        ToolError(await Invoke(agent, "mako_template_transfer", import with { operationId = "duplicate" }), "resourceUnauthorized");
        string newId = Assert.Single(result.GetProperty("importedTemplates").EnumerateArray()).GetProperty("templateId").GetString()!;
        Assert.NotEqual(template, newId);
        var list = Data(await Invoke(agent, "mako_template_read", new { bindingId, view = "list", libraryId = "personal" }));
        Assert.Equal(newId, Assert.Single(list.GetProperty("templates").EnumerateArray()).GetProperty("templateId").GetString());
    }
}
