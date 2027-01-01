using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    private static JsonElement StyleField(JsonElement receipt, string name) =>
        Assert.Single(receipt.GetProperty("styleDiagnostics").GetProperty("properties").EnumerateArray(),
            field => field.GetProperty("property").GetString() == name);

    [Fact]
    public async Task PresetDiagnosticsReportShadowedAndIdenticalValuesWithoutRestoringManualWorkAndReplayTheOriginalRevision()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var style = (await FirstBuiltin(agent, bindingId)).Style;
        FullTemplateDefinitionDto Sample(float size, double scale, double gap) => new("Review", TemplateKind.Line,
            style with { Typography = style.Typography with { FontSizePx = size }, Ruby = new(scale, gap) },
            ["typography.fontSizePx", "ruby.relativeScale", "ruby.gapPx"], [], []);

        var create = Data(await Invoke(agent, "mako_template_write", new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "create", libraryRevision = "missing",
            command = new CreateTemplateCommandDto(Sample(70, 0.4, 3), "full"),
        }));
        string templateId = create.GetProperty("templateId").GetString()!;
        string libraryRevision = create.GetProperty("revision").GetString()!;
        var apply = new ApplyPresetApplicationCommandDto("personal", templateId, libraryRevision, [new("project")], null);
        var patch = new PatchStylesCommandDto([new ProjectStyleTargetDto()],
            [new StyleFontSizeChangeDto(70), new StyleRubyRelativeScaleChangeDto(0.4), new StyleRubyGapChangeDto(3)]);
        var original = Data(await Invoke(agent, "mako_edit", new
        {
            bindingId, roundId, operationId = "first", expectedRevision = "0", edits = new ProjectCommandDto[] { patch, apply },
        }));
        string id = original.GetProperty("editResults")[1].GetProperty("presetApplicationResult").GetProperty("applicationIds")[0].GetString()!;
        var first = original.GetProperty("styleDiagnostics").GetProperty("targets")[0];
        Assert.Equal(3, first.GetProperty("sameValueCount").GetInt32());
        Assert.Equal(0, first.GetProperty("shadowedCount").GetInt32());
        Assert.Equal("sameValue", StyleField(original, "typography.fontSizePx").GetProperty("status").GetString());

        var updated = Data(await Invoke(agent, "mako_template_write", new
        {
            bindingId, roundId, expectedRevision = "1", operationId = "replace", libraryRevision,
            command = new ReplaceTemplateCommandDto(templateId, Sample(84, 0.6, 4), "full"),
        }));
        var update = new UpdatePresetApplicationCommandDto(id, "personal", templateId, updated.GetProperty("revision").GetString(), null);
        var second = new { bindingId, roundId, operationId = "second", expectedRevision = "1", edits = new ProjectCommandDto[] { update } };
        var receipt = Data(await Invoke(agent, "mako_edit", second));
        var diagnostics = receipt.GetProperty("styleDiagnostics");
        Assert.Equal("2", diagnostics.GetProperty("projectRevision").GetString());
        Assert.False(diagnostics.GetProperty("truncated").GetBoolean());
        Assert.False(diagnostics.GetProperty("finalPixelAppearance").GetBoolean());
        Assert.Equal(3, diagnostics.GetProperty("targets")[0].GetProperty("shadowedCount").GetInt32());
        foreach (var (name, wanted, actual) in new[] { ("typography.fontSizePx", 84d, 70d),
            ("ruby.relativeScale", 0.6, 0.4), ("ruby.gapPx", 4, 3) })
        {
            var field = StyleField(receipt, name);
            Assert.Equal(id, field.GetProperty("applicationId").GetString());
            Assert.Equal("shadowed", field.GetProperty("status").GetString());
            Assert.Equal("styleOverride", field.GetProperty("sourcePath").GetString());
            Assert.Equal(wanted, field.GetProperty("templateValue").GetDouble());
            Assert.Equal(actual, field.GetProperty("effectiveValue").GetDouble());
        }
        var read = Data(await Invoke(agent, "mako_project_read", new { bindingId, view = "resolvedStyle", targetKind = "project", expectedRevision = "2" }));
        Assert.Equal(70, read.GetProperty("style").GetProperty("typography").GetProperty("fontSizePx").GetInt32());

        var restore = new RestoreStylesCommandDto([new ProjectStyleTargetDto()], ["typography.fontSizePx", "ruby.relativeScale"]);
        var after = Data(await Invoke(agent, "mako_edit", second with
        {
            operationId = "restore", expectedRevision = "2", edits = [update, restore],
        }));
        var applied = StyleField(after, "typography.fontSizePx");
        Assert.Equal("applied", applied.GetProperty("status").GetString());
        Assert.Equal(84, applied.GetProperty("effectiveValue").GetInt32());
        Assert.Equal($"presetApplications.{id}.snapshot.style", applied.GetProperty("sourcePath").GetString());
        Assert.Equal("ruby.gapPx", after.GetProperty("styleDiagnostics").GetProperty("properties")[0].GetProperty("property").GetString());
        Assert.Equal(receipt.GetRawText(), Data(await Invoke(agent, "mako_edit", second)).GetRawText());
        ToolError(await Invoke(agent, "mako_edit", second with { edits = [restore] }), "requestIdReuse");
    }

    [Fact]
    public async Task PresetDiagnosticsResolveAllDirectTargetsAndAttributePartialEffectOverrides()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var style = (await FirstBuiltin(agent, bindingId)).Style;
        var definition = new FullTemplateDefinitionDto("Shadow", TemplateKind.Line,
            style with { Unsung = style.Unsung with { Shadow = new(new(0, 0, 0, 255), 1, 0, 2, 11, 0, null) } },
            ["unsung.shadow", "typography.fontSizePx"], [], []);
        var created = Data(await Invoke(agent, "mako_template_write", new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "create", libraryRevision = "missing",
            command = new CreateTemplateCommandDto(definition, "full"),
        }));
        var apply = new ApplyPresetApplicationCommandDto("personal", created.GetProperty("templateId").GetString(),
            created.GetProperty("revision").GetString(), [new("project"), new("branch", BranchId: "primary")], null);
        var receipt = Data(await Invoke(agent, "mako_edit", new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "apply",
            edits = new ProjectCommandDto[] { apply, new PatchStylesCommandDto([new ProjectStyleTargetDto()], [new StyleUnsungShadowBlurChangeDto(7)]) },
        }));
        var diagnostics = receipt.GetProperty("styleDiagnostics");
        Assert.Equal(2, diagnostics.GetProperty("targets").GetArrayLength());
        var blur = StyleField(receipt, "unsung.shadow.blurRadiusPx");
        Assert.Equal("shadowed", blur.GetProperty("status").GetString());
        Assert.Equal(11, blur.GetProperty("templateValue").GetInt32());
        Assert.Equal(7, blur.GetProperty("effectiveValue").GetInt32());
        var branch = Assert.Single(diagnostics.GetProperty("targets").EnumerateArray(),
            target => target.GetProperty("target").GetProperty("kind").GetString() == "branch");
        Assert.Equal(0, branch.GetProperty("shadowedCount").GetInt32());
        var branchId = branch.GetProperty("applicationId").GetString();
        Assert.All(diagnostics.GetProperty("properties").EnumerateArray().Where(field =>
            field.GetProperty("applicationId").GetString() == branchId),
            field => Assert.Equal("applied", field.GetProperty("status").GetString()));
        Assert.Equal(branchId, Assert.Single(diagnostics.GetProperty("nested").EnumerateArray()).GetProperty("atApplicationId").GetString());
    }

    [Fact]
    public async Task PresetDiagnosticsSeparateTheDirectValueFromMoreSpecificTemplateAndBoundNestedChecks()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var style = (await FirstBuiltin(agent, bindingId)).Style;
        var lyrics = Data(await Invoke(agent, "mako_project_read", new { bindingId, view = "lyrics", branchId = "primary", expectedRevision = "0" }));
        var line = lyrics.GetProperty("lines")[0];
        string? lineId = line.GetProperty("id").GetString(), tokenId = line.GetProperty("tokens")[0].GetProperty("id").GetString();
        async Task<JsonElement> Create(string name, int size, string libraryRevision) =>
            Data(await Invoke(agent, "mako_template_write", new
            {
                bindingId, roundId, expectedRevision = "0", operationId = name, libraryRevision,
                command = new CreateTemplateCommandDto(new FullTemplateDefinitionDto(name, TemplateKind.Composite,
                    style with { Typography = style.Typography with { FontSizePx = size } }, ["typography.fontSizePx"], [], []), "full"),
            }));
        var parent = await Create("Parent", 84, "missing");
        var child = await Create("Child", 70, parent.GetProperty("revision").GetString()!);
        string? revision = child.GetProperty("revision").GetString();
        var receipt = Data(await Invoke(agent, "mako_edit", new
        {
            bindingId, roundId, operationId = "apply", expectedRevision = "0",
            edits = new ProjectCommandDto[]
            {
                new ApplyPresetApplicationCommandDto("personal", parent.GetProperty("templateId").GetString(), revision, [new("project")], null),
                new ApplyPresetApplicationCommandDto("personal", child.GetProperty("templateId").GetString(), revision,
                    [new("branch", "primary"), new("line", "primary", lineId), new("token", "primary", lineId, tokenId)], null),
            },
        }));
        var diagnostics = receipt.GetProperty("styleDiagnostics");
        Assert.True(diagnostics.GetProperty("truncated").GetBoolean());
        Assert.Equal(2, diagnostics.GetProperty("nested").GetArrayLength());
        var first = diagnostics.GetProperty("properties")[0];
        Assert.Equal("shadowed", first.GetProperty("status").GetString());
        Assert.Equal(84, first.GetProperty("templateValue").GetInt32());
        Assert.Equal(70, first.GetProperty("effectiveValue").GetInt32());
        Assert.Equal($"presetApplications.{first.GetProperty("atApplicationId").GetString()}.snapshot.style",
            first.GetProperty("sourcePath").GetString());
        Assert.Equal(0, diagnostics.GetProperty("targets")[0].GetProperty("shadowedCount").GetInt32());
        Assert.InRange(System.Text.Encoding.UTF8.GetByteCount(diagnostics.GetRawText()), 1, 16 * 1024);
    }
}
