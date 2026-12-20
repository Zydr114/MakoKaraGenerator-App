using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Core.Time;
using MakoKaraGenerator.Rendering.Skia;
using SkiaSharp;
using Fx = MakoKaraGenerator.Scripting;

namespace MakoKaraGenerator.Rendering.Tests;

/// <summary>
/// 验证字簇与元素族发生仿射变换时保持部件分层（辉光 → 阴影 → 描边 → 填充）
/// 以及阅读顺序 Z(前) &lt; Z(后)，避免缩放字簇的阴影盖住后字簇或起止跳层。
/// </summary>
public sealed class TransformZOrderRenderingTests
{
    private const int Width = 640, Height = 360;
    private static readonly GraphRect Canvas = new(0, 0, Width, Height);

    private static Project CreateProject(string text, LyricToken[] tokens, LyricStyle style)
    {
        var line = LyricLine.Create("line", text, new(0, 4_000_000), TimingStatus.Edited, tokens);
        return Project.Create(
            "z-order-test",
            Composition.Create(Width, Height, FrameRate.Fps30, outputDurationUs: 5_000_000),
            LyricsDocument.Create([line]),
            styleOverride: LyricStyleOverride.FromStyle(style));
    }

    private static PreparedRenderFrame EmptyPrepared(ProjectSnapshot snapshot, SceneFrame scene) =>
        new(snapshot, scene.TimeUs, Fx.OutputMode.Transparent, RenderTarget.FromComposition(snapshot.Composition), scene, [], []);

    private static (byte R, byte G, byte B, byte A) PixelAt(byte[] bgra, int x, int y)
    {
        int i = (y * Width + x) * 4;
        return (bgra[i + 2], bgra[i + 1], bgra[i], bgra[i + 3]);
    }

    private static bool IsPureGreen((byte R, byte G, byte B, byte A) p) => p.A >= 240 && p.G >= 200 && p.R <= 30 && p.B <= 30;
    private static bool IsPureBlue((byte R, byte G, byte B, byte A) p) => p.A >= 240 && p.B >= 200 && p.R <= 30 && p.G <= 30;
    private static bool IsMagenta((byte R, byte G, byte B, byte A) p) => p.A >= 200 && p.R >= 180 && p.B >= 180 && p.G <= 40;

    [Fact]
    public void 字簇放大时前字阴影不遮挡后字填充且与分部件合成一致()
    {
        var style = LyricStyle.Default with
        {
            FontFamilyName = "DejaVu Sans",
            FontSizePx = 110,
            Unsung = LyricStyle.Default.Unsung with
            {
                Fill = new() { Color = new RgbaColor(0, 220, 0, 255) },
                Strokes = StrokeLayers.FromStroke(StrokeSpec.Create(RgbaColor.White, 5f)),
                Shadow = ShadowSpec.Create(new RgbaColor(220, 0, 220, 255), opacity: 1f, angleDegrees: 10d, distancePx: 18f, blurRadiusPx: 0f, spreadPx: 4f),
                Glow = null,
            },
        };
        var project = CreateProject(
            "exciting",
            [LyricToken.Create("t0", "exciting", new(1_000_000, 3_000_000), TimingStatus.Edited)],
            style);
        var snapshot = ProjectSnapshot.FromProject(project);

        using var pipeline = new SkiaRenderPipeline();
        var scene = pipeline.GetSceneFrame(snapshot, 500_000);
        var token = Assert.Single(scene.TokenGeometries);
        var clusters = token.Clusters.Where(c => c.Target.RubyId is null).OrderBy(c => c.Target.UnitIndex).ToArray();
        Assert.Equal(8, clusters.Length);

        // 模拟 Utopia 左基线锚点放大第 0 个字簇 'e'，使其阴影明显落入紧邻的 'x' 区域。
        var eBounds = clusters[0].Geometry.InkBounds!.Value;
        var anchor = new Fx.Point2(eBounds.Left, eBounds.Bottom);
        var scale = Fx.Affine2.ScaleAt(1.35, anchor);
        var prepared = EmptyPrepared(snapshot, scene).WithTextPartitions([], [], [new(clusters[0].Target, scale)]);

        var request = RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true, PreparedFrame = prepared };
        using var directFrame = pipeline.Render(request);
        byte[] direct = directFrame.PixelMemory.ToArray();

        // 捕获分部件（BaseShadow、BaseStroke、BaseFill）确认：(1) 阴影确实落到 'x' 填充区；(2) 直绘与分部件合成一致。
        var lineTarget = new SceneCaptureTarget.Line(new(new("line"), new(scene.Lines[0].BindingId!)));
        using var shadowPart = pipeline.CaptureSceneColorPart(request, lineTarget, SceneColorPart.BaseShadow, Canvas, GraphExecutionBudget.Default);
        using var strokePart = pipeline.CaptureSceneColorPart(request, lineTarget, SceneColorPart.BaseStroke, Canvas, GraphExecutionBudget.Default);
        using var fillPart = pipeline.CaptureSceneColorPart(request, lineTarget, SceneColorPart.BaseFill, Canvas, GraphExecutionBudget.Default);

        // 也渲染只有 'x' 的基础字填充定位 'x' 的真实填充像素。
        var xOnlyProject = CreateProject(
            "exciting",
            [LyricToken.Create("t0", "exciting", new(1_000_000, 3_000_000), TimingStatus.Edited)],
            style with { Unsung = style.Unsung with { Strokes = StrokeLayers.Empty, Shadow = null } });
        using var plainFillFrame = pipeline.Render(RenderRequest.At(ProjectSnapshot.FromProject(xOnlyProject), scene.TimeUs) with { TransparentBackground = true });
        byte[] plainFill = plainFillFrame.PixelMemory.ToArray();
        byte[] shadowPixels = SkiaTestReadback.Pixels(shadowPart.Surface.Image);

        var xWorld = clusters[1].Geometry.WorldInkCorners;
        int xMin = Math.Max(0, (int)Math.Floor(xWorld.Min(p => p.X)));
        int xMax = Math.Min(Width - 1, (int)Math.Ceiling(xWorld.Max(p => p.X)));
        int yMin = Math.Max(0, (int)Math.Floor(xWorld.Min(p => p.Y)));
        int yMax = Math.Min(Height - 1, (int)Math.Ceiling(xWorld.Max(p => p.Y)));

        int overlapChecked = 0;
        int shadowCoveredFill = 0;
        for (int y = yMin; y <= yMax; y++)
        for (int x = xMin; x <= xMax; x++)
        {
            if (!IsPureGreen(PixelAt(plainFill, x, y))) continue;
            if (!IsMagenta(PixelAt(shadowPixels, x, y))) continue;
            overlapChecked++;
            var actual = PixelAt(direct, x, y);
            if (!IsPureGreen(actual)) shadowCoveredFill++;
        }

        Assert.True(overlapChecked > 30, $"预期 'e' 放大后的阴影与 'x' 填充区有足够重叠像素，实际仅 {overlapChecked}。");
        Assert.Equal(0, shadowCoveredFill);

        // 验证直绘结果与按 ColorPartOrder（BaseShadow → BaseStroke → BaseFill）合成一致（8 位预乘多层 SrcOver 结合律最多差 2）。
        using var assembled = SKSurface.Create(new SKImageInfo(Width, Height, SKColorType.Bgra8888, SKAlphaType.Premul));
        assembled.Canvas.Clear(SKColors.Transparent);
        assembled.Canvas.DrawImage(shadowPart.Surface.Image, 0, 0);
        assembled.Canvas.DrawImage(strokePart.Surface.Image, 0, 0);
        assembled.Canvas.DrawImage(fillPart.Surface.Image, 0, 0);
        using var snapshotImage = assembled.Snapshot();
        byte[] expected = SkiaTestReadback.Pixels(snapshotImage);
        int maxPartDiff = 0;
        for (int i = 0; i < expected.Length; i++)
            maxPartDiff = Math.Max(maxPartDiff, Math.Abs(expected[i] - direct[i]));
        Assert.True(maxPartDiff <= 2, $"直绘与按 ColorPartOrder 合成最大通道差为 {maxPartDiff}。");
    }

    [Fact]
    public void 元素族变换使前字与后字重叠时阴影沉底且填充保持前小于后Z序()
    {
        var style = LyricStyle.Default with
        {
            FontFamilyName = "DejaVu Sans",
            FontSizePx = 110,
            Unsung = LyricStyle.Default.Unsung with
            {
                Fill = new() { Color = new RgbaColor(0, 0, 240, 255) },
                Strokes = StrokeLayers.FromStroke(StrokeSpec.Create(RgbaColor.White, 5f)),
                Shadow = ShadowSpec.Create(new RgbaColor(220, 0, 220, 255), opacity: 1f, angleDegrees: 0d, distancePx: 16f, blurRadiusPx: 0f, spreadPx: 3f),
                Glow = null,
            },
        };
        var t0 = LyricToken.Create("t0", "M", new(1_000_000, 2_000_000), TimingStatus.Edited,
            styleOverride: new LyricStyleOverride { UnsungColor = new RgbaColor(240, 0, 0, 255) });
        var t1 = LyricToken.Create("t1", "M", new(2_000_000, 3_000_000), TimingStatus.Edited);
        var project = CreateProject("MM", [t0, t1], style);
        var snapshot = ProjectSnapshot.FromProject(project);

        using var pipeline = new SkiaRenderPipeline();
        var scene = pipeline.GetSceneFrame(snapshot, 500_000);
        var g0 = scene.TokenGeometries.Single(t => t.WithRuby.TokenId.Value == "t0");
        var g1 = scene.TokenGeometries.Single(t => t.WithRuby.TokenId.Value == "t1");

        // 把前 token t0 放大并向右平移，使其红色填充和洋红阴影均压入未变换的后 token t1 区域。
        double dx = (g1.BaseGeometry.AdvanceBounds.Left - g0.BaseGeometry.AdvanceBounds.Left) * 0.55;
        var transform = Fx.Affine2.Translation(dx, 0);
        var prepared = new PreparedRenderFrame(
            snapshot, scene.TimeUs, Fx.OutputMode.Transparent,
            RenderTarget.FromComposition(snapshot.Composition), scene,
            [new(g0.WithRuby, transform)], []);

        using var frame = pipeline.Render(RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true, PreparedFrame = prepared });
        byte[] actual = frame.PixelMemory.ToArray();

        // 定位 t0 变换后的红色填充区与 t1 的蓝色填充区，求两者交集像素。
        var fillOnlyStyle = style with { Unsung = style.Unsung with { Strokes = StrokeLayers.Empty, Shadow = null } };
        var t0OnlySnap = ProjectSnapshot.FromProject(CreateProject("MM", [t0, t1 with { StyleOverride = new() { Opacity = 0f } }], fillOnlyStyle));
        var t1OnlySnap = ProjectSnapshot.FromProject(CreateProject("MM", [t0 with { StyleOverride = new() { Opacity = 0f } }, t1], fillOnlyStyle));
        var t0Prepared = new PreparedRenderFrame(
            t0OnlySnap, scene.TimeUs, Fx.OutputMode.Transparent,
            RenderTarget.FromComposition(t0OnlySnap.Composition), pipeline.GetSceneFrame(t0OnlySnap, scene.TimeUs),
            [new(g0.WithRuby, transform)], []);
        using var t0Mask = pipeline.Render(RenderRequest.At(t0OnlySnap, scene.TimeUs) with { TransparentBackground = true, PreparedFrame = t0Prepared });
        using var t1Mask = pipeline.Render(RenderRequest.At(t1OnlySnap, scene.TimeUs) with { TransparentBackground = true });
        byte[] m0 = t0Mask.PixelMemory.ToArray();
        byte[] m1 = t1Mask.PixelMemory.ToArray();

        int fillOverlap = 0;
        int blueOnTop = 0;
        for (int y = 0; y < Height; y++)
        for (int x = 0; x < Width; x++)
        {
            var p0 = PixelAt(m0, x, y);
            var p1 = PixelAt(m1, x, y);
            if (p0.A >= 240 && p1.A >= 240)
            {
                fillOverlap++;
                if (IsPureBlue(PixelAt(actual, x, y))) blueOnTop++;
            }
        }

        Assert.True(fillOverlap > 100, $"预期 t0 与 t1 填充有足够重叠像素，实际仅 {fillOverlap}。");
        Assert.Equal(fillOverlap, blueOnTop);
    }

    [Fact]
    public void 字簇进入极微变换时与无变换相比不发生阴影跳层()
    {
        var style = LyricStyle.Default with
        {
            FontFamilyName = "DejaVu Sans",
            FontSizePx = 110,
            Unsung = LyricStyle.Default.Unsung with
            {
                Fill = new() { Color = new RgbaColor(0, 220, 0, 255) },
                Strokes = StrokeLayers.FromStroke(StrokeSpec.Create(RgbaColor.White, 5f)),
                Shadow = ShadowSpec.Create(new RgbaColor(220, 0, 220, 255), opacity: 1f, angleDegrees: 10d, distancePx: 18f, blurRadiusPx: 0f, spreadPx: 4f),
                Glow = null,
            },
        };
        var project = CreateProject(
            "exciting",
            [LyricToken.Create("t0", "exciting", new(1_000_000, 3_000_000), TimingStatus.Edited)],
            style);
        var snapshot = ProjectSnapshot.FromProject(project);

        using var pipeline = new SkiaRenderPipeline();
        var scene = pipeline.GetSceneFrame(snapshot, 500_000);
        var token = Assert.Single(scene.TokenGeometries);
        var firstCluster = token.Clusters.Where(c => c.Target.RubyId is null).OrderBy(c => c.Target.UnitIndex).First();

        using var plainFrame = pipeline.Render(RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true });
        var tinyPrepared = EmptyPrepared(snapshot, scene).WithTextPartitions([], [], [new(firstCluster.Target, Fx.Affine2.Translation(0.0001, 0))]);
        using var tinyFrame = pipeline.Render(RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true, PreparedFrame = tinyPrepared });

        byte[] plain = plainFrame.PixelMemory.ToArray();
        byte[] tiny = tinyFrame.PixelMemory.ToArray();
        int maxDiff = 0;
        int largeDiffPixels = 0;
        int shadowJumpOnFillOrStroke = 0;
        for (int y = 0; y < Height; y++)
        for (int x = 0; x < Width; x++)
        {
            var p = PixelAt(plain, x, y);
            var t = PixelAt(tiny, x, y);
            int d = Math.Max(Math.Max(Math.Abs(p.R - t.R), Math.Abs(p.G - t.G)), Math.Max(Math.Abs(p.B - t.B), Math.Abs(p.A - t.A)));
            if (d > maxDiff) maxDiff = d;
            if (d > 80) largeDiffPixels++;
            bool plainWasFillOrStroke = IsPureGreen(p) || (p.A >= 240 && p.R >= 240 && p.G >= 240 && p.B >= 240);
            if (plainWasFillOrStroke && IsMagenta(t)) shadowJumpOnFillOrStroke++;
        }

        Assert.Equal(0, shadowJumpOnFillOrStroke);
        Assert.Equal(0, largeDiffPixels);
        Assert.True(maxDiff <= 70, $"极微平移不应引起阴影或描边跳层，实际最大通道差为 {maxDiff}。");
    }

    [Fact]
    public void 同元素字簇变换重叠时填充同样保持前小于后Z序()
    {
        var style = LyricStyle.Default with
        {
            FontFamilyName = "DejaVu Sans",
            FontSizePx = 110,
            SungColor = new RgbaColor(240, 0, 0, 255),
            UnsungColor = new RgbaColor(0, 0, 240, 255),
            Unsung = LyricStyle.Default.Unsung with
            {
                Fill = new() { Color = new RgbaColor(0, 0, 240, 255) },
                Strokes = StrokeLayers.FromStroke(StrokeSpec.Create(RgbaColor.White, 5f)),
                Shadow = ShadowSpec.Create(new RgbaColor(220, 0, 220, 255), opacity: 1f, angleDegrees: 0d, distancePx: 16f, blurRadiusPx: 0f, spreadPx: 3f),
                Glow = null,
            },
        };
        // 单 token "MM"，在时刻 1_500_000 时恰好扫过一半：第 0 个字簇已唱（红色），第 1 个字簇未唱（蓝色）。
        var project = CreateProject(
            "MM",
            [LyricToken.Create("t0", "MM", new(1_000_000, 2_000_000), TimingStatus.Edited)],
            style);
        var snapshot = ProjectSnapshot.FromProject(project);

        using var pipeline = new SkiaRenderPipeline();
        var scene = pipeline.GetSceneFrame(snapshot, 1_500_000);
        var token = Assert.Single(scene.TokenGeometries);
        var clusters = token.Clusters.Where(c => c.Target.RubyId is null).OrderBy(c => c.Target.UnitIndex).ToArray();
        Assert.Equal(2, clusters.Length);

        // 把已唱的第 0 个字簇向右平移压入未唱的第 1 个字簇。
        double dx = (clusters[1].Geometry.AdvanceBounds.Left - clusters[0].Geometry.AdvanceBounds.Left) * 0.55;
        var prepared = EmptyPrepared(snapshot, scene).WithTextPartitions([], [], [new(clusters[0].Target, Fx.Affine2.Translation(dx, 0))]);
        using var frame = pipeline.Render(RenderRequest.At(snapshot, scene.TimeUs) with { TransparentBackground = true, PreparedFrame = prepared });
        byte[] actual = frame.PixelMemory.ToArray();

        // 计算未变换时第 1 个字簇的纯填充像素，在平移后的重叠区内应始终由后字簇（蓝色）盖在前字簇（红色）上方。
        var fillOnlyStyle = style with { Unsung = style.Unsung with { Strokes = StrokeLayers.Empty, Shadow = null } };
        var fillOnlySnap = ProjectSnapshot.FromProject(CreateProject(
            "MM",
            [LyricToken.Create("t0", "MM", new(1_000_000, 2_000_000), TimingStatus.Edited)],
            fillOnlyStyle));
        using var plainFillFrame = pipeline.Render(RenderRequest.At(fillOnlySnap, scene.TimeUs) with { TransparentBackground = true });
        byte[] plainFill = plainFillFrame.PixelMemory.ToArray();

        var c1World = clusters[1].Geometry.WorldInkCorners;
        int xMin = Math.Max(0, (int)Math.Floor(c1World.Min(p => p.X)));
        int xMax = Math.Min(Width - 1, (int)Math.Ceiling(c1World.Max(p => p.X)));
        int yMin = Math.Max(0, (int)Math.Floor(c1World.Min(p => p.Y)));
        int yMax = Math.Min(Height - 1, (int)Math.Ceiling(c1World.Max(p => p.Y)));
        int shiftPx = (int)Math.Round(dx);

        int overlapChecked = 0;
        int blueOnTop = 0;
        for (int y = yMin; y <= yMax; y++)
        for (int x = xMin; x <= xMax; x++)
        {
            if (!IsPureBlue(PixelAt(plainFill, x, y))) continue;
            int srcX = x - shiftPx;
            if (srcX < 0 || srcX >= Width) continue;
            var srcPixel = PixelAt(plainFill, srcX, y);
            if (!(srcPixel.A >= 240 && srcPixel.R >= 200 && srcPixel.G <= 30 && srcPixel.B <= 30)) continue;
            overlapChecked++;
            if (IsPureBlue(PixelAt(actual, x, y))) blueOnTop++;
        }

        Assert.True(overlapChecked > 100, $"预期两个字簇填充有足够重叠像素，实际仅 {overlapChecked}。");
        Assert.Equal(overlapChecked, blueOnTop);
    }
}
