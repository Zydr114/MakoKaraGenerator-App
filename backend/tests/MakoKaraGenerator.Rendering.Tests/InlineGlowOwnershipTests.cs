using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using F = MakoKaraGenerator.Rendering.Tests.V2GroupGraphPackageFixture;
using T = MakoKaraGenerator.Rendering.Tests.TextPresentationTests;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class InlineGlowOwnershipTests
{
    private static readonly LyricStyleOverride Shared = new()
    {
        FontFamilyName = TestFonts.LigatureLatinAndArabic, FontSizePx = 64, UnsungColor = new(255, 0, 0),
        Shadow = null, Stroke = null, Glow = new GlowSpecOverride { Color = RgbaColor.White, Opacity = 1, BlurRadiusPx = 6, SpreadPx = 8 },
    };

    private static Project Caption(bool ownGlow = false)
    {
        var project = Project.Create("辉光", new() { CanvasWidth = 640, CanvasHeight = 360, OutputDurationUs = 2_000_000 });
        var tree = project.LyricPresentation;
        LyricStyleOverride fill = new() { UnsungColor = new(0, 255, 0) };
        SceneContainerDefinition node = new()
        {
            Id = "title", StyleOverride = Shared,
            TextBlock = new()
            {
                Timing = new() { Mode = TextBlockTimeMode.Custom, StartUs = 100_000, EndUs = 1_000_000 },
                Layout = new() { PaddingPx = 10, MainAlign = StackAlignment.Start, CrossAlign = StackAlignment.Start },
                Rows = [new() { Id = "line", Spans = [
                    new() { Id = "first", Text = "H" },
                    new() { Id = "last", Text = ownGlow ? "HH" : "H",
                        StyleOverride = ownGlow ? fill with { Glow = new GlowSpecOverride { Color = new(0, 0, 255) } } : fill },
                ] }],
            },
        };
        return project with { LyricPresentation = tree with { Nodes = [.. tree.Nodes, node] } };
    }

    private static ProjectSnapshot Lyrics(LyricStyleOverride? overlay)
    {
        var line = LyricLine.Create("line", "HH", new(0, 2_000_000), TimingStatus.Edited, [
            LyricToken.Create("a", "H", new(0, 1_000_000), TimingStatus.Edited),
            LyricToken.Create("b", "H", new(1_000_000, 2_000_000), TimingStatus.Edited) with { StyleOverride = overlay },
        ]);
        return ProjectSnapshot.FromProject(Project.Create("歌词", new() { CanvasWidth = 640, CanvasHeight = 360,
            OutputDurationUs = 2_000_000 }, LyricsDocument.Create([line]), styleOverride: Shared));
    }

    private static SceneFrame VerifyIdentity(ProjectSnapshot snapshot)
    {
        using var renderer = new SkiaRenderPipeline();
        var scene = renderer.GetSceneFrame(snapshot, 500_000);
        var target = scene.TokenGeometries[1].WithRuby;
        byte[] Pixels(params TokenFamilyTransform[] transforms) => F.Pixels(snapshot,
            new(snapshot, scene.TimeUs, OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition), scene, [.. transforms]), renderer);
        Assert.Equal(Pixels(), Pixels(new TokenFamilyTransform(target, Affine2.Identity)));
        return scene;
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void 单元恒等变换不改变继承或片段独立声明的辉光(bool ownGlow)
    {
        var scene = VerifyIdentity(ProjectSnapshot.FromProject(Caption(ownGlow)));
        Assert.Equal(ownGlow, Assert.Single(scene.Lines).Content.Tokens[1].StyleOverride!.Glow.IsSet);
    }

    [Fact]
    public void 歌词显式写入与整行等值的辉光时变换前后保持归属()
        => VerifyIdentity(Lyrics(new() { Glow = new GlowSpecOverride { Color = RgbaColor.White } }));

    [Fact]
    public async Task 混色片段在字簇退场首次写入变换时保持共享辉光()
    {
        var snapshot = ProjectSnapshot.FromProject(T.Attach(Caption(), await T.ClusterExit(), "cluster-exit"));
        var compiled = await F.Compile(snapshot);
        await using var session = await F.Factory(snapshot, compiled).CreateAsync(snapshot);
        using var renderer = new SkiaRenderPipeline();
        var before = await F.Prepare(session, snapshot, 999_999);
        var after = await F.Prepare(session, snapshot, 1_000_001);
        Assert.Empty(before.ClusterTransforms);
        Assert.NotEmpty(after.ClusterTransforms);
        SkiaTestReadback.AssertComposite(F.Pixels(snapshot, before, renderer), F.Pixels(snapshot, after, renderer), tolerance: 2);
    }

    [Fact]
    public void 歌词单元只改填充时仍使用整行辉光()
    {
        using var renderer = new SkiaRenderPipeline();
        byte[] Glow(LyricStyleOverride? overlay)
        {
            var snapshot = Lyrics(overlay);
            var scene = renderer.GetSceneFrame(snapshot, 500_000);
            using var capture = renderer.CaptureSceneColorPart(RenderRequest.At(snapshot, scene.TimeUs),
                new SceneCaptureTarget.Line(Assert.Single(scene.LineGeometries).Target), SceneColorPart.BaseGlow,
                new(0, 0, 640, 360), GraphExecutionBudget.Default);
            return SkiaTestReadback.Pixels(capture.Surface.Image);
        }
        Assert.Equal(Glow(null), Glow(new() { UnsungColor = new(0, 255, 0) }));
    }
}
