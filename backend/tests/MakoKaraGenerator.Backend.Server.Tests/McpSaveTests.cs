using System.Net;
using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task SaveGrantRequiresEditAndExplicitDestinationAndKeepsPrivateHandlesOutOfMcp()
    {
        await using var f = await Fixture.Create();
        var id = f.Project.ProjectSessionId;
        var port = FreeMcpPort();
        using var handleResponse = await f.Http.PostAsJsonAsync("/api/v1/file-handles",
            new FileHandleRequest("preview-test-root", "private-destination", Metadata: f.Metadata()), Json);
        var handle = (await handleResponse.Content.ReadFromJsonAsync<FileHandleResponse>(Json))!.HandleId;
        McpCreateGrantRequest request = new(id, true, f.Metadata(), Port: port, AllowSave: true, SaveTargetHandleId: handle);
        foreach (var invalid in new[] { request with { AllowEdit = false }, request with { AllowSave = false },
            request with { SaveTargetHandleId = "invalid" } })
        {
            using var rejected = await f.Http.PostAsJsonAsync(GrantsPath, invalid with { Metadata = f.Metadata() });
            Assert.False(rejected.IsSuccessStatusCode);
        }
        using var saved = await f.Http.PostAsJsonAsync(GrantsPath, request);
        Assert.Equal(HttpStatusCode.Created, saved.StatusCode);
        Assert.DoesNotContain(handle, await saved.Content.ReadAsStringAsync());
        var issued = (await saved.Content.ReadFromJsonAsync<McpCreateGrantResponse>())!;
        Assert.True(issued.Grant.AllowSave);
        await using var agent = await Connect(issued);
        var attached = Data(await agent.CallToolAsync("mako_attach"));
        Assert.True(attached.GetProperty("allowSave").GetBoolean());
        Assert.DoesNotContain(handle, attached.GetRawText());
        var bindingId = attached.GetProperty("bindingId").GetString();
        var round = Data(await Invoke(agent, "mako_round_begin", new { bindingId, expectedRevision = "0", operationId = "start" }));
        var input = new { bindingId, roundId = round.GetProperty("roundId").GetString(), expectedRevision = "0",
            operationId = "save", kind = "save" };
        var jobId = Data(await Invoke(agent, "mako_job_start", input)).GetProperty("jobId").GetString();
        Assert.Equal(jobId, Data(await Invoke(agent, "mako_job_start", input)).GetProperty("jobId").GetString());
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        while (true)
        {
            var job = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId })).GetProperty("job");
            Assert.DoesNotContain("private-destination", job.GetRawText());
            if (job.GetProperty("state").GetString() is "succeeded" or "failed" or "cancelled")
            {
                Assert.Equal("succeeded", job.GetProperty("state").GetString());
                break;
            }
            await Task.Delay(25, timeout.Token);
        }
        var result = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "result" }));
        Assert.Equal("0", result.GetProperty("report").GetProperty("savedProjectRevision").GetString());
        Assert.Contains("private-destination", (await f.Projects.ReadSummaryAsync(f.Client.ClientId, id))!.DisplayPath);
    }
}
