using System.Net;
using System.Reflection;
using MakoKaraGenerator.Backend.Hosting;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class FullTemplateDefinitionTransportTests : PreviewTransportTestBase
{
    [Fact]
    public async Task HTTP工程包可检查并直接另存完整模板且配方按工程修订读取()
    {
        await using var f = await TemplateFixture();
        var package = MixedEffectPackageFixture.MaterialContents();
        var recipe = new TemplateEffectRecipe("r", "配方", TemplateEffectTarget.Application, package.PackageId, package.Revision, "controller",
            EffectParameterOverrides.Parse("""{"amount":0.25}"""), readScope: ScriptReadScope.Project,
            fixedSeed: ulong.MaxValue, configurationId: "source-config");
        var snapshot = StyleTemplate.Create("template", "模板", StyleTemplateKind.Composite, LyricStyle.Default,
            [LyricStyleProperty.Opacity], [recipe], [package]);
        var workspace = (ProjectWorkspace)typeof(ProjectSession).GetProperty("Workspace", BindingFlags.NonPublic | BindingFlags.Instance)!.GetValue(f.Project)!;
        Assert.True(PresetApplicationsEditor.TryApply(workspace.Project, snapshot, [new(ProjectEffectBindingKind.Project)],
            null, out var project, out string reason), reason);
        workspace.Replace(project);
        string session = f.Project.ProjectSessionId;
        string id = Assert.Single(project.PresetApplications.Items).Id;
        string path = $"/api/v1/project-sessions/{session}";
        string endpoint = $"{path}/preset-applications/{Uri.EscapeDataString(id)}/recipes?expectedRevision=";
        string snapshotUrl = $"{path}/preset-applications/{Uri.EscapeDataString(id)}/snapshot?expectedRevision=";
        Assert.Empty((await TemplateList(f)).Templates);
        var reference = new EffectPackageReferenceDto("project", package.PackageId, package.Revision,
            ProjectSessionId: session, ProjectRevision: "0");
        Task<HttpResponseMessage> Inspect(EffectPackageReferenceDto source) =>
            f.Http.PostAsJsonAsync("/api/v1/effect-packages/inspect", new EffectPackageInspectRequest(Reference: source), Json);
        using var inspection = await Inspect(reference);
        Assert.Equal(HttpStatusCode.OK, inspection.StatusCode);
        using var missing = await Inspect(reference with { PackageId = "missing" });
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        string command = JsonSerializer.Serialize<ProjectCommandDto>(new PatchRecipeOverrideCommandDto(id, "r", false, """{"amount":0.8}"""), Json);
        using var patch = await PostRawEditing(f, "0", command);
        Assert.Equal(HttpStatusCode.OK, patch.StatusCode);
        using var stale = await Inspect(reference);
        Assert.Equal(HttpStatusCode.Conflict, stale.StatusCode);
        using var staleDetail = await f.Http.GetAsync(endpoint + "0");
        Assert.Equal(HttpStatusCode.Conflict, staleDetail.StatusCode);
        var detail = await f.Http.GetFromJsonAsync<ProjectPresetApplicationRecipesResponse>(endpoint + "1", Json);
        var effective = Assert.Single(detail!.Recipes);
        Assert.False(effective.EffectiveEnabled);
        Assert.Equal(package.Revision, Assert.Single(detail.Packages).PackageRevision);
        var resolved = await f.Http.GetFromJsonAsync<ProjectResolvedStyleResponse>(path + "/resolved-style?expectedRevision=1&targetKind=project", Json);
        using var staleSnapshot = await f.Http.GetAsync(snapshotUrl + "0");
        Assert.Equal(HttpStatusCode.Conflict, staleSnapshot.StatusCode);
        using var unknown = await f.Http.GetAsync($"{path}/preset-applications/missing/snapshot?expectedRevision=1");
        Assert.Equal(HttpStatusCode.NotFound, unknown.StatusCode);
        var pinned = (await f.Http.GetFromJsonAsync<ProjectPresetApplicationSnapshotResponse>(snapshotUrl + "1", Json))!;
        Assert.Equal((session, "1", id), (pinned.ProjectSessionId, pinned.ProjectRevision, pinned.ApplicationId));
        var original = Assert.Single(pinned.Definition.EffectRecipes);
        Assert.Equal("""{"amount":0.25}""", original.ParametersJson);
        Assert.True(original.Enabled);
        Assert.Equal("18446744073709551615", original.FixedSeed);
        Assert.Equal("source-config", original.ConfigurationId);
        Assert.Equal(TemplateScriptReadScopeDto.Project, original.ReadScope);
        Assert.Equal(reference with { ProjectRevision = "1" }, Assert.Single(pinned.Definition.Packages));
        var saved = original with { ParametersJson = effective.EffectiveParametersJson, Enabled = effective.EffectiveEnabled };
        var definition = pinned.Definition with { Name = "另存模板", Style = resolved!.Definition, EffectRecipes = [saved] };
        using var created = await TemplatePost(f, "missing", JsonSerializer.Serialize<TemplateLibraryCommandDto>(
            new CreateTemplateCommandDto(definition, "full"), Json));
        var result = await TemplateSuccess(created);
        var stored = (await f.Http.GetFromJsonAsync<TemplateDetailResponse>(TemplateRoot
            + $"/personal/templates/detail?expectedRevision={result.Revision}&templateId={Uri.EscapeDataString(result.TemplateId)}&definitionFormat=full", Json))!;
        var copy = Assert.IsType<FullTemplateDefinitionDto>(stored.Definition);
        Assert.Equal(saved, Assert.Single(copy.EffectRecipes));
        Assert.Equal("""{"amount":0.8}""", saved.ParametersJson);
        Assert.Equal(package.Revision, Assert.Single(copy.Packages).PackageRevision);
    }

    [Fact]
    public async Task HTTP完整高级定义导入读取编辑创建与归档再导入保真()
    {
        await using var f = await TemplateFixture();
        var materialPackage = MixedEffectPackageFixture.MaterialContents();
        var files = EffectPackageFixture.Files(); var manifest = EffectPackageFixture.Manifest(files);
        manifest["packageId"] = "full.recipe";
        manifest["parameters"]!.AsArray().Add(JsonNode.Parse("""{"id":"whole","type":"integer","label":"完整整数","default":9007199254740993,"min":0,"max":9223372036854775807}"""));
        manifest["exports"]![0]!["parameters"]!.AsArray().Add("whole");
        var recipePackage = EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
        var style = LyricStyle.Default with
        {
            Typography = LyricStyle.Default.Typography with { FontFamilyName = "未选字体", LetterSpacingPx = 2.125f },
            UnsungFill = new() { Material = new MaterialSpec.PackageMaterial(materialPackage.PackageId, materialPackage.Revision, "ink",
                EffectParameterOverrides.Parse("{\"amount\":0.12345678901234567890123456789}")) },
            Shadow = new() { Color = new(1, 2, 3, 4), DistancePx = 7.5f, BlurRadiusPx = 3.25f },
        };
        TemplateEffectRecipe[] recipes =
        [
            new("first", "第一配方", TemplateEffectTarget.TokenFamily, recipePackage.PackageId, recipePackage.Revision, "scale",
                EffectParameterOverrides.Parse("{\"peak\":1.25,\"whole\":9007199254740993}"), enabled: false,
                fixedSeed: ulong.MaxValue, configurationId: "source-config"),
            new("second", "第二配方", TemplateEffectTarget.TokenFamily, recipePackage.PackageId, recipePackage.Revision, "scale",
                EffectParameterOverrides.Parse("{\"peak\":2.5,\"whole\":9223372036854775807}")),
        ];
        var original = StyleTemplate.Create("full", "完整高级", StyleTemplateKind.Composite, style,
            [LyricStyleProperty.FontSizePx], recipes, [materialPackage, recipePackage]);
        var preflight = await TransferPreflight(f, await TransferBytes([original]));
        using var importedResponse = await f.Http.PostAsJsonAsync(TemplateRoot + "/personal/imports",
            new TemplateImportRequest("missing", preflight.PreflightId, f.Metadata()), Json);
        Assert.Equal(HttpStatusCode.OK, importedResponse.StatusCode);
        var imported = (await importedResponse.Content.ReadFromJsonAsync<TemplateImportResponse>(Json))!;
        string id = Assert.Single(imported.ImportedTemplates).TemplateId;
        string Detail(string revision, string templateId) => TemplateRoot + "/personal/templates/detail?expectedRevision=" + revision
            + "&templateId=" + Uri.EscapeDataString(templateId);
        var legacy = (await f.Http.GetFromJsonAsync<TemplateDetailResponse>(Detail(imported.Revision, id), Json))!;
        Assert.Null(legacy.Definition); Assert.Null(legacy.DefinitionFormat);
        var detail = (await f.Http.GetFromJsonAsync<TemplateDetailResponse>(Detail(imported.Revision, id) + "&definitionFormat=full", Json))!;
        var definition = Assert.IsType<FullTemplateDefinitionDto>(detail.Definition);
        Assert.Equal("fullAvailable", detail.DefinitionAvailability);
        Assert.Equal(["first", "second"], definition.EffectRecipes.Select(value => value.RecipeId));
        Assert.Equal("18446744073709551615", definition.EffectRecipes[0].FixedSeed);
        Assert.Contains("9007199254740993", definition.EffectRecipes[0].ParametersJson);
        Assert.Equal("{\"amount\":0.12345678901234567890123456789}", Assert.IsType<PackageStyleMaterialDto>(definition.Style.Unsung.Fill).ParametersJson);
        Assert.Equal("未选字体", definition.Style.Typography.FontFamilyName); Assert.Equal(2, definition.Packages.Length);
        Assert.All(definition.Packages, value => Assert.Equal("library", value.Kind));
        Assert.Equal(2, detail.PackageClosureDetails!.Length);
        Assert.All(detail.PackageClosureDetails, value => { Assert.True(value.StructureValid); Assert.NotEmpty(value.ManifestJson); Assert.NotEmpty(value.Files); });

        foreach (string invalidDefinition in new[] { "null", JsonSerializer.Serialize(definition, Json).Replace("\"effectRecipes\":[", "\"effectRecipes\":[null,", StringComparison.Ordinal) })
        {
            using var invalid = await TemplatePost(f, imported.Revision, "{\"type\":\"replace\",\"definitionFormat\":\"full\",\"templateId\":"
                + JsonSerializer.Serialize(id) + ",\"definition\":" + invalidDefinition + "}");
            await Error(invalid, HttpStatusCode.BadRequest, BackendErrorCode.InvalidRequest);
        }
        Assert.Equal(imported.Revision, (await TemplateList(f)).Revision);

        var edited = definition with { Name = "完整修改", EffectRecipes = [definition.EffectRecipes[1], definition.EffectRecipes[0] with { Enabled = true }] };
        using var replacedResponse = await TemplatePost(f, imported.Revision, JsonSerializer.Serialize<TemplateLibraryCommandDto>(new ReplaceTemplateCommandDto(id, edited, "full"), Json));
        var replaced = await TemplateSuccess(replacedResponse);
        var after = (await f.Http.GetFromJsonAsync<TemplateDetailResponse>(Detail(replaced.Revision, id) + "&definitionFormat=full", Json))!;
        var refreshed = Assert.IsType<FullTemplateDefinitionDto>(after.Definition);
        Assert.Equal(["second", "first"], refreshed.EffectRecipes.Select(value => value.RecipeId));
        Assert.True(refreshed.EffectRecipes[1].Enabled);
        using var createdResponse = await TemplatePost(f, replaced.Revision, JsonSerializer.Serialize<TemplateLibraryCommandDto>(new CreateTemplateCommandDto(refreshed with { Name = "完整新建" }, "full"), Json));
        var created = await TemplateSuccess(createdResponse);
        var archive = await TransferExport(f, created.Revision, [created.TemplateId]);
        using TemporaryDirectory temporary = new(); string archivePath = temporary.FilePath("full.mktpl");
        await File.WriteAllBytesAsync(archivePath, await f.Http.GetByteArrayAsync(archive.ContentUrl));
        var roundTrip = Assert.Single(await StyleTemplateTransfer.ReadArchiveAsync(archivePath));
        var expected = StyleTemplate.Create(created.TemplateId, "完整新建", original.Kind, style, original.Properties,
            [recipes[1], new("first", "第一配方", TemplateEffectTarget.TokenFamily, recipePackage.PackageId, recipePackage.Revision, "scale",
                recipes[0].Parameters, enabled: true, fixedSeed: ulong.MaxValue, configurationId: "source-config")], [materialPackage, recipePackage]);
        Assert.Equal(StyleTemplateLibrary.EncodeForIdentity([expected]), StyleTemplateLibrary.EncodeForIdentity([roundTrip]));
        await using var fresh = await TemplateFixture(); var next = await TransferPreflight(fresh, await File.ReadAllBytesAsync(archivePath));
        using var reimported = await fresh.Http.PostAsJsonAsync(TemplateRoot + "/personal/imports",
            new TemplateImportRequest("missing", next.PreflightId, fresh.Metadata()), Json);
        Assert.Equal(HttpStatusCode.OK, reimported.StatusCode);
        Assert.Equal("0", (await f.Projects.ReadSummaryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.ProjectRevision);
    }
}
