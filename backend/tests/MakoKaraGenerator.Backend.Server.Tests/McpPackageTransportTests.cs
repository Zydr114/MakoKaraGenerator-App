using System.Security.Cryptography;
using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.TestSupport;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    private static async Task<(string BindingId, string RoundId)> StartPackageRound(McpClient agent)
    {
        string bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
        var round = Data(await Invoke(agent, "mako_round_begin", new { bindingId, expectedRevision = "0", operationId = "start" }));
        return (bindingId, round.GetProperty("roundId").GetString()!);
    }

    private static async Task<byte[]> PackageBytes(Fixture f, bool invalidSource = false)
    {
        var files = EffectPackageFixture.Files();
        if (invalidSource) files["src/PackEffect.cs"] = "public sealed class PackEffect { broken }"u8.ToArray();
        var package = EffectPackageContents.Create(EffectPackageFixture.Bytes(EffectPackageFixture.Manifest(files)),
            EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
        string archive = f._directory.FilePath(invalidSource ? "invalid.mkfx" : "demo.mkfx");
        await EffectPackageTransfer.WriteArchiveAsync(archive, package);
        return await File.ReadAllBytesAsync(archive);
    }

    [Fact]
    public async Task PackageChunksAreBoundAndIdempotentAndCompilerReportsRealDiagnostics()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        byte[] bytes = await PackageBytes(f);
        var first = new { bindingId, roundId, expectedRevision = "0", operationId = "first", fileName = "demo.mkfx",
            base64 = Convert.ToBase64String(bytes[..64]), final = false };
        var receipt = Data(await Invoke(agent, "mako_asset_import", first));
        var uploadId = receipt.GetProperty("uploadId").GetString();
        Assert.Equal(64, receipt.GetProperty("offset").GetInt32());
        Assert.Equal(uploadId, Data(await Invoke(agent, "mako_asset_import", first)).GetProperty("uploadId").GetString());
        ToolError(await Invoke(agent, "mako_asset_import", first with { final = true }), "requestIdReuse");
        var finish = new { bindingId, roundId, expectedRevision = "0", operationId = "finish", first.fileName,
            uploadId, offset = 64, base64 = Convert.ToBase64String(bytes[64..]) };
        ToolError(await Invoke(agent, "mako_asset_import", finish with { operationId = "badOffset", offset = 65 }), "sessionConflict");
        var saved = Data(await Invoke(agent, "mako_asset_import", finish));
        string packageAssetId = saved.GetProperty("assetId").GetString()!;
        Assert.Equal(Convert.ToHexStringLower(SHA256.HashData(bytes)), saved.GetProperty("sha256").GetString());
        Assert.Equal(packageAssetId, Data(await Invoke(agent, "mako_asset_import", finish)).GetProperty("assetId").GetString());
        var metadata = Data(await Invoke(agent, "mako_mkfx_inspect", new { bindingId, packageAssetId }));
        Assert.True(metadata.GetProperty("structureValid").GetBoolean());
        Assert.Equal(packageAssetId, metadata.GetProperty("reference").GetProperty("packageAssetId").GetString());
        var compile = new { bindingId, roundId, expectedRevision = "0", operationId = "compile", packageAssetId, exportId = "scale" };
        var result = Data(await Invoke(agent, "mako_compile", compile));
        Assert.True(result.GetProperty("succeeded").GetBoolean(), result.GetRawText());
        Assert.False(result.GetProperty("stale").GetBoolean());
        Assert.Equal(metadata.GetProperty("packageRevision").GetString(), result.GetProperty("sourceRevision").GetString());
        Assert.Equal(result.GetRawText(), Data(await Invoke(agent, "mako_compile", compile)).GetRawText());

        byte[] broken = await PackageBytes(f, true);
        var invalid = Data(await Invoke(agent, "mako_asset_import", first with
        {
            operationId = "invalid", base64 = Convert.ToBase64String(broken), final = true,
        }));
        var rejected = Data(await Invoke(agent, "mako_compile", compile with
        {
            operationId = "broken", packageAssetId = invalid.GetProperty("assetId").GetString()!,
        }));
        Assert.False(rejected.GetProperty("succeeded").GetBoolean());
        Assert.NotEmpty(rejected.GetProperty("diagnostics").EnumerateArray());
        Assert.False(f.Projects.HasAuthorDraft(f.Client.ClientId));
    }

    [Fact]
    public async Task PackageToolsRefuseProjectOnlyGrantInvalidPathsAndUnrelatedGuiAssets()
    {
        await using var f = await Fixture.Create();
        var bytes = await PackageBytes(f);
        var upload = await f.Projects.UploadAssetAsync(f.Client.ClientId, f.Metadata(), "gui.mkfx", "application/octet-stream", bytes);
        var packageAssetId = upload.Response!.AssetId;
        await using var other = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(other);
        var args = new { bindingId, roundId, expectedRevision = "0", operationId = "send", fileName = "demo.mkfx",
            base64 = Convert.ToBase64String(bytes) };
        ToolError(await Invoke(other, "mako_asset_import", args), "resourceUnauthorized");
        ToolError(await Invoke(other, "mako_mkfx_inspect", new { bindingId, packageAssetId }), "resourceUnauthorized");
        Data(await Invoke(other, "mako_detach", new { bindingId }));

        await using var agent = await Connect(await Issue(f, true, true));
        (bindingId, roundId) = await StartPackageRound(agent);
        args = args with { bindingId = bindingId, roundId = roundId };
        ToolError(await Invoke(agent, "mako_mkfx_inspect", new { bindingId, packageAssetId }), "resourceUnauthorized");
        ToolError(await Invoke(agent, "mako_asset_import", args with { fileName = "../foo.mkfx" }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_asset_import", args with { roundId = "closed", operationId = "closed" }), "sessionConflict");
        ToolError(await Invoke(agent, "mako_asset_import", args with { expectedRevision = "1", operationId = "stale" }), "revisionConflict");
        ToolError(await Invoke(agent, "mako_asset_import", args with { base64 = "not base64" }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_asset_import", args with { base64 = "AAAA" }), "invalidRequest");
    }
}
