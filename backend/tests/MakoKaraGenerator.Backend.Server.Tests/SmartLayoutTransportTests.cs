using System.Net;
using System.Net.Http.Json;
using MakoKaraGenerator.Backend.Contracts;

namespace MakoKaraGenerator.Backend.Server.Tests;

public sealed class SmartLayoutTransportTests : PreviewTransportTestBase
{
    private static readonly BasicLayoutCommandDto Apply = new("primary", "KaraokeDouble", null,
        "双行", ["左", "右"], "选中", "保留", Preview: false, SmartAlignment: true);

    [Fact]
    public async Task 智能双行预演与应用按实际宽度覆盖单句并可原子撤销重做()
    {
        await using var f = await Fixture.Create(exportFixture: true);
        f.Projects.ConfigureSceneMeasurements(new(FindWorkerApphost()));
        NodeHttpHarness http = new(f);
        var line = Assert.Single((await f.Http.GetFromJsonAsync<ProjectLyricsWindowResponse>(
            http.Path + "/lyrics/window?branchId=primary&expectedRevision=0", Json))!.Lines).Id;
        string read = http.Path + "/orchestration/line-local-transform?branchId=primary&lineId="
            + Uri.EscapeDataString(line) + "&expectedRevision=";
        async Task<ProjectLineLocalTransformDto> Transform() =>
            (await f.Http.GetFromJsonAsync<ProjectLineLocalTransformResponse>(read + http.Revision, Json))!.Transform!;

        var manual = new ProjectLineLocalTransformDto(-.2, .03, 7, .7);
        await http.Send(new SetLineLocalTransformCommandDto("primary", line, manual));
        var oldNodes = (await http.Read()).Nodes.Length;
        var preview = Apply with { Preview = true, Type = "orchestration.previewBasicLayout" };
        var receipt = await http.Send(preview);
        Assert.False(receipt.Changed);
        Assert.False(receipt.BasicLayoutResult!.Changed);
        Assert.True(receipt.BasicLayoutResult.WouldChange);
        Assert.Equal(manual, await Transform());
        Assert.Equal(oldNodes, (await http.Read()).Nodes.Length);

        var changed = await http.Send(Apply);
        Assert.True(changed.BasicLayoutResult!.Changed);
        Assert.True(changed.BasicLayoutResult.WouldChange);
        var aligned = await Transform();
        Assert.InRange(aligned.OffsetXRatio, .001, .3);
        Assert.Equal(manual with { OffsetXRatio = aligned.OffsetXRatio }, aligned);
        Assert.Equal(oldNodes + 3, (await http.Read()).Nodes.Length);
        Assert.False((await http.Send(preview)).BasicLayoutResult!.WouldChange);
        Assert.False((await http.Send(Apply)).Changed);
        Assert.False((await http.Send(Apply with { SmartAlignment = null })).Changed);
        Assert.Equal("2", http.Revision);

        await http.Send(new("history.undo"));
        Assert.Equal(manual, await Transform());
        Assert.Equal(oldNodes, (await http.Read()).Nodes.Length);
        await http.Send(new("history.redo"));
        Assert.Equal(aligned, await Transform());

        var reset = Apply with { SmartAlignment = false };
        Assert.True((await http.Send(preview with { SmartAlignment = false })).BasicLayoutResult!.WouldChange);
        Assert.True((await http.Send(reset)).Changed);
        Assert.Equal(manual with { OffsetXRatio = 0 }, await Transform());
        Assert.Equal(oldNodes + 3, (await http.Read()).Nodes.Length);
        Assert.False((await http.Send(reset)).Changed);
        var batch = await http.Send(new ApplyProjectEditsCommandDto([Apply]));
        Assert.True(Assert.Single(batch.EditResults!).BasicLayoutResult!.WouldChange);
        Assert.Equal(aligned, await Transform());
    }

    [Fact]
    public async Task 不可测量时不写入且关闭开关无需部署测量Worker()
    {
        await using var f = await Fixture.Create(exportFixture: true);
        NodeHttpHarness http = new(f);
        await http.Reject(Apply with { Preset = "DoubleCentered" }, HttpStatusCode.BadRequest, BackendErrorCode.InvalidRequest);
        await http.Reject(Apply, HttpStatusCode.UnprocessableEntity, BackendErrorCode.CommandRejected, "MeasurementFailed");
        Assert.True((await http.Send(Apply with { SmartAlignment = false })).Changed);
        await http.Send(new("history.undo"));
        Assert.DoesNotContain((await http.Read()).Programs, program => program.RecognizedLayoutPreset == "KaraokeDouble");
    }
}
