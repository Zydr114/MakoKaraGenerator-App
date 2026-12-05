using System.Text.Json;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Worker.Tests;

public sealed class InlineLeadInMeasurementTests
{
    [Fact]
    public async Task 参考行测量使用前奏覆盖活动起点及行元素()
    {
        var project = LeadInFixture.Create();
        var program = project.LyricPresentation.FindProgram("primary")!;
        var cue = program.LeadIns.Single(item => item.Id == "cue-first");
        var style = LeadInStyleSpec.AboveDots with
        {
            Animation = LeadInStyleSpec.AboveDots.Animation with { WaitingTimeUs = 250_000, TimeOffsetUs = -100_000 },
        };
        Assert.True(LeadInEditor.TrySetLeadIn(project, program.Id, cue with { StyleOverride = style },
            out var updated, out var report), report.ToSummary());
        byte[] source = StaticProjectSnapshotCodec.Encode(ProjectSnapshot.FromProject(updated));
        var input = new WorkerSceneMeasurementInput(new("0", "time", "9000000", 320, 180, "transparent"),
            WorkerProtocol.ComputeSha256(source), "", cue.TargetLineId, cue.Id);
        input = input with { SampleInputFingerprint = WorkerSceneMeasurementContract.Fingerprint(source, input) };
        byte[] payload = WorkerSceneMeasurementContract.Encode(input, source);

        byte[] response = await SceneMeasurementWorker.ExecuteAsync(payload, CancellationToken.None);
        var measured = JsonSerializer.Deserialize<WorkerSceneMeasurementOutput>(response, SceneMeasurementContract.JsonOptions)!.Measurement;
        Assert.Equal("9150000", measured.TimeUs);
        Assert.Equal("line-reference-v1", measured.SamplingProfile);
        Assert.Contains(measured.Elements, element => element.Kind == "line" && element.LineId == cue.TargetLineId && element.Visible);
        Assert.All(measured.Elements, element => Assert.True(element.Kind is "line" or "ruby" or "slot" or "container"));
        Assert.True(SceneMeasurementContract.IsValidPng(measured.Png, 320, 180));
    }
}
