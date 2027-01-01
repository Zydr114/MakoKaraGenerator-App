using System.Net;
using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task FixedReviewDraftsArePrivateAndAReconnectedAgentRequiresExplicitReconciliation()
    {
        await using var f = await Fixture.Create(exportFixture: true, analysisFixture: true,
            injectedFactory: new WorkerRenderFrameSessionFactory(new(FindWorkerApphost())));
        string path = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        string journal = path + "/collaboration";
        var first = await Issue(f, true, local: true);
        await using var agent = await Connect(first);
        string bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
        var start = new { bindingId, operationId = "start", expectedRevision = "0" };
        var round = Data(await Invoke(agent, "mako_round_begin", start));
        string roundId = round.GetProperty("roundId").GetString()!;
        var publish = new { bindingId, roundId, operationId = "publish", expectedRevision = "0" };
        var sent = Data(await Invoke(agent, "mako_round_publish", publish));
        Assert.Equal("pending", sent.GetProperty("state").GetString());
        Assert.Equal(sent.GetRawText(), Data(await Invoke(agent, "mako_round_publish", publish)).GetRawText());
        ToolError(await Invoke(agent, "mako_round_begin", start with { operationId = "rush" }), "sessionConflict");
        async Task<ReviewRoundDto> Head() => Assert.Single((await f.Http.GetFromJsonAsync<CollaborationResponse>(journal, Json))!.Rounds);
        using var human = await f.Http.PostAsJsonAsync(path + "/commands", new
        {
            expectedRevision = "0", requestId = "human", hostInstanceId = "host", validUntilUtc = f.Metadata().ValidUntilUtc,
            command = new { type = "project.rename", name = "manual" },
        });
        human.EnsureSuccessStatusCode();
        ReviewRoundDto pending = await Head();
        Assert.Equal("pending", pending.State);
        Assert.Equal("0", pending.ProjectRevision);
        Assert.Null(pending.Film);
        Assert.Equal(0, f.Exporter.Calls);
        Assert.False(f.Validation.Entered.Task.IsCompleted);
        string artifactId = pending.Preview!.ArtifactId;
        Assert.Equal(artifactId, sent.GetProperty("preview").GetProperty("artifactId").GetString());
        var url = journal + "/previews/" + artifactId + "/frames/";
        using var media = await f.Http.GetAsync(url + "5");
        Assert.True(media.IsSuccessStatusCode, media.IsSuccessStatusCode ? null : await media.Content.ReadAsStringAsync());
        Assert.Equal("image/png", media.Content.Headers.ContentType!.MediaType);
        var png = await media.Content.ReadAsByteArrayAsync();
        Assert.Equal("PNG"u8.ToArray(), png[1..4]);
        using var invalidFrame = await f.Http.GetAsync(url + pending.Preview.FrameCount);
        Assert.Equal(HttpStatusCode.BadRequest, invalidFrame.StatusCode);
        using var query = await f.Http.GetAsync(url + "5?width=1000");
        Assert.Equal(HttpStatusCode.BadRequest, query.StatusCode);
        using var missing = await f.Http.GetAsync(journal + "/previews/not-this-preview/frames/5");
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        using var wrongProject = await f.Http.GetAsync("/api/v1/project-sessions/other/collaboration/previews/" + artifactId + "/frames/5");
        Assert.Equal(HttpStatusCode.NotFound, wrongProject.StatusCode);
        var frameRequest = new { bindingId, roundId, artifactId, frameIndex = 5 };
        ToolError(await Invoke(agent, "mako_review_frame", frameRequest with { roundId = "other" }), "resourceNotFound");
        ToolError(await Invoke(agent, "mako_review_frame", frameRequest with { frameIndex = -1 }), "invalidRequest");
        var frame = await Invoke(agent, "mako_review_frame", frameRequest);
        Assert.Equal("166666", Data(frame).GetProperty("timeUs").GetString());
        Assert.Equal(png, Assert.Single(frame.Content.OfType<ImageContentBlock>()).DecodedData.ToArray());
        Assert.Equal(0, f.Previews.Count);
        var note = new ReviewNoteDto("note", "private note", "change", "region", 5, new(.1, .1, .5, .5),
            "primary", "line", NodeId: "node", TokenId: "token", ClipId: "clip", EndFrameIndex: 8);
        var draft = new ReviewChangeRequest(roundId, pending.ReviewRevision, "draft", f.Metadata(), [note], "feedback");
        using var invalid = await f.Http.PostAsJsonAsync(journal, draft with
        {
            Metadata = f.Metadata(), Notes = [note with { Region = new(.9, .1, .5, .5) }],
        });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using var invalidToken = await f.Http.PostAsJsonAsync(journal, draft with
        {
            Metadata = f.Metadata(), Notes = [note with { BranchId = null, LineId = null }],
        });
        Assert.Equal(HttpStatusCode.BadRequest, invalidToken.StatusCode);
        foreach (var bad in new[]
        {
            note with { FrameIndex = null, Region = null, Scope = "project" },
            note with { EndFrameIndex = 5 }, note with { EndFrameIndex = 4 },
            note with { EndFrameIndex = pending.Preview.FrameCount },
        })
        {
            using var rejected = await f.Http.PostAsJsonAsync(journal, draft with { Metadata = f.Metadata(), Notes = [bad] });
            Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        }
        using var saved = await f.Http.PostAsJsonAsync(journal, draft);
        saved.EnsureSuccessStatusCode();
        using var conflict = await f.Http.PostAsJsonAsync(journal, draft with { Metadata = f.Metadata() });
        Assert.Equal(HttpStatusCode.Conflict, conflict.StatusCode);
        Assert.Equal(sent.GetRawText(), Data(await Invoke(agent, "mako_round_publish", publish)).GetRawText());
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
        Assert.Equal(8, published.GetProperty("notes")[0].GetProperty("endFrameIndex").GetInt32());
        Assert.Equal("266666", published.GetProperty("notes")[0].GetProperty("endTimeUs").GetString());
        Assert.Equal("node", published.GetProperty("notes")[0].GetProperty("nodeId").GetString());
        Assert.Equal("token", published.GetProperty("notes")[0].GetProperty("tokenId").GetString());
        Assert.Equal("clip", published.GetProperty("notes")[0].GetProperty("clipId").GetString());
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
    public async Task CanPublishWithoutAnExporterOrValidationWorker()
    {
        await using var f = await Fixture.Create(enabled: false);
        await using var agent = await Connect(await Issue(f, true));
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var round = Data(await Invoke(agent, "mako_round_begin", new { bindingId, operationId = "start", expectedRevision = "0" }));
        var roundId = round.GetProperty("roundId").GetString();
        var result = Data(await Invoke(agent, "mako_round_publish", new { bindingId, roundId, operationId = "publish", expectedRevision = "0" }));
        Assert.Equal("pending", result.GetProperty("state").GetString());
        Assert.Equal(90, result.GetProperty("preview").GetProperty("frameCount").GetInt32());
        var status = Data(await Invoke(agent, "mako_status", new { bindingId }));
        Assert.Equal("pending", status.GetProperty("review").GetProperty("state").GetString());
    }
}
