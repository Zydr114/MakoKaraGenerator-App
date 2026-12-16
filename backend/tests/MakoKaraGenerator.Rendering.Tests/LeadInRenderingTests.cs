using MakoKaraGenerator.Core.Projects;
using MakoKaraGenerator.Rendering.Skia;

namespace MakoKaraGenerator.Rendering.Tests;

public sealed class LeadInRenderingTests
{
    internal static SceneLineSample First(SkiaRenderPipeline renderer, ProjectSnapshot snapshot, long time)
        => renderer.GetSceneFrame(snapshot, time).Lines.Single(line => line.Frame.Line!.Id == "first");

    internal static byte[] Pixel(RenderFrame frame, SceneLineSample line, double x, double y)
    {
        var p = line.Geometry!.Transform(new(x, y));
        return frame.PixelMemory.Span.Slice((int)p.Y * frame.Stride + (int)p.X * 4, 4).ToArray();
    }

    [Fact]
    public void VolumeBarsReserveCombinedInkAndCompositeBlinkOnce()
    {
        var project = LeadInFixture.Create(durationUs: 4_000_000);
        var style = project.LyricStyle with { FontSizePx = 56, Opacity = .8f, Stroke = StrokeSpec.Create(new(0, 220, 0), 5),
            Glow = GlowSpec.Create(new(20, 40, 255), 1, 2, 2), Shadow = null };
        var snapshot = ProjectSnapshot.FromProject(project with { StyleOverride = LyricStyleOverride.FromStyle(style) });
        using var renderer = new SkiaRenderPipeline();
        var first = First(renderer, snapshot, 8_000_000);
        var geometry = first.Geometry!;
        var lead = first.LeadIn!.Geometry!;
        var units = lead.UnitRects;
        Assert.Equal(4, units.Length);
        Assert.Equal(3, units[0].Height / units[^1].Height, 8);
        Assert.True(units.Zip(units.Skip(1)).All(pair => pair.First.Height > pair.Second.Height && pair.First.Right < pair.Second.Left));
        Assert.All(units, r => Assert.Equal((geometry.EffectiveBaseTopLeft.Y + geometry.EffectiveBaseBottomRight.Y) / 2, r.CenterY, 5));
        Assert.True(lead.GroupRight < geometry.EffectiveBaseTopLeft.X);
        Assert.Equal(lead.GroupLeft, geometry.TopLeft.X, 4);
        Assert.Equal(geometry.Pivot.X, (geometry.TopLeft.X + geometry.BottomRight.X) / 2, 5);
        Assert.Equal(lead.GroupLeft, lead.SharedHorizontalGradientLeft);
        Assert.Equal(geometry.EffectiveBaseBottomRight.X, lead.SharedHorizontalGradientRight);

        using var full = Render(8_000_000);
        using var trough = Render(8_500_000);
        using var fade = Render(8_250_000);
        double alpha = First(renderer, snapshot, 8_250_000).LeadIn!.GroupBlinkOpacity;
        Assert.InRange(alpha, .01, .99);
        Assert.Equal(0, First(renderer, snapshot, 8_500_000).LeadIn!.GroupBlinkOpacity);
        int colored = 0;
        for (double y = lead.GroupTop - 3; y < lead.GroupBottom + 3; y++)
        for (double x = lead.GroupLeft - 3; x < lead.GroupRight; x++)
        {
            var source = Pixel(full, first, x, y);
            Assert.Equal(0, Pixel(trough, first, x, y)[3]);
            var faded = Pixel(fade, first, x, y);
            for (int channel = 0; channel < 4; channel++)
                Assert.InRange(Math.Abs(faded[channel] - source[channel] * alpha), 0, 2);
            if (source[3] > 100) colored++;
        }
        Assert.True(colored > 150);
        for (int step = 0; step <= 4; step++)
        {
            long time = 11_100_000 + step * 250_000;
            using var pixels = Render(time);
            var sample = First(renderer, snapshot, time);
            Assert.Equal(geometry, sample.Geometry);
            for (int i = 0; i < units.Length; i++)
            {
                var px = Pixel(pixels, sample, units[i].CenterX, units[i].CenterY);
                Assert.True(px[3] > 150);
                Assert.Equal(i <= step, px[2] > px[0] * 2);
            }
        }
        RenderFrame Render(long time) => renderer.Render(RenderRequest.At(snapshot, time) with { TransparentBackground = true });
    }

    [Fact]
    public void AutoPrefixAndLyricsSampleOneHorizontalGradient()
    {
        var project = LeadInFixture.Create();
        var gradient = GradientSpec.Create([new(0, new(255, 0, 0)), new(1, new(0, 0, 255))]);
        var snapshot = ProjectSnapshot.FromProject(project with { StyleOverride = LyricStyleOverride.FromStyle(project.LyricStyle with
            { Stroke = null, Shadow = null, Glow = null, UnsungFill = new() { Gradient = gradient } }) });
        using var renderer = new SkiaRenderPipeline();
        var line = First(renderer, snapshot, 9_000_000);
        var bounds = line.LeadIn!.Geometry!;
        double left = bounds.SharedHorizontalGradientLeft!.Value, right = bounds.SharedHorizontalGradientRight!.Value;
        using var pixels = renderer.Render(RenderRequest.At(snapshot, 9_000_000) with { TransparentBackground = true });
        foreach (var cell in bounds.UnitRects)
            Check(cell.CenterX, cell.CenterY);
        int lyricSamples = 0;
        for (double y = line.Geometry!.EffectiveBaseTopLeft.Y; y < line.Geometry.EffectiveBaseBottomRight.Y; y++)
        for (double x = line.Geometry.EffectiveBaseTopLeft.X; x < line.Geometry.EffectiveBaseBottomRight.X; x++)
        {
            if (Pixel(pixels, line, x, y)[3] != 255) continue;
            Check(x, y);
            lyricSamples++;
        }
        Assert.True(lyricSamples > 30);

        void Check(double x, double y)
        {
            var pixel = Pixel(pixels, line, x, y);
            // Skia extends the gradient by one pixel at each end and samples at pixel centers.
            var expected = GradientSampler.Sample(gradient, (Math.Floor(x) + .5 - left + 1) / (right - left + 2));
            Assert.InRange(Math.Abs(pixel[0] - expected.Blue), 0, 3);
            Assert.InRange(Math.Abs(pixel[2] - expected.Red), 0, 3);
        }
    }

    [Fact]
    public void MaxWidthRatioFitsPrefixAndLyricsTogether()
    {
        var project = LeadInFixture.Create();
        project = PresentationEditor.SetBranch(project, new() { BranchId = "primary", MaxWidthRatio = .08 });
        var snapshot = ProjectSnapshot.FromProject(project);
        using var renderer = new SkiaRenderPipeline();
        var line = First(renderer, snapshot, 9_000_000);
        var geometry = line.Geometry!;
        var left = geometry.Transform(geometry.TopLeft);
        var right = geometry.Transform(geometry.BottomRight);
        Assert.Equal(line.ParentReferenceWidth * .08, right.X - left.X, 4);
        Assert.Equal(geometry.Pivot.X, (left.X + right.X) / 2, 4);
        Assert.Equal(geometry.TopLeft.X, line.LeadIn!.Geometry!.GroupLeft, 4);
        Assert.Equal(geometry, First(renderer, snapshot, 12_000_000).Geometry);
    }

    [Theory]
    [InlineData(LeadInShapeKind.Circle)]
    [InlineData(LeadInShapeKind.Star)]
    public void AboveLineUnitFadesAtItsAnimatedPositionAndDisappears(LeadInShapeKind shape)
    {
        var spec = shape == LeadInShapeKind.Circle ? LeadInStyleSpec.AboveDots : LeadInStyleSpec.AboveStars;
        spec = spec with
        {
            Shape = spec.Shape with { Count = 1, SizeMode = LeadInSizeMode.FixedPx, FixedSizePx = 36 },
            Animation = spec.Animation with { ExtinguishTransitionRatio = 1, SlideAngleDeg = 0, SlideDistancePx = 48 },
        };
        var snapshot = ProjectSnapshot.FromProject(LeadInFixture.Create(style: spec));
        using var renderer = new SkiaRenderPipeline();
        var start = First(renderer, snapshot, 9_000_000);
        var cell = Assert.Single(start.LeadIn!.Geometry!.UnitRects);
        for (int step = 0; step <= 4; step++)
        {
            long time = 9_000_000 + step * 750_000;
            var line = First(renderer, snapshot, time);
            double offset = shape == LeadInShapeKind.Star ? -12 * step : 0;
            using var frame = renderer.Render(RenderRequest.At(snapshot, time) with { TransparentBackground = true });
            int alpha = Pixel(frame, line, cell.CenterX + offset, cell.CenterY)[3];
            Assert.InRange(Math.Abs(alpha - 255 * (1 - step / 4d)), 0, 2);
            if (shape == LeadInShapeKind.Star && step >= 2)
                Assert.Equal(0, Pixel(frame, line, cell.CenterX, cell.CenterY)[3]);
        }
    }

    [Fact]
    public void AboveCueAtTopEdgeMovesLineOnlyByTheRequiredClearance()
    {
        var project = LeadInFixture.Create(style: LeadInStyleSpec.AboveStars);
        project = PresentationEditor.SetBranch(project, new() { BranchId = "primary",
            DefaultPlacement = ScenePlacement.Create(new(.45, .08)), SafeArea = new(0, .06, 1, 1) });
        var snapshot = ProjectSnapshot.FromProject(project);
        using var renderer = new SkiaRenderPipeline();
        var line = First(renderer, snapshot, 9_000_000);
        var lead = line.LeadIn!.Geometry!;
        var top = line.Geometry!.Transform(new(lead.GroupLeft, lead.GroupTop));
        Assert.Equal(.06 * snapshot.Composition.CanvasHeight, top.Y, 4);
        Assert.Equal(.45 * snapshot.Composition.CanvasWidth, line.Geometry.Pivot.X, 4);
        Assert.Equal(line.Geometry, First(renderer, snapshot, 12_000_000).Geometry);
    }

    [Theory]
    [InlineData(LeadInPosition.AboveStart)] [InlineData(LeadInPosition.AboveCenter)] [InlineData(LeadInPosition.InlinePrefix)]
    public void DismissedCueKeepsPlacementAndDropsCachedSyntheticGeometry(LeadInPosition position)
    {
        var spec = (position == LeadInPosition.AboveStart ? LeadInStyleSpec.AboveDots : LeadInStyleSpec.AboveStars) with
            { Placement = new() { Position = position } };
        var project = LeadInFixture.Create(style: spec);
        var snapshot = ProjectSnapshot.FromProject(project);
        using var renderer = new SkiaRenderPipeline();
        long sampleTime = 9_000_000 + 3_000_000 / spec.Shape.Count * 4 / 5;
        var during = First(renderer, snapshot, sampleTime);
        var after = First(renderer, snapshot, 12_000_000);
        Assert.Null(after.LeadIn);
        Assert.Equal(during.Geometry, after.Geometry);
        Assert.InRange(during.LeadIn!.Units[^1].UnitOpacity, .1, .9);
        Assert.Equal(spec.Animation.Mode == LeadInAnimationMode.ExtinguishSlide, during.LeadIn.Units[^1].OffsetXPx < 0);
        if (position != LeadInPosition.InlinePrefix)
        {
            Assert.True(during.LeadIn.Geometry!.GroupBottom < during.Geometry!.TopLeft.Y);
            var program = project.LyricPresentation.FindProgram("primary")!;
            var plain = snapshot with { LyricPresentation = snapshot.LyricPresentation with
                { Programs = snapshot.LyricPresentation.Programs.Replace(program, program with { LeadIns = [] }) } };
            Assert.Equal(First(renderer, plain, 12_000_000).Geometry, after.Geometry);
        }
        foreach (long time in new[] { sampleTime, 12_000_000, sampleTime })
            Assert.Equal(time == sampleTime ? spec.Shape.Count : 0, renderer.GetSceneFrame(snapshot, time).TokenGeometries
                .Count(t => LeadInSyntheticTokenId.IsSynthetic(t.WithRuby.TokenId.Value)));
    }
}
