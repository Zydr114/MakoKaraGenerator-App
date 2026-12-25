using System.Collections.Immutable;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using SkiaSharp;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class OverlayAntialiasBatchEquivalenceTests
{
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void DrawDots_OverlappingAndDisjointAntialiasedCircles_MatchPerCircleReferencePixelsOnCpu(bool transparent)
    {
        var dots = BuildComprehensiveDotScenario();
        using RenderFrame actual = RenderDotsWithPipeline(dots, transparent, RenderQuality.Final, useVulkan: false);
        using RenderFrame reference = RenderDotsReferenceWithPipeline(dots, transparent, RenderQuality.Final, useVulkan: false);

        AssertExactFrameMatch(actual, reference, $"CPU dots (transparent={transparent})");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    [Trait("Category", "RequiresVulkan")]
    public void DrawDots_OverlappingAndDisjointAntialiasedCircles_MatchPerCircleReferencePixelsOnVulkan(bool transparent)
    {
        if (!OperatingSystem.IsLinux())
            return;

        var dots = BuildComprehensiveDotScenario();
        using RenderFrame actual = RenderDotsWithPipeline(dots, transparent, RenderQuality.Final, useVulkan: true);
        using RenderFrame reference = RenderDotsReferenceWithPipeline(dots, transparent, RenderQuality.Final, useVulkan: true);

        AssertExactFrameMatch(actual, reference, $"Vulkan dots (transparent={transparent})");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void DrawSegments_OverlappingOpaqueAndSemiTransparent_MatchPerLineReferencePixelsOnCpu(bool transparent)
    {
        var segments = BuildComprehensiveSegmentScenario();
        using RenderFrame actual = RenderSegmentsWithPipeline(segments, transparent, RenderQuality.Final, useVulkan: false);
        using RenderFrame reference = RenderSegmentsReferenceWithPipeline(segments, transparent, RenderQuality.Final, useVulkan: false);

        AssertExactFrameMatch(actual, reference, $"CPU segments (transparent={transparent})");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    [Trait("Category", "RequiresVulkan")]
    public void DrawSegments_OverlappingOpaqueAndSemiTransparent_MatchPerLineReferencePixelsOnVulkan(bool transparent)
    {
        if (!OperatingSystem.IsLinux())
            return;

        var segments = BuildComprehensiveSegmentScenario();
        using RenderFrame actual = RenderSegmentsWithPipeline(segments, transparent, RenderQuality.Final, useVulkan: true);
        using RenderFrame reference = RenderSegmentsReferenceWithPipeline(segments, transparent, RenderQuality.Final, useVulkan: true);

        AssertExactFrameMatch(actual, reference, $"Vulkan segments (transparent={transparent})");
    }

    private static ImmutableArray<Dot> BuildComprehensiveDotScenario()
    {
        var white = new ColorRgba(1, 1, 1, 1);
        var halfWhite = new ColorRgba(1, 1, 1, 0.5);
        var red = new ColorRgba(1, 0.2, 0.1, 1);
        var list = ImmutableArray.CreateBuilder<Dot>();

        // 1. 两个完全重叠的不透明白色圆点（报告复现的精确场景：r=6.5）
        list.Add(new Dot(new Point2(30.3, 30.7), 6.5, white));
        list.Add(new Dot(new Point2(30.3, 30.7), 6.5, white));

        // 2. 多个部分重叠的不透明圆点（不同半径、非整数坐标）
        list.Add(new Dot(new Point2(70.25, 35.4), 8.2, white));
        list.Add(new Dot(new Point2(75.8, 37.1), 5.6, white));
        list.Add(new Dot(new Point2(72.5, 42.3), 4.1, white));

        // 3. 小于 1 像素的亚像素半径圆点（重叠 + 分散）
        list.Add(new Dot(new Point2(110.5, 25.5), 0.6, white));
        list.Add(new Dot(new Point2(110.5, 25.5), 0.6, white));
        list.Add(new Dot(new Point2(130.2, 25.8), 0.75, white));

        // 4. 分散不重叠的同色不透明圆点（验证合批路径仍与逐个 DrawCircle 完全一致）
        list.Add(new Dot(new Point2(20.4, 90.6), 4.5, white));
        list.Add(new Dot(new Point2(60.7, 90.2), 5.2, white));
        list.Add(new Dot(new Point2(105.1, 90.8), 3.8, white));
        list.Add(new Dot(new Point2(140.3, 90.4), 6.1, white));

        // 5. 半透明与不透明混排重叠
        list.Add(new Dot(new Point2(120.5, 65.5), 7.0, white));
        list.Add(new Dot(new Point2(122.0, 65.5), 7.0, halfWhite));
        list.Add(new Dot(new Point2(123.5, 65.5), 7.0, red));

        return list.ToImmutable();
    }

    private static ImmutableArray<Segment> BuildComprehensiveSegmentScenario()
    {
        var white = new ColorRgba(1, 1, 1, 1);
        var semi = new ColorRgba(0.2, 0.9, 1.0, 0.45);
        return
        [
            new Segment(new Point2(15.2, 20.4), new Point2(80.7, 50.3), 3.5, white),
            new Segment(new Point2(15.2, 20.4), new Point2(80.7, 50.3), 3.5, white),
            new Segment(new Point2(20.1, 60.5), new Point2(95.4, 25.2), 3.5, white),
            new Segment(new Point2(40.3, 80.7), new Point2(140.6, 95.1), 4.0, semi),
            new Segment(new Point2(40.3, 80.7), new Point2(140.6, 95.1), 4.0, semi),
        ];
    }

    private static ProjectSnapshot CreateSnapshot(bool transparent)
    {
        Project project = Project.Create(
            "overlay-aa-equiv",
            Composition.Create(160, 120, FrameRate.Fps30, transparent ? RgbaColor.Transparent : RgbaColor.Black, outputDurationUs: 1_000_000),
            LyricsDocument.Create([]));
        return ProjectSnapshot.FromProject(project);
    }

    private static RenderFrame RenderDotsWithPipeline(ImmutableArray<Dot> dots, bool transparent, RenderQuality quality, bool useVulkan)
    {
        var snapshot = CreateSnapshot(transparent);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        var scene = LyricSceneSampler.SampleFrame(snapshot, 0);
        var batch = new DotBatch(new EffectInstanceId("inst"), new OutputId("dots"), OverlayLayer.AboveText, dots);
        var prepared = new PreparedRenderFrame(snapshot, 0, transparent ? OutputMode.Transparent : OutputMode.Opaque, target, scene, [])
            .WithOverlayOutput([batch], []);

        using var pipeline = useVulkan
            ? new SkiaRenderPipeline(null, null, null, null, false, SkiaRenderDeviceFactory.Create(SkiaRenderBackendOptions.Parse("vulkan")), ownsDevice: true)
            : new SkiaRenderPipeline();
        return pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 0,
            Target = target,
            Quality = quality,
            TransparentBackground = transparent,
            PreparedFrame = prepared,
        });
    }

    private static RenderFrame RenderDotsReferenceWithPipeline(ImmutableArray<Dot> dots, bool transparent, RenderQuality quality, bool useVulkan)
    {
        // 每个圆点拆成独立单点批次（走逐个 canvas.DrawCircle），在同一后端与色彩空间上构造权威参考。
        var snapshot = CreateSnapshot(transparent);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        var scene = LyricSceneSampler.SampleFrame(snapshot, 0);
        var batches = ImmutableArray.CreateBuilder<OverlayBatch>(dots.Length);
        for (int i = 0; i < dots.Length; i++)
            batches.Add(new DotBatch(new EffectInstanceId("inst"), new OutputId($"d{i}"), OverlayLayer.AboveText, [dots[i]]));
        var prepared = new PreparedRenderFrame(snapshot, 0, transparent ? OutputMode.Transparent : OutputMode.Opaque, target, scene, [])
            .WithOverlayOutput(batches.ToImmutable(), []);

        using var pipeline = useVulkan
            ? new SkiaRenderPipeline(null, null, null, null, false,
                SkiaRenderDeviceFactory.Create(SkiaRenderBackendOptions.Parse("vulkan")), ownsDevice: true)
            : new SkiaRenderPipeline();
        return pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 0,
            Target = target,
            Quality = quality,
            TransparentBackground = transparent,
            PreparedFrame = prepared,
        });
    }

    private static RenderFrame RenderSegmentsWithPipeline(ImmutableArray<Segment> segments, bool transparent, RenderQuality quality, bool useVulkan)
    {
        var snapshot = CreateSnapshot(transparent);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        var scene = LyricSceneSampler.SampleFrame(snapshot, 0);
        var batch = new SegmentBatch(new EffectInstanceId("inst"), new OutputId("segs"), OverlayLayer.AboveText, segments);
        var prepared = new PreparedRenderFrame(snapshot, 0, transparent ? OutputMode.Transparent : OutputMode.Opaque, target, scene, [])
            .WithOverlayOutput([batch], []);

        using var pipeline = useVulkan
            ? new SkiaRenderPipeline(null, null, null, null, false,
                SkiaRenderDeviceFactory.Create(SkiaRenderBackendOptions.Parse("vulkan")), ownsDevice: true)
            : new SkiaRenderPipeline();
        return pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 0,
            Target = target,
            Quality = quality,
            TransparentBackground = transparent,
            PreparedFrame = prepared,
        });
    }

    private static RenderFrame RenderSegmentsReferenceWithPipeline(ImmutableArray<Segment> segments, bool transparent, RenderQuality quality, bool useVulkan)
    {
        var snapshot = CreateSnapshot(transparent);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        var scene = LyricSceneSampler.SampleFrame(snapshot, 0);
        var batches = ImmutableArray.CreateBuilder<OverlayBatch>(segments.Length);
        for (int i = 0; i < segments.Length; i++)
            batches.Add(new SegmentBatch(new EffectInstanceId("inst"), new OutputId($"s{i}"), OverlayLayer.AboveText, [segments[i]]));
        var prepared = new PreparedRenderFrame(snapshot, 0, transparent ? OutputMode.Transparent : OutputMode.Opaque, target, scene, [])
            .WithOverlayOutput(batches.ToImmutable(), []);

        using var pipeline = useVulkan
            ? new SkiaRenderPipeline(null, null, null, null, false,
                SkiaRenderDeviceFactory.Create(SkiaRenderBackendOptions.Parse("vulkan")), ownsDevice: true)
            : new SkiaRenderPipeline();
        return pipeline.Render(new RenderRequest
        {
            Project = snapshot,
            TimeUs = 0,
            Target = target,
            Quality = quality,
            TransparentBackground = transparent,
            PreparedFrame = prepared,
        });
    }

    private static void AssertExactFrameMatch(RenderFrame actual, RenderFrame expected, string label)
    {
        ReadOnlySpan<byte> actualBytes = actual.PixelMemory.Span;
        ReadOnlySpan<byte> expectedBytes = expected.PixelMemory.Span;
        Assert.Equal(expectedBytes.Length, actualBytes.Length);
        int maxDiff = 0;
        int diffPixels = 0;
        for (int i = 0; i < actualBytes.Length; i += 4)
        {
            int d = Math.Max(
                Math.Max(Math.Abs(actualBytes[i] - expectedBytes[i]), Math.Abs(actualBytes[i + 1] - expectedBytes[i + 1])),
                Math.Max(Math.Abs(actualBytes[i + 2] - expectedBytes[i + 2]), Math.Abs(actualBytes[i + 3] - expectedBytes[i + 3])));
            if (d > 0)
            {
                diffPixels++;
                if (d > maxDiff) maxDiff = d;
            }
        }
        Assert.True(maxDiff == 0, $"{label}: 存在 {diffPixels} 个差异像素（最大通道差 {maxDiff}）。");
    }
}
