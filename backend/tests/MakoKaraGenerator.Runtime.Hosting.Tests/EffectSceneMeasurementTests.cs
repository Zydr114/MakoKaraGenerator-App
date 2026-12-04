using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;
using MakoKaraGenerator.Backend.Contracts;
using MakoKaraGenerator.Backend.Hosting;
using MakoKaraGenerator.Backend.Rendering;
using MakoKaraGenerator.Core.Diagnostics;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.V2;
using MakoKaraGenerator.TestSupport;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class EffectSceneMeasurementTests
{
    private const long CueStartUs = 500_123;
    private const string CueId = "cue";
    private const string EditingLineId = "target";

    [Theory]
    [InlineData(0L)]
    [InlineData(400_000L)]
    public async Task 布局参考主帧保留试样且粒子出生锚点来自真实时间线(long firstStartUs)
    {
        using TemporaryDirectory temp = new();
        var snapshot = Snapshot(firstStartUs);
        var compiled = await Compile(snapshot, temp);
        using SkiaSceneGeometry measuredGeometry = new();
        await using var layout = await compiled.CreateFactory(
            () => new GeometryProbe((project, timeUs, _) => measuredGeometry.GetMeasurementSceneFrame(project, timeUs, layoutReference: true)),
            mediaBinding: null, sourceGeometryFactory: () => new SkiaSceneGeometry()).CreateAsync(snapshot);
        await using var timeline = await compiled.CreateFactory(() => new SkiaSceneGeometry()).CreateAsync(snapshot);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        var frame = await layout.PrepareAsync(0, OutputMode.Transparent, target);
        Assert.StartsWith("__layout_reference__/", Assert.Single(frame.Scene.Lines).Frame.Line!.Id);

        var sourceFrame = await timeline.PrepareAsync(firstStartUs, OutputMode.Transparent, target);
        var particle = Assert.Single(sourceFrame.V2Particles);
        Assert.Equal(firstStartUs, particle.BirthUs);
        Assert.Equal("first-token", Assert.IsType<ParticleSource.Token>(particle.Source).Target.TokenId.Value);
        if (firstStartUs == 0) Assert.Equal(particle, Assert.Single(frame.V2Particles));
        else Assert.Empty(frame.V2Particles);
    }

    [Fact]
    public async Task 前奏参考主帧排除退场副本且粒子回溯使用隐藏左极限和最终变换()
    {
        using TemporaryDirectory temp = new();
        var snapshot = Snapshot(0, editing: true);
        var compiled = await Compile(snapshot, temp);
        using SkiaSceneGeometry measuredGeometry = new();
        using SkiaSceneGeometry timedGeometry = new();
        var measured = new GeometryProbe((project, timeUs, _) =>
            measuredGeometry.GetMeasurementSceneFrame(project, timeUs, false, EditingLineId, CueId));
        var timed = new GeometryProbe(timedGeometry.GetSceneFrame);
        await using var reference = await compiled.CreateFactory(() => measured, mediaBinding: null,
            sourceGeometryFactory: () => timed).CreateAsync(snapshot);
        Assert.Empty(measured.SampledTimes);
        await using var timeline = await compiled.CreateFactory(() => new SkiaSceneGeometry()).CreateAsync(snapshot);

        var target = RenderTarget.FromComposition(snapshot.Composition);
        var frame = await reference.PrepareAsync(CueStartUs, OutputMode.Transparent, target);
        Assert.Equal(EditingLineId, Assert.Single(frame.Scene.Lines).Frame.Line!.Id);
        Assert.Equal(CueId, Assert.Single(frame.Scene.LeadIns).CueId);
        Assert.Equal(CueStartUs, Assert.Single(measured.SampledTimes));
        Assert.Contains(CueStartUs - 1, timed.SampledTimes);

        var sourceFrame = await timeline.PrepareAsync(CueStartUs, OutputMode.Transparent, target);
        var exit = Assert.Single(sourceFrame.Scene.Lines, line => line.ExitReplica is not null);
        Assert.Equal(CueStartUs, exit.ExitReplica!.HideTimeUs);
        Assert.Equal("first", exit.Frame.Line!.Id);
        Assert.Contains(sourceFrame.TokenTransforms, item => item.Target.TokenId.Value == "other-token");
        Assert.Contains(frame.V2Particles, particle => particle.Source is ParticleSource.Cursor);
        var burst = Assert.Single(frame.V2Particles, particle => particle.BirthUs == CueStartUs && particle.Source is ParticleSource.Token);
        Assert.Equal("other-token", Assert.IsType<ParticleSource.Token>(burst.Source).Target.TokenId.Value);
        Assert.Equal(sourceFrame.V2Particles.ToArray(), frame.V2Particles.ToArray());
    }

    [Theory]
    [InlineData("layout", 0L)]
    [InlineData("layout", 400_000L)]
    [InlineData("time", 0L)]
    [Trait("Category", "RequiresVulkan")]
    public async Task 效果测量与同会话渲染像素一致且真实Worker回执通过完整校验(string mode, long firstStartUs)
    {
        bool layout = mode == "layout";
        string? lineId = layout ? null : EditingLineId;
        string? cueId = layout ? null : CueId;
        var snapshot = Snapshot(firstStartUs, editing: !layout);
        var cue = layout ? null : snapshot.LyricPresentation.FindProgram("primary")!.LeadIns.Single();
        long timeUs = layout ? 0 : CueStartUs;
        using TemporaryDirectory temp = new();
        using FfmpegVideoFrameProvider videos = new();
        var factory = new ProjectRenderSessionFactory(Compiler(temp), videos, layoutReference: layout,
            editingLineId: lineId, editingCueId: cueId, renderBackend: "vulkan");
        await using var session = await factory.CreateAsync(snapshot);
        var request = RenderRequest.At(snapshot, timeUs) with { TransparentBackground = true };
        using var measured = await ((ISceneMeasurementSession)session).MeasureAsync(request, layout, lineId, cueId);
        using var rendered = await session.RenderAsync(request);
        Assert.Equal(rendered.PixelMemory.ToArray(), measured.Frame.PixelMemory.ToArray());
        Assert.All(measured.Scene.Lines, line => Assert.Null(line.ExitReplica));
        Assert.Contains(measured.Frame.PixelMemory.ToArray(), value => value != 0);

        byte[] bytes = PackageProjectSnapshotCodec.Encode(snapshot);
        string? time = layout ? null : timeUs.ToString(CultureInfo.InvariantCulture);
        var workerRequest = new SceneMeasurementRequest("0", mode, time, 320, 180, "transparent") { RenderBackend = "gpu" };
        var input = new WorkerSceneMeasurementInput(workerRequest, WorkerProtocol.ComputeSha256(bytes), string.Empty,
            lineId, cueId, cue?.IndicatorContainerId);
        input = input with { SampleInputFingerprint = WorkerSceneMeasurementContract.Fingerprint(bytes, input) };
        await using WorkerProcessProxy worker = new(new(PackageWorkerRuntimeFixture.WorkerApphost()) { RenderBackend = "gpu" });
        var result = await worker.MeasureSceneAsync(input, bytes);
        Assert.Equal(time, result.Measurement.TimeUs);
        Assert.Equal(layout ? SceneMeasurementContract.LayoutProfile : "line-reference-v1", result.Measurement.SamplingProfile);
        var lineElement = Assert.Single(result.Measurement.Elements, item => item.Kind == "line" && item.Visible);
        Assert.Equal(layout, lineElement.Representative);
        if (layout) Assert.StartsWith("__layout_reference__/", lineElement.LineId);
        else Assert.Equal((EditingLineId, cue!.IndicatorContainerId), (result.Attachment!.LineId, result.Attachment.ContainerId));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task 初始化回滚保留原始异常并释放已创建的几何(bool sourceCreated)
    {
        using TemporaryDirectory temp = new();
        var snapshot = Snapshot(400_000);
        var compiled = await Compile(snapshot, temp);
        var failure = new InvalidOperationException("source factory failed");
        GeometryProbe frame = new((_, _, _) => throw new InvalidOperationException("unexpected frame sample"), throwOnDispose: true);
        GeometryProbe source = new((project, _, _) => new() { Definition = SceneDefinitionBuilder.Build(project) }, throwOnDispose: true);
        var factory = compiled.CreateFactory(() => frame, mediaBinding: null,
            sourceGeometryFactory: () => sourceCreated ? source : throw failure);

        if (sourceCreated)
        {
            var error = await Assert.ThrowsAsync<EffectFailureException>(() => factory.CreateAsync(snapshot).AsTask());
            Assert.Equal("InvalidSourceLayout", error.Code);
        }
        else Assert.Same(failure, await Assert.ThrowsAsync<InvalidOperationException>(() => factory.CreateAsync(snapshot).AsTask()));
        Assert.Equal(1, frame.Disposals);
        Assert.Equal(sourceCreated ? 1 : 0, source.Disposals);
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(true, true)]
    public async Task 会话释放分别处理两个几何并对共享引用只释放一次(bool hasSourceFactory, bool separate)
    {
        using TemporaryDirectory temp = new();
        var snapshot = Snapshot(0);
        var compiled = await Compile(snapshot, temp);
        using SkiaSceneGeometry geometry = new();
        GeometryProbe timed = new(geometry.GetSceneFrame, throwOnDispose: separate);
        GeometryProbe frame = new(geometry.GetSceneFrame, throwOnDispose: separate);
        var factory = compiled.CreateFactory(() => separate ? frame : timed, mediaBinding: null,
            sourceGeometryFactory: hasSourceFactory ? () => timed : null);
        var session = await factory.CreateAsync(snapshot);
        await session.PrepareAsync(0, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition));
        Assert.Equal(0L, Assert.Single(timed.SampledTimes));
        if (separate)
        {
            var failure = await Assert.ThrowsAsync<AggregateException>(() => session.DisposeAsync().AsTask());
            Assert.Equal(2, failure.InnerExceptions.Count);
        }
        else await session.DisposeAsync();
        Assert.Equal(1, timed.Disposals);
        Assert.Equal(separate ? 1 : 0, frame.Disposals);
    }

    private static ScriptCompiler Compiler(TemporaryDirectory temp) =>
        new(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"), temp.FilePath("cache"));

    private static async Task<CompiledProjectEffects> Compile(ProjectSnapshot snapshot, TemporaryDirectory temp)
    {
        var compiled = await CompiledProjectEffects.CompileAsync(snapshot, Compiler(temp));
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(package => package.Artifact.Diagnostics)));
        return compiled;
    }

    private static ProjectSnapshot Snapshot(long firstStartUs, bool editing = false)
    {
        static LyricLine Line(string id, long start, long end) => LyricLine.Create(id, id, new(start, end), TimingStatus.Edited,
            [LyricToken.Create(id + "-token", id, new(start, end), TimingStatus.Edited)]);
        var first = Line("first", firstStartUs, CueStartUs);
        var lyrics = LyricsDocument.Create(editing ? [first, Line(EditingLineId, 1_500_123, 2_000_000)] : [first]);
        if (editing)
            lyrics = lyrics with { Branches = lyrics.Branches.Add(LyricBranch.Create("secondary", "Other", LyricBranchRole.Custom,
                [Line("other", CueStartUs, 1_000_000)], "en", LyricBranchTimingMode.Independent)) };
        var project = Project.Create("Effect measurement", Composition.Create(320, 180, FrameRate.Fps30, outputDurationUs: 2_000_000),
            lyrics, lyricStyle: LyricStyle.Default with { FontFamilyName = "DejaVu Sans", Stroke = null, Shadow = null });
        if (editing)
        {
            project = PresentationEditor.SetBranch(project, new() { BranchId = "primary" });
            project = PresentationEditor.SetBranch(project, new() { BranchId = "secondary", AnimationPolicy = LyricBranchAnimationPolicy.Karaoke,
                DefaultPlacement = ScenePlacement.Create(new(.5, .3)) });
            var program = project.LyricPresentation.FindProgram("primary")!;
            Assert.True(LeadInEditor.TryCreateCountdown(project, program.RootContainerId, "Countdown", 1,
                out string containerId, out project, out var report), report.ToSummary());
            Assert.True(LeadInEditor.TrySetLeadIn(project, program.Id, new() { Id = CueId, TargetLineId = EditingLineId,
                IndicatorContainerId = containerId, DurationUs = 1_000_000 }, out project, out report), report.ToSummary());
        }
        var package = ParticlePackage();
        project = project with { Effects = new([package], [new()
        {
            Id = "particles", Name = "Particles", PackageId = package.PackageId, Revision = package.Revision, ExportId = "particles",
            Binding = new(ProjectEffectBindingKind.Project),
        }]) };
        var validation = ProjectValidator.Validate(project, ValidationContext.Open);
        Assert.False(validation.HasErrors, validation.ToSummary());
        return ProjectSnapshot.FromProject(project);
    }

    private static EffectPackageContents ParticlePackage()
    {
        Dictionary<string, byte[]> files = new() { ["src/PackEffect.cs"] = Encoding.UTF8.GetBytes("""
            using System;
            using System.Collections.Immutable;
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;

            public sealed record ParticleState(long FirstStartUs) : PreparedEffect;

            public sealed class PackEffect : IPureKaraokeEffect
            {
                public PreparedEffect Declare(DeclareContext source)
                {
                    var particle = new ParticleSpec { LifetimeUs = 900_000, SizePx = 8, Color = new(1, 0, 0, 1), SeedStreamKey = "cursor" };
                    var continuous = new CursorEmissionPlan(new("cursor"),
                        new RateTrack([new(new(0, 2_000_000), 10, 10)], [new(0, 2_000_000)]),
                        particle, CursorAnchorMode.AdvanceCenter, BridgePolicy.Jump);
                    var selector = new TimelineSelector(TimelineEventKind.TokenStarted, new TimelineScope.Project());
                    var rows = ImmutableArray.CreateBuilder<BurstEventRow>();
                    for (int i = 0; i < source.Timeline.Count(selector); i++)
                        if (source.Timeline.Nth(selector, i) is TokenStarted started)
                            rows.Add(new(started.EventId, 1, new BurstAnchor.SourceToken(started.TokenId), particle with { SeedStreamKey = "burst" }));
                    var first = (TokenStarted)source.Timeline.Nth(selector, 0)!;
                    return new ParticleState(first.TimeUs) { Particles = new([continuous], [new(new("burst"), selector, rows.ToImmutable())]) };
                }

                public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
                {
                    long first = ((ParticleState)data).FirstStartUs;
                    if (frame.Indexes.Cursors.GetBaseAt(first, new SourceFilter.Project(), CursorAnchorMode.AdvanceCenter).IsEmpty)
                        throw new InvalidOperationException("Expected the first real cursor.");
                    foreach (var line in frame.LineLoads)
                        if (line.Phase == TextLinePhase.ExitReplica)
                            foreach (var token in frame.Presentations.TokensInBinding)
                                if (token.TokenId.Value == "other-token")
                                    output.AppendTransform(token.WithRuby, Affine2.Translation(30, 0));
                }
            }
            """) };
        var manifest = EffectPackageFixture.Manifest(files);
        manifest["packageId"] = "demo.measurement.particles";
        manifest["requires"] = new JsonArray(CapabilityNames.TimelineIndex, CapabilityNames.LineExit, CapabilityNames.TokenAffine,
            CapabilityNames.ParticlesContinuous, CapabilityNames.ParticlesBurst, CapabilityNames.VisualsDots);
        manifest["lineExit"]!["durationUs"] = 200_000;
        manifest["emitters"] = new JsonArray(Emitter("cursor", "cursor"), Emitter("burst", "burst"));
        manifest["parameters"] = new JsonArray();
        var export = manifest["exports"]![0]!;
        export["id"] = "particles";
        export["parameters"] = new JsonArray();
        export["bindingKinds"] = new JsonArray("project");
        export["outputs"]!.AsArray().Add(Output("cursor", CapabilityNames.ParticlesContinuous));
        export["outputs"]!.AsArray().Add(Output("burst", CapabilityNames.ParticlesBurst));
        return EffectPackageContents.CreateSupported(EffectPackageFixture.Bytes(manifest), EffectPackageFixture.Inputs(files));

        static JsonObject Emitter(string id, string kind) => new() { ["id"] = id, ["kind"] = kind, ["maxLifetimeUs"] = 900_000 };
        static JsonObject Output(string id, string capability) => new() { ["id"] = id, ["kind"] = "Overlay", ["target"] = "canvas",
            ["requires"] = new JsonArray(capability, CapabilityNames.VisualsDots), ["dependsOn"] = new JsonArray() };
    }

    private sealed class GeometryProbe(Func<ProjectSnapshot, long, string?, SceneFrame> sample, bool throwOnDispose = false)
        : ILineGeometryProvider, IDisposable
    {
        public List<long> SampledTimes { get; } = [];
        public int Disposals { get; private set; }
        public SceneFrame GetSceneFrame(ProjectSnapshot project, long timeUs, string? editingLineId = null)
        {
            SampledTimes.Add(timeUs);
            return sample(project, timeUs, editingLineId);
        }
        public LineRenderGeometry? GetLineGeometry(ProjectSnapshot project, string lineId) => throw new NotSupportedException();
        public void Dispose()
        {
            Disposals++;
            if (throwOnDispose) throw new InvalidOperationException("geometry disposal failed");
        }
    }
}
