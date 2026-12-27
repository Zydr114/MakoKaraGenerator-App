using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Execution;
using MakoKaraGenerator.Scripting.Projection;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class FrameEventsPackageTests
{
    private const string Script = """
        using MakoKaraGenerator.Scripting;
        using MakoKaraGenerator.Scripting.V2;

        public sealed record Data(FrameEventFilter Starts, FrameEventFilter Ruby) : PreparedEffect;
        public sealed class PackEffect : IPureVisualEffect<Data>
        {
            public Data Declare(DeclareContext source)
                => new Data(new(FrameEventKind.TokenStarted), new(FrameEventKind.RubyStarted))
                {
                    VisualOutputs = [new(new OutputId("dots"), VisualPrimitiveKind.Dots, OverlayLayer.AboveText)]
                };

            public void Evaluate(in TextFrame frame, Data data, TextOutput output)
            {
                var events = frame.Events;
                var delta = Affine2.Translation(events.Count(data.Starts), events.Count(data.Ruby));
                foreach (var token in frame.Presentations.TokensInBinding)
                    output.AppendTransform(token.WithRuby, delta);
            }

            public void EvaluateVisuals(in VisualFrame frame, Data data, VisualOutput output)
            {
                var latest = frame.Events.Previous(data.Starts);
                if (latest is null) return;
                int n = frame.Events.Ordinal(data.Starts, latest.EventId) ?? 0;
                if (frame.Events.Nth(data.Starts, n - 1)?.EventId != latest.EventId) return;
                output.DrawDots(new OutputId("dots"), [new Dot(new Point2(n, 1), 2, ColorRgba.White)], OverlayLayer.AboveText);
            }
        }
        """;

    [Theory]
    [InlineData("2.0.0")]
    [InlineData("2.1.9")]
    public void 新查询只在支持的次版本准入(string sdkVersion)
    {
        var error = Assert.Throws<EffectPackageException>(() => Contents(true, sdkVersion));
        Assert.Equal("PackageCapabilityUnsupported", error.Code);
    }

    [Fact]
    public async Task 未授权即使存在旧时间线也拒绝帧查询()
    {
        var error = await Assert.ThrowsAsync<EffectFailureException>(() => Evaluate(false, false));
        Assert.Equal("UndeclaredCapability", error.Code);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task 真实编译包的两阶段遵守订阅且不扩大写权限(bool project)
    {
        var frame = await Evaluate(true, project);
        Assert.Empty(frame.Diagnostics);
        var transform = Assert.Single(frame.TokenTransforms);
        Assert.Equal("b", transform.Target.TokenId.Value);
        Assert.Equal(Affine2.Translation(project ? 3 : 1, project ? 1 : 0), transform.LocalMatrix);
        var dot = Assert.Single(Assert.Single(frame.DotBatches).Dots);
        Assert.Equal(new Dot(new Point2(project ? 2 : 1, 1), 2, ColorRgba.White), dot);
    }

    private static async Task<PreparedRenderFrame> Evaluate(bool granted, bool project)
    {
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var package = await CompiledEffectPackage.CompileAsync(EffectPackageDefinition.Read(Contents(granted, "2.2.0")), compiler);
        Assert.True(package.Succeeded, string.Join('\n', package.Artifact.Diagnostics));
        var effect = package.CreateEffect("scale", new("probe"), new EffectBinding.Tokens([new("b")]), 0,
            subscription: project ? new SourceSubscription.Project() : new SourceSubscription.BoundSources());
        var snapshot = TimelineProjectionTests.Source();
        var branch = snapshot.Lyrics.PrimaryBranch!;
        var line = branch.Lines[0];
        var ruby = line.RubyAnnotations[0] with
        {
            Segments = [RubyTextSegment.Create("part", "qǐng", new(1000, 2000), TimingStatus.Imported)],
        };
        branch = branch with { Lines = branch.Lines.SetItem(0, line with { RubyAnnotations = [ruby] }) };
        snapshot = snapshot with { Lyrics = snapshot.Lyrics with { Branches = [branch] }, EffectInputsFingerprint = "events" };
        var factory = new PureFrameSourceFactory([effect], "events", static () => new Geometry());
        await using var session = await factory.CreateAsync(snapshot);
        return await session.PrepareAsync(2000, project ? OutputMode.Transparent : OutputMode.Opaque,
            RenderTarget.FromComposition(snapshot.Composition));
    }

    private static EffectPackageContents Contents(bool granted, string sdkVersion)
    {
        var files = V2PackageTestHelper.Files(source: Script);
        var manifest = V2PackageTestHelper.Manifest(files, ["token.affine", "visuals.dots", "timeline.index"]);
        if (granted) manifest["requires"]!.AsArray().Add(CapabilityNames.TimelineEventsV2);
        manifest["sdkVersion"] = sdkVersion;
        manifest["exports"]![0]!["outputs"]!.AsArray().Add(JsonNode.Parse("""
            {"id":"dots","kind":"Overlay","target":"canvas","requires":["visuals.dots"],"dependsOn":[]}
            """));
        return EffectPackageContents.CreateSupported(V2PackageTestHelper.Bytes(manifest), V2PackageTestHelper.Inputs(files));
    }

    private sealed class Geometry : ILineGeometryProvider
    {
        public LineRenderGeometry? GetLineGeometry(ProjectSnapshot snapshot, string lineId) => null;
        public SceneFrame GetSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId = null)
        {
            var scene = LyricSceneSampler.SampleFrame(snapshot, timeUs);
            var g = new GeometrySample { AdvanceBounds = new(0, 0, 20, 20), Baseline = new(0, 15),
                BaseWorldMatrix = Affine2.Identity, CanTransformIndependently = true };
            return scene with
            {
                TokenGeometries = [.. FrameProjection.Tokens(scene).Select(token => new TokenGeometrySample
                {
                    BranchId = token.BranchId, LineId = token.LineId, WithRuby = token.WithRuby, BaseOnly = token.BaseOnly,
                    BaseGeometry = g, FamilyGeometry = g,
                })],
            };
        }
    }
}
