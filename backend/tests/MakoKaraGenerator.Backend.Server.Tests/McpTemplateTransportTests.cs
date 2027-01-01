using System.Text.Json;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    private static async Task<FullTemplateDefinitionDto> FirstBuiltin(McpClient agent, string bindingId)
    {
        var list = Data(await Invoke(agent, "mako_template_read", new { bindingId, view = "list", libraryId = "builtin" }));
        var template = list.GetProperty("templates").EnumerateArray().First(item => !item.GetProperty("hasPackages").GetBoolean());
        var detail = Data(await Invoke(agent, "mako_template_read", new
        {
            bindingId, view = "detail", libraryId = "builtin", libraryRevision = list.GetProperty("revision").GetString(),
            templateId = template.GetProperty("templateId").GetString(),
        }));
        Assert.Equal("full", detail.GetProperty("definitionFormat").GetString());
        return detail.GetProperty("definition").Deserialize<FullTemplateDefinitionDto>(Json)!;
    }

    [Fact]
    public async Task TemplateCopyChecksBothRevisionsAndDestructiveChangesRetainRecoveryArchives()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var builtin = Data(await Invoke(agent, "mako_template_read", new { bindingId, view = "list", libraryId = "builtin" }));
        string sourceId = builtin.GetProperty("templates")[0].GetProperty("templateId").GetString()!;
        string sourceRevision = builtin.GetProperty("revision").GetString()!;
        ValueTask<CallToolResult> Write(string operationId, string libraryRevision, TemplateLibraryCommandDto command) =>
            Invoke(agent, "mako_template_write", new { bindingId, roundId, expectedRevision = "0", operationId, libraryRevision, command });
        var copy = new CopyTemplateCommandDto("builtin", sourceRevision, sourceId, "Copy");
        ToolError(await Write("wrong-source", "missing", copy with { SourceRevision = "missing" }), "revisionConflict");
        ToolError(await Write("wrong-library", "missing", copy with { SourceLibraryId = "foreign" }), "invalidRequest");
        var copied = Data(await Write("copy", "missing", copy));
        string id = copied.GetProperty("templateId").GetString()!;
        Assert.NotEqual(sourceId, id);
        string revision = copied.GetProperty("revision").GetString()!;
        var renamed = Data(await Write("rename", revision, new RenameTemplateCommandDto(id, "Renamed")));
        string next = renamed.GetProperty("revision").GetString()!;
        var delete = new DeleteTemplateCommandDto(id);
        ToolError(await Write("stale", revision, delete), "revisionConflict");
        var deleted = Data(await Write("delete", next, delete));
        Assert.Equal(deleted.GetRawText(), Data(await Write("delete", next, delete)).GetRawText());
        var personal = Data(await Invoke(agent, "mako_template_read", new { bindingId, view = "list", libraryId = "personal" }));
        Assert.Empty(personal.GetProperty("templates").EnumerateArray());
        string root = Path.Combine(f._directory.Path, "state", "collaboration", "template-backups");
        foreach (var (receipt, name) in new[] { (renamed, "Copy"), (deleted, "Renamed") })
        {
            string path = Path.Combine(root, receipt.GetProperty("backupId").GetString() + ".mktpl");
            var restored = Assert.Single(await StyleTemplateTransfer.ReadArchiveAsync(path));
            Assert.Equal(id, restored.Id);
            Assert.Equal(name, restored.Name);
        }
        Assert.Equal(2, Directory.GetFiles(root).Length);
    }

    [Fact]
    public async Task PackageTemplateReplacementRetainsRecoverableClosureAndHonorsLibraryCas()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var builtin = await FirstBuiltin(agent, bindingId);
        var bytes = await PackageBytes(f);
        var uploaded = Data(await Invoke(agent, "mako_asset_import", new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "upload", fileName = "demo.mkfx",
            base64 = Convert.ToBase64String(bytes),
        }));
        var inspection = Data(await Invoke(agent, "mako_mkfx_inspect", new
        {
            bindingId, packageAssetId = uploaded.GetProperty("assetId").GetString(),
        }));
        var reference = inspection.GetProperty("reference").Deserialize<EffectPackageReferenceDto>(Json)!;
        var recipe = new TemplateEffectRecipeDto("scale", "Scale", TemplateEffectTargetDto.TokenFamily,
            reference.PackageId, reference.PackageRevision, "scale", "{}", TemplateEffectOverlayLayerDto.Package, true,
            TemplateScriptReadScopeDto.BoundSources, null, null, null);
        var definition = new FullTemplateDefinitionDto("demo", TemplateKind.Line, builtin.Style, ["typography.fontSizePx"],
            [recipe], [reference]);
        var create = new { bindingId, roundId, expectedRevision = "0", operationId = "create", libraryRevision = "missing",
            command = new CreateTemplateCommandDto(definition, "full") };
        ToolError(await Invoke(agent, "mako_template_write", create with
        {
            operationId = "forged", command = new(definition with { Packages = [reference with { PackageAssetId = "not-owned" }] }, "full"),
        }), "resourceUnauthorized");
        var saved = Data(await Invoke(agent, "mako_template_write", create));
        var templateId = saved.GetProperty("templateId").GetString()!;
        var libraryRevision = saved.GetProperty("revision").GetString()!;
        Assert.Equal(saved.GetRawText(), Data(await Invoke(agent, "mako_template_write", create)).GetRawText());
        ToolError(await Invoke(agent, "mako_template_write", create with { operationId = "stale" }), "revisionConflict");
        var read = new { bindingId, view = "detail", libraryId = "personal", libraryRevision, templateId };
        var detail = Data(await Invoke(agent, "mako_template_read", read));
        var full = detail.GetProperty("definition").Deserialize<FullTemplateDefinitionDto>(Json)!;
        Assert.Equal("library", Assert.Single(full.Packages).Kind);
        var replace = new { bindingId, roundId, expectedRevision = "0", operationId = "replace", libraryRevision,
            command = new ReplaceTemplateCommandDto(templateId, full with { Name = "revised" }, "full") };
        var revised = Data(await Invoke(agent, "mako_template_write", replace));
        Assert.Equal(revised.GetRawText(), Data(await Invoke(agent, "mako_template_write", replace)).GetRawText());
        Assert.NotEqual(libraryRevision, revised.GetProperty("revision").GetString());
        var backup = revised.GetProperty("backupId").GetString()!;
        string path = Path.Combine(f._directory.Path, "state", "collaboration", "template-backups", backup + ".mktpl");
        var restored = Assert.Single(await StyleTemplateTransfer.ReadArchiveAsync(path));
        Assert.Equal("demo", restored.Name);
        Assert.Equal(reference.PackageRevision, Assert.Single(restored.Packages).Revision);
        Assert.Single(Directory.GetFiles(Path.GetDirectoryName(path)!));
        ToolError(await Invoke(agent, "mako_template_read", read), "revisionConflict");
        var current = Data(await Invoke(agent, "mako_template_read", read with { libraryRevision = revised.GetProperty("revision").GetString()! }));
        Assert.Equal("revised", current.GetProperty("definition").GetProperty("name").GetString());
        Assert.Equal("0", (await f.Projects.ReadSummaryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.ProjectRevision);
    }

    [Fact]
    public async Task PackageTemplateCandidateRendersFrameAndReleasesSessionWithoutEditing()
    {
        await using var f = await Fixture.Create(injectedFactory: new WorkerRenderFrameSessionFactory(new(FindWorkerApphost())),
            presetProfile: true);
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var raw = await FirstBuiltin(agent, bindingId);
        var definition = new FullTemplateDefinitionDto("candidate", TemplateKind.Composite, raw.Style, ["typography.fontSizePx"], [], []);
        var saved = Data(await Invoke(agent, "mako_template_write", new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "create", libraryRevision = "missing",
            command = new CreateTemplateCommandDto(definition, "full"),
        }));
        var library = Data(await Invoke(agent, "mako_template_read", new { bindingId, view = "list", libraryId = "personal" }));
        var summary = Assert.Single(library.GetProperty("templates").EnumerateArray());
        var preview = new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "preview", libraryId = "personal",
            libraryRevision = saved.GetProperty("revision").GetString(), templateId = saved.GetProperty("templateId").GetString(),
            templateRevision = summary.GetProperty("templateRevision").GetString(), targets = new[] { new { kind = "project" } },
            timeUs = "0", width = 320, height = 180,
        };
        var sampled = await Invoke(agent, "mako_template_preview", preview);
        Assert.Equal("presetCandidate", Data(sampled).GetProperty("previewKind").GetString());
        Assert.Equal("image/png", Assert.Single(sampled.Content.OfType<ImageContentBlock>()).MimeType);
        ToolError(await Invoke(agent, "mako_template_preview", preview with { width = 321 }), "requestIdReuse");
        ToolError(await Invoke(agent, "mako_template_preview", preview with { operationId = "late", timeUs = "99999999999" }), "invalidRequest");
        Assert.Equal(0, f.Previews.Count);
        Assert.Equal("0", (await f.Projects.ReadSummaryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.ProjectRevision);
    }
}
