using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Persistence;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using F = MakoKaraGenerator.Rendering.Tests.V2GroupGraphPackageFixture;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TextBlockSceneCompositionTests
{
    private const string Parent = "credits", Block = "title";
    private const long Time = 500_000;
    private static readonly GraphRect Canvas = new(0, 0, 640, 360);
    private static readonly SceneCaptureRecipe Recipe = new(false, true, true, false, SceneCaptureRegion.FillAndStroke);

    private static Project Example(bool withLyrics = false)
    {
        var lyrics = withLyrics ? LyricsDocument.Create([LyricLine.Create("line", "Lyrics", new(0, 2_000_000), TimingStatus.Edited)]) : null;
        var project = Project.Create("片头", new() { CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 2_000_000 }, lyrics);
        var tree = project.LyricPresentation;
        var node = new SceneContainerDefinition
        {
            Id = Block, ParentId = Parent,
            StyleOverride = new()
            {
                FontFamilyName = "DejaVu Sans", FontSizePx = 60, UnsungColor = RgbaColor.White,
                Stroke = null, Glow = null, Shadow = null,
            },
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.Custom, EndUs = 1_000_000 },
                Layout = new() { MainAlign = StackAlignment.Start, CrossAlign = StackAlignment.Start, PaddingPx = 24 },
                Rows = [new() { Id = "row", Spans = [
                    new() { Id = "large", Text = "HH" },
                    new() { Id = "small", Text = "HH", StyleOverride = new() { FontSizePx = 24 } },
                ] }],
            },
        };
        return project with { LyricPresentation = tree with { Nodes = [.. tree.Nodes, new() { Id = Parent }, node] } };
    }

    private static PreparedGroupOpacity Opacity(string node, double factor)
        => new(new(node), "hash-" + node, new(new(new(node)), factor));

    private static (int Left, int Top, int MaxAlpha) Ink(byte[] pixels)
    {
        int left = 640, top = 360, peak = 0;
        for (int i = 0; i < pixels.Length; i += 4)
        {
            int alpha = pixels[i + 3];
            if (alpha == 0) continue;
            peak = Math.Max(peak, alpha);
            left = Math.Min(left, i / 4 % 640);
            top = Math.Min(top, i / 4 / 640);
        }
        Assert.True(peak > 0);
        return (left, top, peak);
    }

    [Fact]
    public void 纯字幕透明帧按真实父链组合变换和透明度且捕获不产生虚构演唱状态()
    {
        var snapshot = ProjectSnapshot.FromProject(Example());
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(surfaceBudget: budget);
        var scene = renderer.GetSceneFrame(snapshot, Time);
        var line = Assert.Single(scene.Lines);
        Assert.Equal(Block, line.ParentId);
        Assert.Null(line.Content.Lyric);
        Assert.Null(line.Branch.Lyric);
        Assert.Equal(4, scene.TokenGeometries.Length);
        Assert.All(scene.TokenGeometries, token => Assert.Empty(token.SweepSegments));
        var request = RenderRequest.At(snapshot, Time) with { TransparentBackground = true };
        using var initial = renderer.Render(request);
        var before = Ink(initial.PixelMemory.ToArray());
        var moved = new PreparedRenderFrame(snapshot, Time, OutputMode.Transparent, request.ResolveTarget(), scene,
            [], [], [], [], [], [], [
                new(new(new(Parent)), Affine2.Translation(16, 0)),
                new(new(new(Block)), Affine2.Translation(0, 32)),
            ]);
        request = request with { PreparedFrame = moved };
        var actual = Ink(F.Pixels(snapshot, moved, renderer));
        Assert.Equal((before.Left + 16, before.Top + 32, 255), actual);
        var translucent = moved.WithGroupOpacities([Opacity(Parent, .5), Opacity(Block, .5)]);
        Assert.InRange(Ink(F.Pixels(snapshot, translucent, renderer)).MaxAlpha, 63, 65);
        Assert.False(F.Pixels(snapshot, moved.WithGroupOpacities([Opacity(Block, 0)]), renderer).AsSpan().ContainsAnyExcept((byte)0));

        byte[] Capture(string group, GraphInputSource source, bool descendants = false)
        {
            using var surface = renderer.CaptureSceneTarget(request, new SceneCaptureTarget.Group(new(new(group))),
                Recipe with { IncludeDescendantGroups = descendants }, source, Canvas, GraphExecutionBudget.Default);
            return SkiaTestReadback.Pixels(surface.Image);
        }
        Assert.Equal(actual, Ink(Capture(Block, GraphInputSource.GlyphCoverage)));
        Assert.Equal(actual, Ink(Capture(Parent, GraphInputSource.TargetColor, true)));
        Assert.False(Capture(Parent, GraphInputSource.TargetColor).AsSpan().ContainsAnyExcept((byte)0));
        Assert.False(Capture(Block, GraphInputSource.SungCoverage).AsSpan().ContainsAnyExcept((byte)0));
        Assert.Empty(renderer.GetSceneFrame(snapshot, 1_000_000).Lines);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        Assert.Equal(0, budget.Usage.EstimatedBytes);
    }

    [Theory]
    [InlineData(true, Block, false, false)]
    [InlineData(false, Parent, true, false)]
    [InlineData(true, Block, true, true)]
    [InlineData(false, Block, false, true)]
    public async Task 真实组图按节点捕获混排字幕且保持歌词层序和帧预算(bool direct, string target, bool withLyrics, bool viaTemplate)
    {
        var package = F.Package(direct, graphChange: graph =>
            graph["inputs"]![0]!["capture"]!["includeDescendantGroups"] = target == Parent);
        var effect = F.Instance(package, direct, target, binding: new(ProjectEffectBindingKind.Node, target));
        var source = Example(withLyrics);
        Project project;
        if (viaTemplate)
        {
            var template = StyleTemplate.Create("title-effect", "标题调色", StyleTemplateKind.Composite, LyricStyle.Default, [],
                [new("tint", "调色", TemplateEffectTarget.Application, package.PackageId, package.Revision, effect.ExportId, effect.Parameters)],
                [package]);
            Assert.True(PresetApplicationsEditor.TryApply(source, template, [effect.Binding], null, out var applied, out var reason), reason);
            using var directory = new TemporaryDirectory();
            ProjectStore.Save(applied, directory.Path);
            project = ProjectStore.Load(directory.Path).Project!;
            Assert.Empty(project.Effects.Instances);
            Assert.Single(project.PresetApplications.Items);
        }
        else project = source with { Effects = new([package], [effect]) };
        var snapshot = ProjectSnapshot.FromProject(project);
        var compiled = await F.Compile(snapshot);
        await using var session = await F.Factory(snapshot, compiled).CreateAsync(snapshot);
        var prepared = await F.Prepare(session, snapshot, Time);
        Assert.Equal(target, Assert.IsType<ImageEffectTarget.Group>(Assert.Single(prepared.ImageEffects).Binding.Target).Target.NodeId.Value);
        Assert.Equal(withLyrics, prepared.Scene.Lines.Any(line => line.Content.Lyric is not null));
        Assert.Equal(Block, prepared.Scene.Lines[^1].ParentId);
        Assert.NotEmpty(prepared.FinalGroupGeometry.Single(group => group.Target.NodeId.Value == target).WorldInkCorners);
        using var native = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(package));
        using var resources = F.Resources(native);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, resources);
        var original = F.Pixels(snapshot, prepared.WithImageEffects([]), renderer);
        var order = new List<string>();
        renderer.ObjectPlanBuilt = plan => order.Add(plan.Item.NodeId);
        var actual = F.Pixels(snapshot, prepared, renderer);
        Assert.Equal(prepared.Scene.Lines.Select(line => line.ElementId), order);
        int changed = 0;
        for (int i = 0; i < original.Length; i += 4)
        {
            Assert.InRange(Math.Abs(original[i + 3] - actual[i + 3]), 0, 2);
            // 字幕位于顶部。图只绑定其节点或其父组，不应改写下方的独立歌词。
            if (i / 4 / 640 < 100)
            {
                Assert.InRange(Math.Abs(SkiaTestReadback.ScaleLight(original[i], original[i + 3], .5) - actual[i]), 0, 2);
                if (original[i] != actual[i]) changed++;
            }
            else Assert.InRange(Math.Abs(original[i] - actual[i]), 0, 2);
        }
        Assert.True(changed > 100);
        var isolated = prepared.WithGroupOpacities([Opacity(Block, 0)]);
        Assert.False(F.Pixels(snapshot, isolated, renderer).AsSpan(0, 640 * 100 * 4).ContainsAnyExcept((byte)0));
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
        Assert.Equal(0, budget.Usage.EstimatedBytes);
    }

    [Fact]
    public async Task 收紧组图捕获范围保留超出排版留白的阴影和描边()
    {
        var package = F.Package(true);
        var effect = F.Instance(package, true, Parent, amount: 1, binding: new(ProjectEffectBindingKind.Node, Parent));
        var project = Example();
        var tree = project.LyricPresentation;
        var block = tree.FindNode(Block)!;
        var style = block.StyleOverride! with
        {
            Stroke = StrokeSpec.Create(RgbaColor.Black, 5, Core.Projects.StrokeJoin.Miter),
            ShadowSpec = ShadowSpec.Create(RgbaColor.White, angleDegrees: 0, distancePx: 85, blurRadiusPx: 12),
        };
        var snapshot = ProjectSnapshot.FromProject(project with
        {
            Effects = new([package], [effect]),
            LyricPresentation = tree with { Nodes = tree.Nodes.Replace(block, block with { StyleOverride = style }) },
        });
        var compiled = await F.Compile(snapshot);
        await using var session = await F.Factory(snapshot, compiled).CreateAsync(snapshot);
        var prepared = await F.Prepare(session, snapshot, Time);
        using var native = CompiledPackageGraphExports.Compile(EffectPackageDefinition.Read(package));
        using var resources = F.Resources(native);
        using var renderer = new SkiaRenderPipeline(null, null, null, resources) { TightObjectRegions = false };
        var full = F.Pixels(snapshot, prepared, renderer);
        renderer.TightObjectRegions = true;
        var tight = F.Pixels(snapshot, prepared, renderer);
        Assert.True(full.AsSpan().ContainsAnyExcept((byte)0));
        SkiaTestReadback.AssertComposite(full, tight, 2);
    }
}
