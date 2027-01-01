using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task DraftSamplesAndValidationRejectUndelegatedOrStaleInputsBeforeWorkerCalls()
    {
        await using var f = await Fixture.Create();
        f.Projects.ConfigureAuthorWorkflows(null);
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var draft = Data(await Invoke(agent, "mako_draft_write", new { bindingId, roundId, expectedRevision = "0",
            operationId = "create", name = "Sample", action = "scaffold", template = "visual" }));
        var draftId = Field(draft, "draftId");
        var sample = new { bindingId, draftId, expectedDraftRevision = Field(draft, "draftRevision"),
            sourceRevision = Field(draft, "sourceRevision"), sampleId = "workshop-single-line-v1", targetKey = "token" };
        ToolError(await Invoke(agent, "mako_draft_sample", sample with { draftId = "foreign" }), "resourceUnauthorized");
        ToolError(await Invoke(agent, "mako_draft_validate", new { bindingId, roundId, expectedRevision = "0",
            operationId = "stale", draftId, sample.expectedDraftRevision, sourceRevision = "wrong", sample.sampleId, sample.targetKey }), "revisionConflict");
        Assert.Equal(0, f.Validation.Calls);
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task DraftSamplesAndValidationRunAgainstConfiguredSourceAndRegisterOwnedJob()
    {
        var plain = new WorkerRenderFrameSessionFactory(new(FindWorkerApphost()));
        var packages = new WorkerPackageRenderFrameSessionFactory(new(FindWorkerApphost()));
        var executor = new WorkerBackendValidationExecutor(new WorkerProcessOptions(FindWorkerApphost()) { RenderBackend = "gpu" });
        Assert.True((await executor.ProbeCapabilitiesAsync()).RuntimeValidationAvailable);
        using var devices = SdkV2GpuDevices();
        await using var f = await Fixture.Create(injectedFactory: new ProjectPreviewFrameSessionFactory(plain, packages),
            presetProfile: true, packageProfile: true, exportFixture: true, renderBackends: devices, injectedValidationExecutor: executor);
        f.Projects.ConfigureRenderBackends(devices);
        f.Projects.ConfigureAuthorWorkflows(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        await using var agent = await Connect(await Issue(f, true, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var draft = Data(await Invoke(agent, "mako_draft_write", new { bindingId, roundId, expectedRevision = "0",
            operationId = "create", name = "Sample", action = "scaffold", template = "visual" }));
        var draftId = Field(draft, "draftId");
        var info = Data(await Invoke(agent, "mako_draft_read", new { bindingId, draftId, view = "status" }));
        var expectedDraftRevision = Field(info, "draftRevision");
        var sourceRevision = Field(info.GetProperty("configuration"), "sourceRevision");
        var sample = info.GetProperty("sampleOptions").GetProperty("samples")[0];
        var sampleId = Field(sample, "sampleId");
        var targetKey = Field(sample.GetProperty("targets")[0], "key");
        var frame = await Invoke(agent, "mako_draft_sample", new
        {
            bindingId, draftId, expectedDraftRevision, sourceRevision, sampleId, targetKey, width = 320, height = 180, timeUs = "1000000",
        });
        Assert.Equal("authorDraft", Field(Data(frame), "previewKind"));
        Assert.Equal("image/png", Assert.Single(frame.Content.OfType<ImageContentBlock>()).MimeType);
        Assert.Equal(0, f.Previews.Count);
        var args = new { bindingId, roundId, expectedRevision = "0", operationId = "validate",
            draftId, expectedDraftRevision, sourceRevision, sampleId, targetKey };
        var blocked = await f.Projects.StartMcpAuthorValidationAsync(f.Client.ClientId, f.Project.ProjectSessionId,
            "0", draftId, new(expectedDraftRevision, sampleId, targetKey, Metadata: f.Metadata(), RenderBackend: "gpu"),
            () => false);
        Assert.Equal(BackendErrorCode.ReadOnlySession, blocked.Error?.Code);
        var job = Data(await Invoke(agent, "mako_draft_validate", args));
        var jobId = Field(job, "jobId");
        Assert.Equal(jobId, Field(Data(await Invoke(agent, "mako_draft_validate", args)), "jobId"));
        Assert.Equal(sourceRevision, Field(job.GetProperty("authorValidationInput"), "sourceRevision"));
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(75));
        JsonElement status;
        do
        {
            await Task.Delay(250, timeout.Token);
            status = Data(await Invoke(agent, "mako_validation_read", new { bindingId, jobId })).GetProperty("job");
        } while (Field(status, "state") is "queued" or "running" or "committing");
        Assert.True(Field(status, "state") == "succeeded", status.GetRawText());
        Assert.True(status.GetProperty("validationResult").GetProperty("passed").GetBoolean());
    }
}
