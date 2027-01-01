using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task DesktopImportPickerIssuesOwnerScopedSingleUseDirectoryAndNeverGrantsSave()
    {
        string consumerId = new('a', 32), secret = new('b', 64);
        var desktop = DesktopConsumerIdentity.Create(consumerId, secret, "123");
        await using var f = await Fixture.Create(desktopIdentity: desktop);
        string directory = Directory.CreateDirectory(Path.Combine(f._directory.Path, "素材-不可回显")).FullName;
        string path = Path.Combine(directory, "test.lrc");
        await File.WriteAllTextAsync(path, "[00:01.00]test");
        async Task<string> Select(string clientId, bool authenticated = true)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/internal/desktop/project-grants")
            {
                Content = JsonContent.Create(new { clientId, consumerId, path = directory, access = "mcpImport" }),
            };
            if (authenticated) request.Headers.Add("X-Mako-Desktop-Secret", secret);
            using var response = await f.Http.SendAsync(request);
            if (!authenticated)
            {
                Assert.False(response.IsSuccessStatusCode);
                return "";
            }
            Assert.Equal(HttpStatusCode.Created, response.StatusCode);
            var receipt = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.Equal(directory, Field(receipt, "displayPath"));
            Assert.False(receipt.TryGetProperty("peek", out _));
            return Field(receipt, "handleId");
        }

        string owner = f.Client.ClientId;
        await Select(owner, false);
        string stale = await Select(owner);
        string selected = await Select(owner);
        var save = f.Projects.CreateDesktopProjectGrant(owner, directory, "read");
        Assert.True(save.Accepted);
        var input = new McpCreateGrantRequest(f.Project.ProjectSessionId, true, f.Metadata(),
            Port: FreeMcpPort(), ImportDirectoryHandleId: selected);
        foreach (var bad in new[] { input with { AllowEdit = false }, input with { ImportDirectoryHandleId = stale },
            input with { ImportDirectoryHandleId = save.Response!.HandleId }, input with { AllowSave = true, SaveTargetHandleId = selected } })
        {
            using var rejected = await f.Http.PostAsJsonAsync(GrantsPath, bad with { Metadata = f.Metadata() });
            Assert.False(rejected.IsSuccessStatusCode);
        }
        using var created = await f.Http.PostAsJsonAsync(GrantsPath, input);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        var grant = (await created.Content.ReadFromJsonAsync<McpCreateGrantResponse>())!;
        Assert.True(grant.Grant.AllowImportDirectory);
        Assert.False(grant.Grant.AllowSave);
        using var replay = await f.Http.PostAsJsonAsync(GrantsPath, input);
        Assert.Equal(grant, await replay.Content.ReadFromJsonAsync<McpCreateGrantResponse>());
        Assert.DoesNotContain(selected, await replay.Content.ReadAsStringAsync());
        await using var agent = await Connect(grant);
        var attached = Data(await agent.CallToolAsync("mako_attach"));
        Assert.True(attached.GetProperty("localFiles").GetProperty("workspace").GetBoolean());
        Assert.DoesNotContain(selected, attached.GetRawText());
        Assert.DoesNotContain(directory, attached.GetRawText());
        var (bindingId, roundId) = await StartPackageRound(agent);
        var file = new { bindingId, roundId, operationId = "import", expectedRevision = "0",
            kind = "lyrics", directory = "workspace", relativePath = "test.lrc" };
        var asset = Data(await Invoke(agent, "mako_asset_import", file));
        Assert.Equal("test.lrc", Field(asset, "fileName"));
        Assert.DoesNotContain(directory, asset.GetRawText());
        using var delete = await f.Http.DeleteAsync(GrantsPath + "/" + grant.Grant.GrantId);
        Assert.True(delete.IsSuccessStatusCode);
        Assert.True(File.Exists(path));
        using var reuse = await f.Http.PostAsJsonAsync(GrantsPath, input with { Metadata = f.Metadata() });
        Assert.False(reuse.IsSuccessStatusCode);
        Assert.Equal("importDirectoryHandleId", Field(await reuse.Content.ReadFromJsonAsync<JsonElement>(), "field"));
    }
}
