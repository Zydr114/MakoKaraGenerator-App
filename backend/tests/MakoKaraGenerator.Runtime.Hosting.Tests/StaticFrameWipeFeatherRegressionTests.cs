using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using CoreTimeRange = MakoKaraGenerator.Core.Time.TimeRange;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class StaticFrameWipeFeatherRegressionTests
{
    [Fact]
    public async Task StaticFrameCache_LongSustainWideFeather_DoesNotFreezeAndPreservesStaticReuseAfterTail()
    {
        // 行总时长 [2.0s, 14.0s]：第一个字长延音 [2.0s, 6.0s]（4s），第二个字 [13.0s, 14.0s]。
        // 宽羽化 featherRatio = 1.8：第一个字半羽化带宽约 0.9 * fontSize，对单个等宽汉字外推时间 > 2s，远超旧的固定 500ms 窗口。
        Project project = CreateTwoTokenGapProject(
            wipe: new WipeSpec { FeatherRatio = 1.8d });
        ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
        var target = RenderTarget.FromComposition(snapshot.Composition);

        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "cpu", graphPixelChecks: false);
        await using var session = (ProjectRenderSession)await factory.CreateAsync(snapshot);
        using var direct = new SkiaRenderPipeline();

        // 先后渲染 6.8s 和 7.4s（均超过旧的 500ms 窗口，但仍在第一个字的羽化过渡带内）。
        long t1 = 6_800_000;
        long t2 = 7_400_000;
        using RenderFrame cached1 = await session.RenderAsync(MakeRequest(snapshot, target, t1));
        using RenderFrame cached2 = await session.RenderAsync(MakeRequest(snapshot, target, t2));
        using RenderFrame direct1 = direct.Render(MakeRequest(snapshot, target, t1));
        using RenderFrame direct2 = direct.Render(MakeRequest(snapshot, target, t2));

        Assert.True(cached1.PixelMemory.Span.SequenceEqual(direct1.PixelMemory.Span), "6.8s 帧应与直接渲染逐像素一致。");
        Assert.True(cached2.PixelMemory.Span.SequenceEqual(direct2.PixelMemory.Span), "7.4s 帧应与直接渲染逐像素一致，不能复用 6.8s 冻结画面。");
        Assert.False(cached1.PixelMemory.Span.SequenceEqual(cached2.PixelMemory.Span), "羽化尾段 6.8s 与 7.4s 像素应持续变化。");

        // 真正离开第一个字羽化外推窗口且尚未进入第二个字羽化窗口时（15.5s），应恢复允许静态帧缓存复用。
        string? staticKey = ProjectRenderSession.TryComputeStaticFrameKey(
            snapshot, MakeRequest(snapshot, target, 15_500_000), target, session.SourceLayouts, out _);
        Assert.NotNull(staticKey);
    }

    [Fact]
    public async Task StaticFrameCache_WideHighlightPeakWithoutFeather_DoesNotFreezeOutside500ms()
    {
        // FeatherRatio = 0，但扫字高亮峰宽度 WidthRatio = 1.8；4s 长延音在 6.8s 与 7.4s 仍有高亮峰滑出。
        Project project = CreateTwoTokenGapProject(
            wipe: new WipeSpec
            {
                FeatherRatio = 0d,
                Highlight = new WipeHighlightSpec { WidthRatio = 1.8d, Opacity = 1f, Color = new RgbaColor(255, 255, 128, 255) },
            });
        ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
        var target = RenderTarget.FromComposition(snapshot.Composition);

        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "cpu", graphPixelChecks: false);
        await using var session = (ProjectRenderSession)await factory.CreateAsync(snapshot);
        using var direct = new SkiaRenderPipeline();

        long t1 = 6_800_000;
        long t2 = 7_400_000;
        using RenderFrame cached1 = await session.RenderAsync(MakeRequest(snapshot, target, t1));
        using RenderFrame cached2 = await session.RenderAsync(MakeRequest(snapshot, target, t2));
        using RenderFrame direct1 = direct.Render(MakeRequest(snapshot, target, t1));
        using RenderFrame direct2 = direct.Render(MakeRequest(snapshot, target, t2));

        Assert.True(cached1.PixelMemory.Span.SequenceEqual(direct1.PixelMemory.Span));
        Assert.True(cached2.PixelMemory.Span.SequenceEqual(direct2.PixelMemory.Span));
        Assert.False(cached1.PixelMemory.Span.SequenceEqual(cached2.PixelMemory.Span));
    }

    [Fact]
    public void StaticFrameCache_HardCutWipe_AllowsImmediateStaticReuse()
    {
        Project project = CreateTwoTokenGapProject(
            wipe: new WipeSpec { FeatherRatio = 0d, Highlight = null });
        ProjectSnapshot snapshot = ProjectSnapshot.FromProject(project);
        var target = RenderTarget.FromComposition(snapshot.Composition);

        // 硬切扫字在行提前显现静置期（开唱前 100ms 与 200ms）即可立即生成相同静态键（无需羽化保护窗口或布局预热）。
        string? key1 = ProjectRenderSession.TryComputeStaticFrameKey(
            snapshot, MakeRequest(snapshot, target, 1_800_000), target, layouts: null, out _);
        string? key2 = ProjectRenderSession.TryComputeStaticFrameKey(
            snapshot, MakeRequest(snapshot, target, 1_900_000), target, layouts: null, out _);
        Assert.NotNull(key1);
        Assert.Equal(key1, key2);
    }

    private static RenderRequest MakeRequest(ProjectSnapshot snapshot, RenderTarget target, long timeUs) => new()
    {
        Project = snapshot,
        TimeUs = timeUs,
        Target = target,
        Quality = RenderQuality.Final,
        TransparentBackground = false,
        OutputFormat = PixelFormat.Bgra8888Premultiplied,
    };

    private static Project CreateTwoTokenGapProject(WipeSpec wipe)
    {
        var line = LyricLine.Create(
            "line-1",
            "WW",
            new CoreTimeRange(2_000_000, 19_000_000),
            TimingStatus.Edited,
            [
                LyricToken.Create("tok-1", "W", new CoreTimeRange(2_000_000, 6_000_000), TimingStatus.Edited),
                LyricToken.Create("tok-2", "W", new CoreTimeRange(18_000_000, 19_000_000), TimingStatus.Edited),
            ]);
        LyricStyle style = LyricStyle.Default with
        {
            FontFamilyName = "DejaVu Sans",
            FontSizePx = 72f,
            UnsungColor = new RgbaColor(40, 80, 220, 255),
            SungColor = new RgbaColor(240, 220, 40, 255),
            Stroke = null,
            Shadow = null,
            Glow = null,
            Wipe = wipe,
        };
        return Project.Create(
            "wipe-feather-static-cache",
            Composition.Create(320, 180, FrameRate.Fps30, outputDurationUs: 20_000_000) with
            {
                BackgroundColor = new RgbaColor(16, 16, 20, 255),
            },
            LyricsDocument.Create([line]),
            styleOverride: LyricStyleOverride.FromStyle(style));
    }
}
