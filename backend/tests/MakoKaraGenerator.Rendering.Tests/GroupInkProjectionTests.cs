using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using F = MakoKaraGenerator.Rendering.Tests.V2GroupGraphPackageFixture;
using T = MakoKaraGenerator.Rendering.Tests.TextPresentationTests;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class GroupInkProjectionTests
{
    [Fact]
    public async Task 字簇退场只展开退场装载而独立静态块始终保留整行墨迹()
    {
        var project = T.Attach(T.CaptionProject(), await T.ClusterExit(), "cluster-exit");
        var tree = project.LyricPresentation;
        var title = tree.FindNode("title")!;
        var active = title with { TextBlock = title.TextBlock! with
        {
            Rows = [new() { Id = "row", Spans = [new() { Id = "text", Text = "HH" }] }],
        } };
        // 51 行各 100 个字，意外展开整个静态块将单独生成 20,400 个编辑角点。
        var other = title with { Id = "other", TextBlock = title.TextBlock! with
        {
            Timing = new() { Mode = TextBlockTimeMode.FullDuration },
            Rows = [.. Enumerable.Range(0, 51).Select(i => new TextBlockRow
            {
                Id = "row" + i, Spans = [new() { Id = "text", Text = new string('H', 100) }],
            })],
        } };
        var snapshot = ProjectSnapshot.FromProject(project with
        {
            LyricPresentation = tree with { Nodes = tree.Nodes.Replace(title, active).Add(other) },
        });
        var compiled = await F.Compile(snapshot);
        await using var session = await F.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
        var editable = SceneDefinitionBuilder.BuildEditable(snapshot).Elements.Select(e => e.Id).ToHashSet();
        CanvasPoint[]? reference = null;
        foreach (long time in new long[] { 999_999, 1_000_000, 1_000_001, 1_050_000, 1_600_000 })
        {
            var frame = await F.Prepare(session, snapshot, time);
            using var measured = renderer.MeasureAndRender(RenderRequest.At(snapshot, time) with
                { PreparedFrame = frame, TransparentBackground = true }, false);
            var elements = measured.Scene.Elements.ToDictionary(e => e.Id);
            var stationary = elements[other.Id].WorldCorners;
            Assert.Equal(204, stationary.Length);
            reference ??= stationary.ToArray();
            Assert.Equal(reference, stationary);
            var rows = measured.Scene.Lines.Where(line => line.ParentId == other.Id).ToArray();
            Assert.Equal(51, rows.Length);
            Assert.All(rows, row => Assert.Equal(4, elements[row.ElementId].WorldCorners.Length));
            int count = time <= 1_000_000 ? 4 : time < 1_600_000 ? 8 : 0;
            Assert.Equal(count, elements[active.Id].WorldCorners.Length);
            Assert.Equal(204 + count, elements.Values.Where(e => editable.Contains(e.Id)).Sum(e => e.WorldCorners.Length));
            if (count != 8) continue;
            var exit = Assert.Single(frame.Scene.Lines, line => line.ExitReplica is not null);
            var expected = frame.FinalGeometry.Where(t => t.WithRuby.BindingId.Value == exit.BindingId)
                .SelectMany(t => t.FamilyGeometry.WorldInkCorners).Select(p => new CanvasPoint(p.X, p.Y)).ToArray();
            Assert.Equal(expected, elements[exit.ElementId].WorldCorners);
            Assert.Equal(expected, elements[exit.ParentId].WorldCorners);
            Assert.Equal(expected, elements[active.Id].WorldCorners);
        }
    }

    [Theory]
    [InlineData("family")]
    [InlineData("base")]
    [InlineData("cluster")]
    [InlineData("identity")]
    public void 同组各行按装载展开且整行变换和外观写入不触发逐族墨迹(string kind)
    {
        var snapshot = ProjectSnapshot.FromProject(T.CaptionProject());
        using var renderer = new SkiaRenderPipeline();
        var scene = renderer.GetSceneFrame(snapshot, 500_000);
        var first = scene.TokenGeometries[0];
        var last = scene.TokenGeometries[^1];
        var line = scene.LineGeometries[1];
        var shift = Affine2.Translation(15, -3);
        var frame = new PreparedRenderFrame(snapshot, scene.TimeUs, OutputMode.Transparent,
            RenderTarget.FromComposition(snapshot.Composition), scene,
            [new(first.WithRuby, kind == "family" ? shift : Affine2.Identity)], [], [],
            lineTransforms: [new(line.Target, new(1, .25, -.25, 1, 4, 2))]);
        var prepared = frame.WithTextPartitions(
            [new(first.BaseOnly, kind == "base" ? shift : Affine2.Identity)],
            [new(last.BaseOnly, new(opacityFactor: .4))],
            [new(first.Clusters[0].Target, kind == "cluster" ? shift : Affine2.Identity)]);
        var secondInk = prepared.FinalLineGeometry[1].BaseGeometry.WorldInkCorners;
        var firstInk = kind == "identity" ? prepared.FinalLineGeometry[0].BaseGeometry.WorldInkCorners.AsEnumerable()
            : prepared.FinalGeometry.Where(t => t.WithRuby.BindingId == first.WithRuby.BindingId)
                .SelectMany(t => t.FamilyGeometry.WorldInkCorners);
        var group = prepared.FinalGroupGeometry.Single(g => g.Target.NodeId.Value == "title");
        Assert.Equal(firstInk.Concat(secondInk), group.WorldInkCorners);
        using var measured = renderer.MeasureAndRender(RenderRequest.At(snapshot, scene.TimeUs) with
            { PreparedFrame = prepared, TransparentBackground = true }, false);
        Assert.Equal(secondInk.Select(p => new CanvasPoint(p.X, p.Y)),
            measured.Scene.Elements.Single(e => e.Id == scene.Lines[1].ElementId).WorldCorners);
    }

    [Fact]
    public void 标记独立变换按运行父链追加墨迹且不拆分所属行()
    {
        var snapshot = ProjectSnapshot.FromProject(T.CaptionProject());
        using var renderer = new SkiaRenderPipeline();
        var scene = renderer.GetSceneFrame(snapshot, 500_000);
        var line = scene.LineGeometries[0];
        var mark = new TextMarkGeometrySample(new(new("mark"), new("cue"), line.Target.BindingId),
            line.BaseGeometry with { BaseWorldMatrix = Affine2.Translation(20, 10) });
        var node = new SceneElementFrame { Id = "mark", ParentId = scene.Lines[0].ElementId,
            Kind = SceneElementKind.Text, SourceBinding = new(null) };
        var groups = GroupInkProjection.Create(scene with { Elements = scene.Elements.Add(node) },
            [.. scene.TokenGeometries], [mark]);
        var group = groups.Single(g => g.Target.NodeId.Value == "title");
        Assert.Equal(scene.LineGeometries.SelectMany(l => l.BaseGeometry.WorldInkCorners)
            .Concat(mark.Geometry.WorldInkCorners), group.WorldInkCorners);
    }
}
