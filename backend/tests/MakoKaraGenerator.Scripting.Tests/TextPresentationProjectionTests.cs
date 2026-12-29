using System.Text.Json.Nodes;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.Scripting.Projection;

namespace MakoKaraGenerator.Scripting.Tests;

public sealed class TextPresentationProjectionTests
{
    private static ProjectSnapshot Example(string binding = "lines", bool enabled = true)
    {
        var files = V2PackageTestHelper.Files();
        var manifest = V2PackageTestHelper.Manifest(files);
        manifest["exports"]![0]!["bindingKinds"] = new JsonArray(binding);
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

    private sealed class Geometry : ILineGeometryProvider
    {
        public LineRenderGeometry? GetLineGeometry(ProjectSnapshot snapshot, string lineId) => null;
        public SceneFrame GetSceneFrame(ProjectSnapshot snapshot, long timeUs, string? editingLineId = null)
            => LyricSceneSampler.SampleFrame(snapshot, timeUs);
    }
}
