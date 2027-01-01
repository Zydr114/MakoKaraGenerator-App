using System.Net.Http.Json;
using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Rendering;
using ModelContextProtocol.Client;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed partial class McpTransportTests
{
    [Fact]
    public async Task McpJobAdmissionRechecksAuthorityAfterPreparationAndRetainsRejections()
    {
        await using var f = await Fixture.Create(exportFixture: true, analysisFixture: true);
        string owner = f.Client.ClientId, project = f.Project.ProjectSessionId;
        int checks = 0;
        bool Revoked() { ++checks; return false; }
        var analysis = await f.Projects.StartAnalysisAsync(owner, project, new("0", f.Metadata()), canRegister: Revoked);
        var export = await f.Projects.StartExportAsync(owner, project,
            new("0", IncludeAudio: false, Metadata: f.Metadata()), canRegister: Revoked);
        ValidationJobRequest request = new("0", 1, f.Metadata());
        var validation = await f.Projects.StartValidationAsync(owner, project, request, canRegister: Revoked);
        var replay = await f.Projects.StartValidationAsync(owner, project, request, canRegister: () => true);
        foreach (var attempt in new[] { analysis, export, validation, replay })
            Assert.Equal(BackendErrorCode.ReadOnlySession, attempt.Error?.Code);
        Assert.Equal(3, checks);
        Assert.Equal(0, f.Analyzer.Calls + f.Validation.Calls + f.Exporter.Calls);
        var state = await f.Http.GetFromJsonAsync<ClientStateResponse>($"/api/v1/clients/{owner}/state", Json);
        Assert.Empty(state!.Jobs ?? []);

        f.Validation.Release.TrySetResult();
        var next = await f.Projects.StartValidationAsync(owner, project, request with { Metadata = f.Metadata() }, canRegister: () => true);
        Assert.True(next.Accepted);
        await WaitUntil(() => f.Projects.ReadJob(owner, next.Response!.JobId).Response!.State == "succeeded");
    }

    private static async Task<(string Binding, string Round)> BeginJobRound(McpClient agent)
    {
        string bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
        var started = Data(await Invoke(agent, "mako_round_begin", new { bindingId, expectedRevision = "0", operationId = "begin" }));
        return (bindingId, started.GetProperty("roundId").GetString()!);
    }

    [Fact]
    public async Task McpJobAnalysisDoesNotAdoptOrExposeGuiAudioAndCanReadCanonicalBytes()
    {
        await using var f = await Fixture.Create(analysisFixture: true);
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await BeginJobRound(agent);
        var start = new { bindingId, roundId, expectedRevision = "0", operationId = "analyze", kind = "analysis" };
        ToolError(await Invoke(agent, "mako_job_start", start with { kind = "save", operationId = "save" }), "resourceUnauthorized");
        ToolError(await Invoke(agent, "mako_job_start", start with { expectedRevision = "1", operationId = "stale" }), "revisionConflict");
        var submitted = Data(await Invoke(agent, "mako_job_start", start));
        Assert.DoesNotContain(f.Project.AudioAssetId!, submitted.GetRawText(), StringComparison.Ordinal);
        string jobId = submitted.GetProperty("jobId").GetString()!;
        Assert.Equal(jobId, Data(await Invoke(agent, "mako_job_start", start)).GetProperty("jobId").GetString());
        f.Analyzer.Release.TrySetResult();
        await WaitUntil(() => f.Projects.ReadJob(f.Client.ClientId, jobId).Response!.State == "succeeded");
        var status = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId })).GetProperty("job");
        Assert.DoesNotContain(f.Project.AudioAssetId!, status.GetRawText(), StringComparison.Ordinal);
        Assert.DoesNotContain(f.Analyzer.Path!, status.GetRawText(), StringComparison.Ordinal);
        var summary = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "result" }));
        Assert.Equal("384", summary.GetProperty("report").GetProperty("sampleCount").GetString());
        var content = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "content", offset = 3 }));
        Assert.Equal(f.Analyzer.Canonical![3..], content.GetProperty("base64").GetBytesFromBase64());
        Assert.Equal(WorkerProtocol.ComputeSha256(f.Analyzer.Canonical), content.GetProperty("sha256").GetString());
        Assert.Equal(1, f.Analyzer.Calls);
        Assert.Equal("0", (await f.Projects.ReadSummaryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.ProjectRevision);
        await using var other = await Connect(await Issue(f));
        var reader = Data(await other.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString();
        ToolError(await Invoke(other, "mako_job_read", new { bindingId = reader, jobId, view = "content" }), "jobNotFound");
        ToolError(await Invoke(other, "mako_job_start", start with { bindingId = reader! }), "readOnlySession");
        ToolError(await Invoke(agent, "mako_validation_read", new { bindingId, jobId }), "jobNotFound");
        var apply = new { bindingId, roundId, expectedRevision = "0", operationId = "adopt",
            command = new { type = "audio.analysis.apply", analysisJobId = jobId } };
        var adopted = Data(await Invoke(agent, "mako_command", apply));
        Assert.Equal("1", adopted.GetProperty("projectRevision").GetString());
        Assert.Equal(status.GetProperty("analysisResult").GetProperty("contentHash").GetString(),
            (await f.Projects.ReadSummaryAsync(f.Client.ClientId, f.Project.ProjectSessionId))!.AudioAnalysis!.ContentHash);
        Assert.Equal(jobId, Data(await Invoke(agent, "mako_job_start", start)).GetProperty("jobId").GetString());
    }

    [Fact]
    public async Task McpJobDeliveryRequiresCurrentApprovalAndKeepsTheOriginalReceipt()
    {
        await using var f = await Fixture.Create(exportFixture: true);
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await BeginJobRound(agent);
        var start = new { bindingId, expectedRevision = "0", operationId = "final", kind = "validation", framesPerOutput = 1 };
        ToolError(await Invoke(agent, "mako_job_start", start with { operationId = "in-round" }), "sessionConflict");
        Data(await Invoke(agent, "mako_round_publish", new { bindingId, roundId, operationId = "publish", expectedRevision = "0" }));
        ToolError(await Invoke(agent, "mako_job_start", start with { operationId = "pending" }), "sessionConflict");
        string journal = $"/api/v1/project-sessions/{f.Project.ProjectSessionId}/collaboration";
        var pending = Assert.Single((await f.Http.GetFromJsonAsync<CollaborationResponse>(journal, Json))!.Rounds);
        using var approve = await f.Http.PostAsJsonAsync(journal,
            new ReviewChangeRequest(roundId, pending.ReviewRevision, "approve", f.Metadata()));
        approve.EnsureSuccessStatusCode();
        ToolError(await Invoke(agent, "mako_job_start", new { bindingId, expectedRevision = "0", operationId = "analyze", kind = "analysis" }), "sessionConflict");
        ToolError(await Invoke(agent, "mako_job_start", start with { expectedRevision = "1", operationId = "wrong" }), "sessionConflict");
        f.Validation.Release.TrySetResult();
        var jobId = Data(await Invoke(agent, "mako_job_start", start)).GetProperty("jobId").GetString()!;
        await WaitUntil(() => f.Projects.ReadJob(f.Client.ClientId, jobId).Response!.State == "succeeded");
        var result = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "result" }));
        Assert.True(result.GetProperty("report").GetProperty("succeeded").GetBoolean());
        var page = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "diagnostics" }));
        Assert.Empty(page.GetProperty("page").GetProperty("diagnostics").EnumerateArray());
        var movie = new { bindingId, expectedRevision = "0", operationId = "deliver", kind = "export", includeAudio = false };
        f.Exporter.Release.TrySetResult();
        var video = Data(await Invoke(agent, "mako_job_start", movie)).GetProperty("jobId").GetString()!;
        await WaitUntil(() => f.Projects.ReadJob(f.Client.ClientId, video).Response!.State == "succeeded");
        using var human = await f.Http.PostAsJsonAsync($"/api/v1/project-sessions/{f.Project.ProjectSessionId}/commands", new
        {
            expectedRevision = "0", requestId = "manual", hostInstanceId = "host", validUntilUtc = f.Metadata().ValidUntilUtc,
            command = new { type = "project.rename", name = "edited" },
        });
        human.EnsureSuccessStatusCode();
        ToolError(await Invoke(agent, "mako_job_start", movie with { expectedRevision = "1", operationId = "stale" }), "sessionConflict");
        Assert.Equal(video, Data(await Invoke(agent, "mako_job_start", movie)).GetProperty("jobId").GetString());
        ToolError(await Invoke(agent, "mako_job_start", movie with { expectedRevision = "1" }), "requestIdReuse");
        Assert.Equal(1, f.Exporter.Calls);
    }

    [Fact]
    public async Task McpJobExportUsesRegistryOptionsReceiptsReportsAndScopedDownloads()
    {
        await using var f = await Fixture.Create(exportFixture: true);
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await BeginJobRound(agent);
        var start = new { bindingId, roundId, expectedRevision = "0", operationId = "movie", kind = "export",
            includeAudio = false, format = "opaqueMp4", quality = "standard" };
        ToolError(await Invoke(agent, "mako_job_start", start with { kind = "analysis" }), "invalidRequest");
        var jobId = Data(await Invoke(agent, "mako_job_start", start)).GetProperty("jobId").GetString()!;
        Assert.Equal(jobId, Data(await Invoke(agent, "mako_job_start", start)).GetProperty("jobId").GetString());
        ToolError(await Invoke(agent, "mako_job_start", start with { quality = "draft" }), "requestIdReuse");
        var preview = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "preview" }));
        Assert.False(preview.GetProperty("available").GetBoolean());
        f.Exporter.Release.TrySetResult();
        await WaitUntil(() => f.Projects.ReadJob(f.Client.ClientId, jobId).Response!.State == "succeeded");
        Assert.Equal(1, f.Exporter.Calls);
        Data(await Invoke(agent, "mako_round_end", new { bindingId, roundId, operationId = "end" }));
        var summary = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "result" }));
        Assert.Equal("opaqueMp4", summary.GetProperty("report").GetProperty("format").GetString());
        Assert.Equal(0, summary.GetProperty("diagnosticCount").GetInt32());
        var report = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "report" }));
        Assert.Equal(f.Projects.ReadExportResult(f.Client.ClientId, jobId).Response, report.GetProperty("base64").GetBytesFromBase64());
        var page = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "diagnostics" }));
        Assert.Empty(page.GetProperty("page").GetProperty("diagnostics").EnumerateArray());
        var query = new { bindingId, jobId, view = "content", offset = 1 };
        var media = Data(await Invoke(agent, "mako_job_read", query));
        Assert.Equal(ExportExecutor.Bytes[1..], media.GetProperty("base64").GetBytesFromBase64());
        Assert.True(media.GetProperty("final").GetBoolean());
        Assert.Equal("video/mp4", media.GetProperty("contentType").GetString());
        ToolError(await Invoke(agent, "mako_job_read", query with { offset = -1 }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_job_read", query with { offset = ExportExecutor.Bytes.Length }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "content", fileName = "../other.mp4" }), "exportArtifactNotFound");
    }

    [Fact]
    public async Task McpJobFailureHasRealDiagnosticsAndNoAudioHandleOrVideo()
    {
        await using var f = await Fixture.Create(exportFixture: true, analysisFixture: true);
        var actual = new MakoKaraGenerator.Scripting.RuntimeDiagnostic(new("actual"), "artifact", "render", 0,
            new(MakoKaraGenerator.Scripting.DiagnosticSeverity.Error, "ActualError", "actual failure"));
        var epoch = Guid.NewGuid();
        f.Exporter.Failure = new("ActualFailure", "controlled",
            RuntimeDiagnosticSnapshot.FromOccurrences([new(epoch, 1, actual), new(epoch, 2, actual)]));
        f.Exporter.Release.TrySetResult();
        await using var agent = await Connect(await Issue(f, true));
        var (bindingId, roundId) = await BeginJobRound(agent);
        var start = new { bindingId, roundId, expectedRevision = "0", operationId = "movie", kind = "export" };
        string jobId = Data(await Invoke(agent, "mako_job_start", start)).GetProperty("jobId").GetString()!;
        await WaitUntil(() => f.Projects.ReadJob(f.Client.ClientId, jobId).Response!.State == "failed");
        var result = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "result" }));
        Assert.Equal("ActualFailure", result.GetProperty("report").GetProperty("failureCode").GetString());
        Assert.DoesNotContain(f.Project.AudioAssetId!, result.GetRawText(), StringComparison.Ordinal);
        var raw = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "report" }));
        var bytes = raw.GetProperty("base64").GetBytesFromBase64();
        var hash = WorkerProtocol.ComputeSha256(bytes);
        Assert.Equal(hash, raw.GetProperty("sha256").GetString());
        Assert.DoesNotContain(f.Project.AudioAssetId!, System.Text.Encoding.UTF8.GetString(bytes), StringComparison.Ordinal);
        var status = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId })).GetProperty("job");
        Assert.DoesNotContain(f.Project.AudioAssetId!, status.GetRawText(), StringComparison.Ordinal);
        var reference = status.GetProperty("failureReportRef");
        Assert.Equal(hash, reference.GetProperty("sha256").GetString());
        Assert.Equal(bytes.LongLength, reference.GetProperty("sizeBytes").GetInt64());
        var first = Data(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "diagnostics", limit = 1 })).GetProperty("page");
        Assert.Equal("ActualError", first.GetProperty("diagnostics")[0].GetProperty("code").GetString());
        Assert.Equal(hash, first.GetProperty("reportSha256").GetString());
        var cursor = first.GetProperty("nextCursor").GetString();
        Assert.Contains(hash, cursor, StringComparison.Ordinal);
        var next = new { bindingId, jobId, view = "diagnostics", cursor, limit = 1 };
        var second = Data(await Invoke(agent, "mako_job_read", next)).GetProperty("page");
        Assert.Equal(hash, second.GetProperty("reportSha256").GetString());
        Assert.Equal("2", second.GetProperty("diagnostics")[0].GetProperty("occurrence").GetProperty("sequence").GetString());
        var native = f.Projects.ReadExportDiagnostics(f.Client.ClientId, jobId, null, 1).Response!;
        Assert.NotEqual(hash, native.ReportSha256);
        Assert.Equal(WorkerProtocol.ComputeSha256(f.Projects.ReadExportResult(f.Client.ClientId, jobId).Response!), native.ReportSha256);
        ToolError(await Invoke(agent, "mako_job_read", next with { cursor = native.NextCursor }), "diagnosticCursorExpired");
        ToolError(await Invoke(agent, "mako_job_read", new { bindingId, jobId, view = "content" }), "exportArtifactNotFound");
    }

    [Fact]
    public async Task McpJobCancelRejectsGuiJobsAndRespectsPauseEvenAfterRoundEnd()
    {
        await using var f = await Fixture.Create();
        var grant = await Issue(f, true);
        await using var agent = await Connect(grant);
        var (bindingId, roundId) = await BeginJobRound(agent);
        var gui = await f.Projects.StartValidationAsync(f.Client.ClientId, f.Project.ProjectSessionId, new("0", 1, f.Metadata()));
        var foreign = new { bindingId, jobId = gui.Response!.JobId, operationId = "foreign" };
        ToolError(await Invoke(agent, "mako_job_cancel", foreign), "jobNotFound");
        ToolError(await Invoke(agent, "mako_job_read", new { bindingId, foreign.jobId }), "jobNotFound");
        Assert.False(f.Projects.ReadJob(f.Client.ClientId, foreign.jobId).Response!.CancellationRequested);
        Data(await Invoke(agent, "mako_round_end", new { bindingId, roundId, operationId = "end" }));
        await f.Projects.CancelJobAsync(f.Client.ClientId, foreign.jobId, f.Metadata());
        await WaitUntil(() => f.Projects.ReadJob(f.Client.ClientId, foreign.jobId).Response!.State == "cancelled");
        var next = Data(await Invoke(agent, "mako_round_begin", new { bindingId, expectedRevision = "0", operationId = "next" }));
        roundId = next.GetProperty("roundId").GetString()!;
        var start = new { bindingId, roundId, expectedRevision = "0", operationId = "validate", kind = "validation", framesPerOutput = 1 };
        string jobId = Data(await Invoke(agent, "mako_job_start", start)).GetProperty("jobId").GetString()!;
        Data(await Invoke(agent, "mako_round_end", new { bindingId, roundId, operationId = "end2" }));
        string route = GrantsPath + "/" + grant.Grant.GrantId + "/pause";
        using var pause = await f.Http.PostAsJsonAsync(route, new McpPauseRequest(true, f.Metadata()));
        pause.EnsureSuccessStatusCode();
        var cancel = new { bindingId, jobId, operationId = "cancel" };
        ToolError(await Invoke(agent, "mako_job_cancel", cancel), "readOnlySession");
        using var resume = await f.Http.PostAsJsonAsync(route, new McpPauseRequest(false, f.Metadata()));
        resume.EnsureSuccessStatusCode();
        var request = Data(await Invoke(agent, "mako_job_cancel", cancel));
        Assert.True(request.GetProperty("cancellationRequested").GetBoolean());
        await WaitUntil(() => f.Projects.ReadJob(f.Client.ClientId, jobId).Response!.State == "cancelled");
        Assert.Equal(request.GetRawText(), Data(await Invoke(agent, "mako_job_cancel", cancel)).GetRawText());
    }

    [Fact]
    public async Task McpJobPlanWorksReadOnlyAndReportsMissingModelStore()
    {
        await using var f = await Fixture.Create();
        await using var agent = await Connect(await Issue(f));
        string bindingId = Data(await agent.CallToolAsync("mako_attach")).GetProperty("bindingId").GetString()!;
        AudioMatrixDto audioMatrix = new("separateFiles", [new("original", 0), new("backing", 2)]);
        var plan = Data(await Invoke(agent, "mako_audio_plan", new { bindingId, audioMatrix }));
        Assert.Equal(2, plan.GetProperty("outputFileCount").GetInt32());
        Assert.Equal(2, plan.GetProperty("separationStages").GetArrayLength());
        ToolError(await Invoke(agent, "mako_audio_plan", new { bindingId, audioMatrix = audioMatrix with { Tracks = [] } }), "invalidRequest");
        ToolError(await Invoke(agent, "mako_audio_models", new { bindingId }), "taskUnavailable");
    }
}
