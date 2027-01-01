using System.Text.Json;
using MakoKaraGenerator.Core.Effects;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task DescribeSdkReadsDeployedSignaturesAndSeparatesApiLevelFromWritePermissions()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, local: true));
        const string sdkQuery = "BeatClock.Phase";
        ToolError(await Invoke(agent, "mako_describe", new { bindingId = "stale", sdkQuery }), "unauthorizedClient");
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
        var result = Data(await Invoke(agent, "mako_describe", new { bindingId, sdkQuery, exact = true }));
        Assert.Equal("exact", result.GetProperty("match").GetString());
        Assert.Equal(EffectPackageProfiles.V2.SdkVersion, result.GetProperty("sdkVersion").GetString());
        Assert.Equal(EffectPackageProfiles.SupportedV2Capabilities.Order(StringComparer.Ordinal),
            result.GetProperty("capabilities").EnumerateArray().Select(item => item.GetString()));
        var member = Assert.Single(result.GetProperty("results").EnumerateArray());
        Assert.Equal(EffectPackageProfiles.Api210R1, member.GetProperty("apiRequirement").GetString());
        Assert.Contains(sdkQuery, member.GetProperty("signature").GetString(), StringComparison.Ordinal);
        Assert.Empty(member.GetProperty("contract").GetProperty("requires").EnumerateArray());

        var query = new { bindingId, sdkQuery = "mesh.fragmentspadded" };
        var metadata = Data(await Invoke(agent, "mako_describe", query));
        var mesh = Assert.Single(metadata.GetProperty("results").EnumerateArray());
        if (mesh.TryGetProperty("apiRequirement", out var requirement)) Assert.Equal(JsonValueKind.Null, requirement.ValueKind);
        Assert.False(string.IsNullOrWhiteSpace(mesh.GetProperty("remarks").GetString()));
        Assert.Equal("default(ImmutableArray<double>)",
            mesh.GetProperty("parameters").EnumerateArray().Last().GetProperty("defaultValue").GetString());
        Assert.Equal(metadata.GetRawText(), Data(await Invoke(agent, "mako_describe", query)).GetRawText());
    }

    [Fact]
    public async Task DescribeSdkPagesOverloadsAndRejectsPathOrMixedQueries()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f));
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
        const string sdkQuery = "VisualOutput.DrawMesh2D";
        async Task<JsonElement> Page(int offset) =>
            Data(await Invoke(agent, "mako_describe", new { bindingId, sdkQuery, offset, limit = 1 }));
        var first = await Page(0);
        var second = await Page(1);
        Assert.Equal(2, first.GetProperty("total").GetInt32());
        Assert.Equal(1, second.GetProperty("offset").GetInt32());
        Assert.NotEqual(Assert.Single(first.GetProperty("results").EnumerateArray()).GetProperty("signature").GetString(),
            Assert.Single(second.GetProperty("results").EnumerateArray()).GetProperty("signature").GetString());
        Assert.Empty((await Page(2)).GetProperty("results").EnumerateArray());
        var partial = new { bindingId, sdkQuery = "requestrepl" };
        Assert.Equal("substring", Data(await Invoke(agent, "mako_describe", partial)).GetProperty("match").GetString());
        Assert.Equal("none", Data(await Invoke(agent, "mako_describe", new { bindingId, partial.sdkQuery, exact = true }))
            .GetProperty("match").GetString());
        foreach (object args in new object[]
        {
            new { bindingId, sdkQuery = " " }, new { bindingId, sdkQuery = new string('a', 257) },
            new { bindingId, sdkQuery = "../sdk.xml" }, new { bindingId, sdkQuery = @"C:\sdk.dll" },
            new { bindingId, commandType = "project.rename", sdkQuery }, new { bindingId, limit = 1 },
            new { bindingId, sdkQuery, limit = 51 }, new { bindingId, sdkQuery, offset = -1 },
        })
            ToolError(await Invoke(agent, "mako_describe", args), "invalidRequest");
    }
}
