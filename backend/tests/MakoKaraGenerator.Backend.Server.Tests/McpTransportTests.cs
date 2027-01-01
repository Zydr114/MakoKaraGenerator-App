using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests : PreviewTransportTestBase
{
    private const string GrantsPath = "/api/v1/mcp/grants";
    private const string StatusPath = "/api/v1/mcp/status";

    private static int FreeMcpPort()
    {
        using var socket = new TcpListener(IPAddress.Loopback, 0);
        socket.Start();
        int port = ((IPEndPoint)socket.LocalEndpoint).Port;
        return port == 27643 ? FreeMcpPort() : port;
    }

    private static async Task<McpCreateGrantResponse> Issue(Fixture f, bool edit = false, bool allowLibrary = false,
        bool local = false, int? port = null)
    {
        var status = (await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!;
        port ??= status.Grants.Length == 0 ? FreeMcpPort() : status.Port;
        McpCreateGrantRequest request = new(f.Project.ProjectSessionId, edit, f.Metadata(), local, allowLibrary, port);
        using var response = await f.Http.PostAsJsonAsync(GrantsPath, request);
        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        var result = (await response.Content.ReadFromJsonAsync<McpCreateGrantResponse>())!;
        using var retry = await f.Http.PostAsJsonAsync(GrantsPath, request);
        Assert.Equal(result, await retry.Content.ReadFromJsonAsync<McpCreateGrantResponse>());
        Assert.Equal($"http://127.0.0.1:{port}/mcp", result.Endpoint);
        Assert.NotEqual(f.Http.BaseAddress!.Port, port);
        return result;
    }

    private static async Task<McpClient> Connect(McpCreateGrantResponse grant)
    {
        var transport = new HttpClientTransport(new HttpClientTransportOptions
        {
            Endpoint = new(grant.Endpoint),
            TransportMode = HttpTransportMode.StreamableHttp,
            AdditionalHeaders = grant.Grant.Local ? null : new Dictionary<string, string> { ["Authorization"] = "Bearer " + grant.Token }
        });
        return await McpClient.CreateAsync(transport);
    }

    private static JsonElement Data(CallToolResult result)
    {
        Assert.False(result.IsError ?? false, string.Join(",", result.Content.OfType<TextContentBlock>().Select(x => x.Text)));
        return result.StructuredContent!.Value;
    }

    [Fact]
    public async Task AgentSeesUnsavedEditsOnlyAfterAttachAndDetectsStaleWindows()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f);
        await using var agent = await Connect(grant);
        var tools = await agent.ListToolsAsync();
        Assert.Contains(tools, t => t.Name == "mako_project_read");
        Assert.False(Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).Attached);
        var project = f.Project.ProjectSessionId;
        var lines = await f.Projects.ReadLyricsWindowAsync(f.Client.ClientId, project, "primary", "0");
        string line = lines.Response!.Lines[0].Id;
        using var write = await f.Http.PostAsJsonAsync($"/api/v1/project-sessions/{project}/commands", new
        {
            expectedRevision = "0",
            requestId = "unsaved", hostInstanceId = "host", validUntilUtc = f.Metadata().ValidUntilUtc,
            command = new { type = "lyrics.setLineText", target = new { branchId = "primary", lineId = line }, text = "unsaved!" },
        });
        write.EnsureSuccessStatusCode();
        var attached = Data(await agent.CallToolAsync("mako_attach"));
        Assert.True(attached.GetProperty("project").GetProperty("isDirty").GetBoolean());
        Assert.False(attached.GetProperty("project").TryGetProperty("displayPath", out _));
        var status = await f.Http.GetStringAsync(StatusPath);
        Assert.DoesNotContain(grant.Token, status, StringComparison.Ordinal);
        Assert.True(Assert.Single(JsonSerializer.Deserialize<McpStatusResponse>(status, Json)!.Grants).Attached);
        var args = new Dictionary<string, object?>
        {
            ["bindingId"] = attached.GetProperty("bindingId").GetString(), ["view"] = "lyrics",
            ["expectedRevision"] = "0", ["branchId"] = "primary",
        };
        var conflict = await agent.CallToolAsync("mako_project_read", args);
        Assert.True(conflict.IsError);
        Assert.Equal("revisionConflict", conflict.StructuredContent!.Value.GetProperty("code").GetString());
        args["expectedRevision"] = "1";
        var read = Data(await agent.CallToolAsync("mako_project_read", args));
        Assert.Equal("unsaved!", read.GetProperty("lines")[0].GetProperty("text").GetString());
        args["bindingId"] = "other";
        Assert.True((await agent.CallToolAsync("mako_project_read", args)).IsError);
    }

    [Fact]
    public async Task RejectsCrossProtocolCredentialsInvalidOriginAndRevokedGrants()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f, true);
        using var second = await f.Http.PostAsJsonAsync(GrantsPath, new McpCreateGrantRequest(f.Project.ProjectSessionId, true, f.Metadata()));
        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        using HttpClient http = new() { BaseAddress = new(grant.Endpoint) };
        http.DefaultRequestHeaders.Authorization = new("Bearer", f.Client.AccessToken);
        using var gui = await http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.Unauthorized, gui.StatusCode);
        http.DefaultRequestHeaders.Authorization = new("Bearer", grant.Token);
        http.DefaultRequestHeaders.Add("Origin", "https://invalid.example");
        using var origin = await http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.Forbidden, origin.StatusCode);
        http.DefaultRequestHeaders.Remove("Origin");
        http.DefaultRequestHeaders.Add("X-Mako-Client-Id", f.Client.ClientId);
        using var cross = await http.GetAsync(new Uri(f.Http.BaseAddress!, StatusPath));
        Assert.Equal(HttpStatusCode.Unauthorized, cross.StatusCode);
        http.DefaultRequestHeaders.Remove("X-Mako-Client-Id");
        using var revoked = await f.Http.DeleteAsync(GrantsPath + "/" + grant.Grant.GrantId);
        Assert.Empty((await revoked.Content.ReadFromJsonAsync<McpStatusResponse>())!.Grants);
        await Assert.ThrowsAsync<HttpRequestException>(() => http.PostAsJsonAsync("/mcp", new { }));
    }

    [Fact]
    public async Task LocalAccessIsExplicitReattachableAndIsolatedFromWebRequestsAndStaleTokens()
    {
        await using var f = await Fixture.Create(leaseSeconds: 25000);
        using var disabled = await f.Http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.NotFound, disabled.StatusCode);
        var local = await Issue(f, true, true, true);
        using HttpClient http = new() { BaseAddress = new(local.Endpoint) };
        Assert.Empty(local.Token);
        Assert.Equal(local.Endpoint, Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).Endpoint);
        using var duplicate = await f.Http.PostAsJsonAsync(GrantsPath, new McpCreateGrantRequest(f.Project.ProjectSessionId, false, f.Metadata(), Local: true));
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        http.DefaultRequestHeaders.Add("Origin", f.Http.BaseAddress!.GetLeftPart(UriPartial.Authority));
        using var browser = await http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.Forbidden, browser.StatusCode);
        http.DefaultRequestHeaders.Remove("Origin");
        http.DefaultRequestHeaders.Authorization = new("Bearer", "invalid");
        using var stale = await http.PostAsJsonAsync("/mcp", new { });
        Assert.Equal(HttpStatusCode.Unauthorized, stale.StatusCode);
        http.DefaultRequestHeaders.Authorization = null;
        string? binding;
        string? activeRound;
        await using (var first = await Connect(local))
        {
            var info = Data(await first.CallToolAsync("mako_attach"));
            binding = info.GetProperty("bindingId").GetString();
            Assert.True(info.GetProperty("allowLibrary").GetBoolean());
            activeRound = Data(await Invoke(first, "mako_round_begin",
                new { bindingId = binding, expectedRevision = "0", operationId = "before-reconnect" })).GetProperty("roundId").GetString();
        }
        f.Clock.Advance(15000);
        f.Resume();
        await using var again = await Connect(local);
        Assert.Equal(binding, Data(await again.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString());
        Assert.Equal(activeRound, Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).ActiveRoundId);
        using var revoke = await f.Http.DeleteAsync(GrantsPath + "/" + local.Grant.GrantId);
        revoke.EnsureSuccessStatusCode();
        await Assert.ThrowsAsync<HttpRequestException>(() => http.PostAsJsonAsync("/mcp", new { }));
    }

    [Fact]
    public async Task LegacyInitializeDoesNotAttachOrExposeBrowserCors()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f);
        using HttpClient http = new() { BaseAddress = new(grant.Endpoint) };
        http.DefaultRequestHeaders.Authorization = new("Bearer", grant.Token);
        http.DefaultRequestHeaders.Add("Accept", "application/json, text/event-stream");
        http.DefaultRequestHeaders.Add("Origin", f.Http.BaseAddress!.GetLeftPart(UriPartial.Authority));
        using var response = await http.PostAsJsonAsync("/mcp", new
        {
            jsonrpc = "2.0", id = 1, method = "initialize",
            @params = new { protocolVersion = "2025-11-25", capabilities = new { }, clientInfo = new { name = "legacy", version = "1" } },
        });
        response.EnsureSuccessStatusCode();
        Assert.Contains("2025-11-25", await response.Content.ReadAsStringAsync(), StringComparison.Ordinal);
        Assert.False(response.Headers.Contains("Access-Control-Allow-Origin"));
        Assert.False(Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants).Attached);
    }

    [Fact]
    public async Task OwnerIsolationAndLeaseExpirationSurviveResume()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f);
        var other = f.Clients.Register(f._security.BootstrapToken, new()).Response!;
        using HttpClient http = new() { BaseAddress = f.Http.BaseAddress };
        http.DefaultRequestHeaders.Authorization = new("Bearer", other.AccessToken);
        http.DefaultRequestHeaders.Add("X-Mako-Client-Id", other.ClientId);
        using var denied = await http.PostAsJsonAsync(GrantsPath, new McpCreateGrantRequest(f.Project.ProjectSessionId, false, f.Metadata()));
        Assert.Equal(HttpStatusCode.NotFound, denied.StatusCode);
        using var delete = await http.DeleteAsync(GrantsPath + "/" + grant.Grant.GrantId);
        Assert.Empty((await delete.Content.ReadFromJsonAsync<McpStatusResponse>())!.Grants);
        Assert.Single((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants);
        f.Clock.Advance(301);
        f.Resume();
        Assert.Empty((await f.Http.GetFromJsonAsync<McpStatusResponse>(StatusPath))!.Grants);
    }
}
