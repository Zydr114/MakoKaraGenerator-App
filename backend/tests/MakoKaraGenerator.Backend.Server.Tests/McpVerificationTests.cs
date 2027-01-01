using System.Text.Json;
using ModelContextProtocol.Client;
using ModelContextProtocol.Protocol;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Theory]
    [InlineData(null, 3, "composition.outputDurationUs")]
    [InlineData(3000000L, 601, "framesPerOutput")]
    [InlineData(30000L, 3, "framesPerOutput")]
    public async Task ValidationPlanNamesMissingDurationOrOutOfRangeFrameCount(long? duration, int count, string field)
    {
        await using var f = await Fixture.Create(emptyClient: true);
        string client = f.Client.ClientId;
        var audio = await f.Resources.UploadAsync(client, "clock.wav", "audio/wav", new MemoryStream([1, 2, 3]));
        f.Project = (await f.Projects.CreateAsync(client,
            new("Plan", audio.AssetId, null, new(640, 360, 30, 1, OutputDurationUs: duration), Metadata: f.Metadata()))).Session!;
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await StartPackageRound(agent);
        var result = await Invoke(agent, "mako_validate",
            new { bindingId, roundId, operationId = "validate", expectedRevision = "0", framesPerOutput = count });
        ToolError(result, "invalidRequest");
        Assert.Equal(field, Field(result.StructuredContent!.Value, "field"));
        Assert.Equal(0, f.Validation.Calls);
    }

    [Fact]
    public async Task OnlyLibraryGrantsCanDiscoverAndSubmitTemplateReferences()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f, true, true));
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var names = Data(await Invoke(agent, "mako_describe", new { bindingId })).GetProperty("commandTypes")
            .EnumerateArray().Select(x => x.GetString()).ToArray();
        Assert.Contains("presetApplications.apply", names);
        Assert.Contains("presetApplications.update", names);
        var round = Data(await Invoke(agent, "mako_round_begin", new { bindingId, expectedRevision = "0", operationId = "start" }));
        var input = new { bindingId, roundId = round.GetProperty("roundId").GetString(), expectedRevision = "0",
            operationId = "verify", framesPerOutput = 1 };
        f.Validation.Release.SetResult();
        var validation = Data(await Invoke(agent, "mako_validate", input));
        string? jobId = validation.GetProperty("jobId").GetString();
        Assert.Equal(jobId, Data(await Invoke(agent, "mako_validate", input)).GetProperty("jobId").GetString());
        JsonElement result;
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        do
        {
            await Task.Delay(20, timeout.Token);
            result = Data(await Invoke(agent, "mako_validation_read", new { bindingId, jobId }));
        }
        while (result.GetProperty("job").GetProperty("state").GetString() is "queued" or "running");
        Assert.True(result.GetProperty("job").GetProperty("validationResult").GetProperty("passed").GetBoolean());
        Assert.Equal(1, f.Validation.Calls);
        await using var other = await Connect(await Issue(f));
        var readBinding = Data(await other.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        ToolError(await Invoke(other, "mako_validation_read", new { bindingId = readBinding, jobId }), "jobNotFound");
    }

    [Fact]
    public async Task ProjectFrameContainsImageAndInspectionAtRequestedTime()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f));
        var bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        var input = new { bindingId, expectedRevision = "0", timeUs = "1000000", width = 1, height = 1 };
        var pending = Invoke(agent, "mako_frame", input).AsTask();
        var next = f.Factory.NextRender();
        if (await Task.WhenAny(next, pending) == pending) Data(await pending);
        (await next).Release.SetResult();
        var result = await pending;
        var data = Data(result);
        Assert.Equal(input.timeUs, data.GetProperty("timeUs").GetString());
        Assert.Equal("0", data.GetProperty("sourceRevision").GetString());
        Assert.Equal(JsonValueKind.Object, data.GetProperty("inspection").ValueKind);
        Assert.Single(result.Content.OfType<ImageContentBlock>());
        ToolError(await Invoke(agent, "mako_frame", input with { expectedRevision = "99" }), "revisionConflict");
    }
}
