using MakoKaraGenerator.Core.Effects;
using MakoKaraGenerator.Core.Lyrics;
using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;
using MakoKaraGenerator.Scripting;
using MakoKaraGenerator.Scripting.V2;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class TextSurfaceRenderingTests
{
    private const long Time = 2_000_000;

    internal static PreparedRenderFrame Prepare(SkiaRenderPipeline renderer, bool half = false, bool glow = false)
    {
        var line = LyricLine.Create("line", "OO", new(0, 5_000_000), TimingStatus.Confirmed,
            [LyricToken.Create("token", "OO", new(1_000_000, 3_000_000), TimingStatus.Confirmed)]) with
            { RubyAnnotations = [RubyAnnotation.Create("ruby", "token", "ab")] };
        var style = LyricStyle.Default with
        {
            FontFamilyName = TestFonts.LigatureFfi, FontSizePx = 64, Stroke = null, Shadow = null,
            Glow = glow ? GlowSpec.Create(new(255, 0, 0, 210), .8f, 16, 3) : null,
            UnsungColor = RgbaColor.White, SungColor = new(0, 255, 0),
        };
        var snapshot = ProjectSnapshot.FromProject(Project.Create("surfaces",
            Composition.Create(640, 360, Core.Time.FrameRate.Fps30, outputDurationUs: 5_000_000),
            LyricsDocument.Create([line]), styleOverride: LyricStyleOverride.FromStyle(style)));
        var scene = renderer.GetSceneFrame(snapshot, Time);
        var target = RenderTarget.FromComposition(snapshot.Composition);
        return new(snapshot, Time, OutputMode.Transparent, half ? target.FitWithin(320, 180) : target, scene, []);
    }

    internal static RenderFrame Draw(SkiaRenderPipeline renderer, PreparedRenderFrame frame, params OverlayBatch[] batches)
        => renderer.Render(RenderRequest.At(frame.Snapshot, Time) with
        {
            PreparedFrame = frame.WithOverlayOutput([.. batches], []), Target = frame.Target, TransparentBackground = true,
        });

    internal static Rect2 Bounds(GeometrySample geometry)
    {
        var corners = geometry.WorldInkCorners;
        return new(corners.Min(p => p.X), corners.Min(p => p.Y), corners.Max(p => p.X), corners.Max(p => p.Y));
    }

    internal static long Alpha(RenderFrame frame, int start, int end, int channel = 3)
    {
        long sum = 0;
        for (int y = 0; y < frame.Height; y++)
            for (int x = start; x < end; x++) sum += frame.PixelMemory.Span[y * frame.Stride + x * 4 + channel];
        return sum;
    }

    private static TextSurfaceBatch Copy(TextTarget target, Rect2 bounds, TextSurfaceParts parts = TextSurfaceParts.Fill)
        => new(new("copies"), new("copy"), OverlayLayer.AboveText, new(target, parts, bounds, Time),
            [Affine2.Translation(-180, 0), Affine2.Translation(180, 0)], [1, .5], []);

    [SkippableTheory]
    [InlineData(false, false)]
    [InlineData(true, false)]
    [InlineData(false, true)]
    [InlineData(true, true)]
    public void 仿射副本共享紧致表面且不改变原字与注音(bool gpu, bool half)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var budget = new ImageSurfaceBudgetSession();
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, device, false);
        var prepared = Prepare(renderer, half);
        var token = Assert.Single(prepared.FinalGeometry);
        var line = Assert.Single(prepared.FinalLineGeometry);
        var batch = Copy(token.WithRuby, Bounds(token.FamilyGeometry));
        using var original = Draw(renderer, prepared);
        using var copies = Draw(renderer, prepared, batch);
        int left = copies.Width / 3, right = copies.Width - left;
        long total = Alpha(original, 0, copies.Width);
        Assert.True(total > 0);
        Assert.Equal(total, Alpha(copies, left, right));
        Assert.InRange(Alpha(copies, 0, left) / (double)total, .98, 1.02);
        Assert.InRange(Alpha(copies, right, copies.Width) / (double)total, .48, .52);
        using var behind = Draw(renderer, prepared, Copy(line.Target, batch.Source.Bounds) with { Layer = OverlayLayer.BehindText });
        BaseMaterialRuntimeTests.Compare(copies, behind, 2);
        using var basic = Draw(renderer, prepared, Copy(token.BaseOnly, Bounds(token.BaseGeometry)));
        Assert.InRange(Alpha(basic, 0, left), 1, Alpha(copies, 0, left) - 1);
        Assert.True(budget.Usage.PeakBytes < 1_000_000, budget.Usage.ToString());
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void 网格纹理按真实簇采样且保留字孔和临时上色(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var prepared = Prepare(renderer);
        var token = Assert.Single(prepared.FinalGeometry);
        var cluster = token.Clusters.First(unit => unit.Target.RubyId is null);
        var bounds = Bounds(cluster.Geometry);
        prepared = prepared.WithMaterialLayers([new(new(new("paint"), "artifact"),
            new(token.BaseOnly, 0, TextState.Both, MaterialPart.Fill, MaterialValue.Solid(new(1, 0, 0, 1)), BlendMode.Normal, 1))]);
        var matrix = Copy(cluster.Target, bounds);
        var mesh = matrix with
        {
            Transforms = [], Opacities = [],
            Meshes = [Mesh.Grid(new(bounds.Left - 180, bounds.Top, bounds.Right - 180, bounds.Bottom), 2, 2)],
        };
        using var affine = Draw(renderer, prepared, matrix);
        var dot = new DotBatch(new("dot"), new("point"), OverlayLayer.AboveText, [new(bounds.Center, 3, ColorRgba.White)]);
        using var result = Draw(renderer, prepared, dot, mesh);
        long alpha = Alpha(result, 0, 210);
        Assert.True(alpha > 0);
        Assert.InRange(Alpha(affine, 0, 210) / (double)alpha, .97, 1.03);
        Assert.InRange(Alpha(result, 0, 210, 2) / (double)alpha, .97, 1.01);
        Assert.InRange(Alpha(result, 0, 210, 1) / (double)alpha, 0, .002);
        int center = (int)bounds.Center.Y * result.Stride + ((int)bounds.Center.X - 180) * 4;
        Assert.Equal(255, result.PixelMemory.Span[center + 180 * 4 + 3]);
        Assert.Equal(0, result.PixelMemory.Span[center + 3]);
        using var zero = Draw(renderer, prepared.WithTextOpacities([(cluster.Target, 0)]), matrix);
        Assert.Equal(0, Alpha(zero, 0, 210));
        var annotation = token.Clusters.First(unit => unit.Target.RubyId is not null);
        using var ruby = Draw(renderer, prepared, Copy(annotation.Target, Bounds(annotation.Geometry)));
        Assert.InRange(Alpha(ruby, 0, 210), 1, alpha - 1);
    }

    [SkippableTheory]
    [InlineData(false)]
    [InlineData(true)]
    public void 辉光副本尊重当前行和字簇可见度(bool gpu)
    {
        Skip.If(gpu && !GpuSmoke.Enabled, GpuSmoke.Reason);
        using var device = BaseMaterialRuntimeTests.Device(gpu);
        using var renderer = new SkiaRenderPipeline(null, null, null, null, false, device, false);
        var frame = Prepare(renderer, glow: true);
        var line = Assert.Single(frame.FinalLineGeometry);
        var cluster = Assert.Single(frame.FinalGeometry).Clusters.First(unit => unit.Target.RubyId is null);
        var batch = Copy(cluster.Target, Bounds(cluster.Geometry), TextSurfaceParts.Glow);
        using var glow = Draw(renderer, frame, batch);
        Assert.True(Alpha(glow, 0, 200) > 0);
        using var hidden = Draw(renderer, frame.WithTextOpacities([(cluster.Target, 0)]), batch);
        Assert.Equal(0, Alpha(hidden, 0, 200));
        using var gone = Draw(renderer, frame.WithTextOpacities([(line.Target, 0)]), batch);
        Assert.Equal(0, Alpha(gone, 0, gone.Width));
    }

    [Fact]
    public void 过时采样和超额表面都必须拒绝并归还帧账()
    {
        using var budget = new ImageSurfaceBudgetSession(GraphExecutionBudget.Default with { MaximumBytes = 1024 });
        using var renderer = new SkiaRenderPipeline(null, null, budget, null, false, null, false);
        var frame = Prepare(renderer);
        var token = Assert.Single(frame.FinalGeometry);
        var batch = Copy(token.WithRuby, Bounds(token.FamilyGeometry));
        var stale = batch with { Source = batch.Source with { TimeUs = Time - 1 } };
        Assert.Equal("InvalidTextSurface", Assert.Throws<PreparedFrameException>(() => Draw(renderer, frame, stale)).Code);
        Assert.Equal("CaptureBudgetExceeded", Assert.Throws<PreparedFrameException>(() => Draw(renderer, frame, batch)).Code);
        Assert.Equal(0, budget.Usage.ActiveSurfaces);
    }
}
