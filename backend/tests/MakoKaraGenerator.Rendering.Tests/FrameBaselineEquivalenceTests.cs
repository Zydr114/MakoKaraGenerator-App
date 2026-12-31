using System.Collections.Immutable;
using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>逐帧基线只重算在场行，结果须与带场景完整重建的基线逐目标相同。</summary>
public sealed class FrameBaselineEquivalenceTests
{
    [Fact]
    public void 由会话基线派生的本帧基线与完整重建逐目标一致()
    {
        var source = LeadInFixture.Create(slots: true, crossClip: true);
        var program = source.LyricPresentation.FindProgram("primary")!;
        var slot = source.LyricPresentation.FindNode(program.DefaultContainerId)!.Layout!.SlotIds[0];
        Assert.True(PresetApplicationsEditor.TryApply(source, StyleTemplate.Create("slot", "slot", StyleTemplateKind.Composite,
            source.LyricStyle with { FontSizePx = 52, SungColor = new(30, 240, 90, 255) }, [LyricStyleProperty.FontSizePx, LyricStyleProperty.SungFill]),
            [new(ProjectEffectBindingKind.Node, id: slot, includeDescendants: true)], null, out var applied, out var reason), reason);
        Assert.True(PresetApplicationsEditor.TryApply(applied, StyleTemplate.Create("clip", "clip", StyleTemplateKind.Composite,
            source.LyricStyle with { UnsungColor = new(200, 70, 180, 255) }, [LyricStyleProperty.UnsungFill]),
            [new(ProjectEffectBindingKind.Clips, ids: ["chorus-clip"])], null, out applied, out reason), reason);
        var snapshot = ProjectSnapshot.FromProject(applied);
        var session = StaticStyleProjection.CreateBaseline(snapshot);
        var groups = SceneDefinitionBuilder.Build(snapshot).Elements.Where(static node => node.Kind == SceneElementKind.Group).Select(static node => node.Id).ToArray();
        using var pipeline = new SkiaRenderPipeline();
        int differing = 0;
        foreach (long time in new long[] { 0, 11_000_000, 13_000_000, 18_000_000, 40_500_000, 51_000_000 })
        {
            var scene = pipeline.GetSceneFrame(snapshot, time);
            var expected = StaticStyleProjection.CreateBaseline(snapshot, scene: scene);
            foreach (var actual in new[] { StaticStyleProjection.CreateFrameBaseline(session, snapshot, null, scene),
                StaticStyleProjection.CreateFrameBaseline(session, snapshot, null, scene,
                    StaticStyleProjection.MarkStyles(snapshot, scene), StaticStyleProjection.LoadedSourceStyles(snapshot, scene)) })
            {
                foreach (var line in snapshot.Lyrics.AllLines)
                {
                    Assert.Equal(expected.Get(new Fx.LineId(line.Id)), actual.Get(new Fx.LineId(line.Id)));
                    foreach (var token in line.Tokens) Assert.Equal(expected.Get(new Fx.TokenId(token.Id)), actual.Get(new Fx.TokenId(token.Id)));
                }
                foreach (var prefix in scene.TokenGeometries.Where(t => LeadInSyntheticTokenId.IsSynthetic(t.WithRuby.TokenId.Value)))
                    Assert.Equal(expected.Get(prefix.WithRuby), actual.Get(prefix.WithRuby));
                foreach (var group in groups) Assert.Equal(expected.Get(new Fx.GroupTarget(new(group))), actual.Get(new Fx.GroupTarget(new(group))));
                foreach (var sample in scene.Lines)
                {
                    Fx.LineTarget line = new(new(sample.Frame.Line!.Id), new(sample.BindingId!));
                    Assert.Equal(expected.Get(line), actual.Get(line));
                    foreach (var token in sample.Frame.Line.Tokens)
                    {
                        Fx.TokenFamilyTarget family = new(new(token.Id), new(sample.BindingId!));
                        Assert.Equal(expected.Get(family), actual.Get(family));
                    }
                }
            }
            // 槽位／片段预设让在场行的源外观不同于不带场景的会话基线，确认派生确实替换了这些行。
            differing += scene.Lines.Count(sample => expected.Get(new Fx.LineId(sample.Frame.Line!.Id)) != session.Get(new Fx.LineId(sample.Frame.Line!.Id)));
        }
        Assert.True(differing > 0);
    }

    [Fact]
    public void 退出副本与正常装载分别保留外观且源查询优先正常行及已隐藏的行内前奏()
    {
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(style: LeadInStyleSpec.VolumeBars with
            { Retention = LeadInRetentionMode.DismissAtStart }));
        var session = StaticStyleProjection.CreateBaseline(snapshot);
        var scene = LyricSceneSampler.SampleFrame(snapshot, 13_000_000);
        var current = Assert.Single(scene.Lines, line => line.Content.Id == "first");
        Assert.Null(current.LeadIn);
        var basis = PresetSceneStyleProjection.LyricsForBinding(snapshot, current, null, scene);
        var frozen = basis.WithStyle(basis.Style with { Opacity = .25f });
        var exit = current with
        {
            BindingId = "frozen",
            ExitReplica = new(scene.TimeUs, 0, [], frozen,
                current.Content.Tokens.ToImmutableDictionary(token => new Fx.TokenId(token.Id), _ => frozen)),
        };
        foreach (var loads in new SceneLineSample[][] { [exit], [exit, current], [current, exit] })
        {
            var frame = scene with { Lines = [.. loads] };
            var actual = StaticStyleProjection.CreateFrameBaseline(session, snapshot, null, frame);
            var expected = StaticStyleProjection.CreateBaseline(snapshot, scene: frame);
            var cue = new Fx.TokenId(LeadInSyntheticTokenId.Create("cue-first", 0));
            Assert.Equal(expected.Get(cue), actual.Get(cue));
            Assert.Equal(loads.Length == 1 ? .25 : 1, actual.Get(cue).Opacity);
            Assert.Equal(expected.Get(new Fx.LineId("first")), actual.Get(new Fx.LineId("first")));
            foreach (var token in current.Content.Tokens)
            {
                var id = new Fx.TokenId(token.Id);
                Assert.Equal(expected.Get(id), actual.Get(id));
                Assert.Equal(.25, actual.Get(new Fx.TokenFamilyTarget(id, new("frozen"))).Opacity);
                if (loads.Length == 2) Assert.Equal(1, actual.Get(new Fx.TokenFamilyTarget(id, new(current.BindingId!))).Opacity);
            }
        }
    }

    [Fact]
    public void 布局参考行只写入装载基线而字幕复用固定源外观()
    {
        var project = LeadInFixture.Create();
        var tree = project.LyricPresentation;
        var caption = new SceneContainerDefinition
        {
            Id = "credits",
            TextBlock = new() { Rows = [new() { Id = "row", Spans = [new() { Id = "s", Text = "A" }] }] },
        };
        var snapshot = ProjectSnapshot.FromProject(project with { LyricPresentation = tree with { Nodes = tree.Nodes.Add(caption) } });
        var session = StaticStyleProjection.CreateBaseline(snapshot);
        var scene = LayoutReferenceScene.Sample(LayoutReferenceScene.CreateSnapshot(snapshot));
        Assert.Contains(scene.Lines, sample => sample.Content.Lyric is not null);
        var row = Assert.Single(scene.Lines, sample => sample.RichText is not null);
        var actual = StaticStyleProjection.CreateFrameBaseline(session, snapshot, null, scene);
        var expected = StaticStyleProjection.CreateBaseline(snapshot, scene: scene);
        Assert.Same(session.Get(new Fx.LineId(row.Content.Id)), actual.Get(new Fx.LineId(row.Content.Id)));
        foreach (var sample in scene.Lines)
        {
            Fx.LineTarget target = new(new(sample.Content.Id), new(sample.BindingId!));
            Assert.Equal(expected.Get(target), actual.Get(target));
        }
    }
}
