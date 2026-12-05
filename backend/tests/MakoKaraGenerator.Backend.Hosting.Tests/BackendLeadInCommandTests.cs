using MakoKaraGenerator.Application;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Backend.Hosting.Tests;

public sealed class BackendLeadInCommandTests
{
    internal static LeadInStyleSpecDto Style { get; } = new(
        new("InlinePrefix", "Auto", 10, 0, 0), "StayWithLine",
        new("VolumeBars", 4, "Auto", .72, 48, .22, 3, .24, "Center", .38, [], null, "SilhouetteStyle"),
        new("BlinkThenStepFill", "LeftToRight", 3, 1, 0, .67, .06, .67, 0, 18, "0", "0"),
        new("Auto", null, 1), new(true, false));

    [Fact]
    public async Task 前奏继承程序样式_完整覆盖可替换或清除_投影使用活动时钟()
    {
        await using Fixture f = await Fixture.Create();
        var programStyle = Style with
        {
            Placement = new("AboveStart", "FixedPx", 12, -2, 3),
            Animation = Style.Animation with { WaitingTimeUs = "250000", TimeOffsetUs = "-100000" },
        };
        var configured = Accepted(await f.Command("0", new SetProgramLeadInStyleCommandDto("primary", programStyle)));
        Assert.Equal(new OrchestrationLeadInCommandResultDto("setProgramLeadInStyle", "primary", null, true), configured.LeadInResult);
        Assert.False(Accepted(await f.Command("1", new SetProgramLeadInStyleCommandDto("primary", programStyle))).Changed);

        Accepted(await f.Command("1", new CreateOrchestrationLeadInCommandDto("primary", "cue", null, f.Line, "2000000", true)));
        var inherited = await Read("2");
        Assert.Equal("AboveStart", inherited.LeadInStyle!.Placement.Position);
        var cue = Assert.Single(inherited.LeadIns!);
        Assert.Null(cue.StyleOverride);
        Assert.Equal(("3150000", "4900000"), (cue.StartUs, cue.EndUs));

        var custom = Style with
        {
            Shape = Style.Shape with { Kind = "Text", Count = 3, MarkTexts = ["3", "2", "1"] },
            Appearance = new("Custom", new(new("Noto Sans CJK SC", [], 24, 400, false, false, 0),
                new(new SolidStyleMaterialDto(new(220, 10, 70, 255)), [], null, null),
                new(new SolidStyleMaterialDto(new(10, 70, 220, 255)), new(StyleFollowKind.Follow),
                    new(StyleFollowKind.Set), new(StyleFollowKind.Follow)), .8f), .65f),
            Effects = new(false, true),
        };
        var update = new UpdateOrchestrationLeadInCommandDto("primary", "cue", "自定义", f.Line, "2000000", true, custom);
        Accepted(await f.Command("2", update));
        var overridden = Assert.Single((await Read("3")).LeadIns!);
        Assert.Equal(("3000000", "5000000"), (overridden.StartUs, overridden.EndUs));
        Assert.Equal(custom.Shape.MarkTexts, overridden.StyleOverride!.Shape.MarkTexts);
        Assert.Equal(custom.Effects, overridden.StyleOverride.Effects);
        Assert.Equal(custom.Appearance.Custom!.Pending.Fill, overridden.StyleOverride.Appearance.Custom!.Pending.Fill);
        Assert.Equal(.65f, overridden.StyleOverride.Appearance.Opacity);
        Assert.False(Accepted(await f.Command("3", update)).Changed);
        Accepted(await f.Command("3", update with { StyleOverride = null }));
        Assert.Null(Assert.Single((await Read("4")).LeadIns!).StyleOverride);

        Accepted(await f.Command("4", new DeleteOrchestrationLeadInCommandDto("primary", "cue")));
        Accepted(await f.Command("5", new CreateOrchestrationLeadInCommandDto("primary", "new-cue", null, f.Line, "2000000", true, custom)));
        Assert.Equal(custom.Shape.MarkTexts, Assert.Single((await Read("6")).LeadIns!).StyleOverride!.Shape.MarkTexts);

        async Task<ProjectOrchestrationProgramDto> Read(string revision) =>
            Assert.Single((await f.Registry.ReadOrchestrationAsync("client", f.Id, revision)).Response!.Programs);
    }

    [Fact]
    public async Task 规范前奏和动画时间重试使用同一回执且只记一次历史()
    {
        await using Fixture f = await Fixture.Create();
        var style = Style with { Animation = Style.Animation with { WaitingTimeUs = "0100000", TimeOffsetUs = "-050000" } };
        var create = new CreateOrchestrationLeadInCommandDto("primary", "cue/canonical", null, f.Line, "02000000", true, style);
        var request = Fixture.Request("0", create);
        var first = Accepted(await f.Registry.ExecuteCommandAsync("client", f.Id, request));
        var canonical = style with { Animation = style.Animation with { WaitingTimeUs = "+100000", TimeOffsetUs = "-50000" } };
        var replay = Accepted(await f.Registry.ExecuteCommandAsync("client", f.Id, request with
        { Command = create with { DurationUs = "+2000000", StyleOverride = canonical } }));
        Assert.Equal(first.ProjectRevision, replay.ProjectRevision);
        Assert.Equal(1, f.Workspace.History.UndoCount);

        var programStyle = new SetProgramLeadInStyleCommandDto("primary", style);
        request = Fixture.Request("1", programStyle);
        var updated = Accepted(await f.Registry.ExecuteCommandAsync("client", f.Id, request));
        replay = Accepted(await f.Registry.ExecuteCommandAsync("client", f.Id, request with { Command = programStyle with { Style = canonical } }));
        Assert.Equal(updated.ProjectRevision, replay.ProjectRevision);
        Assert.Equal(2, f.Workspace.History.UndoCount);
    }

    [Fact]
    public async Task 读投影超预算先拒绝且不产生历史()
    {
        await using Fixture f = await Fixture.Create();
        Project before = f.Workspace.Project;
        var tree = before.LyricPresentation.WithDefaultPrograms(before.Lyrics);
        f.Workspace.Replace(before with { LyricPresentation = tree with { Nodes = tree.Nodes.SetItem(0,
            tree.Nodes[0] with { Name = new string('x', ProjectReadModelLimits.MaxResponseBytes + 1) }) } });
        var result = await f.Command("0", new CreateOrchestrationLeadInCommandDto("primary", "cue", null, f.Line, "2000000", true));
        Assert.Equal(BackendErrorCode.ResourceTooLarge, result.Error!.Code);
        Assert.Equal(0, f.Workspace.History.UndoCount);
    }

    [Fact]
    public async Task 同修订并发仅一次写入且缺失来源和目标返回稳定失败()
    {
        await using Fixture f = await Fixture.Create();
        var writes = await Task.WhenAll(f.Command("0", new CreateOrchestrationLeadInCommandDto("primary", "cue-a", null, f.Line, "2000000", true)),
            f.Command("0", new CreateOrchestrationLeadInCommandDto("primary", "cue-b", null, f.Line, "2000000", true)));
        Assert.Single(writes, w => w.Accepted);
        Assert.Equal(BackendErrorCode.RevisionConflict, Assert.Single(writes, w => !w.Accepted).Error!.Code);
        Assert.Equal("TargetStale", (await f.Command("1", new DeleteOrchestrationLeadInCommandDto("primary", "absent"))).Error!.FailureCode);
        Assert.Equal("SourceMissing", (await f.Command("1", new SetProgramLeadInStyleCommandDto("missing", Style))).Error!.FailureCode);
        Assert.Single(f.Workspace.Project.LyricPresentation.FindProgram("primary")!.LeadIns);
        var conflicting = Style with { Animation = Style.Animation with { WaitingTimeUs = "2000000" } };
        Assert.Equal("LeadInTimeConflict", (await f.Command("1", new SetProgramLeadInStyleCommandDto("primary", conflicting))).Error!.FailureCode);
        Assert.Equal(1, f.Workspace.History.UndoCount);
    }

    private static ProjectCommandResponse Accepted(ProjectCommandExecutionResult result)
    { Assert.True(result.Accepted, result.Error?.ToString()); return result.Response!; }

    private sealed class Fixture : IAsyncDisposable
    {
        private readonly TemporaryDirectory _directory = new();
        internal ProjectSessionRegistry Registry = null!;
        internal ProjectSession Session = null!;
        internal ProjectWorkspace Workspace => Session.Workspace;
        internal string Id => Session.ProjectSessionId;
        internal string Line => Workspace.Project.Lyrics.PrimaryBranch!.Lines[0].Id;
        internal static async Task<Fixture> Create()
        {
            Fixture f = new();
            ResourceStore resources = new(new() { ResourceRoot = f._directory.Path });
            var lyrics = await resources.UploadAsync("client", "song.lrc", "text/plain", new MemoryStream("[00:05.00]甲\n"u8.ToArray()));
            var audio = await resources.UploadAsync("client", "song.wav", "audio/wav", new MemoryStream([1, 2, 3]));
            WaveformPeakBuilder peaks = new(); peaks.Append(new float[80000]);
            LoadedWaveform waveform = new(new AudioStreamInfo(10000000, 8000, 1, "pcm", "wav"), peaks.Build(8000));
            f.Registry = new("host", resources, new((_, _) => Task.FromResult<LoadedWaveform?>(waveform)));
            f.Session = (await f.Registry.CreateAsync("client", new("lead-in", audio.AssetId, lyrics.AssetId))).Session!;
            Assert.NotNull(f.Session);
            return f;
        }
        internal static ProjectCommandRequest Request(string revision, ProjectCommandDto command) =>
            new(revision, command, Guid.NewGuid().ToString("N"), "host", DateTimeOffset.UtcNow.AddMinutes(1));
        internal Task<ProjectCommandExecutionResult> Command(string revision, ProjectCommandDto command) =>
            Registry.ExecuteCommandAsync("client", Id, Request(revision, command));
        public async ValueTask DisposeAsync() { await Registry.DisposeAsync(); _directory.Dispose(); }
    }
}
