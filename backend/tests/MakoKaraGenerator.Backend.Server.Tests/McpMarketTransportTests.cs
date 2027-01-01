using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Effects;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    private sealed class MarketHandler : HttpMessageHandler
    {
        private const string Catalog = "https://mkfx.talium.site/api/v1/catalog.json";
        private const string File = "https://mkfx.talium.site/files/demo/demo.mkfx";
        internal string Url { get; set; } = File;
        internal List<string> Requests { get; } = [];
        internal byte[] Bytes { get; set; } = [1, 2, 3];
        internal string Sha256 => Convert.ToHexStringLower(SHA256.HashData(Bytes));
        internal string Revision { get; set; } = "sha256:" + new string('a', 64);
        internal string Profile { get; set; } = EffectPackageProfiles.V2.SdkVersion;
        internal bool Verified { get; set; } = true;
        internal bool Corrupt { get; set; }
        internal bool Redirect { get; set; }
        internal Func<Task>? BeforeArchive { get; set; }

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            string uri = request.RequestUri!.AbsoluteUri;
            Requests.Add(uri);
            Assert.Equal(HttpMethod.Get, request.Method);
            Assert.Null(request.Headers.Authorization);
            Assert.False(request.Headers.Contains("Cookie"));
            Assert.False(request.Headers.Contains("X-Mako-Client-Id"));
            if (Redirect)
            {
                return new(HttpStatusCode.Redirect)
                { Headers = { Location = new Uri("https://untrusted.invalid/files/malicious.mkfx") } };
            }
            if (uri == Catalog)
            {
                var p = new
                {
                    slug = "demo", packageId = "demo.closed", name = "Demo", version = "1.0.0", revision = Revision,
                    summary = "test item", category = "controller", license = "MIT", author = new { name = "author" },
                    sdkVersion = Profile, EffectPackageProfiles.V2.PackageVersion, EffectPackageProfiles.V2.ShaderProfile,
                    tags = new[] { "Glow" }, requires = new[] { "token.affine" }, verified = Verified,
                    archive = new { fileName = "demo.mkfx", url = Url, sha256 = Sha256, sizeBytes = Bytes.Length },
                };
                return new(HttpStatusCode.OK) { Content = JsonContent.Create(new
                {
                    schemaVersion = 1, marketId = "makokara.official",
                    packages = new[] { p, p with { slug = "other", packageId = "other", tags = [] } },
                }) };
            }
            Assert.Equal(File, uri);
            if (BeforeArchive is not null) await BeforeArchive();
            var bytes = Bytes.ToArray();
            if (Corrupt) bytes[0] ^= 0xff;
            return new(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes) };
        }
    }

    private static async Task<McpCreateGrantResponse> IssueMarket(Fixture f)
    {
        var request = new McpCreateGrantRequest(f.Project.ProjectSessionId, true, f.Metadata(),
            AllowLibrary: true, Port: FreeMcpPort(), AllowNetwork: true);
        using var response = await f.Http.PostAsJsonAsync(GrantsPath, request);
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<McpCreateGrantResponse>())!;
    }

    [Fact]
    public async Task MarketRequiresNetworkGrantKeepsSearchLocalAndPinsPackageBeforePublication()
    {
        using var market = new MarketHandler();
        await using var f = await Fixture.Create(marketHandler: market);
        market.Bytes = await PackageBytes(f);
        using var stream = new MemoryStream(market.Bytes);
        market.Revision = (await EffectPackageTransfer.ReadSupportedArchiveFromStreamAsync(stream)).Revision;
        await using var limited = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(limited);
        var request = new { bindingId, roundId, expectedRevision = "0", operationId = "market", packageId = "demo.closed",
            revision = market.Revision, sha256 = market.Sha256 };
        ToolError(await Invoke(limited, "mako_market_read", new { bindingId }), "resourceUnauthorized");
        ToolError(await Invoke(limited, "mako_market_import", request), "resourceUnauthorized");
        Assert.Empty(market.Requests);
        Data(await Invoke(limited, "mako_detach", new { bindingId }));

        await using var agent = await Connect(await IssueMarket(f));
        (bindingId, roundId) = await StartPackageRound(agent);
        var list = Data(await Invoke(agent, "mako_market_read", new { bindingId, limit = 1 }));
        Assert.Equal(2, list.GetProperty("totalCount").GetInt32());
        Assert.Equal(1, list.GetProperty("nextOffset").GetInt32());
        Assert.DoesNotContain("https://", list.GetRawText(), StringComparison.Ordinal);
        var matches = Data(await Invoke(agent, "mako_market_read", new { bindingId, query = "glow", category = "controller" }));
        var found = Assert.Single(matches.GetProperty("packages").EnumerateArray());
        Assert.Equal(market.Revision, found.GetProperty("revision").GetString());
        Assert.True(found.GetProperty("canImport").GetBoolean());
        request = request with { bindingId = bindingId, roundId = roundId };
        ToolError(await Invoke(agent, "mako_market_import", request with { operationId = "old", revision = "old" }), "revisionConflict");
        var asset = Data(await Invoke(agent, "mako_market_import", request));
        Assert.Equal(market.Sha256, asset.GetProperty("sha256").GetString());
        Assert.Equal(asset.GetRawText(), Data(await Invoke(agent, "mako_market_import", request)).GetRawText());
        Assert.Equal(5, market.Requests.Count); // Two searches, one stale choice, one recheck and one download.
        var inspect = Data(await Invoke(agent, "mako_mkfx_inspect", new { bindingId, packageAssetId = asset.GetProperty("assetId") }));
        Assert.True(inspect.GetProperty("structureValid").GetBoolean());
        Assert.Equal(market.Revision, inspect.GetProperty("packageRevision").GetString());
        Assert.False(f.Projects.HasAuthorDraft(f.Client.ClientId));
    }

    [Fact]
    public async Task MarketRejectsRedirectsForeignHostsIncompatibleUnverifiedOrTamperedPackagesAndLatePause()
    {
        using var market = new MarketHandler();
        await using var f = await Fixture.Create(marketHandler: market);
        var writer = await IssueMarket(f);
        await using var agent = await Connect(writer);
        var (bindingId, roundId) = await StartPackageRound(agent);
        var original = f.Resources.UsedBytes;
        market.Bytes = await PackageBytes(f);
        var request = new { bindingId, roundId, expectedRevision = "0", operationId = "default",
            packageId = "demo.closed", revision = market.Revision, sha256 = market.Sha256 };
        market.Redirect = true;
        ToolError(await Invoke(agent, "mako_market_read", new { bindingId }), "taskUnavailable");
        Assert.Single(market.Requests);
        market.Redirect = false;
        var canonical = market.Url;
        market.Url = "https://untrusted.invalid/files/demo/demo.mkfx";
        ToolError(await Invoke(agent, "mako_market_import", request with { operationId = "host" }), "commandRejected");
        market.Url = canonical;
        market.Profile = "2.0.0";
        ToolError(await Invoke(agent, "mako_market_import", request with { operationId = "profile" }), "commandRejected");
        market.Profile = EffectPackageProfiles.V2.SdkVersion;
        market.Verified = false;
        ToolError(await Invoke(agent, "mako_market_import", request with { operationId = "unverified" }), "commandRejected");
        Assert.Equal(4, market.Requests.Count);
        market.Verified = true;
        market.Corrupt = true;
        ToolError(await Invoke(agent, "mako_market_import", request with { operationId = "hash" }), "commandRejected");
        market.Corrupt = false;
        ToolError(await Invoke(agent, "mako_market_import", request with { operationId = "mismatch" }), "commandRejected");
        using var stream = new MemoryStream(market.Bytes);
        market.Revision = (await EffectPackageTransfer.ReadSupportedArchiveFromStreamAsync(stream)).Revision;
        market.BeforeArchive = async () =>
        {
            using var pause = await f.Http.PostAsJsonAsync(GrantsPath + "/" + writer.Grant.GrantId + "/pause",
                new McpPauseRequest(true, f.Metadata()));
            pause.EnsureSuccessStatusCode();
        };
        ToolError(await Invoke(agent, "mako_market_import", request with { operationId = "pause", revision = market.Revision }), "readOnlySession");
        Assert.Equal(original, f.Resources.UsedBytes);
    }
}
