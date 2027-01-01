using System.Globalization;
using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task DedicatedListenerExposesOnlyMcpAndValidatesItsOwnHost()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f, local: true);
        using var http = new HttpClient { BaseAddress = new Uri(grant.Endpoint) };
        using var wrongPort = await f.Http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.NotFound, wrongPort.StatusCode);
        using var health = await http.GetAsync("/api/v1/health/live");
        Assert.Equal(HttpStatusCode.NotFound, health.StatusCode);
        using var status = await http.GetAsync(StatusPath);
        Assert.Equal(HttpStatusCode.NotFound, status.StatusCode);
        using var query = await http.PostAsJsonAsync("/mcp?token=none", new { });
        Assert.Equal(HttpStatusCode.BadRequest, query.StatusCode);
        http.DefaultRequestHeaders.Host = f.Http.BaseAddress!.Authority;
        using var spoofed = await http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.Forbidden, spoofed.StatusCode);
        http.DefaultRequestHeaders.Host = null;
        http.DefaultRequestHeaders.Add("Sec-Fetch-Site", "none");
        using var browser = await http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.Forbidden, browser.StatusCode);
    }

    [Fact]
    public async Task PortConflictNeverMigratesOrPublishesAGrantAndOnlyLastRevocationStopsListening()
    {
        await using var first = await Fixture.Create();
        await using var second = await Fixture.Create();
        int port = FreeMcpPort();
        var local = await Issue(first, local: true, port: port);
        var bearer = await Issue(first);
        Assert.Equal(local.Endpoint, bearer.Endpoint);
        using var occupied = await second.Http.PostAsJsonAsync(GrantsPath,
            new McpCreateGrantRequest(second.Project.ProjectSessionId, false, second.Metadata(), Port: port));
        Assert.Equal(HttpStatusCode.Conflict, occupied.StatusCode);
        Assert.Equal("port", (await occupied.Content.ReadFromJsonAsync<BackendErrorResponse>(Json))!.Field);
        var status = (await second.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!;
        Assert.Empty(status.Grants);
        Assert.Equal(27643, status.Port);
        using var changed = await first.Http.PostAsJsonAsync(GrantsPath,
            new McpCreateGrantRequest(first.Project.ProjectSessionId, false, first.Metadata(), Port: FreeMcpPort()));
        Assert.Equal(HttpStatusCode.Conflict, changed.StatusCode);

        using var revoked = await first.Http.DeleteAsync(GrantsPath + "/" + local.Grant.GrantId);
        Assert.Single((await revoked.Content.ReadFromJsonAsync<McpStatusResponse>())!.Grants);
        using var http = new HttpClient { BaseAddress = new Uri(local.Endpoint) };
        using var blocked = await http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.Unauthorized, blocked.StatusCode);
        await using (var agent = await Connect(bearer))
            Assert.False(Data(await agent.CallToolAsync("mako_attach")).GetProperty("local").GetBoolean());
        using var last = await first.Http.DeleteAsync(GrantsPath + "/" + bearer.Grant.GrantId);
        last.EnsureSuccessStatusCode();
        var acquired = await Issue(second, local: true, port: port);
        Assert.Equal(local.Endpoint, acquired.Endpoint);
        await using var next = await Connect(acquired);
        Assert.Equal(second.Project.ProjectSessionId, Data(await next.CallToolAsync("mako_attach"))
            .GetProperty("project").GetProperty("projectSessionId").GetString());
    }

    [Fact]
    public async Task PortPreferenceDoesNotAuthorizeOrReopenOnReceiptReplay()
    {
        await using var f = await Fixture.Create();
        int port = FreeMcpPort();
        Directory.CreateDirectory(f.Projects.McpCollaborationRoot);
        string path = Path.Combine(f.Projects.McpCollaborationRoot, "mcp-port");
        await File.WriteAllTextAsync(path, port.ToString(CultureInfo.InvariantCulture));
        var status = (await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!;
        Assert.Equal(port, status.Port);
        Assert.Empty(status.Grants);
        using (var reservation = new TcpListener(IPAddress.Loopback, port)) reservation.Start();
        var request = new McpCreateGrantRequest(f.Project.ProjectSessionId, true, f.Metadata(), Local: true);
        using var response = await f.Http.PostAsJsonAsync(GrantsPath, request);
        var grant = (await response.Content.ReadFromJsonAsync<McpCreateGrantResponse>())!;
        Assert.Equal(port, new Uri(grant.Endpoint).Port);
        using var revoke = await f.Http.DeleteAsync(GrantsPath + "/" + grant.Grant.GrantId);
        revoke.EnsureSuccessStatusCode();
        using var oldPort = new TcpListener(IPAddress.Loopback, port);
        oldPort.Start();
        int selected = FreeMcpPort();
        var replacement = await Issue(f, port: selected);
        using var retry = await f.Http.PostAsJsonAsync(GrantsPath, request);
        Assert.Equal(grant, await retry.Content.ReadFromJsonAsync<McpCreateGrantResponse>());
        status = (await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!;
        Assert.Equal(replacement.Grant.GrantId, Assert.Single(status.Grants).GrantId);
        Assert.Equal(selected, status.Port);
        Assert.Equal(selected.ToString(CultureInfo.InvariantCulture), await File.ReadAllTextAsync(path));
        await using var reconnected = await Connect(replacement);
        Assert.False(Data(await reconnected.CallToolAsync("mako_attach")).GetProperty("local").GetBoolean());
    }

    [Fact]
    public async Task HostShutdownImmediatelyReleasesAnActiveListener()
    {
        int port = FreeMcpPort();
        await using (var host = await Fixture.Create())
        {
            var grant = await Issue(host, local: true, port: port);
            await using var connected = await Connect(grant);
            Assert.True(Data(await connected.CallToolAsync("mako_attach")).GetProperty("local").GetBoolean());
        }
        using var probe = new TcpListener(IPAddress.Loopback, port);
        probe.Start();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1023)]
    [InlineData(65536)]
    public async Task InvalidPortsNeverBindOrOverwriteProfile(int port)
    {
        await using var f = await Fixture.Create();
        Directory.CreateDirectory(f.Projects.McpCollaborationRoot);
        string path = Path.Combine(f.Projects.McpCollaborationRoot, "mcp-port");
        await File.WriteAllTextAsync(path, "99999");
        using var response = await f.Http.PostAsJsonAsync(GrantsPath,
            new McpCreateGrantRequest(f.Project.ProjectSessionId, false, f.Metadata(), Port: port));
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var status = (await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!;
        Assert.Equal(27643, status.Port);
        Assert.Empty(status.Grants);
        Assert.Equal("99999", await File.ReadAllTextAsync(path));
    }

    [Theory]
    [InlineData("lease")]
    [InlineData("project")]
    [InlineData("detach")]
    public async Task PortIsReleasedWithoutPollingTheGui(string cause)
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f, local: true);
        if (cause == "lease") f.Clock.Advance(301);
        else if (cause == "project")
        {
            var close = await f.Projects.StartCloseAsync(f.Client.ClientId, f.Project.ProjectSessionId,
                new("0", "discard", Metadata: f.Metadata()));
            Assert.True(close.Accepted);
            await WaitUntil(() => f.Projects.ReadJob(f.Client.ClientId, close.Response!.JobId).Response!.State == "succeeded");
        }
        else
        {
            await using var agent = await Connect(grant);
            string bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
            Assert.True(Data(await Invoke(agent, "mako_detach", new { bindingId })).GetProperty("detached").GetBoolean());
        }
        int port = new Uri(grant.Endpoint).Port;
        await WaitUntil(() =>
        {
            using var probe = new TcpListener(IPAddress.Loopback, port);
            try { probe.Start(); return true; }
            catch (SocketException) { return false; }
        });
    }
}
