using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public Task TemplateSamplesSupportSavedAndUnsavedSourcesWithoutPublishingAPersonalTemplate() =>
        CheckTemplateSamplesAsync(false);

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public Task TemplateSamplesSupportWorkshopTargetsOnGpu() => CheckTemplateSamplesAsync(true);

    private static async Task CheckTemplateSamplesAsync(bool workshop)
    {
        var plain = new WorkerRenderFrameSessionFactory(new(FindWorkerApphost()));
        var packages = new WorkerPackageRenderFrameSessionFactory(new(FindWorkerApphost()));
        using var devices = workshop ? SdkV2GpuDevices() : null;
        await using var f = await Fixture.Create(injectedFactory: workshop ? new ProjectPreviewFrameSessionFactory(plain, packages) : plain,
            presetProfile: true, packageProfile: workshop, exportFixture: workshop, renderBackends: devices);
        f.Projects.ConfigureTemplateLibrary();
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var raw = await FirstBuiltin(agent, bindingId);
        var definition = new FullTemplateDefinitionDto("sample", TemplateKind.Line, raw.Style, ["typography.fontSizePx"], [], []);
        var draft = new TemplatePreviewSourceDto("draft", DraftRevision: "sample-v1", Definition: definition, DefinitionFormat: "full");
        var builtin = Data(await Invoke(agent, "mako_template_read", new { bindingId, view = "list", libraryId = "builtin" }));
        var summary = builtin.GetProperty("templates").EnumerateArray().First(item =>
            item.GetProperty("templateId").GetString() == "builtin:line-classic");
        var saved = new TemplatePreviewSourceDto("savedTemplate", "builtin", builtin.GetProperty("revision").GetString(),
            summary.GetProperty("templateId").GetString(), summary.GetProperty("templateRevision").GetString());
        foreach (var source in new[] { saved, draft })
        {
            var options = new { bindingId, view = "options", expectedRevision = "0", source };
            ToolError(await Invoke(agent, "mako_template_sample", options with { expectedRevision = "1" }), "revisionConflict");
            var result = Data(await Invoke(agent, "mako_template_sample", options));
            var sample = result.GetProperty("samples")[0];
            var args = new
            {
                bindingId, view = "frame", expectedRevision = "0", roundId, source, operationId = source.Kind,
                sampleId = workshop ? sample.GetProperty("sampleId").GetString() : TemplatePreviewLimits.DefaultSampleId,
                targetKey = workshop ? sample.GetProperty("targets")[0].GetProperty("key").GetString() : null,
                width = 320, height = 180, timeUs = "1000000",
            };
            var frame = await Invoke(agent, "mako_template_sample", args);
            Assert.Equal("template", Data(frame).GetProperty("previewKind").GetString());
            Assert.Equal("image/png", Assert.Single(frame.Content.OfType<ImageContentBlock>()).MimeType);
            ToolError(await Invoke(agent, "mako_template_sample", args with { width = 321 }), "requestIdReuse");
        }
        var unauthorized = draft with { Definition = definition with { Packages = [new("asset", "demo", "abc", PackageAssetId: "foreign")] } };
        ToolError(await Invoke(agent, "mako_template_sample", new { bindingId, view = "options", expectedRevision = "0", source = unauthorized }),
            "resourceUnauthorized");
        Assert.Empty(Data(await Invoke(agent, "mako_template_read", new { bindingId, view = "list", libraryId = "personal" }))
            .GetProperty("templates").EnumerateArray());
        Assert.Equal(0, f.Previews.Count);
    }
}
