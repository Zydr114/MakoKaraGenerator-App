using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Core.Validation;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using MakoKaraGenerator.TestSupport;
using CoreTimeRange = MakoKaraGenerator.Core.Time.TimeRange;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

[Collection(nameof(GpuExportTestGroup))]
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

    public enum WipeSource { Project, Container, Clip, TokenPreset, RetainedToken, ContainerHardCut }

    [Theory]
    [InlineData(WipeSource.Project, 1)]
    [InlineData(WipeSource.Container, 1)]
    [InlineData(WipeSource.Clip, 2)]
    [InlineData(WipeSource.TokenPreset, 2)]
    [InlineData(WipeSource.RetainedToken, 1)]
    [InlineData(WipeSource.ContainerHardCut, 1)]
    public Task StaticFrameCache_UsesProjectedWipeDuringPreloadRetentionAndSeek(WipeSource source, int lanes)
        => CheckProjectedWipe(source, lanes, "cpu");

    [Theory]
    [Trait("Category", "RequiresVulkan")]
    [InlineData(WipeSource.Container, 1)]
    [InlineData(WipeSource.TokenPreset, 2)]
    public Task StaticFrameCache_VulkanUsesProjectedWipe(WipeSource source, int lanes)
        => CheckProjectedWipe(source, lanes, "vulkan");

    [SkippableTheory]
    [Trait("Category", "RequiresVulkan")]
    [InlineData(WipeSource.Container)]
    [InlineData(WipeSource.TokenPreset)]
    [InlineData(WipeSource.ContainerHardCut)]
    public async Task ZeroCopy_OnlyRepeatsStaticProjectedFrames(WipeSource source)
    {
        Skip.IfNot(OperatingSystem.IsLinux(), "Linux DMA-BUF only.");
        var snapshot = ProjectSnapshot.FromProject(CreateSlotProject(source));
        using var temp = new TemporaryDirectory();
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false);
        await using var session = await factory.CreateAsync(snapshot);
        var export = (IGpuZeroCopyExportRenderSession)session;
        Skip.IfNot(export.SupportsGpuZeroCopyExport, "Vulkan DMA-BUF or native encoder unavailable.");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        await using var channel = await export.TryOpenGpuZeroCopyExportAsync(
            new(temp.FilePath("wipe.mp4"), 640, 360, 30, 1, 20, null), timeout.Token);
        Assert.NotNull(channel);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        var first = await channel.BeginRenderAndSubmitAsync(MakeRequest(snapshot, target, 3_500_000), 0, false, timeout.Token);
        var second = await channel.BeginRenderAndSubmitAsync(MakeRequest(snapshot, target, 4_800_000), 1, false, timeout.Token);
        using var a = await first.WaitAsync(timeout.Token);
        using var b = await second.WaitAsync(timeout.Token);
        var stats = await channel.FinishAsync(timeout.Token);
        Assert.Equal(2, stats.FramesWritten);
        Assert.False(a.RepeatedPrevious);
        Assert.Equal(source == WipeSource.ContainerHardCut, b.RepeatedPrevious);
    }

    [SkippableFact]
    [Trait("Category", "RequiresVulkan")]
    public async Task ZeroCopy_CancelledAdmission_DoesNotPublishUnrenderedStaticFrame()
    {
        Skip.IfNot(OperatingSystem.IsLinux(), "Linux DMA-BUF only.");
        var snapshot = ProjectSnapshot.FromProject(CreateTwoTokenGapProject(new WipeSpec { FeatherRatio = 0, Highlight = null }));
        using var temp = new TemporaryDirectory();
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: "vulkan", graphPixelChecks: false);
        await using var session = await factory.CreateAsync(snapshot);
        var export = (IGpuZeroCopyExportRenderSession)session;
        Skip.IfNot(export.SupportsGpuZeroCopyExport, "Vulkan DMA-BUF or native encoder unavailable.");
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await using var channel = await export.TryOpenGpuZeroCopyExportAsync(
            new(temp.FilePath("retry.mp4"), 320, 180, 30, 1, 20, null), timeout.Token);
        Assert.NotNull(channel);

        var target = RenderTarget.FromComposition(snapshot.Composition);
        var before = MakeRequest(snapshot, target, 1_800_000);
        var after = MakeRequest(snapshot, target, 7_400_000);
        using var first = await (await channel.BeginRenderAndSubmitAsync(before, 0, false, timeout.Token)).WaitAsync(timeout.Token);
        // 第一个字唱完后的画面与开唱前不同。准入取消的帧没有进入编码器，重试绝不能复用首帧。
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            channel.BeginRenderAndSubmitAsync(after, 1, false, new CancellationToken(canceled: true)).AsTask());
        using var retry = await (await channel.BeginRenderAndSubmitAsync(after, 1, false, timeout.Token)).WaitAsync(timeout.Token);
        using var repeat = await (await channel.BeginRenderAndSubmitAsync(after, 2, false, timeout.Token)).WaitAsync(timeout.Token);
        var stats = await channel.FinishAsync(timeout.Token);
        Assert.False(retry.RepeatedPrevious);
        Assert.True(repeat.RepeatedPrevious);
        Assert.Equal(3, stats.FramesWritten);
        Assert.Equal(2, stats.GpuCopies);
        Assert.Equal(1, stats.FramesRepeated);
    }

    private static async Task CheckProjectedWipe(WipeSource source, int lanes, string backend)
    {
        var project = CreateSlotProject(source);
        Assert.False(ProjectValidator.Validate(project, ValidationContext.Export).HasErrors);
        var snapshot = ProjectSnapshot.FromProject(project);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var factory = new ProjectRenderSessionFactory(compiler, videos, renderBackend: backend, graphPixelChecks: false);
        await using var session = (ProjectRenderSession)await factory.CreateParallelAsync(snapshot, lanes);

        // 预显行的进度固定为零，保留行固定为一。正放、倒拖时都要识别仍在移动的羽化边缘。
        long[] times = source == WipeSource.RetainedToken
            ? [2_200_000, 2_800_000, 2_400_000] : [3_500_000, 4_800_000, 4_000_000];
        byte[]? previous = null;
        string? previousKey = null;
        foreach (long time in times)
        {
            var request = MakeRequest(snapshot, target, time);
            using var normal = await session.RenderAsync(request);
            using var inspected = await session.RenderAsync(request with { Inspect = true });
            Assert.True(normal.Pixels.SequenceEqual(inspected.Pixels), $"静态帧复用改变了 {time} 微秒处的像素。");
            var key = ProjectRenderSession.TryComputeStaticFrameKey(snapshot, request, target, session.SourceLayouts, out bool empty);
            Assert.False(empty);
            if (source == WipeSource.ContainerHardCut)
            {
                Assert.NotNull(key);
                if (previousKey is not null) Assert.Equal(previousKey, key);
                previousKey = key;
            }
            else
            {
                if (previous is not null)
                {
                    Assert.False(inspected.Pixels.SequenceEqual(previous));
                    Assert.Null(key);
                }
                previous = inspected.Pixels.ToArray();
            }
        }
    }

    private static Project CreateSlotProject(WipeSource source)
    {
        static LyricLine Line(string id, long start, long end) => LyricLine.Create(id, "W", new(start, end),
            TimingStatus.Edited, [LyricToken.Create("token-" + id, "W", new(start, end), TimingStatus.Edited)]);
        var lyrics = LyricsDocument.Create([Line("a", 0, 2_000_000), Line("b", 5_000_000, 9_000_000)]);
        var style = LyricStyle.Default with
        {
            FontFamilyName = "DejaVu Sans", FontSizePx = 72, Stroke = null, Shadow = null, Glow = null,
            UnsungColor = new(40, 80, 220, 255), SungColor = new(240, 220, 40, 255),
            Wipe = new() { FeatherRatio = source is WipeSource.Project or WipeSource.ContainerHardCut ? 1.8 : 0, Highlight = null },
        };
        var project = Project.Create("slot-wipe", Composition.Create(640, 360, FrameRate.Fps30, outputDurationUs: 12_000_000),
            lyrics, styleOverride: LyricStyleOverride.FromStyle(style));
        var slots = SlotSequenceAnimationProfile.Default;
        if (source == WipeSource.RetainedToken) slots = slots with { RetentionPolicy = SlotRetentionPolicy.UntilSlotReplacement };
        project = PresentationEditor.SetBranch(project, new() { BranchId = lyrics.PrimaryBranchId, SlotSequenceProfile = slots });
        var tree = project.LyricPresentation;
        var program = Assert.Single(tree.Programs);
        var container = tree.FindNode(program.DefaultContainerId)!;
        var patch = new LyricStyleOverride { Wipe = new() { FeatherRatio = source == WipeSource.ContainerHardCut ? 0 : 1.8 } };
        if (source is WipeSource.Container or WipeSource.ContainerHardCut)
            return project with { LyricPresentation = tree with { Nodes = tree.Nodes.Replace(container, container with { StyleOverride = patch }) } };
        if (source == WipeSource.Clip)
        {
            var clip = new LyricDisplayClip { Id = "clip", LineIds = ["a", "b"], ContainerId = container.Id, StyleOverride = patch };
            return project with { LyricPresentation = tree with { Programs = [program with { Clips = [clip] }] } };
        }
        if (source == WipeSource.Project) return project;
        var preset = StyleTemplate.Create("wipe", "Token", StyleTemplateKind.Token, style with
        {
            FontSizePx = 96, Wipe = new() { FeatherRatio = 1.8 },
        }, [LyricStyleProperty.FontSizePx, LyricStyleProperty.WipeFeatherRatio]);
        string id = source == WipeSource.RetainedToken ? "token-a" : "token-b";
        Assert.True(PresetApplicationsEditor.TryApply(project, preset, [new(ProjectEffectBindingKind.Tokens, ids: [id])],
            null, out var result, out var reason), reason);
        return result;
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
