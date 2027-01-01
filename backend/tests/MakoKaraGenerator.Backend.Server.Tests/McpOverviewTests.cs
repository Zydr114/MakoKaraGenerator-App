using System.Text;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task OverviewIsAvailableReadOnlyAndRequiresAnExactBindingRevisionAndPage()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f));
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var query = new { bindingId, expectedRevision = "0", view = "overview", offset = 0, limit = 100 };
        const string read = "mako_project_read";
        var result = Data(await Invoke(agent, read, query));
        Assert.Equal("0", result.GetProperty("projectRevision").GetString());
        Assert.Equal("primary", result.GetProperty("primaryBranchId").GetString());
        Assert.Equal(1, result.GetProperty("lineCount").GetInt32());
        Assert.Equal(0, result.GetProperty("totalCount").GetInt32());
        Assert.Empty(result.GetProperty("lineTransforms").EnumerateArray());
        Assert.Empty(result.GetProperty("applications").EnumerateArray());
        Assert.DoesNotContain("hello", result.GetRawText());
        Assert.DoesNotContain("song.wav", result.GetRawText());
        ToolError(await Invoke(agent, read, query with { bindingId = "wrong" }), "unauthorizedClient");
        ToolError(await Invoke(agent, read, query with { expectedRevision = "1" }), "revisionConflict");
        ToolError(await Invoke(agent, read, query with { offset = 1 }), "invalidRequest");
        ToolError(await Invoke(agent, read, query with { offset = -1 }), "invalidRequest");
        ToolError(await Invoke(agent, read, query with { limit = 101 }), "invalidRequest");
        ToolError(await Invoke(agent, read, query with { limit = 0 }), "invalidRequest");
    }

    [Fact]
    public async Task OverviewPagesOnlyNonNeutralTransformsAndSummarizesManualOverridesAndTemplateTargets()
    {
        await using var f = await Fixture.Create(emptyClient: true);
        var client = f.Client.ClientId;
        var audio = await f.Resources.UploadAsync(client, "source.wav", "audio/wav", new MemoryStream([1, 2, 3]));
        var lrc = string.Concat(Enumerable.Range(0, 68).Select(i => $"[00:00.{i:00}]PrivateLine{i}\n"));
        var lyrics = await f.Resources.UploadAsync(client, "source.lrc", "text/plain", new MemoryStream(Encoding.UTF8.GetBytes(lrc)));
        f.Project = (await f.Projects.CreateAsync(client,
            new("PrivateProject", audio.AssetId, lyrics.AssetId, new(640, 360, 30, 1, OutputDurationUs: 3000000), Metadata: f.Metadata()))).Session!;
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var query = new { bindingId, expectedRevision = "0", view = "overview", offset = 0, limit = 50 };
        const string read = "mako_project_read";
        var lines = Data(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view = "lyrics", branchId = "primary", limit = 100 }))
            .GetProperty("lines").EnumerateArray().Select(line => line.GetProperty("id").GetString()!).ToArray();
        Assert.Equal(68, lines.Length);
        var style = (await FirstBuiltin(agent, bindingId)).Style;
        var definition = new FullTemplateDefinitionDto("PrivateTemplate", TemplateKind.Line, style, ["typography.fontSizePx"], [], []);
        var created = Data(await Invoke(agent, "mako_template_write", new
        {
            bindingId, roundId, expectedRevision = "0", operationId = "create", libraryRevision = "missing",
            command = new CreateTemplateCommandDto(definition, "full"),
        }));
        List<ProjectCommandDto> edits = [
            new ApplyPresetApplicationCommandDto("personal", created.GetProperty("templateId").GetString(),
                created.GetProperty("revision").GetString(), [new("project"),
                    .. lines.Take(16).Select(id => new PresetApplicationTargetDto("line", "primary", id))], null),
            new PatchStylesCommandDto([new ProjectStyleTargetDto()], [new StyleFontSizeChangeDto(70), new StyleRubyRelativeScaleChangeDto(0.4)]),
            new PatchStylesCommandDto([new BranchStyleTargetDto("primary")], [new StyleRubyGapChangeDto(3)]),
            new SetLineLocalTransformCommandDto("primary", lines[0], new(0, 0, 0, 1)),
        ];
        edits.AddRange(lines.Skip(1).Take(66).Select((line, i) =>
            new SetLineLocalTransformCommandDto("primary", line, i == 0 ? new(0, 0, 8, 1) : new(0.12, -0.02, 0, 1))));
        var receipt = Data(await Invoke(agent, "mako_edit", new { bindingId, roundId, operationId = "layout", expectedRevision = "0", edits }));
        var revision = receipt.GetProperty("projectRevision").GetString()!;
        ToolError(await Invoke(agent, read, query), "revisionConflict");
        var page = Data(await Invoke(agent, read, query with { expectedRevision = revision }));
        Assert.Equal(68, page.GetProperty("lineCount").GetInt32());
        Assert.Equal(66, page.GetProperty("totalCount").GetInt32());
        Assert.Equal(50, page.GetProperty("lineTransforms").GetArrayLength());
        Assert.Equal(50, page.GetProperty("nextOffset").GetInt32());
        var branch = Assert.Single(page.GetProperty("branches").EnumerateArray());
        Assert.Equal(66, branch.GetProperty("lineTransformCount").GetInt32());
        Assert.False(string.IsNullOrEmpty(branch.GetProperty("defaultLayout").GetString()));
        Assert.Equal("ruby.gapPx", Assert.Single(branch.GetProperty("styleOverrides").EnumerateArray()).GetString());
        var properties = page.GetProperty("projectStyleOverrides").EnumerateArray().Select(p => p.GetString()).ToArray();
        Assert.Contains("typography.fontSizePx", properties);
        Assert.Contains("ruby.relativeScale", properties);
        Assert.Equal(17, page.GetProperty("applicationCount").GetInt32());
        Assert.True(page.GetProperty("applicationsTruncated").GetBoolean());
        var applications = page.GetProperty("applications");
        Assert.Equal(16, applications.GetArrayLength());
        Assert.Contains(applications.EnumerateArray(), app => app.GetProperty("target").GetProperty("kind").GetString() == "line");
        Assert.All(applications.EnumerateArray(), app => Assert.True(app.GetProperty("targetValid").GetBoolean()));
        Assert.DoesNotContain("Private", page.GetRawText());
        var last = Data(await Invoke(agent, read, query with { expectedRevision = revision, offset = 50 }));
        Assert.Equal(JsonValueKind.Null, last.GetProperty("nextOffset").ValueKind);
        var all = page.GetProperty("lineTransforms").EnumerateArray().Concat(last.GetProperty("lineTransforms").EnumerateArray()).ToArray();
        Assert.Equal(66, all.Length);
        Assert.Equal(lines.Skip(1).Take(66).Order(), all.Select(t => t.GetProperty("lineId").GetString()).Order());
        var rotated = Assert.Single(all, t => t.GetProperty("lineId").GetString() == lines[1]);
        Assert.Equal(8, rotated.GetProperty("transform").GetProperty("rotationDegrees").GetDouble());
        var shifted = Assert.Single(all, t => t.GetProperty("lineId").GetString() == lines[66]);
        Assert.Equal("primary", shifted.GetProperty("branchId").GetString());
        Assert.Equal(-0.02, shifted.GetProperty("transform").GetProperty("offsetYRatio").GetDouble());
    }
}
