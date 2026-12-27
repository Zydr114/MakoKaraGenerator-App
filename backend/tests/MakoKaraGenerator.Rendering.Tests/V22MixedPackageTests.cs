using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Execution;
using static MakoKaraGenerator.Rendering.Tests.V2RenderPackageHelper;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class V22MixedPackageTests
{
    private const string Enter = """
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;

        public sealed class PackEffect : IPureKaraokeEffect
        {
            public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
            public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
            {
                var latest = frame.Events.Previous(new FrameEventFilter(FrameEventKind.LineRevealed));
                foreach (var load in frame.LineLoads)
                {
                    var id = load.Line.BindingId;
                    if (load.Phase == TextLinePhase.ExitReplica) continue;
                    var units = frame.Text.Select().InLoad(id).BaseOnly().WithInk().IndependentOnly().InVisualOrder();
                    var origin = frame.GeometryIndex.GetLineLoad(id)!.RevealTimeUs;
                    if (latest?.TimeUs == origin)
                        output.MultiplyOpacity(load.Target, Animation.Enter(frame.TimeUs, origin, durationMs: 100));
                    for (int i = 0; i < units.Length; i++)
                    {
                        double t = Animation.Enter(frame.TimeUs, origin, durationMs: 200, delayMs: i * 100);
                        output.MultiplyOpacity(units[i].Target, Ease.OutCubic(t));
                    }
                }
            }
        }
        """;

    private const string Light = """
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;

        public sealed class PackEffect : IPureKaraokeEffect
        {
            public PreparedEffect Declare(DeclareContext source) => PreparedEffect.Empty;
            public void Evaluate(in TextFrame frame, PreparedEffect data, TextOutput output)
            {
                foreach (var family in frame.Geometry)
                    output.AddGlow(family.WithRuby, TextState.Both, new GlowValue(new ColorRgba(0, .5, 1, 1)), .5);
            }
        }
        """;

    [SkippableTheory]
    [InlineData(OutputMode.Transparent, false)]
    [InlineData(OutputMode.Opaque, false)]
    [InlineData(OutputMode.Transparent, true)]
    [InlineData(OutputMode.Opaque, true)]
    public async Task 三档控制器共享同帧时错峰沿用真实装载且退场跳转可复现(OutputMode mode, bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        var snapshot = await CreateSnapshot();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var compiled = await CompiledProjectEffects.CompileAsync(snapshot, compiler);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(package => package.Artifact.Diagnostics)));
        var factory = compiled.CreateFactory(static () => new SkiaRenderPipeline());
        var target = RenderTarget.FromComposition(snapshot.Composition);
        await using var session = await factory.CreateAsync(snapshot);

        byte[] Render(PreparedRenderFrame prepared)
        {
            using var renderer = gpu ? new SkiaRenderPipeline(null, null, null, null, false, BaseMaterialRuntimeTests.Device(true), true)
                : new SkiaRenderPipeline();
            using var pixels = renderer.Render(RenderRequest.At(snapshot, prepared.TimeUs) with
                { PreparedFrame = prepared, TransparentBackground = mode == OutputMode.Transparent });
            return pixels.PixelMemory.ToArray();
        }

        const long reveal = 1_000_000;
        var boundary = await session.PrepareAsync(reveal, mode, target);
        var active = Assert.Single(boundary.FinalGeometry, family => family.WithRuby.TokenId.Value == "next");
        Assert.Equal(0, boundary.GetLineOpacity(new LineTarget(new("line-1"), active.WithRuby.BindingId)));
        var frame = await session.PrepareAsync(reveal + 50_000, mode, target);
        var next = Assert.Single(frame.FinalGeometry, family => family.WithRuby.TokenId.Value == "next");
        var line = new LineTarget(new("line-1"), next.WithRuby.BindingId);
        Assert.Equal(.5, frame.GetLineOpacity(line));
        var letters = next.Clusters.Where(cluster => cluster.Target.RubyId is null).OrderBy(cluster => cluster.Target.UnitIndex).ToArray();
        Assert.Equal(2, letters.Length);
        Assert.Equal(1 - .75 * .75 * .75, frame.GetClusterOpacity(letters[0].Target), 8);
        Assert.Equal(0, frame.GetClusterOpacity(letters[1].Target));
        Assert.NotEmpty(next.Ruby);
        Assert.All(next.Clusters.Where(cluster => cluster.Target.RubyId is not null),
            cluster => Assert.Equal(1, frame.GetClusterOpacity(cluster.Target)));
        Assert.NotEmpty(frame.TransientGlows);
        Assert.NotEmpty(frame.ClusterTransforms);
        Assert.Single(frame.Scene.Lines, item => item.ExitReplica is not null);
        var expected = Render(frame);
        var later = await session.PrepareAsync(reveal + 600_000, mode, target);
        Assert.DoesNotContain(later.Scene.Lines, item => item.ExitReplica is not null);
        Assert.False(Render(later).AsSpan().SequenceEqual(expected));
        Assert.Equal(expected, Render(await session.PrepareAsync(frame.TimeUs, mode, target)));
        await using var reopened = await factory.CreateAsync(snapshot);
        Assert.Equal(expected, Render(await reopened.PrepareAsync(frame.TimeUs, mode, target)));
    }

    private static async Task<ProjectSnapshot> CreateSnapshot()
    {
        var enter = CreateControllerContents(Enter, ["cluster.opacity", "line.opacity", "timeline.events.v2"],
            outputs: new JsonArray(Output("letter", "StyleModulation", "cluster", "cluster.opacity"),
                Output("line", "StyleModulation", "line", "line.opacity", "timeline.events.v2")),
            packageId: "test.mixed.enter");
        var light = CreateControllerContents(Light, ["style.glow.transient"],
            outputs: new JsonArray(Output("light", "StyleModulation", "tokenFamily", "style.glow.transient")),
            packageId: "test.mixed.light", manifestChange: manifest => manifest["sdkVersion"] = "2.1.0");
        var exit = await EffectPackageStorage.ReadSupportedDirectoryAsync(
            Path.Combine(AppContext.BaseDirectory, "effect-packages-v2", "ClusterExit"));
        static ProjectEffectInstance Instance(EffectPackageContents package, string id, string exportId = "effect") => new()
        {
            Id = id, Name = id, PackageId = package.PackageId, Revision = package.Revision, ExportId = exportId,
            Binding = new(ProjectEffectBindingKind.Project),
        };
        static LyricLine Line(int index, string token, string text)
        {
            var start = index * 1_000_000L;
            return LyricLine.Create("line-" + index, text, new(start, start + 1_000_000), TimingStatus.Edited,
                [LyricToken.Create(token, text, new(start, start + 1_000_000), TimingStatus.Edited)]) with
                { RubyAnnotations = [RubyAnnotation.Create("ruby-" + index, token, "ab")] };
        }
        var project = Project.Create("Mixed SDK", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 3_000_000),
            LyricsDocument.Create([Line(0, "first", "AB"), Line(1, "next", "CD")]),
            styleOverride: LyricStyleOverride.FromStyle(LyricStyle.Default with { FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 56 }));
        return ProjectSnapshot.FromProject(project with
        {
            Effects = new([enter, light, exit], [Instance(enter, "enter"), Instance(light, "light"), Instance(exit, "exit", "cluster-exit")]),
        });
    }
}
