using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.Json.Nodes;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Runtime.Hosting.Authoring;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class PerformerExpressionTransportTests : PreviewTransportTestBase
{
    [Fact]
    public async Task 批量标注采用提交前继承值且表达式读写与撤销使用同一修订()
    {
        await using var f = await Fixture.Create();
        string id = f.Project.ProjectSessionId;
        string session = $"/api/v1/project-sessions/{id}";
        var line = Assert.Single((await f.Http.GetFromJsonAsync<LyricsLinesResponse>(session + "/lyrics/lines?branchId=primary", Json))!.Lines);
        int revision = 0;
        async Task<ProjectCommandResponse> Apply(ProjectCommandDto command)
        {
            using var response = await PostRawEditing(f, revision.ToString(CultureInfo.InvariantCulture), JsonSerializer.Serialize(command, Json));
            Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
            var receipt = (await response.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!;
            Assert.True(receipt.Changed);
            revision++;
            return receipt;
        }

        var pink = new StyleColorDto(255, 102, 170, 255);
        Assert.Contains("performers", (await Apply(new AddPerformerCommandDto("A", pink, "p1"))).ChangeSet.Areas);
        await Apply(new AddPerformerCommandDto("B", new(0, 0, 255, 255), "p2"));
        await Apply(new UpdatePerformerCommandDto("p2", Name: "第二位"));
        await Apply(new ReorderPerformersCommandDto(["p2", "p1"]));
        var table = await f.Http.GetFromJsonAsync<PerformersReadModelDto>($"/api/v1/project-sessions/{id}/performers?expectedRevision={revision}", Json);
        Assert.Equal(["p2", "p1"], table!.Performers.Select(p => p.Id));
        var branch = new PerformerTargetDto("branch", "primary");
        var child = new PerformerTargetDto("line", "primary", line.Id);
        await Apply(new SetLyricPerformersCommandDto([branch], "set", ["p1", "p1"]));
        await Apply(new SetLyricPerformersCommandDto([branch, child], "toggle", ["p1", "p2"]));
        async Task<ProjectLyricLineDto> ReadLine() => Assert.Single((await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>(
            session + $"/lyrics/window?expectedRevision={revision}&branchId=primary", Json))!.Lines);
        Assert.Equal(["p2"], (await ReadLine()).PerformerIds!);
        Assert.Contains("lyrics", (await Apply(new ProjectCommandDto("history.undo"))).ChangeSet.Areas);
        Assert.Null((await ReadLine()).PerformerIds);
        string expr = "performer.color ?? #fff";
        var project = new ProjectStyleTargetDto();
        await Apply(new PatchStylesCommandDto([project], [new StyleUnsungFillChangeDto(new ExpressionStyleMaterialDto(expr)),
            new StyleUnsungGlowColorExpressionChangeDto(expr)]));
        var raw = await f.Http.GetFromJsonAsync<ProjectStyleResponse>(session + $"/style?expectedRevision={revision}&targetKind=project", Json);
        Assert.Equal(expr, Assert.IsType<ExpressionStyleMaterialDto>(raw!.StaticHierarchy.Unsung.Fill).Expression);
        async Task<ProjectResolvedStyleResponse> Resolved() => (await f.Http.GetFromJsonAsync<ProjectResolvedStyleResponse>(
            session + $"/resolved-style?expectedRevision={revision}&branchId=primary&lineId={Uri.EscapeDataString(line.Id)}", Json))!;
        var resolved = await Resolved();
        Assert.True(resolved.HasExpressions);
        Assert.Equal("p1", Assert.Single(resolved.EffectivePerformers!).Id);
        Assert.Equal(pink, Assert.IsType<SolidStyleMaterialDto>(resolved.Style.Unsung.Fill).Color);
        Assert.Null(resolved.Style.Unsung.Glow!.ColorExpression);
        await Apply(new SetLyricPerformersCommandDto([child], "clear"));
        Assert.Empty((await ReadLine()).PerformerIds!);
        Assert.Empty((await Resolved()).EffectivePerformers!);
        await Apply(new SetLyricPerformersCommandDto([child], "inherit"));
        await Apply(new PatchStylesCommandDto([project], [new StyleUnsungGlowColorChangeDto(pink)]));
        await Apply(new RestoreStylesCommandDto([project], ["unsung.glow.colorExpression"]));
        var restored = await f.Http.GetFromJsonAsync<ProjectStyleResponse>(session + $"/style?expectedRevision={revision}&targetKind=project", Json);
        Assert.DoesNotContain(restored!.Local, c => c.Property.StartsWith("unsung.glow", StringComparison.Ordinal));
        await Apply(new RemovePerformerCommandDto("p1"));
        Assert.Empty((await Resolved()).EffectivePerformers!);
        var branches = await f.Http.GetFromJsonAsync<ProjectLyricBranchesResponse>(session + $"/lyrics/branches?expectedRevision={revision}", Json);
        Assert.Equal(["p1"], Assert.Single(branches!.Branches).PerformerIds!);
    }

    [Fact]
    public async Task 四人上下文拒绝无效写入并可逐属性修复已有表达式()
    {
        await using var f = await Fixture.Create();
        string session = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        var line = Assert.Single((await f.Http.GetFromJsonAsync<LyricsLinesResponse>(session + "/lyrics/lines?branchId=primary", Json))!.Lines);
        int revision = 0;
        Task<HttpResponseMessage> Post(ProjectCommandDto command) =>
            PostRawEditing(f, revision.ToString(CultureInfo.InvariantCulture), JsonSerializer.Serialize(command, Json));
        async Task Apply(ProjectCommandDto command)
        {
            using var response = await Post(command);
            Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
            revision++;
        }
        async Task<ProjectResolvedStyleResponse> Read()
        {
            using var response = await f.Http.GetAsync(session + $"/resolved-style?expectedRevision={revision}&branchId=primary&lineId={Uri.EscapeDataString(line.Id)}");
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            return (await response.Content.ReadFromJsonAsync<ProjectResolvedStyleResponse>(Json))!;
        }

        string[] ids = ["p1", "p2", "p3", "p4"];
        var child = new PerformerTargetDto("line", "primary", line.Id);
        var target = new ProjectStyleTargetDto();
        var color = new StyleColorDto(1, 2, 3, 255);
        foreach (var id in ids[..3]) await Apply(new AddPerformerCommandDto(id, color, id));
        await Apply(new SetLyricPerformersCommandDto([child], "set", ids[..3]));
        const string source = "lighten(#112233, 1 / (4 - performer.count))";
        var expression = new ExpressionStyleMaterialDto(source);
        await Apply(new PatchStylesCommandDto([target], [new StyleUnsungFillChangeDto(expression), new StyleSungFillChangeDto(expression)]));
        Assert.Empty((await Read()).EvaluationDiagnostics);

        await Apply(new AddPerformerCommandDto("p4", color, "p4"));
        await Apply(new SetLyricPerformersCommandDto([child], "set", ids));
        var degraded = await Read();
        Assert.Equal(expression, degraded.Definition.Unsung.Fill);
        Assert.Equal(new StyleColorDto(255, 255, 255, 255), Assert.IsType<SolidStyleMaterialDto>(degraded.Style.Unsung.Fill).Color);
        Assert.Equal(["unsung.fill", "sung.fill"], degraded.EvaluationDiagnostics.Select(d => d.PropertyPath));
        Assert.All(degraded.EvaluationDiagnostics, d => Assert.Equal("NonFiniteNumber", d.Code));

        using var rejected = await Post(new PatchStylesCommandDto([target], [new StyleUnsungGlowColorExpressionChangeDto(source)]));
        Assert.Equal(HttpStatusCode.UnprocessableEntity, rejected.StatusCode);
        var error = (await rejected.Content.ReadFromJsonAsync<BackendErrorResponse>(Json))!;
        Assert.Contains("unsung.glow.color", error.Message);
        Assert.Contains("NonFiniteNumber", error.Message);
        Assert.Null((await Read()).Definition.Unsung.Glow?.ColorExpression);

        await Apply(new PatchStylesCommandDto([target], [new StyleUnsungFillChangeDto(new ExpressionStyleMaterialDto("performer.color ?? #fff"))]));
        var repaired = await Read();
        Assert.Equal("sung.fill", Assert.Single(repaired.EvaluationDiagnostics).PropertyPath);
        Assert.Equal(color, Assert.IsType<SolidStyleMaterialDto>(repaired.Style.Unsung.Fill).Color);
        await Apply(new RestoreStylesCommandDto([target], ["sung.fill"]));
        Assert.Empty((await Read()).EvaluationDiagnostics);
    }

    [Fact]
    public async Task 权威情境返回求值色标折叠及源码诊断()
    {
        await using var f = await Fixture.Create(emptyClient: true);
        const string endpoint = "/api/v1/style-expressions/evaluate";
        using var response = await f.Http.PostAsJsonAsync(endpoint, new StyleExpressionEvaluateRequestDto("hardStops(performer.colors ?? [#fff])", "stops"), Json);
        var result = (await response.Content.ReadFromJsonAsync<StyleExpressionEvaluateResponseDto>(Json))!;
        Assert.True(result.Valid);
        Assert.True(result.UsesPerformer);
        Assert.Equal([true, true, false, false], result.Results.Select(s => s.FoldedToSolid));
        Assert.Equal(new StyleColorDto(255, 102, 170, 255), result.Results[1].Color);
        using var invalid = await f.Http.PostAsJsonAsync(endpoint, new StyleExpressionEvaluateRequestDto("performer.count", "color"), Json);
        var diagnostic = (await invalid.Content.ReadFromJsonAsync<StyleExpressionEvaluateResponseDto>(Json))!;
        Assert.False(diagnostic.Valid);
        Assert.NotEmpty(diagnostic.Diagnostics);
        using var excess = await f.Http.PostAsJsonAsync(endpoint, new StyleExpressionEvaluateRequestDto("#fff", "color", Enumerable.Repeat(Array.Empty<StyleColorDto>(), 9).ToArray()), Json);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, excess.StatusCode);
    }

    [Fact]
    public async Task 模板色标定义可省略静态数组且归档往返保留原文()
    {
        await using var f = await TemplateFixture();
        string session = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        var canonical = (await f.Http.GetFromJsonAsync<ProjectStyleResponse>(session + "/style?expectedRevision=0&targetKind=project", Json))!.Baseline;
        const string source = "hardStops(performer.colors ?? [#fed])";
        var gradient = new StyleGradientDto(StyleGradientKind.Linear, 15, .5, .5, .5, .5,
            StyleGradientCoordinateSpace.Line, StyleGradientColorSpace.LinearRgb, StyleGradientHuePath.Shorter, [], source);
        var style = canonical with { Unsung = canonical.Unsung with { Fill = new GradientStyleMaterialDto(gradient) } };
        var command = new CreateTemplateCommandDto(new StaticTemplateDefinitionDto("合唱渐变", TemplateKind.Line, style, ["unsung.fill"]));
        var body = JsonSerializer.SerializeToNode<TemplateLibraryCommandDto>(command, Json)!;
        var definition = body["definition"]!["style"]!["unsung"]!["fill"]!["gradient"]!.AsObject();
        definition["stops"] = JsonNode.Parse("""[{"offset":0,"color":{"red":0,"green":0,"blue":0,"alpha":255}}]""");
        using var conflict = await TemplatePost(f, "missing", body.ToJsonString());
        Assert.Equal(HttpStatusCode.BadRequest, conflict.StatusCode);
        definition.Remove("stops");
        using var created = await TemplatePost(f, "missing", body.ToJsonString());
        var saved = await TemplateSuccess(created);
        var archive = await TransferExport(f, saved.Revision, [saved.TemplateId]);
        var preflight = await TransferPreflight(f, await f.Http.GetByteArrayAsync(archive.ContentUrl));
        using var imported = await f.Http.PostAsJsonAsync(TemplateRoot + "/personal/imports",
            new TemplateImportRequest(saved.Revision, preflight.PreflightId, f.Metadata()), Json);
        var receipt = (await imported.Content.ReadFromJsonAsync<TemplateImportResponse>(Json))!;
        var detail = await f.Http.GetFromJsonAsync<TemplateDetailResponse>(
            TemplateRoot + "/personal/templates/detail?templateId=" + Assert.Single(receipt.ImportedTemplates).TemplateId + "&expectedRevision=" + receipt.Revision, Json);
        var roundTrip = Assert.IsType<GradientStyleMaterialDto>(detail!.Definition!.Style.Unsung.Fill).Gradient;
        Assert.Equal(source, roundTrip.StopsExpression);
        Assert.Empty(roundTrip.Stops);
        Assert.Equal(15, roundTrip.AngleDegrees);
    }

    [Fact]
    public async Task 归档预检返回实际与预期模板版本()
    {
        await using var f = await TemplateFixture();
        using var bytes = new MemoryStream();
        using (var zip = new ZipArchive(bytes, ZipArchiveMode.Create, leaveOpen: true))
        {
            await using var index = zip.CreateEntry("index.json").Open();
            await index.WriteAsync(Encoding.UTF8.GetBytes("""{"schemaVersion":10,"packages":[],"templates":[]}"""));
        }
        bytes.Position = 0;
        var asset = await f.Resources.UploadAsync(f.Client.ClientId, "legacy.mktpl", "application/octet-stream", bytes);
        using var response = await f.Http.PostAsJsonAsync(TemplateRoot + "/personal/imports/preflight",
            new TemplateImportPreflightRequest(asset.AssetId, f.Metadata()), Json);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
        var error = await response.Content.ReadFromJsonAsync<BackendErrorResponse>(Json);
        Assert.Equal("TemplateVersionMismatch", error!.FailureCode);
        Assert.Contains("10", error.Message);
        Assert.Contains("11", error.Message);
    }

    [Fact]
    public void 工坊单双行使用有序演唱者身份()
    {
        RgbaColor[] colors = [new(255, 102, 170), new(76, 141, 255)];
        var single = TemplateSampleScene.WorkshopScene(false, null, colors);
        Assert.Equal(["p1", "p2"], Assert.Single(single.Lyrics.Lines).PerformerIds!.Value.ToArray());
        var multi = TemplateSampleScene.WorkshopScene(true, null, colors);
        Assert.Equal(colors, multi.Performers.Select(p => p.Color));
        Assert.Equal(["p1"], multi.Lyrics.Lines[0].PerformerIds!.Value.ToArray());
        Assert.Equal(["p1", "p2"], multi.Lyrics.Lines[1].PerformerIds!.Value.ToArray());
        Assert.All(TemplateSampleScene.WorkshopScene(true, null).Lyrics.Lines, line => Assert.Null(line.PerformerIds));
    }
}
