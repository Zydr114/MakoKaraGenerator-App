using System.Net;
using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task FixedReviewDraftsArePrivateAndAReconnectedAgentRequiresExplicitReconciliation()
    {
        await using var f = await Fixture.Create(exportFixture: true, analysisFixture: true);
        string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        string journal = path + "/collaboration";
        var first = await Issue(f, true, local: true);
        await using var agent = await Connect(first);
        string bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
        var start = new { bindingId, operationId = "start", expectedRevision = "0" };
        var round = Data(await Invoke(agent, "mako_round_begin", start));
        string roundId = round.GetProperty("roundId").GetString()!;
        var publish = new { bindingId, roundId, operationId = "publish", expectedRevision = "0", summary = "first" };
        f.Validation.Release.SetResult();
        Assert.Equal("rendering", Data(await Invoke(agent, "mako_round_publish", publish)).GetProperty("state").GetString());
        Assert.Equal("rendering", Data(await Invoke(agent, "mako_round_publish", publish)).GetProperty("state").GetString());
        ToolError(await Invoke(agent, "mako_round_begin", start with { operationId = "rush" }), "sessionConflict");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        async Task<ReviewRoundDto> Head() => Assert.Single((await f.Http.GetFromJsonAsync<CollaborationResponse>(journal, Json))!.Rounds);
        while (!f.Exporter.Entered.Task.IsCompleted)
        {
            var state = await Head();
            Assert.True(state.State == "rendering", state.Error);
            await Task.Delay(25, timeout.Token);
        }
        using var human = await f.Http.PostAsJsonAsync(path + "/commands", new
        {
            expectedRevision = "0", requestId = "human", hostInstanceId = "host", validUntilUtc = f.Metadata().ValidUntilUtc,
            command = new { type = "project.rename", name = "manual" },
        });
        f.Exporter.Release.SetResult();
        human.EnsureSuccessStatusCode();
        ReviewRoundDto pending;
        do { await Task.Delay(25, timeout.Token); pending = await Head(); } while (pending.State == "rendering");
        Assert.True(pending.State == "pending", pending.Error);
        Assert.Equal("0", pending.ProjectRevision);
        Assert.Equal(1, f.Exporter.Calls);
        var url = journal + "/media/" + pending.Film!.ArtifactId;
        using HttpRequestMessage request = new(HttpMethod.Get, url);
        request.Headers.Range = new(1, 3);
        using var media = await f.Http.SendAsync(request);
        Assert.Equal(HttpStatusCode.PartialContent, media.StatusCode);
        Assert.Equal(ExportExecutor.Bytes[1..4], await media.Content.ReadAsByteArrayAsync());
        using var missing = await f.Http.GetAsync(journal + "/media/not-this-film");
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);

        var note = new ReviewNoteDto("note", "private note", "change", "region", 5, new(.1, .1, .5, .5));
        var draft = new ReviewChangeRequest(roundId, pending.ReviewRevision, "draft", f.Metadata(), [note], "feedback");
        using var invalid = await f.Http.PostAsJsonAsync(journal, draft with
        {
            Metadata = f.Metadata(), Notes = [note with { Region = new(.9, .1, .5, .5) }],
        });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using var saved = await f.Http.PostAsJsonAsync(journal, draft);
        saved.EnsureSuccessStatusCode();
        using var conflict = await f.Http.PostAsJsonAsync(journal, draft with { Metadata = f.Metadata() });
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        var hidden = Data(await Invoke(agent, "mako_review_read", new { bindingId }));
        Assert.Equal(0, hidden.GetProperty("total").GetInt32());
        Assert.DoesNotContain("private note", hidden.GetRawText(), StringComparison.Ordinal);
        Assert.DoesNotContain("feedback\"", hidden.GetRawText().Replace("\"feedback\":null", "", StringComparison.Ordinal), StringComparison.Ordinal);
        Assert.DoesNotContain(await agent.ListToolsAsync(), tool => tool.Name.Contains("approve", StringComparison.Ordinal));
        using var disconnect = await f.Http.DeleteAsync(GrantsPath + "/" + first.Grant.GrantId);
        disconnect.EnsureSuccessStatusCode();
        var stored = await Head();
        Assert.Equal(note, Assert.Single(stored.Notes));
        using var submit = await f.Http.PostAsJsonAsync(journal, new ReviewChangeRequest(roundId, stored.ReviewRevision, "submit", f.Metadata()));
        submit.EnsureSuccessStatusCode();
        await using var agent2 = await Connect(await Issue(f, true, local: true));
        var second = Data(await agent2.CallToolAsync("mako_attach"));
        Assert.True(second.GetProperty("review").GetProperty("needsReconcile").GetBoolean());
        bindingId = second.GetProperty("bindingId").GetString()!;
        var published = Data(await Invoke(agent2, "mako_review_read", new { bindingId }));
        Assert.Equal("private note", published.GetProperty("notes")[0].GetProperty("text").GetString());
        Assert.Equal("166666", published.GetProperty("notes")[0].GetProperty("timeUs").GetString());
        var next = new { bindingId, parentRoundId = roundId, submittedReviewRevision = (await Head()).ReviewRevision,
            expectedRevision = "1", operationId = "next" };
        ToolError(await Invoke(agent2, "mako_round_begin", next), "revisionConflict");
        using var align = await f.Http.PostAsJsonAsync(journal,
            new ReviewChangeRequest(roundId, next.submittedReviewRevision, "align", f.Metadata(), ExpectedRevision: "1"));
        align.EnsureSuccessStatusCode();
        string submittedReviewRevision = (await Head()).ReviewRevision;
        Data(await Invoke(agent2, "mako_review_reply", new { bindingId, roundId, submittedReviewRevision,
            operationId = "reply", annotationId = "note", text = "will change" }));
        Assert.Equal("will change", Assert.Single((await Head()).Replies).Text);
        var created = Data(await Invoke(agent2, "mako_round_begin", next with { submittedReviewRevision = submittedReviewRevision, operationId = "confirmed" }));
        Assert.Equal(roundId, created.GetProperty("parentRoundId").GetString());
    }

    [Fact]
    public async Task UnavailableExportNeverPublishesAnEmptyFilmOrLocksTheProject()
    {
        await using var f = await Fixture.Create(enabled: false);
        await using var agent = await Connect(await Issue(f, true));
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var round = Data(await Invoke(agent, "mako_round_begin", new { bindingId, operationId = "start", expectedRevision = "0" }));
        var roundId = round.GetProperty("roundId").GetString();
        Data(await Invoke(agent, "mako_round_publish", new { bindingId, roundId, operationId = "publish", expectedRevision = "0", summary = "failed" }));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        while (true)
        {
            var status = Data(await Invoke(agent, "mako_status", new { bindingId }));
            if (status.GetProperty("review").GetProperty("state").GetString() == "failed")
            {
                Assert.Equal(roundId, status.GetProperty("round").GetProperty("roundId").GetString());
                break;
            }
            await Task.Delay(25, timeout.Token);
        }
    }
}
