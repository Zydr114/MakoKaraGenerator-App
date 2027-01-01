using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task McpAudioModelRegisterAndImportVerifyContentAndLimitNetworkAccess()
    {
        await using var f = await Fixture.Create(audioModels: true);
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await BeginJobRound(agent);
        var catalog = Data(await Invoke(agent, "mako_audio_models", new { bindingId }));
        Assert.DoesNotContain("https://", catalog.GetRawText(), StringComparison.Ordinal);
        Assert.True(catalog.GetProperty("models")[0].GetProperty("downloadable").GetBoolean());
        var download = new { bindingId, roundId, expectedRevision = "0", operationId = "fetch",
            action = "download", modelId = "uvr-inst-hq3" };
        ToolError(await Invoke(agent, "mako_audio_model_write", download), "resourceUnauthorized");

        byte[] sample = [1, 2, 3, 4];
        var model = new MdxModelDto("fixture", "Fixture", WorkerProtocol.ComputeSha256(sample),
            5120, 2048, 256, 1, "Instrumental", "stage1");
        var register = new { bindingId, roundId, expectedRevision = "0", operationId = "register", action = "register", model };
        ToolError(await Invoke(agent, "mako_audio_model_write", register with
        {
            operationId = "url", model = model with { DownloadUrl = "https://example.invalid/rejected" },
        }), "invalidRequest");
        var registered = Data(await Invoke(agent, "mako_audio_model_write", register));
        Assert.False(registered.GetProperty("available").GetBoolean());
        Assert.False(registered.GetProperty("downloadable").GetBoolean());
        Assert.Equal(registered.GetRawText(), Data(await Invoke(agent, "mako_audio_model_write", register)).GetRawText());
        ToolError(await Invoke(agent, "mako_audio_model_write", register with
        {
            model = model with { Name = "other" },
        }), "requestIdReuse");

        var upload = new { bindingId, roundId, expectedRevision = "0", operationId = "upload",
            kind = "audioModel", fileName = "fixture.onnx", base64 = Convert.ToBase64String(sample) };
        ToolError(await Invoke(agent, "mako_asset_import", upload with { operationId = "bad", fileName = "fixture.zip" }), "invalidRequest");
        var assetId = Data(await Invoke(agent, "mako_asset_import", upload)).GetProperty("assetId").GetString();
        var import = new { bindingId, roundId, expectedRevision = "0", operationId = "import", assetId,
            action = "import", modelId = model.Id };
        ToolError(await Invoke(agent, "mako_audio_model_write", import with
        {
            operationId = "foreign", assetId = f.Project.AudioAssetId,
        }), "resourceUnauthorized");
        ToolError(await Invoke(agent, "mako_audio_model_write", import with
        {
            operationId = "mismatch", modelId = "uvr-inst-hq3",
        }), "invalidRequest");
        var result = Data(await Invoke(agent, "mako_audio_model_write", import));
        Assert.True(result.GetProperty("available").GetBoolean());
        Assert.Equal(sample.Length, result.GetProperty("sizeBytes").GetInt32());
        Assert.Equal(result.GetRawText(), Data(await Invoke(agent, "mako_audio_model_write", import)).GetRawText());
        var gui = await f.Http.GetFromJsonAsync<AudioModelsResponse>("/api/v1/audio-models", Json);
        Assert.True(Assert.Single(gui!.Models, item => item.Model == model).Available);
    }

    [Fact]
    public async Task McpAudioModelCannotImportWithoutLibraryOrDownloadFromProfile()
    {
        await using var f = await Fixture.Create(audioModels: true);
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await BeginJobRound(agent);
        var upload = new { bindingId, roundId, expectedRevision = "0", operationId = "upload",
            kind = "audioModel", fileName = "a.onnx", base64 = "AQID" };
        ToolError(await Invoke(agent, "mako_asset_import", upload), "resourceUnauthorized");
        Data(await Invoke(agent, "mako_detach", new { bindingId }));
        var grant = new McpCreateGrantRequest(f.Project.ProjectSessionId, true, f.Metadata(),
            AllowLibrary: true, Port: FreeMcpPort(), AllowNetwork: true);
        using var response = await f.Http.PostAsJsonAsync(GrantsPath, grant);
        response.EnsureSuccessStatusCode();
        await using var online = await Connect((await response.Content.ReadFromJsonAsync<McpCreateGrantResponse>())!);
        (bindingId, roundId) = await BeginJobRound(online);
        var blocked = new { bindingId, roundId, expectedRevision = "0", operationId = "rejected",
            action = "download", modelId = "custom" };
        ToolError(await Invoke(online, "mako_audio_model_write", blocked), "resourceUnauthorized");
    }
}
