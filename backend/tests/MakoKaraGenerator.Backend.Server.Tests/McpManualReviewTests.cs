using System.Net;
using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task ManualReviewRequiresPausedTakeoverAndBlocksStaleAgentEditsAfterResume()
    {
        await using var f = await Fixture.Create(enabled: false);
        var grant = await Issue(f, true);
        await using var agent = await Connect(grant);
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var begin = Data(await Invoke(agent, "mako_round_begin", new { bindingId, operationId = "begin", expectedRevision = "0" }));
        var roundId = begin.GetProperty("roundId").GetString();
        string journal = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}/collaboration";
        string pause = GrantsPath + "/" + grant.Grant.GrantId + "/pause";
        var start = new ReviewChangeRequest(Guid.NewGuid().ToString(), "0", "start", f.Metadata(), ExpectedRevision: "0");
        using var busy = await f.Http.PostAsJsonAsync(journal, start);
        Assert.Equal(HttpStatusCode.Conflict, busy.StatusCode);
        using var paused = await f.Http.PostAsJsonAsync(pause, new McpPauseRequest(true, f.Metadata()));
        paused.EnsureSuccessStatusCode();
        using var invalid = await f.Http.PostAsJsonAsync(journal, start with { Metadata = f.Metadata(), ExpectedRevision = "9" });
        Assert.Equal(HttpStatusCode.Conflict, invalid.StatusCode);
        Assert.Equal(roundId, Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).ActiveRoundId);
        var takeover = start with { Metadata = f.Metadata() };
        using var created = await f.Http.PostAsJsonAsync(journal, takeover);
        created.EnsureSuccessStatusCode();
        var head = Assert.Single((await created.Content.ReadFromJsonAsync<CollaborationResponse>(Json))!.Rounds);
        Assert.Equal(start.RoundId, head.RoundId);
        Assert.Equal("pending", head.State);
        Assert.NotNull(head.Preview);
        Assert.Null(Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).ActiveRoundId);
        using var resumed = await f.Http.PostAsJsonAsync(pause, new McpPauseRequest(false, f.Metadata()));
        resumed.EnsureSuccessStatusCode();
        ToolError(await Invoke(agent, "mako_round_publish", new { bindingId, roundId, operationId = "late", expectedRevision = "0" }),
            "sessionConflict");
        ToolError(await Invoke(agent, "mako_round_begin", new { bindingId, operationId = "early", expectedRevision = "0" }),
            "sessionConflict");
        var read = Data(await Invoke(agent, "mako_review_read", new { bindingId }));
        Assert.Equal(head.Preview.ArtifactId, read.GetProperty("preview").GetProperty("artifactId").GetString());
    }

    [Fact]
    public async Task ManualReviewReusesPendingSourceAndPreservesPriorFeedbackAcrossNewRevisions()
    {
        await using var f = await Fixture.Create(enabled: false);
        string project = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}";
        string journal = project + "/collaboration";
        ReviewChangeRequest Start(string revision) =>
            new(Guid.NewGuid().ToString(), "0", "start", f.Metadata(), ExpectedRevision: revision);
        async Task<ReviewRoundDto[]> Send(ReviewChangeRequest request)
        {
            using var response = await f.Http.PostAsJsonAsync(journal, request);
            response.EnsureSuccessStatusCode();
            return (await response.Content.ReadFromJsonAsync<CollaborationResponse>(Json))!.Rounds;
        }
        foreach (var invalid in new[]
        {
            Start("0") with { ExpectedReviewRevision = "1" }, Start("0") with { RoundId = "invalid" },
            Start("0") with { ExpectedRevision = null }, Start("0") with { Notes = [] }, Start("0") with { Feedback = "draft" },
        })
        {
            using var response = await f.Http.PostAsJsonAsync(journal, invalid);
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        }
        var start = Start("0");
        var first = Assert.Single(await Send(start));
        Assert.Equal(first.Preview, Assert.Single(await Send(start)).Preview);
        Assert.Equal(first.Preview, Assert.Single(await Send(Start("0"))).Preview);
        var draft = Assert.Single(await Send(new(first.RoundId, first.ReviewRevision, "draft", f.Metadata(), [], "第一轮意见")));
        using var edited = await f.Http.PostAsJsonAsync(project + "/commands", new
        {
            expectedRevision = "0", requestId = "edit", hostInstanceId = "host", validUntilUtc = f.Metadata().ValidUntilUtc,
            command = new { type = "project.rename", name = "updated" },
        });
        edited.EnsureSuccessStatusCode();
        using var blocked = await f.Http.PostAsJsonAsync(journal, Start("1"));
        Assert.Equal(HttpStatusCode.Conflict, blocked.StatusCode);
        var submitted = Assert.Single(await Send(new(first.RoundId, draft.ReviewRevision, "submit", f.Metadata())));
        var second = await Send(Start("1"));
        Assert.Equal(2, second.Length);
        Assert.Equal("第一轮意见", second[1].Feedback);
        Assert.Equal(submitted.RoundId, second[0].ParentRoundId);
        Assert.NotEqual(submitted.Preview!.SourceSha256, second[0].Preview!.SourceSha256);
        await Send(new(second[0].RoundId, second[0].ReviewRevision, "approve", f.Metadata()));
        var third = await Send(Start("1"));
        Assert.Equal(3, third.Length);
        Assert.Equal("approved", third[1].State);
        Assert.Equal(second[0].RoundId, third[0].ParentRoundId);
        Assert.Equal("pending", third[0].State);
    }
}
