using MakoKaraGenerator.Application;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.TestSupport;
using SkiaSharp;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task DraftResourceInspectionAndReplacementOnlyUseDelegatedAuthorResourceUploads()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        const string path = "assets/glow.png";
        static byte[] Png(int size)
        {
            using SKBitmap bitmap = new(size, size);
            bitmap.Erase(SKColors.White);
            using var image = SKImage.FromBitmap(bitmap);
            using var data = image.Encode(SKEncodedImageFormat.Png, 100);
            return data.ToArray();
        }
        var files = EffectPackageFixture.Files();
        files.Add(path, Png(8));
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["files"]!.AsArray().Single(item => item!["path"]!.GetValue<string>() == path)!["role"] = "image";
        var package = EffectPackageContents.Create(EffectPackageFixture.Bytes(manifest),
            EffectPackageFixture.Inputs(files), EffectPackageFixture.Profile);
        using MemoryStream stream = new();
        await EffectPackageTransfer.WriteArchiveToStreamAsync(stream, package);
        var upload = new { bindingId, roundId, expectedRevision = "0", operationId = "package", fileName = "demo.mkfx",
            base64 = Convert.ToBase64String(stream.ToArray()), kind = "mkfx" };
        var packageAssetId = Field(Data(await Invoke(agent, "mako_asset_import", upload)), "assetId");
        var draft = Data(await Invoke(agent, "mako_draft_write", new { bindingId, roundId, expectedRevision = "0", operationId = "create",
            action = "create", name = "Scale", packageAssetId, exportId = "scale" }));
        string draftId = Field(draft, "draftId"), expectedDraftRevision = Field(draft, "draftRevision"),
            sourceRevision = Field(draft, "sourceRevision");
        var list = Data(await Invoke(agent, "mako_draft_read", new { bindingId, view = "list" }));
        Assert.Equal(draftId, Field(Assert.Single(list.GetProperty("drafts").EnumerateArray()), "draftId"));
        var asset = Data(await Invoke(agent, "mako_asset_import", upload with
        {
            operationId = "png", fileName = "glow.png", kind = "authorResource", base64 = Convert.ToBase64String(Png(16)),
        }));
        var assetId = Field(asset, "assetId");
        var read = new { bindingId, draftId, expectedDraftRevision, sourceRevision, view = "replacement", path, assetId };
        ToolError(await Invoke(agent, "mako_draft_read", read with { assetId = packageAssetId }), "resourceUnauthorized");
        var inspected = Data(await Invoke(agent, "mako_draft_read", read));
        Assert.Equal(16, inspected.GetProperty("replacement").GetProperty("width").GetInt32());
        Assert.Equal("imageSizeChanged", Field(Assert.Single(inspected.GetProperty("warnings").EnumerateArray()), "code"));
        var update = new { bindingId, roundId, expectedRevision = "0", operationId = "update", action = "update",
            draftId, expectedDraftRevision, sourceRevision, replacedFiles = new[] { new { path, assetId } } };
        ToolError(await Invoke(agent, "mako_draft_write", update with { operationId = "foreign",
            replacedFiles = [new { path, assetId = "foreign" }] }), "resourceUnauthorized");
        var changed = Data(await Invoke(agent, "mako_draft_write", update));
        Assert.NotEqual(sourceRevision, Field(changed, "sourceRevision"));
        var current = Data(await Invoke(agent, "mako_draft_read", new { bindingId, draftId, view = "files",
            expectedDraftRevision = Field(changed, "draftRevision"), sourceRevision = Field(changed, "sourceRevision") }));
        var result = current.GetProperty("files").EnumerateArray().Single(file => Field(file, "path") == path);
        Assert.Equal(Field(asset, "sha256"), Field(result, "sha256"));
    }
}
