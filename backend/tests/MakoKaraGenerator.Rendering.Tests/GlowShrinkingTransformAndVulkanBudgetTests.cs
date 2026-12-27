using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class GlowShrinkingTransformAndVulkanBudgetTests
{
    [Fact]
    public void OuterGlowUnderShrinkingTransformIsNotClippedToScaledBlurRadius()
    {
        // 大模糊半径（blur=28px）配合 0.25x 缩小变换：
        // 外发光 Gaussian 模糊在变换后的画布空间执行，若在 MapRect 前加 blurPad 会被 0.25x 压缩导致光晕边缘硬裁切；
        // 修复后应与无裁剪全画布参考（经由微小 GridWarp 旁路 ComputeGlowBounds）逐像素一致，且远距光晕完整保留。
        var line = LyricLine.Create(
            "l1",
            "OO",
            new TimeRange(0, 2_000_000),
            TimingStatus.Edited,
            [LyricToken.Create("t1", "OO", new TimeRange(0, 2_000_000), TimingStatus.Edited)]);

        var glow = new GlowSpec
        {
            Color = new RgbaColor(255, 64, 64, 255),
            BlurRadiusPx = 28f,
            SpreadPx = 0f,
            Opacity = 1f,
        };
        var style = LyricStyle.Default with
        {
            FontFamilyName = "DejaVu Sans",
            FontSizePx = 120f,
            UnsungColor = RgbaColor.White,
            SungColor = RgbaColor.White,
            Stroke = null,
            Shadow = null,
            Glow = glow,
        };
        var project = Project.Create(
            "glow-shrink-clip-test",
            Composition.Create(400, 300, FrameRate.Fps30, RgbaColor.Black, outputDurationUs: 2_000_000),
            LyricsDocument.Create([line]),
            styleOverride: LyricStyleOverride.FromStyle(style));
        var snapshot = ProjectSnapshot.FromProject(project);
        var target = RenderTarget.FromComposition(snapshot.Composition);

        using var pipeline = new SkiaRenderPipeline(new SkiaTextLayoutEngine());
        using var referencePipeline = new SkiaRenderPipeline(new SkiaTextLayoutEngine()) { DisableGlowBoundsForTesting = true };
        var scene = pipeline.GetSceneFrame(snapshot, 1_000_000);
        var tokenSample = Assert.Single(scene.TokenGeometries);
        var center = tokenSample.BaseGeometry.AdvanceBounds.Center;

        // 围绕词元中心缩小至 0.25 倍。
        const double scale = 0.25;
        var shrink = new Fx.Affine2(scale, 0, 0, scale, center.X * (1 - scale), center.Y * (1 - scale));
        var preparedShrunk = new PreparedRenderFrame(
            snapshot,
            1_000_000,
            Fx.OutputMode.Opaque,
            target,
            scene,
            [new(tokenSample.WithRuby, shrink)]);

        using RenderFrame actual = pipeline.Render(RenderRequest.At(snapshot, 1_000_000) with { PreparedFrame = preparedShrunk });
        using RenderFrame reference = referencePipeline.Render(RenderRequest.At(snapshot, 1_000_000) with { PreparedFrame = preparedShrunk });

        int farHaloPixels = 0;
        int maxAbsDiff = 0;
        long totalAbsDiff = 0;
        for (int y = 0; y < actual.Height; y++)
        {
            for (int x = 0; x < actual.Width; x++)
            {
                Assert.True(actual.TryGetPixel(x, y, out var a));
                Assert.True(reference.TryGetPixel(x, y, out var r));
                int dr = Math.Abs(a.Red - r.Red);
                int dg = Math.Abs(a.Green - r.Green);
                int db = Math.Abs(a.Blue - r.Blue);
                int maxChannel = Math.Max(dr, Math.Max(dg, db));
                if (maxChannel > maxAbsDiff) maxAbsDiff = maxChannel;
                totalAbsDiff += dr + dg + db;

                double dx = x - center.X;
                double dy = y - center.Y;
                double distFromCenter = Math.Sqrt(dx * dx + dy * dy);
                if (distFromCenter > 36 && a.Red > 6)
                    farHaloPixels++;
            }
        }

        double mae = totalAbsDiff / (double)(actual.Width * actual.Height * 3);
        Assert.True(farHaloPixels > 100, $"预期缩小变换后的远距外发光晕未被裁切，实际仅 {farHaloPixels} 像素。");
        Assert.True(maxAbsDiff <= 1 && mae < 0.01, $"缩小变换外发光与无裁剪参考帧存在边界裁切差异：maxAbsDiff={maxAbsDiff}, mae={mae:F4}。");
    }

    [Theory]
    [InlineData(8L * 1024 * 1024 * 1024, 1, 512L * 1024 * 1024)]   // 8 GiB 单路：上限 512 MiB
    [InlineData(8L * 1024 * 1024 * 1024, 4, 192L * 1024 * 1024)]   // 8 GiB 4 路：每路 192 MiB（总计 768 MiB，远低于旧 2 GiB）
    [InlineData(4L * 1024 * 1024 * 1024, 4, 128L * 1024 * 1024)]   // 4 GiB 4 路：每路 128 MiB（总计 512 MiB）
    [InlineData(2L * 1024 * 1024 * 1024, 4, 96L * 1024 * 1024)]    // 2 GiB 4 路：保底 96 MiB/路
    [InlineData(2L * 1024 * 1024 * 1024, 1, 256L * 1024 * 1024)]   // 2 GiB 单路：256 MiB
    [InlineData(0L, 4, 128L * 1024 * 1024)]                        // 未知显存 4 路：按 512 MiB 总池平分 128 MiB/路
    public void VulkanResourceCacheBudgetScalesWithDeviceMemoryAndConcurrency(long deviceLocalBytes, int lanes, long expectedPerDeviceBytes)
    {
        long actual = VulkanSkiaRenderDevice.ComputeVulkanResourceCacheLimitBytes(deviceLocalBytes, lanes);
        Assert.Equal(expectedPerDeviceBytes, actual);
    }
}
