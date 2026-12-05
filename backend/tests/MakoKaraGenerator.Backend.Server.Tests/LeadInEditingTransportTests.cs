using System.Net;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class PreviewTransportTests
{
    [Fact]
    public async Task 真实HTTP自动前奏预览应用保护内联样式与撤销重做()
    {
        await using Fixture f = await Fixture.Create();
        // This test needs a 5s opening; the default audio fixture is only 3s.
        var project = await f.OpenNoAudioProject();
        string path = $"/api/v1/project-sessions/{project.ProjectSessionId}", revision = "0";
        async Task<ProjectCommandResponse> Send(ProjectCommandDto command)
        {
            var metadata = f.Metadata();
            using var response = await f.Http.PostAsJsonAsync(path + "/commands", new ProjectCommandRequest(revision, command,
                metadata.RequestId, metadata.HostInstanceId, metadata.ValidUntilUtc), Json);
            Assert.True(response.IsSuccessStatusCode, await response.Content.ReadAsStringAsync());
            var result = (await response.Content.ReadFromJsonAsync<ProjectCommandResponse>(Json))!;
            revision = result.ProjectRevision; return result;
        }
        async Task<ProjectOrchestrationResponse> Model() => (await f.Http.GetFromJsonAsync<ProjectOrchestrationResponse>(path + "/orchestration?expectedRevision=" + revision, Json))!;
        await Send(new SetOutputDurationCommandDto("6000000"));
        await Send(new AddLineCommandDto("primary", null));
        var lyrics = (await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>(path + "/lyrics/window?branchId=primary&expectedRevision=" + revision, Json))!;
        var line = Assert.Single(lyrics.Lines);
        await Send(new SetLineTextCommandDto(new("primary", line.Id), "Lead-in"));
        await Send(new ProjectCommandDto("lyrics.setTimeRange", new("primary", line.Id), "5000000", "6000000"));
        foreach (var token in line.Tokens) await Send(new ClearTokenTimeCommandDto(new("primary", line.Id, token.Id)));
        var settings = new LeadInGenerationSettingsDto(true, true, "8000000", "3000000", []);
        string before = revision;
        var preview = await Send(new PreviewLeadInGenerationCommandDto("primary", settings));
        Assert.False(preview.Changed); Assert.Equal(before, revision);
        var candidate = Assert.Single(preview.LeadInGenerationResult!.Candidates);
        Assert.Equal("New", candidate.Status); Assert.Equal("2000000", candidate.StartUs); Assert.Equal("5000000", candidate.EndUs);
        var applied = await Send(new ApplyLeadInGenerationCommandDto("primary", settings, [line.Id]));
        Assert.True(applied.Changed); string cue = Assert.Single((await Model()).Programs.Single(p => p.BranchId == "primary").LeadIns!).Id;
        Assert.False((await Send(new ApplyLeadInGenerationCommandDto("primary", settings, [line.Id]))).Changed);
        var style = InlineLeadInStyle with { Appearance = new("Auto", null, .6f) };
        await Send(new SetProgramLeadInStyleCommandDto("primary", style));
        var model = await Model();
        Assert.Equal(.6f, model.Programs.Single(p => p.BranchId == "primary").LeadInStyle!.Appearance.Opacity);
        await Send(new DeleteLeadInAndExcludeCommandDto("primary", cue));
        model = await Model(); Assert.Empty(model.Programs.Single(p => p.BranchId == "primary").LeadIns!);
        Assert.Contains(line.Id, model.Programs.Single(p => p.BranchId == "primary").LeadInGeneration!.ExcludedLineIds);
        await Send(new ProjectCommandDto("history.undo"));
        var noop = await Send(new SetProgramLeadInStyleCommandDto("primary", style));
        Assert.False(noop.Changed); Assert.True(noop.CanRedo);
        await Send(new ProjectCommandDto("history.redo"));
        await Send(new SetLeadInGenerationCommandDto("primary", null));
        Assert.Null((await Model()).Programs.Single(p => p.BranchId == "primary").LeadInGeneration);
    }

    [Theory]
    [InlineData("{\"type\":\"orchestration.setLeadInGeneration\",\"branchId\":\"primary\"}")]
    [InlineData("{\"type\":\"orchestration.previewLeadInGeneration\",\"branchId\":\"primary\",\"settings\":null}")]
    [InlineData("{\"type\":\"orchestration.setLeadInGeneration\",\"branchId\":\"primary\",\"settings\":{\"includeOpening\":true}}")]
    [InlineData("{\"type\":\"orchestration.applyLeadInGeneration\",\"branchId\":\"primary\",\"settings\":null,\"selectedLineIds\":[]}")]
    [InlineData("""{"type":"orchestration.setLeadInGeneration","branchId":"primary","settings":{"includeOpening":true,"includeLongGaps":true,"gapThresholdUs":"1000","durationUs":"1000","excludedLineIds":[],"indicatorContainerId":"legacy"}}""")]
    public async Task 真实HTTP前奏制作严格形状拒绝不产生历史(string command)
    {
        await using Fixture f = await Fixture.Create(); var metadata = f.Metadata();
        string body = "{\"expectedRevision\":\"0\",\"command\":" + command + ",\"requestId\":" + JsonSerializer.Serialize(metadata.RequestId)
            + ",\"hostInstanceId\":\"host\",\"validUntilUtc\":" + JsonSerializer.Serialize(metadata.ValidUntilUtc) + "}";
        using var response = await f.Http.PostAsync($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/commands", new StringContent(body, Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal("0", (await f.Projects.ReadSummaryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.ProjectRevision);
    }

    private static LeadInStyleSpecDto InlineLeadInStyle { get; } = new(
        new("InlinePrefix", "Auto", 10, 0, 0), "StayWithLine",
        new("VolumeBars", 4, "Auto", .72, 48, .22, 3, .24, "Center", .38, [], null, "SilhouetteStyle"),
        new("DiscreteSteps", "LeftToRight", 0, 1, 0, .67, .06, .67, 0, 18, "0", "0"),
        new("Auto", null, 1), new(true, false));

    [Fact]
    public async Task 真实HTTP能力声明与接近64KiB内联SVG往返及413拒绝()
    {
        await using Fixture f = await Fixture.Create();
        BackendCapabilitiesResponse capabilities = (await f.Http.GetFromJsonAsync<BackendCapabilitiesResponse>("/api/v1/capabilities", Json))!;
        Assert.Contains("project-sessions.commands.orchestration.setProgramLeadInStyle", capabilities.Features);
        string[] removed = ["createCountdown", "setLeadInAttachment", "addMark", "setMarkText", "reorderMarks",
            "spaceMarks", "setCountdownAppearance", "setCountdownPresentation", "setMarkAppearance"];
        Assert.All(removed, name => Assert.DoesNotContain("project-sessions.commands.orchestration." + name, capabilities.Features));

        ProjectSession project = await f.OpenNoAudioProject();
        NodeHttpHarness http = new(f, project.ProjectSessionId);
        const string prefix = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><!--""";
        const string suffix = "--></svg>";
        string svg = prefix + new string('x', 64 * 1024 - prefix.Length - suffix.Length) + suffix;
        var style = InlineLeadInStyle with
        {
            Shape = InlineLeadInStyle.Shape with { Kind = "CustomSvg", SvgXml = svg, SvgColorMode = "OriginalColor" },
            Animation = InlineLeadInStyle.Animation with { Direction = "RightToLeft", TimeOffsetUs = "-50000" },
        };
        await http.Send(new SetProgramLeadInStyleCommandDto("primary", style));
        var projected = (await http.Read()).Programs.Single(p => p.BranchId == "primary").LeadInStyle!;
        Assert.Equal(svg, projected.Shape.SvgXml);
        Assert.Equal(style.Animation, projected.Animation);

        using HttpResponseMessage oversized = await http.Post(
            new SetProgramLeadInStyleCommandDto("primary", style with { Shape = style.Shape with { SvgXml = svg + " " } }),
            http.Revision, f.Metadata());
        await Error(oversized, HttpStatusCode.RequestEntityTooLarge, BackendErrorCode.ResourceTooLarge);
        Assert.Equal(http.Revision, (await f.Projects.ReadSummaryAsync(f.Client.ClientId, project.ProjectSessionId))!.ProjectRevision);
    }

    [Theory]
    [InlineData("<!DOCTYPE svg><svg/>")]
    [InlineData("<?x test?><svg/>")]
    [InlineData("<svg><svg/></svg>")]
    [InlineData("<svg><script/></svg>")]
    [InlineData("<svg><foreignObject/></svg>")]
    [InlineData("<svg><image/></svg>")]
    [InlineData("<svg><animate/></svg>")]
    [InlineData("<svg><rect onload='bad'/></svg>")]
    [InlineData("<svg><use href='https://example.invalid/x'/></svg>")]
    public async Task 真实HTTP拒绝不安全的自定义SVG(string svg)
    {
        await using Fixture f = await Fixture.Create();
        NodeHttpHarness http = new(f);
        var style = InlineLeadInStyle with { Shape = InlineLeadInStyle.Shape with { Kind = "CustomSvg", SvgXml = svg } };
        await http.Reject(new SetProgramLeadInStyleCommandDto("primary", style), HttpStatusCode.BadRequest, BackendErrorCode.InvalidRequest);
        Assert.Equal("0", (await http.Read()).ProjectRevision);
    }

    [Theory]
    [InlineData("duplicate-placement-field")]
    [InlineData("unknown-field")]
    [InlineData("missing-svg")]
    [InlineData("svg-on-volume-bars")]
    [InlineData("wrong-enum-case")]
    [InlineData("non-finite-number")]
    [InlineData("numeric-waiting-time")]
    [InlineData("missing-custom")]
    [InlineData("custom-with-auto")]
    [InlineData("too-many-texts")]
    public async Task 真实HTTP严格验证嵌套前奏样式(string defect)
    {
        string command = JsonSerializer.Serialize<ProjectCommandDto>(new SetProgramLeadInStyleCommandDto("primary", InlineLeadInStyle), Json);
        string invalid = defect switch
        {
            "duplicate-placement-field" => command.Replace("\"gapPx\":10", "\"gapPx\":10,\"gapPx\":10", StringComparison.Ordinal),
            "unknown-field" => command.Replace("\"gapPx\":10", "\"gapPx\":10,\"extra\":10", StringComparison.Ordinal),
            "missing-svg" => command.Replace("\"svgXml\":null,", "", StringComparison.Ordinal),
            "svg-on-volume-bars" => command.Replace("\"svgXml\":null", "\"svgXml\":\"<svg/>\"", StringComparison.Ordinal),
            "wrong-enum-case" => command.Replace("VolumeBars", "volumeBars", StringComparison.Ordinal),
            "non-finite-number" => command.Replace("\"gapPx\":10", "\"gapPx\":1e400", StringComparison.Ordinal),
            "numeric-waiting-time" => command.Replace("\"waitingTimeUs\":\"0\"", "\"waitingTimeUs\":0", StringComparison.Ordinal),
            "missing-custom" => command.Replace("\"mode\":\"Auto\",\"custom\":null", "\"mode\":\"Custom\",\"custom\":null", StringComparison.Ordinal),
            "custom-with-auto" => command.Replace("\"custom\":null", "\"custom\":{}", StringComparison.Ordinal),
            _ => command.Replace("\"markTexts\":[]", "\"markTexts\":" + JsonSerializer.Serialize(Enumerable.Repeat("1", 17)), StringComparison.Ordinal),
        };
        Assert.NotEqual(command, invalid);
        await 真实HTTP前奏制作严格形状拒绝不产生历史(invalid);
    }
}
