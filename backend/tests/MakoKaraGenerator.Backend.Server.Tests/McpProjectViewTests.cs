using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task ReadOnlyProjectViewsUseBoundProjectAndExactRevision()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f));
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var query = new { bindingId, expectedRevision = "0", view = "style", targetKind = "branch", branchId = "primary" };
        const string read = "mako_project_read";
        var style = Data(await Invoke(agent, read, query));
        Assert.Equal("0", style.GetProperty("projectRevision").GetString());
        Assert.True(style.TryGetProperty("local", out _));
        Assert.True(style.TryGetProperty("staticHierarchy", out _));
        ToolError(await Invoke(agent, read, query with { targetKind = "project" }), "invalidRequest");
        ToolError(await Invoke(agent, read, query with { bindingId = "wrong" }), "unauthorizedClient");
        foreach (string view in new[] { "style", "resolvedStyle" })
        {
            var project = Data(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view }));
            Assert.Equal(Data(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view, targetKind = "project" })).GetRawText(),
                project.GetRawText());
            var branch = Data(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view, branchId = "primary" }));
            Assert.Equal(Data(await Invoke(agent, read, query with { view = view })).GetRawText(), branch.GetRawText());
            ToolError(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view, targetKind = "typo" }), "invalidRequest");
            ToolError(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view, lineId = "orphan" }), "invalidRequest");
            ToolError(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view, applicationId = "wrong" }), "invalidRequest");
        }
        var history = Data(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view = "history" }));
        Assert.False(history.GetProperty("canUndo").GetBoolean());
        var page = Data(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view = "resources", limit = 1 }));
        Assert.DoesNotContain("contentUrl", page.GetRawText());
        Assert.DoesNotContain("assetId", page.GetRawText());
        Assert.True(page.GetProperty("resources").GetArrayLength() <= 1);
        var waveform = Data(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view = "waveform" }));
        Assert.True(waveform.GetProperty("waveform").TryGetProperty("available", out _));
        ToolError(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view = "measurements", timeUs = "-1" }), "invalidRequest");
        ToolError(await Invoke(agent, read, new { bindingId, expectedRevision = "0", view = "waveformPeaks" }), "invalidRequest");
        foreach (string view in new[] { "style", "history", "resources", "waveform", "waveformPeaks", "fonts" })
            ToolError(await Invoke(agent, read, query with { expectedRevision = "99", view = view }), "revisionConflict");
    }

    [Fact]
    public async Task StyleEvaluationUsesGuiScenariosAndRejectsOverBudgetOrStaleRequests()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f));
        string? bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var query = new { bindingId, expectedRevision = "0", kind = "styleExpression",
            source = "hardStops(performer.colors ?? [#fff])", expectedResult = "stops" };
        const string tool = "mako_evaluate";
        var result = Data(await Invoke(agent, tool, query));
        Assert.True(result.GetProperty("valid").GetBoolean());
        Assert.True(result.GetProperty("usesPerformer").GetBoolean());
        Assert.Equal(4, result.GetProperty("results").GetArrayLength());
        ToolError(await Invoke(agent, tool, query with { source = new string('x', 32768) }), "resourceTooLarge");
        ToolError(await Invoke(agent, tool, query with { expectedRevision = "1" }), "revisionConflict");
        ToolError(await Invoke(agent, tool, new { bindingId, expectedRevision = "1", kind = "font", text = "字幕" }), "revisionConflict");
        ToolError(await Invoke(agent, tool, query with { bindingId = "wrong" }), "unauthorizedClient");
    }
}
