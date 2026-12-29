using System.Net;
using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class TokenTypographyTransportTests : PreviewTransportTestBase
{
    [Fact]
    public async Task 字词字体和字号保存重开后可分别恢复行继承且不改变相邻字词()
    {
        await using var f = await Fixture.Create();
        var line = LyricLine.Create("line", "喜欢你", new(0, 2_000_000), TimingStatus.Edited, [
            LyricToken.Create("phrase", "喜欢", new(0, 1_000_000), TimingStatus.Edited),
            LyricToken.Create("next", "你", new(1_000_000, 2_000_000), TimingStatus.Edited),
        ]);
        var project = Project.Create("混排", new() { OutputDurationUs = 3_000_000 }, LyricsDocument.Create([line]));
        NodeHttpHarness http = new(f, (await f.OpenNoAudioProject(project)).ProjectSessionId);
        TokenStyleTargetDto target = new("primary", line.Id, "phrase");
        async Task<ProjectStyleResponse> Read(string token = "phrase")
            => (await f.Http.GetFromJsonAsync<ProjectStyleResponse>(
                $"{http.Path}/style?expectedRevision={http.Revision}&kind=token&branchId=primary&lineId=line&tokenId={token}", Json))!;
        await http.Send(new PatchStylesCommandDto([new LineStyleTargetDto("primary", line.Id)],
            [new StyleFontFamilyChangeDto("Sans"), new StyleFontSizeChangeDto(72)]));
        var patched = await http.Send(new PatchStylesCommandDto([target],
            [new StyleFontFamilyChangeDto("Serif"), new StyleFontSizeChangeDto(96.5f)]));
        Assert.Equal([line.Id], patched.ChangeSet.LineIds);
        Assert.Contains("renderInputs", patched.ChangeSet.Areas);
        Assert.Equal(1, patched.StyleResult!.ChangedTargetCount);
        Assert.Equal(["typography.fontFamilyName", "typography.fontSizePx"], (await Read()).Local.Select(item => item.Property));

        using var handleResponse = await f.Http.PostAsJsonAsync("/api/v1/file-handles",
            new FileHandleRequest("preview-test-root", "no-audio", Metadata: f.Metadata()), Json);
        Assert.Equal(HttpStatusCode.Created, handleResponse.StatusCode);
        var handle = (await handleResponse.Content.ReadFromJsonAsync<FileHandleResponse>(Json))!;
        using (var saved = await f.Http.PostAsJsonAsync(http.Path + "/save-jobs", new SaveProjectRequest(http.Revision, handle.HandleId, f.Metadata()), Json))
            await NodeTerminal(f, saved);
        using (var closed = await f.Http.PostAsJsonAsync(http.Path + "/close", new CloseProjectRequest(http.Revision, Metadata: f.Metadata()), Json))
            await NodeTerminal(f, closed);
        using var opened = await f.Http.PostAsJsonAsync("/api/v1/project-sessions/open-jobs",
            new OpenProjectSessionRequest(handle.HandleId, Metadata: f.Metadata()), Json);
        http = new(f, (await NodeTerminal(f, opened)).ProjectSessionId);

        var persisted = await Read();
        Assert.Equal("Serif", persisted.StaticHierarchy.Typography.FontFamilyName);
        Assert.Equal(96.5f, persisted.StaticHierarchy.Typography.FontSizePx);
        var sibling = await Read("next");
        Assert.Empty(sibling.Local);
        Assert.Equal("Sans", sibling.StaticHierarchy.Typography.FontFamilyName);
        Assert.Equal(72, sibling.StaticHierarchy.Typography.FontSizePx);

        await http.Send(new RestoreStylesCommandDto([target], ["typography.fontSizePx"]));
        var partial = await Read();
        Assert.Equal(72, partial.StaticHierarchy.Typography.FontSizePx);
        Assert.Equal("Serif", Assert.IsType<StyleFontFamilyChangeDto>(Assert.Single(partial.Local)).Value);
        await http.Send(new RestoreStylesCommandDto([target], ["typography.fontFamilyName"]));
        var inherited = await Read();
        Assert.Empty(inherited.Local);
        Assert.Equal("Sans", inherited.StaticHierarchy.Typography.FontFamilyName);
        await http.Send(new ProjectCommandDto("history.undo"));
        Assert.Equal("Serif", (await Read()).StaticHierarchy.Typography.FontFamilyName);
        await http.Send(new ProjectCommandDto("history.redo"));
        Assert.Empty((await Read()).Local);
    }

    [Fact]
    public async Task 字词混排模板允许工坊选中字词且应用后实际目标读取混排属性()
    {
        await using var f = await TemplateFixture();
        string definition = TemplateLibraryWireTests.Definition("字词混排")
            .Replace("\"kind\":\"line\"", "\"kind\":\"token\"", StringComparison.Ordinal)
            .Replace("\"fontFamilyName\":null", "\"fontFamilyName\":\"Serif\"", StringComparison.Ordinal)
            .Replace("[\"typography.fontSizePx\"]", "[\"typography.fontFamilyName\",\"typography.fontSizePx\"]", StringComparison.Ordinal);
        using var created = await TemplatePost(f, "missing", "{\"type\":\"create\",\"definition\":" + definition + "}");
        await TemplateSuccess(created);
        var library = await TemplateList(f);
        var summary = Assert.Single(library.Templates);
        TemplatePreviewSourceDto source = new("savedTemplate", "personal", library.Revision, summary.TemplateId, summary.TemplateRevision);
        using var response = await f.Http.PostAsJsonAsync("/api/v1/template-preview-options", new TemplatePreviewOptionsRequest(source), Json);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var options = (await response.Content.ReadFromJsonAsync<TemplatePreviewOptionsResponse>(Json))!;
        Assert.Contains(Assert.Single(options.Samples, sample => !sample.MultiLine).Targets, target => target.Key == "token");

        NodeHttpHarness http = new(f);
        var line = (await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>(
            http.Path + "/lyrics/window?branchId=primary&expectedRevision=0", Json))!.Lines[0];
        var token = line.Tokens[0];
        await http.Send(new ApplyPresetApplicationCommandDto("personal", summary.TemplateId, library.Revision,
            [new("token", BranchId: "primary", LineId: line.Id, TokenId: token.Id)], null));
        string query = $"&branchId=primary&lineId={Uri.EscapeDataString(line.Id)}&tokenId={Uri.EscapeDataString(token.Id)}";
        var resolved = (await f.Http.GetFromJsonAsync<ProjectResolvedStyleResponse>(
            $"{http.Path}/resolved-style?expectedRevision={http.Revision}{query}", Json))!;
        Assert.Equal(48, resolved.Style.Typography.FontSizePx);
        Assert.Equal("Serif", resolved.Style.Typography.FontFamilyName);
    }
}
