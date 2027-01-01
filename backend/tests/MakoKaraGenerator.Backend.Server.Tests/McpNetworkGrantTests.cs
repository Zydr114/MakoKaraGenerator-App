using System.Net;
using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task NetworkGrantIsExplicitAndCannotBeReplayedWithDifferentPermissions()
    {
        await using var f = await Fixture.Create();
        McpCreateGrantRequest request = new(f.Project.ProjectSessionId, true, f.Metadata(),
            Port: FreeMcpPort(), AllowLibrary: true, AllowNetwork: true);
        using var blocked = await f.Http.PostAsJsonAsync(GrantsPath, request with { AllowLibrary = false, Metadata = f.Metadata() });
        Assert.Equal(HttpStatusCode.BadRequest, blocked.StatusCode);
        using var created = await f.Http.PostAsJsonAsync(GrantsPath, request);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var grant = (await created.Content.ReadFromJsonAsync<McpCreateGrantResponse>())!;
        Assert.True(grant.Grant.AllowNetwork);
        await using var agent = await Connect(grant);
        Assert.True(Data(await agent.CallToolAsync("mako_attach")).GetProperty("allowNetwork").GetBoolean());
        using var changed = await f.Http.PostAsJsonAsync(GrantsPath, request with { AllowNetwork = false });
        Assert.False(changed.IsSuccessStatusCode);
    }
}
