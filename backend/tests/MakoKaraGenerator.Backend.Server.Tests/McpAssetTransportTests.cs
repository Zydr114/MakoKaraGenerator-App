using System.Security.Cryptography;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task AssetTransferBindsPurposeRoundAndGrantAndNeverExposesOwnerHandles()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var bytes = new byte[384 * 1024 + 5];
        Random.Shared.NextBytes(bytes);
        var first = new { bindingId, roundId, expectedRevision = "0", operationId = "upload",
            kind = "audio", fileName = "intro.wav", base64 = Convert.ToBase64String(bytes[..100]), final = false };
        var partial = Data(await Invoke(agent, "mako_asset_import", first));
        var uploadId = partial.GetProperty("uploadId").GetString()!;
        Assert.Equal(100, partial.GetProperty("offset").GetInt32());
        ToolError(await Invoke(agent, "mako_asset_import", first with { kind = "video" }), "requestIdReuse");
        var finish = new { bindingId, roundId, expectedRevision = "0", operationId = "finish",
            uploadId, offset = 100, first.fileName, first.kind, base64 = Convert.ToBase64String(bytes[100..]) };
        ToolError(await Invoke(agent, "mako_asset_import", finish with { operationId = "wrong", kind = "lyrics" }), "sessionConflict");
        var saved = Data(await Invoke(agent, "mako_asset_import", finish));
        string assetId = saved.GetProperty("assetId").GetString()!;
        Assert.Equal(assetId, Data(await Invoke(agent, "mako_asset_import", finish)).GetProperty("assetId").GetString());
        var metadata = Data(await Invoke(agent, "mako_asset_read", new { bindingId, assetId, metadataOnly = true }));
        Assert.Equal("audio", metadata.GetProperty("kind").GetString());
        Assert.Equal("audio/wav", metadata.GetProperty("contentType").GetString());
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(bytes)), metadata.GetProperty("sha256").GetString());
        Assert.False(metadata.TryGetProperty("storagePath", out _));
        Assert.False(metadata.TryGetProperty("ownerClientId", out _));
        Assert.False(metadata.TryGetProperty("base64", out _));
        var chunk = Data(await Invoke(agent, "mako_asset_read", new { bindingId, assetId }));
        var offset = chunk.GetProperty("nextOffset").GetInt32();
        Assert.Equal(384 * 1024, offset);
        Assert.False(chunk.GetProperty("final").GetBoolean());
        var tail = Data(await Invoke(agent, "mako_asset_read", new { bindingId, assetId, offset }));
        Assert.True(tail.GetProperty("final").GetBoolean());
        Assert.Equal(bytes[..offset], chunk.GetProperty("base64").GetBytesFromBase64());
        Assert.Equal(bytes[offset..], tail.GetProperty("base64").GetBytesFromBase64());
        ToolError(await Invoke(agent, "mako_asset_read", new { bindingId, assetId, offset = bytes.Length }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_asset_read", new { bindingId, assetId, offset = -1 }), "invalidRequest");
        var foreign = await f.Resources.UploadAsync(f.Client.ClientId, "hidden.wav", "audio/wav", new MemoryStream(bytes));
        ToolError(await Invoke(agent, "mako_asset_read", new { bindingId, assetId = foreign.AssetId }), "resourceUnauthorized");
        await using var reader = await Connect(await Issue(f));
        var other = Data(await reader.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        ToolError(await Invoke(reader, "mako_asset_read", new { bindingId = other, assetId }), "resourceUnauthorized");
        ToolError(await Invoke(reader, "mako_asset_import", first with { bindingId = other! }), "readOnlySession");
    }

    [Fact]
    public async Task AssetPurposeLimitsLibraryAccessAndReusesHostMediaTypeAndQuota()
    {
        await using var f = await Fixture.Create(maxAssetBytes: 128);
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var send = new { bindingId, roundId, expectedRevision = "0", operationId = "upload",
            kind = "image", fileName = "demo.png", base64 = "AAAA" };
        var image = Data(await Invoke(agent, "mako_asset_import", send));
        Assert.Equal("image/png", image.GetProperty("contentType").GetString());
        var video = Data(await Invoke(agent, "mako_asset_import", send with { kind = "video", operationId = "video", fileName = "clip.mkv" }));
        Assert.Equal("video/x-matroska", video.GetProperty("contentType").GetString());
        ToolError(await Invoke(agent, "mako_asset_import", send with { operationId = "type", kind = "audio" }), "unsupportedMediaType");
        ToolError(await Invoke(agent, "mako_asset_import", send with { operationId = "path", fileName = "../demo.png" }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_asset_import", send with { operationId = "type2", kind = "any" }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_asset_import", send with { operationId = "quota", base64 = Convert.ToBase64String(new byte[129]) }), "resourceTooLarge");
        ToolError(await Invoke(agent, "mako_asset_import", send with { operationId = "author", kind = "authorResource" }), "resourceUnauthorized");
        ToolError(await Invoke(agent, "mako_asset_import", send with { operationId = "template", kind = "templateArchive", fileName = "x.mktpl" }), "resourceUnauthorized");

        Data(await Invoke(agent, "mako_detach", new { bindingId }));
        await using var library = await Connect(await Issue(f, true, true));
        (bindingId, roundId) = await StartPackageRound(library);
        var resource = Data(await Invoke(library, "mako_asset_import", send with { bindingId = bindingId, roundId = roundId, kind = "authorResource" }));
        ToolError(await Invoke(library, "mako_mkfx_inspect", new { bindingId, packageAssetId = resource.GetProperty("assetId").GetString() }), "resourceUnauthorized");
    }
}
