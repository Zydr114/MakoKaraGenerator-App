using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Media;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Runtime.Hosting;
using MakoKaraGenerator.Scripting.Compilation;
using SkiaSharp;

namespace MakoKaraGenerator.Runtime.Hosting.Tests;

public sealed class PreviewHotSwapResourceTests
{
    private static byte[] LoadSystemFontBytes()
    {
        using var stream = SKTypeface.Default.OpenStream()
            ?? throw new InvalidOperationException("无法读取系统默认字体流。");
        byte[] bytes = new byte[stream.Length];
        int read = stream.Read(bytes, bytes.Length);
        Assert.Equal(bytes.Length, read);
        return bytes;
    }
    private static Project CreateBaseProject()
    {
        var row = LyricLine.Create(
            "row",
            "AB",
            new TimeRange(0, 800_000),
            TimingStatus.Edited,
            [
                LyricToken.Create("a", "A", new TimeRange(0, 400_000), TimingStatus.Edited),
                LyricToken.Create("b", "B", new TimeRange(400_000, 800_000), TimingStatus.Edited),
            ]);
        return Project.Create(
            "hot-swap-resource-test",
            Composition.Create(320, 180, FrameRate.Fps30, outputDurationUs: 800_000),
            LyricsDocument.Create([row]));
    }

    [Fact]
    public async Task FontSetChangeRebuildsLayoutCacheWhileKeepingPreviewPool()
    {
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        var project = CreateBaseProject();
        var snapshot = ProjectSnapshot.FromProject(project);

        byte[] systemFont = LoadSystemFontBytes();
        var factoryA = new ProjectRenderSessionFactory(
            compiler, videos, renderBackend: "cpu", enableGpuPreview: true,
            previewTransport: PreviewTransportKind.Shm, graphPixelChecks: false,
            extraFonts: []);
        var sessionA = (ProjectRenderSession)await factoryA.CreateAsync(snapshot);
        try
        {
            var poolA = await sessionA.InitializePreviewOutputAsync(
                new RenderTarget { PixelWidth = 160, PixelHeight = 90 },
                16UL * 1024 * 1024,
                new PreviewOutputOptions(PreviewTransportKind.Shm, PreviewPixelFormat.Bgra8888));

            // 字体集合变化（无附加字体 -> 新增有效字体）：不能走快路径，且重建后必须更换全新 LayoutCache，同时保持同一槽池代次。
            var factoryB = new ProjectRenderSessionFactory(
                compiler, videos, renderBackend: "cpu", enableGpuPreview: true,
                previewTransport: PreviewTransportKind.Shm, graphPixelChecks: false,
                extraFonts: [systemFont]);
            var swapPlan = await factoryB.HotSwapPreviewAsync(sessionA, snapshot);
            Assert.Null(swapPlan.CommitAsync);
            Assert.NotNull(swapPlan.RebuildKeepingHardwareAsync);

            var (rebuiltObj, oldCleanup) = await swapPlan.RebuildKeepingHardwareAsync!(CancellationToken.None);
            var sessionB = (ProjectRenderSession)rebuiltObj;
            try
            {
                await oldCleanup.DisposeAsync();
                Assert.False(ReferenceEquals(sessionA.SourceLayouts, sessionB.SourceLayouts));
                Assert.True(sessionB.SupportsPreviewFrames);
                using var frame = await sessionB.RenderPreviewAsync(RenderRequest.At(snapshot, 100_000) with
                {
                    Target = new RenderTarget { PixelWidth = 160, PixelHeight = 90 },
                });
                Assert.Equal(poolA.PoolGeneration, frame.Lease.Token.PoolGeneration);
            }
            finally
            {
                await sessionB.DisposeAsync();
            }
        }
        finally
        {
            await sessionA.DisposeAsync();
        }
    }

    [Fact]
    public void ActiveEffectClosureDistinguishesEnabledInstancesAndBudgetsEvenWhenPackageListUnchanged()
    {
        var pkgA = SvgRuntimePackageFixture.Package("filter", atlas: false);
        var pkgB = SvgRuntimePackageFixture.Package("image", atlas: true);
        var instA = new ProjectEffectInstance
        {
            Id = "inst-a", Name = "A", PackageId = pkgA.PackageId, Revision = pkgA.Revision,
            ExportId = SvgRuntimePackageFixture.ExportId, Seed = 11, Enabled = true, Subscription = new("project"),
        };
        var instB = new ProjectEffectInstance
        {
            Id = "inst-b", Name = "B", PackageId = pkgB.PackageId, Revision = pkgB.Revision,
            ExportId = SvgRuntimePackageFixture.ExportId, Seed = 19, Enabled = false, Subscription = new("project"),
        };

        var snapA = ProjectSnapshot.FromProject(CreateBaseProject() with { Effects = new ProjectEffects([pkgA, pkgB], [instA, instB]) });
        var snapB = ProjectSnapshot.FromProject(CreateBaseProject() with { Effects = new ProjectEffects([pkgA, pkgB], [instA with { Enabled = false }, instB with { Enabled = true }]) });
        var snapBoth = ProjectSnapshot.FromProject(CreateBaseProject() with { Effects = new ProjectEffects([pkgA, pkgB], [instA, instB with { Enabled = true }]) });
        var snapBudget = ProjectSnapshot.FromProject(CreateBaseProject() with
        {
            Effects = new ProjectEffects([pkgA, pkgB], [instA, instB], new() { SurfaceMemoryBytes = 128L * 1024 * 1024 }),
        });
        var snapSameClosure = ProjectSnapshot.FromProject(CreateBaseProject() with
        {
            Composition = CreateBaseProject().Composition with { BackgroundColor = RgbaColor.Parse("#112233") },
            Effects = new ProjectEffects([pkgA, pkgB], [instA, instB]),
        });

        string closureA = ProjectRenderSession.ComputeActiveEffectResourceClosure(snapA);
        string closureB = ProjectRenderSession.ComputeActiveEffectResourceClosure(snapB);
        string closureBoth = ProjectRenderSession.ComputeActiveEffectResourceClosure(snapBoth);
        string closureBudget = ProjectRenderSession.ComputeActiveEffectResourceClosure(snapBudget);
        string closureSame = ProjectRenderSession.ComputeActiveEffectResourceClosure(snapSameClosure);

        Assert.NotEqual(closureA, closureB);
        Assert.NotEqual(closureA, closureBoth);
        Assert.NotEqual(closureA, closureBudget);
        Assert.Equal(closureA, closureSame);
    }

    [Fact]
    [Trait("Category", "RequiresVulkan")]
    public async Task EnablingSecondPackageInstanceRebuildsNativeResourcesAndRendersWithoutMissingHandle()
    {
        using var videos = new FfmpegVideoFrameProvider();
        var compiler = new ScriptCompiler(Path.Combine(AppContext.BaseDirectory, "script-refs", "net10.0"));
        // 两个真实 v2 包（带不同内容与 revision，pkgB 带 role:image 与 SVG atlas native 资源）。
        var pkgA = SvgRuntimePackageFixture.Package("filter", atlas: false);
        var pkgB = SvgRuntimePackageFixture.Package("image", atlas: true);
        Assert.NotEqual(pkgA.Revision, pkgB.Revision);

        var instA = new ProjectEffectInstance
        {
            Id = "inst-a",
            Name = "A",
            PackageId = pkgA.PackageId,
            Revision = pkgA.Revision,
            ExportId = SvgRuntimePackageFixture.ExportId,
            Seed = 11,
            Enabled = true,
            Subscription = new("project"),
        };
        var instB = new ProjectEffectInstance
        {
            Id = "inst-b",
            Name = "B",
            PackageId = pkgB.PackageId,
            Revision = pkgB.Revision,
            ExportId = SvgRuntimePackageFixture.ExportId,
            Seed = 19,
            Enabled = false,
            Subscription = new("project"),
        };

        // 工程包列表同时包含 pkgA 与 pkgB，但初始只启用 pkgA，pkgB 未启用（未加载其 native 图片与 SVG atlas）。
        var project1 = CreateBaseProject() with
        {
            Effects = new ProjectEffects([pkgA, pkgB], [instA, instB]),
        };
        // 热更新：包列表不变，但改为启用 pkgB、停用 pkgA。
        var project2 = project1 with
        {
            Effects = new ProjectEffects([pkgA, pkgB], [instA with { Enabled = false }, instB with { Enabled = true }]),
        };
        // 热更新 3：保持 pkgB 启用，但改变表面内存预算。
        var project3 = project2 with
        {
            Effects = new ProjectEffects(
                [pkgA, pkgB],
                [instA with { Enabled = false }, instB with { Enabled = true }],
                new() { SurfaceMemoryBytes = 128L * 1024 * 1024 }),
        };

        var snap1 = ProjectSnapshot.FromProject(project1);
        var snap2 = ProjectSnapshot.FromProject(project2);
        var snap3 = ProjectSnapshot.FromProject(project3);

        var factory = new ProjectRenderSessionFactory(
            compiler, videos, renderBackend: "vulkan", enableGpuPreview: true,
            previewTransport: PreviewTransportKind.Shm, graphPixelChecks: false);

        var session1 = (ProjectRenderSession)await factory.CreateAsync(snap1);
        ProjectRenderSession? session2 = null;
        ProjectRenderSession? session3 = null;
        try
        {
            var pool1 = await session1.InitializePreviewOutputAsync(
                new RenderTarget { PixelWidth = 160, PixelHeight = 90 },
                16UL * 1024 * 1024,
                new PreviewOutputOptions(PreviewTransportKind.Shm, PreviewPixelFormat.Bgra8888));

            // 1 -> 2：启用实例变化，必须拒绝快路径并重建 native 资源，同时复用 LayoutCache 与槽池。
            var swap12 = await factory.HotSwapPreviewAsync(session1, snap2);
            Assert.Null(swap12.CommitAsync);
            Assert.NotNull(swap12.RebuildKeepingHardwareAsync);
            var (rebuilt2, cleanup1) = await swap12.RebuildKeepingHardwareAsync!(CancellationToken.None);
            session2 = (ProjectRenderSession)rebuilt2;
            await cleanup1.DisposeAsync();
            Assert.True(ReferenceEquals(session1.SourceLayouts, session2.SourceLayouts));

            // 验证启用 pkgB 后可正常预览渲染，不会因缺失 native 图片/SVG atlas 资源而失败。
            using (var frame2 = await session2.RenderPreviewAsync(RenderRequest.At(snap2, 100_000) with
            {
                Target = new RenderTarget { PixelWidth = 160, PixelHeight = 90 },
            }))
            {
                Assert.Equal(pool1.PoolGeneration, frame2.Lease.Token.PoolGeneration);
            }

            // 2 -> 3：预算变化也必须拒绝快路径并重建会话预算，仍复用设备与槽池。
            var swap23 = await factory.HotSwapPreviewAsync(session2, snap3);
            Assert.Null(swap23.CommitAsync);
            Assert.NotNull(swap23.RebuildKeepingHardwareAsync);
            var (rebuilt3, cleanup2) = await swap23.RebuildKeepingHardwareAsync!(CancellationToken.None);
            session3 = (ProjectRenderSession)rebuilt3;
            await cleanup2.DisposeAsync();
            using (var frame3 = await session3.RenderPreviewAsync(RenderRequest.At(snap3, 100_000) with
            {
                Target = new RenderTarget { PixelWidth = 160, PixelHeight = 90 },
            }))
            {
                Assert.Equal(pool1.PoolGeneration, frame3.Lease.Token.PoolGeneration);
            }

            // 3 -> 3'（相同启用闭包、字体、预算，仅修改背景色）：应命中快路径原地热替换。
            var snap3SameClosure = ProjectSnapshot.FromProject(project3 with
            {
                Composition = project3.Composition with { BackgroundColor = RgbaColor.Parse("#223344") },
            });
            var swapFast = await factory.HotSwapPreviewAsync(session3, snap3SameClosure);
            Assert.NotNull(swapFast.CommitAsync);
            Assert.Null(swapFast.RebuildKeepingHardwareAsync);
            var oldSourceCleanup = await swapFast.CommitAsync!(CancellationToken.None);
            if (oldSourceCleanup is not null) await oldSourceCleanup.DisposeAsync();
        }
        finally
        {
            if (session3 is not null) await session3.DisposeAsync();
            if (session2 is not null) await session2.DisposeAsync();
            await session1.DisposeAsync();
        }
    }
}
