using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Projection;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class TextPresentationProjectionTests
{
    private static ProjectSnapshot Example(string binding = "lines", bool enabled = true, string? companion = null)
    {
        var files = V2PackageTestHelper.Files();
        var manifest = V2PackageTestHelper.Manifest(files);
        var export = manifest["exports"]![0]!;
        export["bindingKinds"] = new JsonArray(binding);
        if (companion is not null)
        {
            export["bindingKinds"]!.AsArray().Add("node");
            if (companion == "group") manifest["requires"]!.AsArray().Add("group.affine");
            export["outputs"]!.AsArray().Add(new JsonObject
            {
                ["id"] = "node-output", ["kind"] = companion == "group" ? "VisualTransform" : "Overlay",
                ["target"] = companion, ["requires"] = new JsonArray(), ["dependsOn"] = new JsonArray(),
            });
        }
        var package = EffectPackageContents.CreateSupported(V2PackageTestHelper.Bytes(manifest), V2PackageTestHelper.Inputs(files));
        var line = LyricLine.Create("song", "L", new(0, 3_000_000), TimingStatus.Edited,
            [LyricToken.Create("word", "L", new(0, 3_000_000), TimingStatus.Edited)]);
        var project = Project.Create("字幕", new() { OutputDurationUs = 3_000_000 }, LyricsDocument.Create([line]));
        var tree = project.LyricPresentation;
        var node = new SceneContainerDefinition
        {
            Id = "title", TextBlock = new()
            {
                Enabled = enabled,
                Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = 250_000, EndUs = 1_000_000 },
                Rows = [
                    new() { Id = "first", Spans = [new() { Id = "a", Text = "A" }, new() { Id = "b", Text = "B", StyleOverride = new() { FontSizePx = 42 } }] },
                    new() { Id = "second", Spans = [new() { Id = "c", Text = "C" }] },
                ],
            },
        };
        var effect = new ProjectEffectInstance
        {
            Id = "fx", Name = "scale", PackageId = package.PackageId, Revision = package.Revision,
            ExportId = "scale", Binding = new(ProjectEffectBindingKind.Node, node.Id),
        };
        return ProjectSnapshot.FromProject(project with
        {
            Effects = new([package], [effect]), LyricPresentation = tree with { Nodes = [.. tree.Nodes, node] },
        });
    }

    [Fact]
    public void CaptionLoadsAreQueryableButNeverSungOrTargetedByUnrelatedProjectEffects()
    {
        var snapshot = Example("node");
        var rows = TextPresentationCatalog.For(snapshot).Rows;
        Assert.Equal(2, rows.Length);
        var timeline = TimelineProjection.Create(snapshot, ReplayReason.Initial);
        var node = new EffectBinding.Node(new("title"), false);
        var scope = ResolvedSourceSubscription.Create(timeline, node, new SourceSubscription.BoundSources());
        var project = new EffectBinding.Project();
        var song = ResolvedSourceSubscription.Create(timeline, project, new SourceSubscription.BoundSources());
        Assert.Equal("song", Assert.Single(song.LineIds).Value);
        Assert.Equal(rows.Select(row => row.Line.Id), scope.LineIds.Select(id => id.Value));
        Assert.Equal(3, scope.TokenIds.Length);
        Assert.All(scope.LineIds, id => Assert.Null(timeline.Content.GetLine(id).TimeRange));
        Assert.All(scope.TokenIds, id => Assert.Null(timeline.Content.GetToken(id).TimeRange));
        var events = timeline.Events.Where(scope.Matches).ToArray();
        Assert.Empty(events.OfType<TokenPerformanceEvent>());
        Assert.Empty(events.OfType<LinePerformanceEvent>());
        Assert.Empty(events.OfType<CursorTransitionEvent>());
        Assert.Equal(new long[] { 250_000, 250_000 }, events.OfType<BindingEntered>().Select(entered => entered.TimeUs));
        Assert.Equal(new long[] { 1_000_000, 1_000_000 }, events.OfType<BindingLeft>().Select(left => left.TimeUs));
        var scene = LyricSceneSampler.SampleFrame(snapshot, 250_000);
        var frameScope = new FrameBindingScope(scene);
        var captions = FrameProjection.Lines(scene, timeline.Scene).Where(line => scope.LineIds.Contains(line.LineId)).ToArray();
        Assert.Equal(2, captions.Length);
        Assert.All(captions, line =>
        {
            Assert.True(line.ProgramId.IsValid);
            Assert.True(frameScope.ContainsLine(node, line));
            Assert.False(frameScope.ContainsLine(project, line));
        });
        Assert.All(FrameProjection.Tokens(scene).Where(token => scope.TokenIds.Contains(token.TokenId)), token =>
        {
            Assert.True(frameScope.ContainsToken(node, token));
            Assert.False(frameScope.ContainsToken(project, token));
            Assert.Null(token.OccurrenceId);
            Assert.Equal(ProgressSource.Missing, token.Performance.ProgressSource);
        });
        var index = new PresentationIndex(timeline);
        Assert.Empty(index.Query(999_999, 1_400_000));
        Assert.Equal(2, index.Query(1_000_000, 1_400_000).Length);
        Assert.Empty(index.Query(2_400_000, 1_400_000));
    }

    [Fact]
    public void LongTokenBindingsCannotGrantAnUnrelatedLineOrUnit()
    {
        var snapshot = Example("tokens");
        var tree = snapshot.LyricPresentation;
        var original = tree.FindNode("title")!;
        var first = original.TextBlock!.Rows[0];
        var extended = first with { Spans = [first.Spans[0] with { Text = new string('A', 100) }] };
        var node = original with { TextBlock = original.TextBlock with { Rows = [extended, original.TextBlock.Rows[1]] } };
        var modified = snapshot with { LyricPresentation = tree with { Nodes = tree.Nodes.Replace(original, node) } };
        var scene = LyricSceneSampler.SampleFrame(modified, 300_000);
        var timeline = TimelineProjection.Create(modified, ReplayReason.Initial);
        var tokens = FrameProjection.Tokens(scene);
        var caption = TextPresentationCatalog.For(modified).Rows[0];
        var binding = new EffectBinding.Tokens([.. caption.Line.Tokens.Select(token => new TokenId(token.Id))]);
        ResolvedSourceSubscription.ValidateBinding(timeline.Content, timeline.Scene, binding);
        var scope = new FrameBindingScope(scene);
        Assert.Equal(100, tokens.Count(token => scope.ContainsToken(binding, token)));
        Assert.Equal(caption.Line.Id, Assert.Single(FrameProjection.Lines(scene, timeline.Scene),
            line => scope.ContainsLine(binding, line)).LineId.Value);
        var unit = tokens.First(token => token.LineId.Value == caption.Line.Id);
        Assert.False(scope.ContainsToken(new EffectBinding.Node(new("title"), false), unit with { TokenId = new("word") }));
    }

    [Theory]
    [InlineData("lines", true)]
    [InlineData("tokens", true)]
    [InlineData("node", true)]
    [InlineData("lines", false)]
    [InlineData("tokens", false)]
    [InlineData("node", false)]
    public async Task ProjectCompilationAdmitsDeclaredTargetOnlyAndDisabledCaptionsStayDormant(string binding, bool enabled)
    {
        var snapshot = Example(binding, enabled);
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var compiled = await CompiledProjectEffects.CompileAsync(snapshot, compiler);
        Assert.True(compiled.Succeeded);
        Assert.Equal(ProjectEffectBindingKind.Node, Assert.Single(compiled.Source.Instances).Binding.Kind);
        var factory = compiled.CreateFactory(() => new Geometry());
        await using var session = await factory.CreateAsync(snapshot);
        var effects = Assert.IsAssignableFrom<IEvaluatedFrameInspectionSource>(session).DescribeEffects();
        if (!enabled)
        {
            Assert.Empty(effects);
            return;
        }
        var effect = Assert.Single(effects);
        Assert.Equal(binding, effect.BindingKind);
        Assert.Equal(TextPresentationCatalog.For(snapshot).Rows.Select(row => row.Line.Id), effect.LineIds);
    }

    [Theory]
    [InlineData("canvas")]
    [InlineData("group")]
    public async Task MixedNodeOutputsKeepNodeIdentityAcrossContentChanges(string companion)
    {
        var snapshot = Example(companion: companion);
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var compiled = await CompiledProjectEffects.CompileAsync(snapshot, compiler);
        Assert.True(compiled.Succeeded);
        var factory = compiled.CreateFactory(() => new Geometry());
        var empty = Example(enabled: false, companion: companion);
        foreach (var source in new[] { snapshot, empty, snapshot })
        {
            await using var session = await factory.CreateAsync(source);
            var effect = Assert.Single(Assert.IsAssignableFrom<IEvaluatedFrameInspectionSource>(session).DescribeEffects());
            Assert.Equal("node", effect.BindingKind);
            Assert.Equal(ReferenceEquals(source, empty) ? 0 : 2, effect.LineIds.Length);
            Assert.DoesNotContain("song", effect.LineIds);
        }
    }

    private static EffectPackageContents ReadOnlyOverlay(bool acceptsLines)
    {
        var files = V2PackageTestHelper.Files(source: """
            using MakoKaraGenerator.Scripting;
            using MakoKaraGenerator.Scripting.V2;

            public sealed record Data(int Reveals) : PreparedEffect;
            public sealed class PackEffect : IPureVisualEffect<Data>
            {
                public Data Declare(DeclareContext source) =>
                    new Data(source.Indexes.Presentations.GetAt(300_000, new SourceFilter.Project()).Length)
                    {
                        VisualOutputs = [new(new OutputId("dots"), VisualPrimitiveKind.Dots, OverlayLayer.AboveText)]
                    };

                public void Evaluate(in TextFrame frame, Data data, TextOutput output) { }

                public void EvaluateVisuals(in VisualFrame frame, Data data, VisualOutput output)
                {
                    var final = frame.FinalGeometry;
                    var raw = frame.Indexes.Layout.GetBaseAt(frame.TimeUs, new SourceFilter.Project());
                    if (data.Reveals != 2 || frame.Events.Count(new FrameEventFilter(FrameEventKind.LineRevealed)) != 2
                        || raw.Lines.Length != 2 || raw.LineGeometry.Length != 2 || raw.Tokens.Length != 3
                        || final.Presentations.LinesInBinding.Length != 2 || final.Presentations.TokensInBinding.Length != 3)
                        return;
                    output.DrawDots(new OutputId("dots"),
                        [new Dot(new Point2(final.Lines.Length, final.Tokens.Length), 2, ColorRgba.White)], OverlayLayer.AboveText);
                }
            }
            """);
        var manifest = V2PackageTestHelper.Manifest(files, ["visuals.dots", "timeline.index", CapabilityNames.TimelineEventsV2]);
        manifest["packageId"] = "demo.v2.reader";
        var export = manifest["exports"]![0]!;
        export["bindingKinds"] = acceptsLines ? new JsonArray("node", "lines") : new JsonArray("node");
        export["outputs"] = JsonNode.Parse("""
            [{"id":"dots","kind":"Overlay","target":"canvas","requires":["visuals.dots"],"dependsOn":[]}]
            """);
        return EffectPackageContents.CreateSupported(V2PackageTestHelper.Bytes(manifest), V2PackageTestHelper.Inputs(files));
    }

    [Theory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public async Task OverlayReadsTheSameNodeGeometryWithoutRequestingTextWrites(bool acceptsLines, bool withWriter)
    {
        var original = Example();
        var overlay = ReadOnlyOverlay(acceptsLines);
        var observer = new ProjectEffectInstance
        {
            Id = "read", Name = "read", PackageId = overlay.PackageId, Revision = overlay.Revision,
            ExportId = "scale", Binding = new(ProjectEffectBindingKind.Node, "title"),
        };
        var project = Project.Create("纯文字", original.Composition) with
        {
            LyricPresentation = original.LyricPresentation,
            Effects = withWriter
                ? new([overlay, .. original.Effects.Packages], [observer, .. original.Effects.Instances])
                : new([overlay], [observer]),
        };
        var source = ProjectSnapshot.FromProject(project);
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var compiled = await CompiledProjectEffects.CompileAsync(source, compiler);
        Assert.True(compiled.Succeeded, string.Join('\n', compiled.Packages.SelectMany(item => item.ControllerArtifact?.Diagnostics ?? [])));
        await using var session = await compiled.CreateFactory(() => new Geometry()).CreateAsync(source);
        var target = RenderTarget.FromComposition(source.Composition);
        var frame = await session.PrepareAsync(300_000, OutputMode.Transparent, target);
        Assert.Empty(frame.Diagnostics);
        Assert.Equal(new Dot(new Point2(2, 3), 2, ColorRgba.White), Assert.Single(Assert.Single(frame.DotBatches).Dots));
        Assert.Equal(withWriter ? 3 : 0, frame.TokenTransforms.Length);
        Assert.All(frame.Scene.Lines, line => Assert.Null(line.Content.Lyric));
        Assert.Empty((await session.PrepareAsync(1_000_000, OutputMode.Transparent, target)).DotBatches);
    }

    [Fact]
    public void LocalSourceQueriesAreStableWithoutAnyEffectsAndRequireExplicitDescendants()
    {
        var original = Example();
        var tree = original.LyricPresentation;
        var node = tree.FindNode("title")!;
        var parent = new SceneContainerDefinition { Id = "parent" };
        var source = original with
        {
            Effects = ProjectEffects.Empty,
            LyricPresentation = tree with { Nodes = [.. tree.Nodes.Replace(node, node with { ParentId = parent.Id }), parent] },
        };
        var timeline = TimelineProjection.Create(source, ReplayReason.Initial);
        var target = new EffectBinding.Node(new(node.Id), false);
        var ancestor = new EffectBinding.Node(new(parent.Id), false);
        var filter = new SourceFilter.Project();
        var bound = new SourceSubscription.BoundSources();
        var indexes = PureSourceIndexes.Create(source, timeline, new Geometry(), target, bound);
        Assert.Empty(indexes.Presentations.GetAt(249_999, filter));
        var lines = indexes.Presentations.GetAt(250_000, filter);
        Assert.Equal(2, lines.Length);
        Assert.Equal(lines.Select(line => line.Load.Binding.BindingId),
            indexes.Layout.GetBaseAt(300_000, filter).Lines.Select(line => line.BindingId));
        Assert.Empty(indexes.Cursors.GetBaseAt(300_000, filter, CursorAnchorMode.AdvanceCenter));
        Assert.Empty(indexes.Presentations.GetAt(1_000_000, filter));
        Assert.Empty(ResolvedSourceSubscription.Create(timeline, ancestor, bound).LineIds);
        var whole = ResolvedSourceSubscription.Create(timeline, new EffectBinding.Node(ancestor.Id, true), bound);
        Assert.Equal(lines.Select(line => line.Load.Binding.LineId), whole.LineIds);
        Assert.Equal(3, whole.TokenIds.Length);
        Assert.Equal("song", Assert.Single(ResolvedSourceSubscription.Create(timeline, new EffectBinding.Project(), bound).LineIds).Value);
    }

    private sealed class Geometry : ILineGeometryProvider
    {
        public LineRenderGeometry? GetLineGeometry(ProjectSnapshot snapshot, string lineId) => null;
        public SceneFrame GetSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId = null)
        {
            var scene = LyricSceneSampler.SampleFrame(snapshot, timeUs);
            var shape = new GeometrySample { AdvanceBounds = new(0, 0, 20, 20), Baseline = new(0, 15),
                BaseWorldMatrix = Affine2.Identity, CanTransformIndependently = true };
            return scene with
            {
                LineGeometries = [.. scene.Lines.Select(line => new LineGeometrySample
                {
                    BranchId = new(line.Branch.Id), Target = new(new(line.Content.Id), new(line.BindingId!)),
                    BaseGeometry = shape, ProgressPath = new(0, 20, 15, 10),
                })],
                TokenGeometries = [.. FrameProjection.Tokens(scene).Select(token => new TokenGeometrySample
                {
                    BranchId = token.BranchId, LineId = token.LineId, WithRuby = token.WithRuby, BaseOnly = token.BaseOnly,
                    BaseGeometry = shape, FamilyGeometry = shape,
                })],
            };
        }
    }
}
